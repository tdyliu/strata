mod support;

use strata_sync::{Cond, ProviderError, SyncProvider, WebDav, WebDavConfig};
use support::MockDav;

fn client(m: &MockDav) -> WebDav {
    WebDav::new(
        WebDavConfig {
            url: m.url.clone(),
            user: "u".into(),
            base: "/Strata".into(),
        },
        "p".into(),
    )
}

fn ready(m: &MockDav) -> WebDav {
    let c = client(m);
    c.mkdir_all("").unwrap();
    c
}

#[test]
fn put_new_then_get_returns_same_bytes_and_etag() {
    let m = MockDav::start();
    let c = ready(&m);
    let etag = c.put("a.strata", b"hello", Cond::IfNoneMatch).unwrap();
    let (bytes, got) = c.get("a.strata").unwrap();
    assert_eq!((bytes.as_slice(), got), (&b"hello"[..], etag));
    assert_eq!(m.file("/dav/Strata/a.strata").unwrap(), b"hello");
}

#[test]
fn put_creates_missing_parent_folders() {
    let m = MockDav::start();
    let c = ready(&m);
    c.put("Work/Deep/a.strata", b"x", Cond::IfNoneMatch)
        .unwrap();
    assert_eq!(m.file("/dav/Strata/Work/Deep/a.strata").unwrap(), b"x");
}

#[test]
fn put_with_stale_etag_is_precondition() {
    let m = MockDav::start();
    let c = ready(&m);
    let e1 = c.put("a.strata", b"1", Cond::IfNoneMatch).unwrap();
    c.put("a.strata", b"2", Cond::IfMatch(e1.clone())).unwrap();
    assert!(matches!(
        c.put("a.strata", b"3", Cond::IfMatch(e1)),
        Err(ProviderError::Precondition)
    ));
    assert_eq!(m.file("/dav/Strata/a.strata").unwrap(), b"2");
}

#[test]
fn put_if_none_match_on_existing_is_precondition() {
    let m = MockDav::start();
    let c = ready(&m);
    c.put("a.strata", b"1", Cond::IfNoneMatch).unwrap();
    assert!(matches!(
        c.put("a.strata", b"2", Cond::IfNoneMatch),
        Err(ProviderError::Precondition)
    ));
}

#[test]
fn list_returns_children_with_etags() {
    let m = MockDav::start();
    let c = ready(&m);
    let e = c.put("a.strata", b"12345", Cond::IfNoneMatch).unwrap();
    c.mkdir_all("Work").unwrap();
    let mut l = c.list("").unwrap();
    l.sort_by(|a, b| a.path.cmp(&b.path));
    assert_eq!(l.len(), 2);
    assert_eq!(
        (
            l[0].path.as_str(),
            l[0].is_dir,
            l[0].size,
            l[0].etag.as_str()
        ),
        ("Work", true, 0, "\"dir\"")
    );
    assert_eq!(
        (l[1].path.as_str(), l[1].is_dir, l[1].size),
        ("a.strata", false, 5)
    );
    assert_eq!(l[1].etag, e);
    assert!(l[1].modified_ms > 1_700_000_000_000);
    assert!(c.list("Work").unwrap().is_empty());
}

#[test]
fn stat_finds_files_and_misses_cleanly() {
    let m = MockDav::start();
    let c = ready(&m);
    let e = c.put("a.strata", b"1", Cond::IfNoneMatch).unwrap();
    assert_eq!(c.stat("a.strata").unwrap().unwrap().etag, e);
    assert!(c.stat("b.strata").unwrap().is_none());
}

#[test]
fn wrong_password_is_auth() {
    let m = MockDav::start();
    let c = WebDav::new(
        WebDavConfig {
            url: m.url.clone(),
            user: "u".into(),
            base: "/Strata".into(),
        },
        "nope".into(),
    );
    assert!(matches!(c.list(""), Err(ProviderError::Auth)));
}

#[test]
fn server_down_is_offline() {
    let c = WebDav::new(
        WebDavConfig {
            url: "http://127.0.0.1:9/dav".into(),
            user: "u".into(),
            base: "/Strata".into(),
        },
        "p".into(),
    );
    assert!(matches!(c.list(""), Err(ProviderError::Offline(_))));
    let m = MockDav::start();
    let c = ready(&m);
    m.set_offline(true);
    assert!(matches!(c.list(""), Err(ProviderError::Offline(_))));
}

#[test]
fn rename_and_delete() {
    let m = MockDav::start();
    let c = ready(&m);
    c.put("a.strata", b"1", Cond::IfNoneMatch).unwrap();
    c.rename("a.strata", ".strata-trash/2026-12-09/a.strata")
        .unwrap();
    assert!(m.file("/dav/Strata/a.strata").is_none());
    assert_eq!(
        m.file("/dav/Strata/.strata-trash/2026-12-09/a.strata")
            .unwrap(),
        b"1"
    );
    c.delete(".strata-trash/2026-12-09").unwrap();
    assert!(m.paths().is_empty());
    assert!(matches!(
        c.delete("gone.strata"),
        Err(ProviderError::NotFound)
    ));
}

#[test]
fn paths_with_special_chars_round_trip() {
    let m = MockDav::start();
    let c = ready(&m);
    for p in [
        "Café notes #2.strata",
        "a%b/c d.pdf",
        "q?x/[1] & 'y'.strata",
    ] {
        c.put(p, p.as_bytes(), Cond::IfNoneMatch).unwrap();
        assert_eq!(c.get(p).unwrap().0, p.as_bytes(), "{p}");
    }
    let names: Vec<_> = c.list("").unwrap().into_iter().map(|e| e.path).collect();
    assert!(
        names.contains(&"Café notes #2.strata".to_string()) && names.contains(&"a%b".to_string())
    );
    assert_eq!(c.list("a%b").unwrap()[0].path, "a%b/c d.pdf");
}

#[test]
fn registry_builds_webdav_from_config() {
    let m = MockDav::start();
    let (kind, make) = strata_sync::registry()[0];
    assert_eq!(kind, "webdav");
    let cfg = serde_json::json!({ "url": m.url, "user": "u", "base": "/Strata" });
    let p = make(&cfg, "p".into(), Box::new(|_| {})).unwrap();
    p.mkdir_all("").unwrap();
    assert!(p.list("").unwrap().is_empty());
}
