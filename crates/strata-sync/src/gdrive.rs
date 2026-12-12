//! Google Drive (API v3) with the `drive.file` permission: Strata sees only files it made.
//!
//! Drive differs from a file server in two ways handled here. Names aren't unique, so of several
//! items with one name the oldest counts, on every device. And conditional writes aren't documented,
//! so `put` checks the version just before it writes: if two devices still collide, the one that lost
//! has its ink in its own copy and merges it back on its next sweep, and Drive keeps the old version.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use percent_encoding::utf8_percent_encode;
use serde_json::{Value, json};

use crate::oauth::{OAuthApp, Rest, read_json};
use crate::provider::{
    Cond, ProviderError, RemoteEntry, SaveSecret, SyncProvider, name_of, parent, text,
};
use crate::webdav::{SEG, segments};

const API: &str = "https://www.googleapis.com/drive/v3";
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3";
const FOLDER: &str = "application/vnd.google-apps.folder";
const FIELDS: &str = "id,name,mimeType,headRevisionId,size,createdTime,parents,trashed";

pub struct GoogleDrive {
    rest: Rest,
    api: String,
    upload: String,
    /// The library's folder in My Drive, e.g. `Strata`.
    base: String,
    /// Path (base included) -> file id. Reading by id sees fresh writes; searching by name can lag.
    ids: Mutex<HashMap<String, String>>,
}

/// `cfg`: `clientId`, `clientSecret`, `base`, and for tests `api` / `upload` / `tokenUrl`.
pub(crate) fn make(
    cfg: &Value,
    refresh: String,
    save: SaveSecret,
) -> Result<Box<dyn SyncProvider>, ProviderError> {
    let mut app = OAuthApp::google(&text(cfg, "clientId"), cfg["clientSecret"].as_str());
    if let Some(u) = cfg["tokenUrl"].as_str() {
        app.token_url = u.into();
    }
    let base = segments(cfg["base"].as_str().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("/");
    Ok(Box::new(GoogleDrive {
        rest: Rest::new(app, refresh, save),
        api: cfg["api"].as_str().unwrap_or(API).into(),
        upload: cfg["upload"].as_str().unwrap_or(UPLOAD).into(),
        base: if base.is_empty() {
            "Strata".into()
        } else {
            base
        },
        ids: Mutex::default(),
    }))
}

/// A value inside a search query's quotes.
fn quoted(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}

fn entry(path: String, v: &Value) -> RemoteEntry {
    RemoteEntry {
        path,
        etag: text(v, "headRevisionId"),
        is_dir: v["mimeType"] == FOLDER,
        // Drive writes sizes as strings.
        size: text(v, "size").parse().unwrap_or(0),
        modified_ms: 0,
    }
}

impl GoogleDrive {
    /// Path from My Drive.
    fn full(&self, rel: &str) -> String {
        std::iter::once(self.base.as_str())
            .chain(segments(rel))
            .collect::<Vec<_>>()
            .join("/")
    }

    fn known(&self, full: &str) -> Option<String> {
        self.ids.lock().unwrap().get(full).cloned()
    }

    fn remember(&self, full: &str, v: &Value) {
        self.ids.lock().unwrap().insert(full.into(), text(v, "id"));
    }

    /// Forgets `full` and everything in it.
    fn forget(&self, full: &str) {
        let inside = format!("{full}/");
        self.ids
            .lock()
            .unwrap()
            .retain(|p, _| p != full && !p.starts_with(&inside));
    }

    /// Items in a folder (optionally of one name), oldest first.
    fn search(&self, folder: &str, name: Option<&str>) -> Result<Vec<Value>, ProviderError> {
        let mut q = format!("'{}' in parents and trashed = false", quoted(folder));
        if let Some(n) = name {
            q += &format!(" and name = '{}'", quoted(n));
        }
        let mut out = vec![];
        let mut page = String::new();
        loop {
            let mut url = format!(
                "{}/files?q={}&pageSize=1000&fields=nextPageToken,files({FIELDS})",
                self.api,
                utf8_percent_encode(&q, SEG)
            );
            if !page.is_empty() {
                url += &format!("&pageToken={}", utf8_percent_encode(&page, SEG));
            }
            let v = self.rest.json("GET", &url, &[], None)?;
            out.extend(v["files"].as_array().cloned().unwrap_or_default());
            page = text(&v, "nextPageToken");
            if page.is_empty() {
                break;
            }
        }
        out.sort_by_key(|v| (text(v, "createdTime"), text(v, "id")));
        Ok(out)
    }

    /// The item at a path from My Drive, or None.
    fn find(&self, full: &str) -> Result<Option<Value>, ProviderError> {
        let (up, name) = (parent(full), name_of(full));
        if let Some(id) = self.known(full) {
            let url = format!("{}/files/{id}?fields={FIELDS}", self.api);
            match self.rest.json("GET", &url, &[], None) {
                Ok(v) => {
                    // Another device may have moved it (to the trash folder, say) since.
                    let there = self.known(up).is_none_or(|p| {
                        v["parents"]
                            .as_array()
                            .is_some_and(|a| a.contains(&json!(p)))
                    });
                    if v["trashed"] != true && v["name"] == name && there {
                        return Ok(Some(v));
                    }
                    self.forget(full);
                }
                Err(ProviderError::NotFound) => self.forget(full),
                Err(e) => return Err(e),
            }
        }
        let folder = if up.is_empty() {
            "root".to_string()
        } else {
            match self.find(up)? {
                Some(v) => text(&v, "id"),
                None => return Ok(None),
            }
        };
        let hit = self.search(&folder, Some(name))?.into_iter().next();
        if let Some(v) = &hit {
            self.remember(full, v);
        }
        Ok(hit)
    }

    /// The id of a folder, made if missing.
    fn folder(&self, full: &str) -> Result<String, ProviderError> {
        if let Some(v) = self.find(full)? {
            return Ok(text(&v, "id"));
        }
        let up = match parent(full) {
            "" => "root".to_string(),
            p => self.folder(p)?,
        };
        let made = self.rest.json(
            "POST",
            &format!("{}/files?fields={FIELDS}", self.api),
            &[],
            Some(&json!({ "name": name_of(full), "mimeType": FOLDER, "parents": [up] })),
        )?;
        Ok(text(&self.settle(full, &up, made)?.0, "id"))
    }

    /// After making an item: if another device made the same name first, that one counts and ours
    /// goes. Returns the item that counts and whether it's ours.
    fn settle(&self, full: &str, up: &str, made: Value) -> Result<(Value, bool), ProviderError> {
        let first = self.search(up, Some(name_of(full)))?.into_iter().next();
        let (v, ours) = match first {
            Some(f) if f["id"] != made["id"] => {
                self.remove(&text(&made, "id"))?;
                (f, false)
            }
            // Ours, or nothing found yet because Drive's index lags behind.
            _ => (made, true),
        };
        self.remember(full, &v);
        Ok((v, ours))
    }

    fn remove(&self, id: &str) -> Result<(), ProviderError> {
        self.rest
            .send("DELETE", &format!("{}/files/{id}", self.api), &[], &[])
            .map(|_| ())
    }

    /// Writes `body` through an upload session: `PATCH /id` for new content, `POST` for a new file.
    fn send_content(
        &self,
        method: &str,
        target: &str,
        meta: &Value,
        body: &[u8],
    ) -> Result<Value, ProviderError> {
        let url = format!(
            "{}/files{target}?uploadType=resumable&fields={FIELDS}",
            self.upload
        );
        let size = body.len().to_string();
        let headers = [
            ("Content-Type", "application/json"),
            ("X-Upload-Content-Type", "application/octet-stream"),
            ("X-Upload-Content-Length", size.as_str()),
        ];
        let resp = self
            .rest
            .send(method, &url, &headers, meta.to_string().as_bytes())?;
        let session = resp
            .headers()
            .get("Location")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| ProviderError::Parse("no upload address in the reply".into()))?;
        read_json(self.rest.raw("PUT", session, &[], body, None)?)
    }
}

impl SyncProvider for GoogleDrive {
    fn list(&self, dir: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let full = self.full(dir);
        let folder = self.find(&full)?.ok_or(ProviderError::NotFound)?;
        let me = segments(dir).collect::<Vec<_>>().join("/");
        let mut seen = HashSet::new();
        let mut out = vec![];
        for v in self.search(&text(&folder, "id"), None)? {
            let name = text(&v, "name");
            if !seen.insert(name.clone()) {
                continue;
            }
            self.remember(&format!("{full}/{name}"), &v);
            let path = if me.is_empty() {
                name
            } else {
                format!("{me}/{name}")
            };
            out.push(entry(path, &v));
        }
        Ok(out)
    }

    fn stat(&self, path: &str) -> Result<Option<RemoteEntry>, ProviderError> {
        Ok(self.find(&self.full(path))?.map(|v| entry(path.into(), &v)))
    }

    fn get(&self, path: &str) -> Result<(Vec<u8>, String), ProviderError> {
        // Version first: if the file changes in between, the old tag makes the next sweep look again.
        let v = self
            .find(&self.full(path))?
            .ok_or(ProviderError::NotFound)?;
        let url = format!("{}/files/{}?alt=media", self.api, text(&v, "id"));
        Ok((self.rest.bytes(&url)?, text(&v, "headRevisionId")))
    }

    fn put(&self, path: &str, body: &[u8], cond: Cond) -> Result<String, ProviderError> {
        let full = self.full(path);
        let v = match (cond, self.find(&full)?) {
            (Cond::IfMatch(tag), Some(v)) if text(&v, "headRevisionId") == tag => {
                let target = format!("/{}", text(&v, "id"));
                self.send_content("PATCH", &target, &json!({}), body)?
            }
            (Cond::IfNoneMatch, None) => {
                let up = self.folder(parent(&full))?;
                let meta = json!({ "name": name_of(&full), "parents": [up] });
                let made = self.send_content("POST", "", &meta, body)?;
                match self.settle(&full, &up, made)? {
                    (v, true) => v,
                    _ => return Err(ProviderError::Precondition),
                }
            }
            _ => return Err(ProviderError::Precondition),
        };
        Ok(text(&v, "headRevisionId"))
    }

    fn mkdir_all(&self, dir: &str) -> Result<(), ProviderError> {
        self.folder(&self.full(dir)).map(|_| ())
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        let (from, to) = (self.full(from), self.full(to));
        let v = self.find(&from)?.ok_or(ProviderError::NotFound)?;
        let into = self.folder(parent(&to))?;
        if self.find(&to)?.is_some() {
            return Err(ProviderError::Precondition);
        }
        let mut url = format!("{}/files/{}?fields={FIELDS}", self.api, text(&v, "id"));
        if let Some(old) = v["parents"][0].as_str().filter(|o| *o != into) {
            url += &format!("&addParents={into}&removeParents={old}");
        }
        let body = json!({ "name": name_of(&to) });
        let moved = self.rest.json("PATCH", &url, &[], Some(&body))?;
        self.forget(&from);
        self.remember(&to, &moved);
        Ok(())
    }

    fn delete(&self, path: &str) -> Result<(), ProviderError> {
        let full = self.full(path);
        let v = self.find(&full)?.ok_or(ProviderError::NotFound)?;
        self.remove(&text(&v, "id"))?;
        self.forget(&full);
        Ok(())
    }

    fn account(&self) -> Result<String, ProviderError> {
        let url = format!("{}/about?fields=user(emailAddress)", self.api);
        let v = self.rest.json("GET", &url, &[], None)?;
        Ok(text(&v["user"], "emailAddress"))
    }
}
