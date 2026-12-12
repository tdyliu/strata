//! OneDrive through Microsoft Graph. Strata only sees its own folder, `Apps/Strata`.

use percent_encoding::utf8_percent_encode;
use serde_json::{Value, json};

use crate::oauth::{OAuthApp, Rest, read_json};
use crate::provider::{
    Cond, ProviderError, RemoteEntry, SaveSecret, SyncProvider, name_of, parent, text,
};
use crate::webdav::{SEG, segments};

const API: &str = "https://graph.microsoft.com/v1.0";
const FIELDS: &str = "$select=id,name,size,eTag,cTag,folder";
/// Pieces must be a multiple of 320 KiB.
const CHUNK: usize = 32 * 320 * 1024;

pub struct OneDrive {
    rest: Rest,
    root: String,
}

/// `cfg`: `clientId`, and for tests `api` / `tokenUrl`.
pub(crate) fn make(
    cfg: &Value,
    refresh: String,
    save: SaveSecret,
) -> Result<Box<dyn SyncProvider>, ProviderError> {
    let mut app = OAuthApp::microsoft(&text(cfg, "clientId"));
    if let Some(u) = cfg["tokenUrl"].as_str() {
        app.token_url = u.into();
    }
    let api = cfg["api"].as_str().unwrap_or(API);
    Ok(Box::new(OneDrive {
        rest: Rest::new(app, refresh, save),
        root: format!("{api}/me/drive/special/approot"),
    }))
}

/// The content tag: unlike the eTag it doesn't change when only metadata does.
fn tag(v: &Value) -> String {
    let c = text(v, "cTag");
    if c.is_empty() { text(v, "eTag") } else { c }
}

fn entry(path: String, v: &Value) -> RemoteEntry {
    RemoteEntry {
        path,
        etag: tag(v),
        is_dir: v["folder"].is_object(),
        size: v["size"].as_u64().unwrap_or(0),
        modified_ms: 0,
    }
}

/// 409: something with that name is there, or it changed during the upload.
fn taken<T>(r: Result<T, ProviderError>) -> Result<T, ProviderError> {
    match r {
        Err(ProviderError::Server(409, _)) => Err(ProviderError::Precondition),
        r => r,
    }
}

impl OneDrive {
    /// The address of an item, or of something under it (`"children"`, `"content"`).
    fn url(&self, rel: &str, under: &str) -> String {
        let path = segments(rel)
            .map(|s| utf8_percent_encode(s, SEG).to_string())
            .collect::<Vec<_>>()
            .join("/");
        match (path.is_empty(), under.is_empty()) {
            (true, true) => self.root.clone(),
            (true, false) => format!("{}/{under}", self.root),
            (false, true) => format!("{}:/{path}", self.root),
            (false, false) => format!("{}:/{path}:/{under}", self.root),
        }
    }

    fn meta(&self, rel: &str) -> Result<Value, ProviderError> {
        self.rest
            .json("GET", &format!("{}?{FIELDS}", self.url(rel, "")), &[], None)
    }

    fn upload(&self, path: &str, body: &[u8], cond: &Cond) -> Result<Value, ProviderError> {
        let (behavior, headers) = match cond {
            Cond::IfMatch(e) => ("replace", vec![("If-Match", e.as_str())]),
            Cond::IfNoneMatch => ("fail", vec![]),
        };
        if body.is_empty() {
            // Upload sessions can't carry an empty file.
            let url = format!(
                "{}?@microsoft.graph.conflictBehavior={behavior}",
                self.url(path, "content")
            );
            return read_json(self.rest.send("PUT", &url, &headers, body)?);
        }
        let session = self.rest.json(
            "POST",
            &self.url(path, "createUploadSession"),
            &headers,
            Some(&json!({ "item": { "@microsoft.graph.conflictBehavior": behavior } })),
        )?;
        let url = text(&session, "uploadUrl");
        let mut last = Value::Null;
        for (i, piece) in body.chunks(CHUNK).enumerate() {
            let from = i * CHUNK;
            let range = format!("bytes {from}-{}/{}", from + piece.len() - 1, body.len());
            let headers = [("Content-Range", range.as_str())];
            last = read_json(self.rest.raw("PUT", &url, &headers, piece, None)?)?;
        }
        Ok(last)
    }
}

impl SyncProvider for OneDrive {
    fn list(&self, dir: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let me = segments(dir).collect::<Vec<_>>().join("/");
        let mut out = vec![];
        let mut next = Some(format!("{}?{FIELDS}&$top=200", self.url(dir, "children")));
        while let Some(url) = next {
            let page = self.rest.json("GET", &url, &[], None)?;
            for v in page["value"].as_array().into_iter().flatten() {
                let name = text(v, "name");
                let path = if me.is_empty() {
                    name
                } else {
                    format!("{me}/{name}")
                };
                out.push(entry(path, v));
            }
            next = page["@odata.nextLink"].as_str().map(String::from);
        }
        Ok(out)
    }

    fn stat(&self, path: &str) -> Result<Option<RemoteEntry>, ProviderError> {
        match self.meta(path) {
            Ok(v) => Ok(Some(entry(path.into(), &v))),
            Err(ProviderError::NotFound) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn get(&self, path: &str) -> Result<(Vec<u8>, String), ProviderError> {
        // Tag first: if the file changes in between, the old tag makes the next sweep look again.
        let etag = tag(&self.meta(path)?);
        Ok((self.rest.bytes(&self.url(path, "content"))?, etag))
    }

    fn put(&self, path: &str, body: &[u8], cond: Cond) -> Result<String, ProviderError> {
        let v = match taken(self.upload(path, body, &cond)) {
            Err(ProviderError::NotFound) if cond == Cond::IfNoneMatch => {
                self.mkdir_all(parent(path))?;
                taken(self.upload(path, body, &cond))?
            }
            // The file this replaces is gone.
            Err(ProviderError::NotFound) => return Err(ProviderError::Precondition),
            r => r?,
        };
        let etag = tag(&v);
        if !etag.is_empty() {
            return Ok(etag);
        }
        self.stat(path)?
            .map(|e| e.etag)
            .ok_or(ProviderError::NotFound)
    }

    fn mkdir_all(&self, dir: &str) -> Result<(), ProviderError> {
        self.meta("")?; // the first call makes `Apps/Strata`
        let mut at = String::new();
        for name in segments(dir) {
            let body =
                json!({ "name": name, "folder": {}, "@microsoft.graph.conflictBehavior": "fail" });
            match self
                .rest
                .json("POST", &self.url(&at, "children"), &[], Some(&body))
            {
                Ok(_) | Err(ProviderError::Server(409, _)) => {} // 409: already there
                Err(e) => return Err(e),
            }
            at = format!("{at}/{name}");
        }
        Ok(())
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        self.mkdir_all(parent(to))?;
        let body = json!({
            "name": name_of(to),
            "parentReference": { "id": text(&self.meta(parent(to))?, "id") },
            "@microsoft.graph.conflictBehavior": "fail",
        });
        taken(
            self.rest
                .json("PATCH", &self.url(from, ""), &[], Some(&body)),
        )
        .map(|_| ())
    }

    fn delete(&self, path: &str) -> Result<(), ProviderError> {
        self.rest
            .send("DELETE", &self.url(path, ""), &[], &[])
            .map(|_| ())
    }

    fn account(&self) -> Result<String, ProviderError> {
        let v = self.rest.json("GET", &self.root, &[], None)?;
        Ok(text(&v["createdBy"]["user"], "displayName"))
    }
}
