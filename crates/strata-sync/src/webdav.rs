//! WebDAV / Nextcloud provider over blocking HTTP (runs on the sync thread, never the UI).

use std::time::Duration;

use base64::Engine as _;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use quick_xml::events::Event;
use serde::{Deserialize, Serialize};
use ureq::http::{Request, StatusCode};

use crate::provider::{Cond, ProviderError, RemoteEntry, SyncProvider};

/// Everything but unreserved characters is escaped inside a path segment.
const SEG: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

/// Saved settings; the app password lives in the OS keychain, never here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebDavConfig {
    /// The WebDAV root, e.g. `https://cloud.example.com/remote.php/dav/files/me`.
    pub url: String,
    pub user: String,
    /// Folder under the root that holds the library, e.g. `/Strata`.
    #[serde(default = "default_base")]
    pub base: String,
}

fn default_base() -> String {
    "/Strata".into()
}

pub struct WebDav {
    agent: ureq::Agent,
    /// Scheme and host, e.g. `https://cloud.example.com`.
    origin: String,
    /// Decoded path segments of root + base.
    prefix: Vec<String>,
    /// How many of `prefix` come from the URL (the rest are the base folder).
    root_len: usize,
    auth: String,
}

pub(crate) fn make(
    cfg: &serde_json::Value,
    password: String,
) -> Result<Box<dyn SyncProvider>, ProviderError> {
    let c: WebDavConfig =
        serde_json::from_value(cfg.clone()).map_err(|e| ProviderError::Parse(e.to_string()))?;
    Ok(Box::new(WebDav::new(c, password)))
}

fn segments(p: &str) -> impl Iterator<Item = &str> {
    p.split('/').filter(|s| !s.is_empty())
}

impl WebDav {
    pub fn new(c: WebDavConfig, password: String) -> Self {
        let url = c.url.trim_end_matches('/');
        let (origin, root) = match url
            .find("://")
            .and_then(|i| url[i + 3..].find('/').map(|j| i + 3 + j))
        {
            Some(i) => (&url[..i], &url[i..]),
            None => (url, ""),
        };
        let decode = |s: &str| percent_decode_str(s).decode_utf8_lossy().into_owned();
        let root_len = segments(root).count();
        let prefix = segments(root)
            .map(decode)
            .chain(segments(&c.base).map(String::from))
            .collect();
        let agent = ureq::Agent::config_builder()
            .allow_non_standard_methods(true)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into();
        let token =
            base64::engine::general_purpose::STANDARD.encode(format!("{}:{password}", c.user));
        WebDav {
            agent,
            origin: origin.to_string(),
            prefix,
            root_len,
            auth: format!("Basic {token}"),
        }
    }

    /// Full URL of a relative path (a trailing slash for folders keeps some servers from redirecting).
    fn url(&self, rel: &str, dir: bool) -> String {
        let segs: Vec<String> = self
            .prefix
            .iter()
            .cloned()
            .chain(segments(rel).map(String::from))
            .collect();
        self.url_segs(&segs, dir)
    }

    fn url_segs(&self, segs: &[String], dir: bool) -> String {
        let mut u = self.origin.clone();
        for s in segs {
            u.push('/');
            u.extend(utf8_percent_encode(s, SEG));
        }
        if dir {
            u.push('/');
        }
        u
    }

    /// Turns a server href (path or full URL) back into a path relative to the base.
    fn rel_of(&self, href: &str) -> Option<String> {
        let path = match href.find("://") {
            Some(i) => href[i + 3..]
                .find('/')
                .map(|j| &href[i + 3 + j..])
                .unwrap_or("/"),
            None => href,
        };
        let segs: Vec<String> = segments(path)
            .map(|s| percent_decode_str(s).decode_utf8_lossy().into_owned())
            .collect();
        if segs.len() < self.prefix.len() || segs[..self.prefix.len()] != self.prefix[..] {
            return None;
        }
        Some(segs[self.prefix.len()..].join("/"))
    }

    fn send(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, String)],
        body: &[u8],
    ) -> Result<ureq::http::Response<ureq::Body>, ProviderError> {
        let mut b = Request::builder()
            .method(method)
            .uri(url)
            .header("Authorization", &self.auth);
        for (k, v) in headers {
            b = b.header(*k, v);
        }
        let req = b
            .body(body.to_vec())
            .map_err(|e| ProviderError::Parse(e.to_string()))?;
        let resp = self
            .agent
            .run(req)
            .map_err(|e| ProviderError::Offline(e.to_string()))?;
        match resp.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(ProviderError::Auth),
            StatusCode::PRECONDITION_FAILED => Err(ProviderError::Precondition),
            StatusCode::NOT_FOUND => Err(ProviderError::NotFound),
            // A gateway or a server in maintenance: try again later, like a dropped connection.
            StatusCode::BAD_GATEWAY
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT => Err(ProviderError::Offline(format!(
                "server said {}",
                resp.status()
            ))),
            s if s.is_client_error() || s.is_server_error() => Err(ProviderError::Server(
                s.as_u16(),
                s.canonical_reason().unwrap_or("").into(),
            )),
            _ => Ok(resp),
        }
    }

    fn propfind(&self, rel: &str, depth: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        const BODY: &str = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>"#;
        let headers = [
            ("Depth", depth.to_string()),
            ("Content-Type", "application/xml".into()),
        ];
        let mut resp = self.send("PROPFIND", &self.url(rel, true), &headers, BODY.as_bytes())?;
        let xml = resp
            .body_mut()
            .read_to_string()
            .map_err(|e| ProviderError::Offline(e.to_string()))?;
        let mut out = parse_multistatus(&xml)?;
        out.retain_mut(|e| match self.rel_of(&e.path) {
            Some(r) => {
                e.path = r;
                true
            }
            None => false,
        });
        Ok(out)
    }

    fn parent(rel: &str) -> &str {
        rel.rfind('/').map(|i| &rel[..i]).unwrap_or("")
    }
}

impl SyncProvider for WebDav {
    fn list(&self, dir: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let me = segments(dir).collect::<Vec<_>>().join("/");
        Ok(self
            .propfind(dir, "1")?
            .into_iter()
            .filter(|e| e.path != me)
            .collect())
    }

    fn stat(&self, path: &str) -> Result<Option<RemoteEntry>, ProviderError> {
        match self.propfind(path, "0") {
            Ok(v) => Ok(v.into_iter().next()),
            Err(ProviderError::NotFound) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn get(&self, path: &str) -> Result<(Vec<u8>, String), ProviderError> {
        let mut resp = self.send("GET", &self.url(path, false), &[], &[])?;
        let etag = header(&resp, "ETag");
        let bytes = resp
            .body_mut()
            .with_config()
            .limit(u64::MAX)
            .read_to_vec()
            .map_err(|e| ProviderError::Offline(e.to_string()))?;
        Ok((bytes, etag))
    }

    fn put(&self, path: &str, body: &[u8], cond: Cond) -> Result<String, ProviderError> {
        let c = match &cond {
            Cond::IfMatch(e) => ("If-Match", e.clone()),
            Cond::IfNoneMatch => ("If-None-Match", "*".into()),
        };
        let url = self.url(path, false);
        let resp = match self.send("PUT", &url, std::slice::from_ref(&c), body) {
            // 409: a parent folder is missing.
            Err(ProviderError::Server(409, _)) => {
                self.mkdir_all(Self::parent(path))?;
                self.send("PUT", &url, &[c], body)?
            }
            r => r?,
        };
        let etag = header(&resp, "ETag");
        if !etag.is_empty() {
            return Ok(etag);
        }
        // Some servers don't return the new etag on PUT.
        self.stat(path)?
            .map(|e| e.etag)
            .ok_or(ProviderError::NotFound)
    }

    fn mkdir_all(&self, dir: &str) -> Result<(), ProviderError> {
        // The root (from the URL) exists; the base folder's segments and `dir`'s may not.
        let mut segs = self.prefix[..self.root_len].to_vec();
        for s in self.prefix[self.root_len..]
            .iter()
            .cloned()
            .chain(segments(dir).map(String::from))
        {
            segs.push(s);
            match self.send("MKCOL", &self.url_segs(&segs, true), &[], &[]) {
                Ok(_) | Err(ProviderError::Server(405, _)) => {} // 405: already there
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        self.mkdir_all(Self::parent(to))?;
        let headers = [
            ("Destination", self.url(to, false)),
            ("Overwrite", "F".into()),
        ];
        self.send("MOVE", &self.url(from, false), &headers, &[])?;
        Ok(())
    }

    fn delete(&self, path: &str) -> Result<(), ProviderError> {
        self.send("DELETE", &self.url(path, false), &[], &[])?;
        Ok(())
    }
}

fn header(resp: &ureq::http::Response<ureq::Body>, name: &str) -> String {
    resp.headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

/// Reads a 207 multistatus into entries whose `path` is still the raw href.
fn parse_multistatus(xml: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
    let mut r = quick_xml::Reader::from_str(xml);
    let mut out = Vec::new();
    let mut cur: Option<RemoteEntry> = None;
    let mut field = String::new();
    loop {
        match r
            .read_event()
            .map_err(|e| ProviderError::Parse(e.to_string()))?
        {
            Event::Start(e) => {
                let name = e.local_name().as_ref().to_string();
                match name.as_str() {
                    "response" => {
                        cur = Some(RemoteEntry {
                            path: String::new(),
                            etag: String::new(),
                            is_dir: false,
                            size: 0,
                            modified_ms: 0,
                        })
                    }
                    "collection" => cur.iter_mut().for_each(|c| c.is_dir = true),
                    _ => {}
                }
                field = name;
            }
            Event::Empty(e) => {
                if e.local_name().as_ref() == "collection" {
                    cur.iter_mut().for_each(|c| c.is_dir = true);
                }
            }
            Event::Text(t) => {
                apply(&mut cur, &field, t.xml10_content().trim());
            }
            Event::GeneralRef(g) => {
                // quick-xml reports entities (&quot;) separately; etags are the ones that carry them.
                let s = match g.as_ref() {
                    "quot" => "\"".to_string(),
                    "amp" => "&".into(),
                    "apos" => "'".into(),
                    "lt" => "<".into(),
                    "gt" => ">".into(),
                    _ => g
                        .resolve_char_ref()
                        .ok()
                        .flatten()
                        .map(String::from)
                        .unwrap_or_default(),
                };
                append(&mut cur, &field, &s);
            }
            Event::End(e) => {
                if e.local_name().as_ref() == "response"
                    && let Some(c) = cur.take()
                {
                    out.push(c);
                }
                field.clear();
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(out)
}

fn apply(cur: &mut Option<RemoteEntry>, field: &str, v: &str) {
    let Some(c) = cur else { return };
    match field {
        "href" => c.path.push_str(v),
        "getetag" => c.etag.push_str(v),
        "getcontentlength" => c.size = v.parse().unwrap_or(0),
        "getlastmodified" => {
            c.modified_ms = httpdate::parse_http_date(v)
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0)
        }
        _ => {}
    }
}

fn append(cur: &mut Option<RemoteEntry>, field: &str, s: &str) {
    if let Some(c) = cur {
        match field {
            "href" => c.path.push_str(s),
            "getetag" => c.etag.push_str(s),
            _ => {}
        }
    }
}
