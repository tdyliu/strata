//! An in-memory WebDAV server, just enough of RFC 4918 for Strata's client: PROPFIND (depth 0/1),
//! GET, PUT with If-Match / If-None-Match, MKCOL, MOVE, DELETE, and Basic auth `u` / `p`.
#![allow(dead_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};

const SEG: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
const AUTH: &str = "Basic dTpw"; // u:p

#[derive(Default)]
pub struct Store {
    /// Absolute decoded path -> (bytes, etag number, modified ms).
    pub files: BTreeMap<String, (Vec<u8>, u64, u64)>,
    pub dirs: BTreeSet<String>,
    pub next: u64,
    /// Answer every request with 503 (a server in maintenance, or a proxy whose backend is gone).
    pub offline: bool,
    /// The next request gets this status instead of being handled.
    pub fail_next: Option<u16>,
    /// Requests seen, as "METHOD path".
    pub log: Vec<String>,
}

pub struct MockDav {
    pub url: String,
    pub store: Arc<Mutex<Store>>,
    server: Arc<tiny_http::Server>,
}

impl Drop for MockDav {
    fn drop(&mut self) {
        self.server.unblock();
    }
}

impl MockDav {
    /// Starts on a free port. `url` is the WebDAV root (like Nextcloud's `/remote.php/dav/files/u`).
    pub fn start() -> MockDav {
        Self::start_on("127.0.0.1:0")
    }

    pub fn start_on(addr: &str) -> MockDav {
        let server = Arc::new(tiny_http::Server::http(addr).unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let store = Arc::new(Mutex::new(Store::default()));
        store.lock().unwrap().dirs.insert("/dav".into());
        let (s, st) = (server.clone(), store.clone());
        std::thread::spawn(move || {
            for mut req in s.incoming_requests() {
                let (code, headers, body) = handle(&st, &mut req);
                let mut resp = tiny_http::Response::from_data(body).with_status_code(code);
                for (k, v) in headers {
                    resp.add_header(
                        tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap(),
                    );
                }
                let _ = req.respond(resp);
            }
        });
        MockDav {
            url: format!("http://127.0.0.1:{port}/dav"),
            store,
            server,
        }
    }

    pub fn set_offline(&self, on: bool) {
        self.store.lock().unwrap().offline = on;
    }

    pub fn fail_next(&self, code: u16) {
        self.store.lock().unwrap().fail_next = Some(code);
    }

    /// File bytes by absolute decoded path, e.g. "/dav/Strata/a.strata".
    pub fn file(&self, path: &str) -> Option<Vec<u8>> {
        self.store
            .lock()
            .unwrap()
            .files
            .get(path)
            .map(|f| f.0.clone())
    }

    /// Writes a file as another client would (new etag), creating parent folders.
    pub fn put_raw(&self, path: &str, bytes: &[u8]) {
        let mut st = self.store.lock().unwrap();
        let mut p = String::new();
        for seg in path
            .trim_start_matches('/')
            .split('/')
            .collect::<Vec<_>>()
            .split_last()
            .unwrap()
            .1
        {
            p = format!("{p}/{seg}");
            st.dirs.insert(p.clone());
        }
        st.next += 1;
        let n = st.next;
        st.files.insert(path.into(), (bytes.to_vec(), n, now_ms()));
    }

    pub fn paths(&self) -> Vec<String> {
        self.store.lock().unwrap().files.keys().cloned().collect()
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn parent(p: &str) -> &str {
    p.rfind('/').map(|i| &p[..i]).unwrap_or("")
}

fn enc(path: &str) -> String {
    path.split('/')
        .map(|s| utf8_percent_encode(s, SEG).to_string())
        .collect::<Vec<_>>()
        .join("/")
}

type Reply = (u16, Vec<(String, String)>, Vec<u8>);

fn handle(st: &Arc<Mutex<Store>>, req: &mut tiny_http::Request) -> Reply {
    let method = req.method().as_str().to_string();
    let raw = req.url().split('?').next().unwrap().to_string();
    let path = percent_decode_str(raw.trim_end_matches('/'))
        .decode_utf8_lossy()
        .into_owned();
    let header = |name: &str| {
        req.headers()
            .iter()
            .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
            .map(|h| h.value.as_str().to_string())
    };
    let (auth, if_match, if_none, depth, dest) = (
        header("Authorization"),
        header("If-Match"),
        header("If-None-Match"),
        header("Depth"),
        header("Destination"),
    );
    let mut body = Vec::new();
    let _ = req.as_reader().read_to_end(&mut body);
    let mut s = st.lock().unwrap();
    s.log.push(format!("{method} {path}"));
    if s.offline {
        return (503, vec![], b"maintenance".to_vec());
    }
    if let Some(code) = s.fail_next.take() {
        return (code, vec![], vec![]);
    }
    if auth.as_deref() != Some(AUTH) {
        return (
            401,
            vec![("WWW-Authenticate".into(), "Basic realm=\"dav\"".into())],
            vec![],
        );
    }
    let etag = |n: u64| format!("\"e{n}\"");
    match method.as_str() {
        "PROPFIND" => {
            let mut entries = Vec::new();
            if let Some(f) = s.files.get(&path) {
                entries.push((path.clone(), Some((f.0.len(), f.1, f.2))));
            } else if s.dirs.contains(&path) {
                entries.push((path.clone(), None));
                if depth.as_deref() != Some("0") {
                    for d in s.dirs.iter().filter(|d| parent(d) == path) {
                        entries.push((d.clone(), None));
                    }
                    for (p, f) in s.files.iter().filter(|(p, _)| parent(p) == path) {
                        entries.push((p.clone(), Some((f.0.len(), f.1, f.2))));
                    }
                }
            } else {
                return (404, vec![], vec![]);
            }
            let mut xml = String::from(
                r#"<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">"#,
            );
            for (p, f) in entries {
                let href = if f.is_none() {
                    format!("{}/", enc(&p))
                } else {
                    enc(&p)
                };
                let props = match f {
                    Some((len, n, ms)) => format!(
                        "<d:resourcetype/><d:getcontentlength>{len}</d:getcontentlength><d:getetag>&quot;e{n}&quot;</d:getetag><d:getlastmodified>{}</d:getlastmodified>",
                        httpdate::fmt_http_date(std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms))
                    ),
                    None => "<d:resourcetype><d:collection/></d:resourcetype><d:getetag>&quot;dir&quot;</d:getetag>".into(),
                };
                xml += &format!(
                    "<d:response><d:href>{href}</d:href><d:propstat><d:prop>{props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
                );
            }
            xml += "</d:multistatus>";
            (
                207,
                vec![(
                    "Content-Type".into(),
                    "application/xml; charset=utf-8".into(),
                )],
                xml.into_bytes(),
            )
        }
        "GET" => match s.files.get(&path) {
            Some(f) => (200, vec![("ETag".into(), etag(f.1))], f.0.clone()),
            None => (404, vec![], vec![]),
        },
        "PUT" => {
            let cur = s.files.get(&path).map(|f| f.1);
            if if_none.as_deref() == Some("*") && cur.is_some() {
                return (412, vec![], vec![]);
            }
            if let Some(m) = if_match
                && cur.map(etag).as_deref() != Some(m.as_str())
            {
                return (412, vec![], vec![]);
            }
            if !s.dirs.contains(parent(&path)) {
                return (409, vec![], vec![]);
            }
            s.next += 1;
            let n = s.next;
            s.files.insert(path, (body, n, now_ms()));
            (
                if cur.is_some() { 204 } else { 201 },
                vec![("ETag".into(), etag(n))],
                vec![],
            )
        }
        "MKCOL" => {
            if s.dirs.contains(&path) || s.files.contains_key(&path) {
                (405, vec![], vec![])
            } else if !s.dirs.contains(parent(&path)) {
                (409, vec![], vec![])
            } else {
                s.dirs.insert(path);
                (201, vec![], vec![])
            }
        }
        "DELETE" => {
            if s.files.remove(&path).is_some() {
                return (204, vec![], vec![]);
            }
            if !s.dirs.remove(&path) {
                return (404, vec![], vec![]);
            }
            let under = format!("{path}/");
            s.dirs.retain(|d| !d.starts_with(&under));
            s.files.retain(|p, _| !p.starts_with(&under));
            (204, vec![], vec![])
        }
        "MOVE" => {
            let Some(dest) = dest else {
                return (400, vec![], vec![]);
            };
            let dpath = dest
                .split("://")
                .nth(1)
                .and_then(|r| r.find('/').map(|i| r[i..].to_string()))
                .unwrap_or(dest);
            let to = percent_decode_str(dpath.trim_end_matches('/'))
                .decode_utf8_lossy()
                .into_owned();
            if s.files.contains_key(&to) || s.dirs.contains(&to) {
                return (412, vec![], vec![]); // Overwrite: F
            }
            if !s.dirs.contains(parent(&to)) {
                return (409, vec![], vec![]);
            }
            if let Some(f) = s.files.remove(&path) {
                s.files.insert(to, f);
            } else if s.dirs.remove(&path) {
                let under = format!("{path}/");
                let dirs: Vec<_> = s
                    .dirs
                    .iter()
                    .filter(|d| d.starts_with(&under))
                    .cloned()
                    .collect();
                for d in dirs {
                    s.dirs.remove(&d);
                    s.dirs.insert(format!("{to}{}", &d[path.len()..]));
                }
                let files: Vec<_> = s
                    .files
                    .keys()
                    .filter(|p| p.starts_with(&under))
                    .cloned()
                    .collect();
                for p in files {
                    let f = s.files.remove(&p).unwrap();
                    s.files.insert(format!("{to}{}", &p[path.len()..]), f);
                }
                s.dirs.insert(to);
            } else {
                return (404, vec![], vec![]);
            }
            (201, vec![], vec![])
        }
        _ => (405, vec![], vec![]),
    }
}
