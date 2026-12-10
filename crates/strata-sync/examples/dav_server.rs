//! A throwaway in-memory WebDAV server for native checks: `cargo run -p strata-sync --example dav_server [addr]`.
//! Root `http://<addr>/dav`, user `u`, password `p`. Contents vanish when it stops.

#[path = "../tests/support/mod.rs"]
mod support;

fn main() {
    let addr = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "127.0.0.1:8090".into());
    let m = support::MockDav::start_on(&addr);
    println!("WebDAV at {} (user u, password p)", m.url);
    loop {
        std::thread::park();
    }
}
