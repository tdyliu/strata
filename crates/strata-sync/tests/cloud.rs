//! OneDrive and Google Drive against small in-memory stand-ins for Microsoft Graph and Drive v3,
//! alone and under the sync engine.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use percent_encoding::percent_decode_str;
use serde_json::{Value, json};
use strata_sync::{Cond, Engine, Event, OpenNotes, ProviderError, SyncProvider, connect};

#[derive(Clone, Default)]
struct Item {
    name: String,
    parent: String,
    folder: bool,
    bytes: Vec<u8>,
    version: u64,
    trashed: bool,
}

#[derive(Default)]
struct Cloud {
    items: BTreeMap<String, Item>,
    next: u64,
    /// Access tokens handed out; only the newest works.
    token: u64,
    refresh: u64,
    /// Upload sessions: session id -> (item id or new item, bytes so far).
    sessions: BTreeMap<String, (Option<String>, Item)>,
    /// Drive only: searches don't see items made since this was set (its index lagging).
    lag_from: Option<u64>,
    fail_next: Option<(u16, String)>,
    /// Drive only: runs once, right after the next file is made, as another device would act.
    race: Option<Item>,
}

impl Cloud {
    fn id(&mut self) -> String {
        self.next += 1;
        format!("i{:05}", self.next)
    }
    fn add(&mut self, mut it: Item) -> String {
        let id = self.id();
        it.version = self.next;
        self.items.insert(id.clone(), it);
        id
    }
    fn child(&self, parent: &str, name: &str) -> Option<String> {
        self.items
            .iter()
            .find(|(_, i)| i.parent == parent && i.name == name && !i.trashed)
            .map(|(id, _)| id.clone())
    }
    fn remove(&mut self, id: &str) {
        self.items.remove(id);
        let kids: Vec<String> = self
            .items
            .iter()
            .filter(|(_, i)| i.parent == id)
            .map(|(k, _)| k.clone())
            .collect();
        for k in kids {
            self.remove(&k);
        }
    }
    /// Bytes by path from `root`.
    fn file(&self, root: &str, path: &str) -> Option<Vec<u8>> {
        let mut at = root.to_string();
        for s in path.split('/') {
            at = self.child(&at, s)?;
        }
        Some(self.items[&at].bytes.clone())
    }
}

struct Reply(u16, Value, Vec<(String, String)>);
type Handler = fn(&mut Cloud, &str, &str, &str, &dyn Fn(&str) -> String, &[u8], &str) -> Reply;

struct Mock {
    url: String,
    kind: &'static str,
    cloud: Arc<Mutex<Cloud>>,
    server: Arc<tiny_http::Server>,
}

impl Drop for Mock {
    fn drop(&mut self) {
        self.server.unblock();
    }
}

impl Mock {
    fn start(kind: &'static str) -> Mock {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let url = format!(
            "http://127.0.0.1:{}",
            server.server_addr().to_ip().unwrap().port()
        );
        let cloud = Arc::new(Mutex::new(Cloud::default()));
        let handler: Handler = if kind == "gdrive" { drive } else { graph };
        let (s, c, u) = (server.clone(), cloud.clone(), url.clone());
        std::thread::spawn(move || {
            for mut req in s.incoming_requests() {
                let mut body = vec![];
                req.as_reader().read_to_end(&mut body).unwrap();
                let method = req.method().to_string();
                let full = req.url().to_string();
                let (path, query) = full.split_once('?').unwrap_or((&full, ""));
                let headers: Vec<(String, String)> = req
                    .headers()
                    .iter()
                    .map(|h| {
                        (
                            h.field.to_string().to_ascii_lowercase(),
                            h.value.to_string(),
                        )
                    })
                    .collect();
                let header = |n: &str| {
                    headers
                        .iter()
                        .find(|(k, _)| k == n)
                        .map(|(_, v)| v.clone())
                        .unwrap_or_default()
                };
                let mut st = c.lock().unwrap();
                let Reply(code, v, extra) = if path == "/token" {
                    token(&mut st, &String::from_utf8_lossy(&body))
                } else if !path.starts_with("/session/")
                    && header("authorization") != format!("Bearer a{}", st.token)
                {
                    Reply(401, json!({}), vec![])
                } else if let Some((code, reason)) = st.fail_next.take() {
                    let e =
                        json!({ "error": { "message": reason, "errors": [{ "reason": reason }] } });
                    Reply(code, e, vec![])
                } else {
                    handler(&mut st, &method, path, query, &header, &body, &u)
                };
                drop(st);
                // Raw bytes travel as {"raw": [...]}.
                let out = match v.get("raw") {
                    Some(r) => serde_json::from_value(r.clone()).unwrap(),
                    None if v.is_null() => vec![],
                    None => v.to_string().into_bytes(),
                };
                let mut resp = tiny_http::Response::from_data(out).with_status_code(code);
                for (k, v) in extra {
                    resp.add_header(
                        tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap(),
                    );
                }
                let _ = req.respond(resp);
            }
        });
        Mock {
            url,
            kind,
            cloud,
            server,
        }
    }

    fn client(&self) -> Box<dyn SyncProvider> {
        self.client_saving(Arc::default())
    }

    fn client_saving(&self, saved: Arc<Mutex<Vec<String>>>) -> Box<dyn SyncProvider> {
        let cfg = json!({
            "clientId": "id", "clientSecret": "s", "base": "/Strata",
            "api": self.url, "upload": format!("{}/upload", self.url), "tokenUrl": format!("{}/token", self.url),
        });
        let save = Box::new(move |s: &str| saved.lock().unwrap().push(s.into()));
        connect(self.kind, &cfg, "r".into(), save).unwrap()
    }

    fn file(&self, path: &str) -> Option<Vec<u8>> {
        let c = self.cloud.lock().unwrap();
        if self.kind == "gdrive" {
            c.file("root", &format!("Strata/{path}"))
        } else {
            c.file("approot", path)
        }
    }
}

/// Every refresh gives a new access token and, like Microsoft, a new refresh token.
fn token(c: &mut Cloud, body: &str) -> Reply {
    if body.contains("refresh_token=revoked") {
        return Reply(400, json!({ "error": "invalid_grant" }), vec![]);
    }
    assert!(body.contains("client_id=id"));
    c.token += 1;
    c.refresh += 1;
    Reply(
        200,
        json!({ "access_token": format!("a{}", c.token), "refresh_token": format!("r{}", c.refresh), "expires_in": 3600 }),
        vec![],
    )
}

fn decode(s: &str) -> String {
    percent_decode_str(s).decode_utf8_lossy().into_owned()
}

fn fail(code: u16) -> Reply {
    Reply(code, json!({ "error": { "message": "no" } }), vec![])
}

fn graph_item(c: &Cloud, id: &str) -> Value {
    if id == "approot" {
        return json!({ "id": id, "name": "Strata", "folder": {}, "createdBy": { "user": { "displayName": "Ann" } } });
    }
    let i = &c.items[id];
    let mut v = json!({ "id": id, "name": i.name, "size": i.bytes.len(), "eTag": format!("e{}", c.next), "cTag": format!("c{}", i.version) });
    if i.folder {
        v["folder"] = json!({});
    }
    v
}

fn graph(
    c: &mut Cloud,
    method: &str,
    path: &str,
    query: &str,
    header: &dyn Fn(&str) -> String,
    body: &[u8],
    url: &str,
) -> Reply {
    if let Some(s) = path.strip_prefix("/session/") {
        let (id, mut it) = c.sessions.remove(s).unwrap();
        it.bytes.extend_from_slice(body);
        let range = header("content-range");
        let total: usize = range.rsplit('/').next().unwrap().parse().unwrap();
        if it.bytes.len() < total {
            assert_eq!(body.len() % (320 * 1024), 0);
            c.sessions.insert(s.into(), (id, it));
            return Reply(202, json!({}), vec![]);
        }
        return graph_store(c, id, it);
    }
    let rest = path
        .strip_prefix("/me/drive/special/approot")
        .expect("only the app folder");
    let (item, under) = match rest.strip_prefix(":/") {
        Some(r) => r.split_once(":/").unwrap_or((r, "")),
        None => ("", rest.trim_start_matches('/')),
    };
    let segs: Vec<String> = item
        .split('/')
        .filter(|s| !s.is_empty())
        .map(decode)
        .collect();
    let mut up = Some("approot".to_string());
    let mut id = up.clone();
    for s in &segs {
        up = id.clone();
        id = up.as_ref().and_then(|u| c.child(u, s));
    }
    let new = Item {
        name: segs.last().cloned().unwrap_or_default(),
        parent: up.clone().unwrap_or_default(),
        ..Default::default()
    };
    let parsed: Value = serde_json::from_slice(body).unwrap_or_default();
    match (method, under) {
        ("GET", "") => match id {
            Some(i) => Reply(200, graph_item(c, &i), vec![]),
            None => fail(404),
        },
        ("GET", "children") => {
            let Some(id) = id else { return fail(404) };
            // Two per page, to cover paging.
            let skip: usize = query
                .split("skip=")
                .nth(1)
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let kids: Vec<String> = c
                .items
                .iter()
                .filter(|(_, i)| i.parent == id)
                .map(|(k, _)| k.clone())
                .collect();
            let page: Vec<Value> = kids
                .iter()
                .skip(skip)
                .take(2)
                .map(|k| graph_item(c, k))
                .collect();
            let mut v = json!({ "value": page });
            if kids.len() > skip + 2 {
                v["@odata.nextLink"] = json!(format!("{url}{path}?skip={}", skip + 2));
            }
            Reply(200, v, vec![])
        }
        ("GET", "content") => match id {
            Some(i) => Reply(200, json!({ "raw": c.items[&i].bytes }), vec![]),
            None => fail(404),
        },
        ("POST", "children") => {
            let Some(id) = id else { return fail(404) };
            let name = parsed["name"].as_str().unwrap().to_string();
            if c.child(&id, &name).is_some() {
                return fail(409);
            }
            let k = c.add(Item {
                name,
                parent: id,
                folder: true,
                ..Default::default()
            });
            Reply(201, graph_item(c, &k), vec![])
        }
        ("POST", "createUploadSession") | ("PUT", "content") => {
            if up.is_none() {
                return fail(404);
            }
            let want = header("if-match");
            if !want.is_empty()
                && id
                    .as_ref()
                    .is_none_or(|i| format!("c{}", c.items[i].version) != want)
            {
                return fail(if id.is_some() { 412 } else { 404 });
            }
            let refuse = parsed["item"]["@microsoft.graph.conflictBehavior"] == "fail"
                || query.ends_with("=fail");
            if id.is_some() && refuse {
                return fail(409);
            }
            if method == "PUT" {
                return graph_store(c, id, new);
            }
            let s = c.id();
            c.sessions.insert(s.clone(), (id, new));
            Reply(
                200,
                json!({ "uploadUrl": format!("{url}/session/{s}") }),
                vec![],
            )
        }
        ("PATCH", "") => {
            let Some(id) = id else { return fail(404) };
            let name = parsed["name"].as_str().unwrap().to_string();
            let into = parsed["parentReference"]["id"]
                .as_str()
                .unwrap()
                .to_string();
            if c.child(&into, &name).is_some() {
                return fail(409);
            }
            let i = c.items.get_mut(&id).unwrap();
            (i.name, i.parent) = (name, into);
            Reply(200, graph_item(c, &id), vec![])
        }
        ("DELETE", "") => match id {
            Some(i) => {
                c.remove(&i);
                Reply(204, Value::Null, vec![])
            }
            None => fail(404),
        },
        other => panic!("unexpected request {other:?}"),
    }
}

fn graph_store(c: &mut Cloud, id: Option<String>, it: Item) -> Reply {
    let id = match id {
        Some(i) => {
            c.next += 1;
            let v = c.next;
            let old = c.items.get_mut(&i).unwrap();
            (old.bytes, old.version) = (it.bytes, v);
            i
        }
        None => c.add(it),
    };
    Reply(200, graph_item(c, &id), vec![])
}

fn drive_item(c: &Cloud, id: &str) -> Value {
    let i = &c.items[id];
    let mime = if i.folder {
        "application/vnd.google-apps.folder"
    } else {
        "application/octet-stream"
    };
    let mut v = json!({ "id": id, "name": i.name, "mimeType": mime, "createdTime": id, "parents": [i.parent], "trashed": i.trashed });
    if !i.folder {
        v["headRevisionId"] = json!(format!("v{}", i.version));
        v["size"] = json!(i.bytes.len().to_string());
    }
    v
}

fn drive(
    c: &mut Cloud,
    method: &str,
    path: &str,
    query: &str,
    _: &dyn Fn(&str) -> String,
    body: &[u8],
    url: &str,
) -> Reply {
    let q: BTreeMap<String, String> = query
        .split('&')
        .filter_map(|p| p.split_once('='))
        .map(|(k, v)| (k.into(), decode(v)))
        .collect();
    let parsed: Value = serde_json::from_slice(body).unwrap_or_default();
    if let Some(s) = path.strip_prefix("/session/") {
        let (id, mut it) = c.sessions.remove(s).unwrap();
        it.bytes = body.to_vec();
        let id = match id {
            Some(i) => {
                c.next += 1;
                let v = c.next;
                let old = c.items.get_mut(&i).unwrap();
                (old.bytes, old.version) = (it.bytes, v);
                i
            }
            None => {
                if let Some(mut other) = c.race.take() {
                    other.parent = it.parent.clone();
                    c.add(other);
                }
                c.add(it)
            }
        };
        return Reply(200, drive_item(c, &id), vec![]);
    }
    let upload = path.starts_with("/upload");
    let id = path
        .trim_start_matches("/upload")
        .trim_start_matches("/files")
        .trim_start_matches('/');
    if !id.is_empty() && id != "/about" && path != "/about" && !c.items.contains_key(id) {
        return fail(404);
    }
    let new = || Item {
        name: parsed["name"].as_str().unwrap_or_default().into(),
        parent: parsed["parents"][0].as_str().unwrap_or("root").into(),
        folder: parsed["mimeType"].is_string(),
        ..Default::default()
    };
    match (method, upload) {
        _ if path == "/about" => Reply(
            200,
            json!({ "user": { "emailAddress": "ann@example.com" } }),
            vec![],
        ),
        ("GET", _) if id.is_empty() => {
            // 'ID' in parents and trashed = false [and name = 'NAME']
            let q = &q["q"];
            let parent = q[1..].split_once('\'').unwrap().0;
            let name = q
                .split_once("name = '")
                .map(|(_, n)| n[..n.len() - 1].replace("\\'", "'").replace("\\\\", "\\"));
            let hits: Vec<Value> = c
                .items
                .iter()
                .filter(|(id, i)| {
                    i.parent == parent
                        && !i.trashed
                        && name.as_ref().is_none_or(|n| *n == i.name)
                        && c.lag_from
                            .is_none_or(|l| id[1..].parse::<u64>().unwrap() <= l)
                })
                .map(|(id, _)| drive_item(c, id))
                .collect();
            Reply(200, json!({ "files": hits }), vec![])
        }
        ("GET", _) if q.get("alt").is_some_and(|a| a == "media") => {
            Reply(200, json!({ "raw": c.items[id].bytes }), vec![])
        }
        ("GET", _) => Reply(200, drive_item(c, id), vec![]),
        (_, true) => {
            let s = c.id();
            let target = (!id.is_empty()).then(|| id.to_string());
            c.sessions.insert(s.clone(), (target, new()));
            let to = ("Location".to_string(), format!("{url}/session/{s}"));
            Reply(200, Value::Null, vec![to])
        }
        ("POST", _) => {
            let k = c.add(new());
            Reply(200, drive_item(c, &k), vec![])
        }
        ("PATCH", _) => {
            let i = c.items.get_mut(id).unwrap();
            i.name = parsed["name"].as_str().unwrap().into();
            if let Some(p) = q.get("addParents") {
                assert_eq!(q["removeParents"], i.parent);
                i.parent = p.clone();
            }
            Reply(200, drive_item(c, id), vec![])
        }
        ("DELETE", _) => {
            c.remove(id);
            Reply(204, Value::Null, vec![])
        }
        other => panic!("unexpected request {other:?}"),
    }
}

const KINDS: [&str; 2] = ["onedrive", "gdrive"];

#[test]
fn files_round_trip_with_version_checks() {
    for kind in KINDS {
        let m = Mock::start(kind);
        let c = m.client();
        c.mkdir_all("").unwrap();
        // Odd names, missing parent folders, and more than one OneDrive piece.
        let path = "Work/It's 100% #1/Ünï.strata";
        let big = vec![7u8; 11 * 1024 * 1024];
        let e1 = c.put(path, &big, Cond::IfNoneMatch).unwrap();
        let (bytes, tag) = c.get(path).unwrap();
        assert!(bytes == big && tag == e1, "{kind}");
        assert!(
            matches!(
                c.put(path, b"x", Cond::IfNoneMatch),
                Err(ProviderError::Precondition)
            ),
            "{kind}: made twice"
        );
        let e2 = c.put(path, b"two", Cond::IfMatch(e1.clone())).unwrap();
        assert!(
            matches!(
                c.put(path, b"3", Cond::IfMatch(e1)),
                Err(ProviderError::Precondition)
            ),
            "{kind}: stale"
        );
        assert_eq!(c.stat(path).unwrap().unwrap().etag, e2, "{kind}");
        assert_eq!(m.file(path).unwrap(), b"two", "{kind}");
        assert!(c.stat("nope.strata").unwrap().is_none());
        assert!(matches!(c.get("nope.strata"), Err(ProviderError::NotFound)));
        // An empty file, and a replaced file that is gone.
        c.put("empty.pdf", b"", Cond::IfNoneMatch).unwrap();
        assert_eq!(c.get("empty.pdf").unwrap().0, b"");
        assert!(matches!(
            c.put("gone.pdf", b"x", Cond::IfMatch(e2)),
            Err(ProviderError::Precondition)
        ));
    }
}

#[test]
fn listing_renaming_and_deleting() {
    for kind in KINDS {
        let m = Mock::start(kind);
        let c = m.client();
        c.mkdir_all("").unwrap();
        for n in ["a", "b", "c"] {
            c.put(&format!("W/{n}.pdf"), n.as_bytes(), Cond::IfNoneMatch)
                .unwrap();
        }
        c.mkdir_all("W/Sub").unwrap();
        c.mkdir_all("W/Sub").unwrap();
        let mut l = c.list("W").unwrap();
        l.sort_by(|a, b| a.path.cmp(&b.path));
        let got: Vec<_> = l.iter().map(|e| (e.path.as_str(), e.is_dir)).collect();
        assert_eq!(
            got,
            [
                ("W/Sub", true),
                ("W/a.pdf", false),
                ("W/b.pdf", false),
                ("W/c.pdf", false)
            ],
            "{kind}"
        );
        assert!(matches!(c.list("Nope"), Err(ProviderError::NotFound)));
        c.rename("W/a.pdf", ".trash/1/a.pdf").unwrap();
        assert!(c.stat("W/a.pdf").unwrap().is_none(), "{kind}");
        assert_eq!(m.file(".trash/1/a.pdf").unwrap(), b"a", "{kind}");
        assert!(
            matches!(
                c.rename("W/b.pdf", "W/c.pdf"),
                Err(ProviderError::Precondition)
            ),
            "{kind}: overwrote"
        );
        c.delete(".trash").unwrap();
        assert!(c.stat(".trash/1/a.pdf").unwrap().is_none(), "{kind}");
    }
}

#[test]
fn sign_ins_renew_and_end() {
    for kind in KINDS {
        let m = Mock::start(kind);
        let saved = Arc::new(Mutex::new(vec![]));
        let c = m.client_saving(saved.clone());
        c.mkdir_all("").unwrap();
        assert_eq!(*saved.lock().unwrap(), ["r1"], "{kind}");
        // The access token dies early: one quiet renewal.
        m.cloud.lock().unwrap().token += 1;
        c.list("").unwrap();
        assert_eq!(*saved.lock().unwrap(), ["r1", "r2"], "{kind}");
        assert!(!c.account().unwrap().is_empty(), "{kind}");
        m.cloud.lock().unwrap().fail_next = Some((429, "slow down".into()));
        assert!(matches!(c.list(""), Err(ProviderError::Offline(_))));

        let cfg = json!({ "clientId": "id", "api": m.url, "tokenUrl": format!("{}/token", m.url) });
        let dead = connect(kind, &cfg, "revoked".into(), Box::new(|_| {})).unwrap();
        assert!(matches!(dead.list(""), Err(ProviderError::Auth)), "{kind}");
    }
}

#[test]
fn drive_settles_two_files_with_one_name() {
    let m = Mock::start("gdrive");
    let c = m.client();
    c.mkdir_all("").unwrap();
    m.cloud.lock().unwrap().race = Some(Item {
        name: "a.strata".into(),
        bytes: b"theirs".to_vec(),
        ..Default::default()
    });
    // The other device's came first, so ours goes and the engine is told to look again.
    assert!(matches!(
        c.put("a.strata", b"ours", Cond::IfNoneMatch),
        Err(ProviderError::Precondition)
    ));
    assert_eq!(c.list("").unwrap().len(), 1);
    assert_eq!(c.get("a.strata").unwrap().0, b"theirs");
}

// ---- under the engine ----

struct Dev {
    root: PathBuf,
    state: PathBuf,
    eng: Engine,
}

fn dev(m: &Mock, name: &str) -> Dev {
    let d = std::env::temp_dir().join(format!(
        "strata-cloud-{}-{}-{name}",
        m.kind,
        m.url.rsplit(':').next().unwrap()
    ));
    let _ = std::fs::remove_dir_all(&d);
    let (root, state) = (d.join("notes"), d.join("state.json"));
    std::fs::create_dir_all(&root).unwrap();
    let mut eng = Engine::new(root.clone(), state.clone(), name.into(), m.client());
    eng.set_account("one");
    eng.set_folder("", true);
    Dev { root, state, eng }
}

impl Dev {
    fn sweep(&mut self) -> Vec<Event> {
        let mut ev = vec![];
        self.eng
            .sweep(&OpenNotes::default(), &mut |e| ev.push(e))
            .unwrap();
        ev
    }
}

#[test]
fn two_devices_sync_files_and_deletions() {
    for kind in KINDS {
        let m = Mock::start(kind);
        let (mut a, mut b) = (dev(&m, "a"), dev(&m, "b"));
        std::fs::write(a.root.join("x.pdf"), b"1").unwrap();
        a.sweep();
        b.sweep();
        assert_eq!(std::fs::read(b.root.join("x.pdf")).unwrap(), b"1", "{kind}");
        std::fs::write(b.root.join("x.pdf"), b"22").unwrap();
        b.sweep();
        a.sweep();
        assert_eq!(
            std::fs::read(a.root.join("x.pdf")).unwrap(),
            b"22",
            "{kind}"
        );
        std::fs::remove_file(a.root.join("x.pdf")).unwrap();
        a.sweep();
        let ev = b.sweep();
        assert!(
            ev.iter()
                .any(|e| matches!(e, Event::Trashed(p) if p == "x.pdf")),
            "{kind}: {ev:?}"
        );
    }
}

#[test]
fn a_lagging_list_never_trashes_a_fresh_upload() {
    let m = Mock::start("gdrive");
    let mut a = dev(&m, "lag");
    a.sweep();
    std::fs::write(a.root.join("first.pdf"), b"0").unwrap();
    a.sweep();
    {
        // Searches see everything up to here, and nothing made later.
        let mut c = m.cloud.lock().unwrap();
        c.lag_from = Some(c.next);
    }
    std::fs::write(a.root.join("new.pdf"), b"1").unwrap();
    a.sweep();
    for _ in 0..3 {
        let ev = a.sweep();
        assert!(!ev.iter().any(|e| matches!(e, Event::Trashed(_))), "{ev:?}");
    }
    assert!(a.root.join("new.pdf").exists());
    assert_eq!(m.file("new.pdf").unwrap(), b"1");
}

#[test]
fn another_account_starts_fresh_and_keeps_local_files() {
    for kind in KINDS {
        let (m, other) = (Mock::start(kind), Mock::start(kind));
        let mut a = dev(&m, "switch");
        std::fs::write(a.root.join("x.pdf"), b"1").unwrap();
        a.sweep();
        let mut again = Engine::new(a.root.clone(), a.state.clone(), "a".into(), other.client());
        again.set_account("two");
        let mut ev = vec![];
        again
            .sweep(&OpenNotes::default(), &mut |e| ev.push(e))
            .unwrap();
        assert!(a.root.join("x.pdf").exists(), "{kind}: {ev:?}");
        assert_eq!(other.file("x.pdf").unwrap(), b"1", "{kind}");
    }
}

#[test]
fn folders_and_single_notes_reach_other_devices() {
    for kind in KINDS {
        let m = Mock::start(kind);
        let (mut a, mut b) = (dev(&m, "a"), dev(&m, "b"));
        b.eng.edit(|s| {
            s.folders.clear();
        });
        let write = |d: &Dev, rel: &str, v: &[u8]| {
            let p = d.root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, v).unwrap();
        };
        // a's folder appears on b, which never turned anything on; its subfolder follows.
        write(&a, "Math/x.pdf", b"1");
        write(&a, "Math/Sub/y.pdf", b"2");
        write(&a, "loose.pdf", b"3");
        write(&b, "Private/p.pdf", b"4");
        a.eng.set_folder("Math", true);
        a.eng.set_folder("Math/Sub", true);
        a.sweep();
        let ev = b.sweep();
        assert!(ev.iter().any(|e| matches!(e, Event::Scope)), "{kind}");
        for f in ["Math/x.pdf", "Math/Sub/y.pdf", "loose.pdf"] {
            assert!(b.root.join(f).exists(), "{kind}: {f}");
        }
        a.sweep();
        assert!(!a.root.join("Private").exists(), "{kind}: unasked upload");

        // One note of a folder that doesn't sync.
        write(&b, "Private/q.pdf", b"5");
        b.eng.edit(|s| s.set_note("Private/q.pdf", true));
        b.sweep();
        a.sweep();
        assert!(a.root.join("Private/q.pdf").exists(), "{kind}");
        assert!(!a.root.join("Private/p.pdf").exists(), "{kind}");
        // What a adds beside it comes back to b too.
        write(&a, "Private/r.pdf", b"6");
        a.sweep();
        b.sweep();
        assert!(b.root.join("Private/r.pdf").exists(), "{kind}");

        // Turned off on b: stays put there, and isn't picked up or uploaded again.
        b.eng.local_saved("Math/x.pdf");
        b.eng.edit(|s| s.set_note("Math/x.pdf", false));
        std::fs::remove_file(a.root.join("Math/x.pdf")).unwrap();
        a.sweep();
        b.sweep();
        assert!(b.root.join("Math/x.pdf").exists(), "{kind}");
        a.sweep();
        assert!(!a.root.join("Math/x.pdf").exists(), "{kind}");

        // A renamed folder moves on b as well.
        std::fs::rename(a.root.join("Math/Sub"), a.root.join("Math/New")).unwrap();
        a.eng.edit(|s| s.moved("Math/Sub", "Math/New"));
        a.sweep();
        b.sweep();
        assert!(b.root.join("Math/New/y.pdf").exists(), "{kind}");
        assert!(!b.root.join("Math/Sub").exists(), "{kind}");
        a.sweep();
        assert!(a.root.join("Math/New/y.pdf").exists(), "{kind}");
        assert!(!a.root.join("Math/Sub").exists(), "{kind}");
    }
}

#[test]
fn a_synced_file_gets_its_name_without_losing_or_uploading_the_local_one() {
    for kind in KINDS {
        let m = Mock::start(kind);
        let (mut a, mut b) = (dev(&m, "a"), dev(&m, "b"));
        b.eng.edit(|s| s.folders.clear());
        std::fs::write(a.root.join("Untitled.pdf"), b"from a").unwrap();
        std::fs::write(b.root.join("Untitled.pdf"), b"b's own").unwrap();
        std::fs::write(a.root.join("same.pdf"), b"same").unwrap();
        std::fs::write(b.root.join("same.pdf"), b"same").unwrap();
        a.sweep();
        let ev = b.sweep();
        let read = |d: &Dev, f: &str| std::fs::read(d.root.join(f)).unwrap();
        assert_eq!(read(&b, "Untitled.pdf"), b"from a", "{kind}");
        assert_eq!(read(&b, "Untitled 2.pdf"), b"b's own", "{kind}");
        let moves = ev.iter().filter(|e| matches!(e, Event::Moved { .. }));
        assert_eq!(moves.count(), 1, "{kind}: {ev:?}");
        b.sweep();
        a.sweep();
        assert_eq!(std::fs::read_dir(&a.root).unwrap().count(), 2, "{kind}");
    }
}
