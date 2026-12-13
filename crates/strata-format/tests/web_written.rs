//! The web app writes `.strata` files with its own zip code (app/src/lib/web/strata.ts). This file
//! came from there (strata.test.ts writes it when missing): the native apps must read it.
#[test]
fn reads_a_file_the_web_app_wrote() {
    let f = std::fs::File::open("tests/fixtures/web-written.strata").unwrap();
    let d = strata_format::read(f).unwrap();
    assert_eq!(d.manifest.title, "From the web");
    assert!(d.manifest.share_keys.is_empty());
    assert_eq!(d.doc, b"yjs state yjs state yjs state".repeat(20));
    assert_eq!(d.files["thumbs/p1.png"], [137, 80, 78, 71, 1, 2, 3]);
    assert_eq!(
        d.files["snapshots/5.ysnap"],
        b"snapshot bytes snapshot bytes"
    );
    assert_eq!(d.files["assets/abc.png"], vec![9; 300]);
}
