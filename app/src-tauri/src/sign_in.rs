//! Signing in to OneDrive and Google Drive in the system browser. The reply comes back to a local
//! address on desktop, and as a link the app owns on Android.

use std::sync::Mutex;
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;

use strata_sync::{OAuthApp, SignIn};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const GIVE_UP: Duration = Duration::from_secs(600);

/// The app registrations (see docs/CLOUD-SYNC.md), set when building; without one the service isn't offered.
const MICROSOFT: Option<&str> = option_env!("STRATA_MICROSOFT_ID");
#[cfg(not(target_os = "android"))]
const GOOGLE: (Option<&str>, Option<&str>) = (
    option_env!("STRATA_GOOGLE_DESKTOP_ID"),
    option_env!("STRATA_GOOGLE_DESKTOP_SECRET"),
);
#[cfg(target_os = "android")]
const GOOGLE: (Option<&str>, Option<&str>) = (option_env!("STRATA_GOOGLE_ANDROID_ID"), None);

/// The registration for a service, if this build has one. An unset CI secret arrives as "".
pub fn registration(service: &str) -> Option<OAuthApp> {
    let set = |v: Option<&'static str>| v.filter(|v| !v.is_empty());
    match service {
        "onedrive" => set(MICROSOFT).map(OAuthApp::microsoft),
        "gdrive" => set(GOOGLE.0).map(|id| OAuthApp::google(id, set(GOOGLE.1))),
        _ => None,
    }
}

/// Where the waiting sign-in wants its reply. Starting another drops it, which ends the first.
#[derive(Default)]
pub struct Waiting(Mutex<Option<Sender<String>>>);

impl Waiting {
    /// A link the OS handed the app; ignored unless a sign-in is waiting.
    #[cfg_attr(desktop, allow(dead_code))]
    pub fn reply(&self, url: &str) {
        if is_reply(url)
            && let Some(tx) = &*self.0.lock().unwrap()
        {
            let _ = tx.send(url.into());
        }
    }

    pub fn cancel(&self) {
        self.0.lock().unwrap().take();
    }
}

/// The links registered with Microsoft and Google for Android.
const MICROSOFT_LINK: &str = "strata://auth";
const GOOGLE_LINK: &str = "app.strata.notes:/oauth2redirect";

fn is_reply(url: &str) -> bool {
    url.starts_with(MICROSOFT_LINK) || url.starts_with(GOOGLE_LINK)
}

/// Opens the browser, waits for the user, and returns the refresh token. Blocks.
pub fn run(app: &AppHandle, service: &str) -> Result<String, String> {
    let reg = registration(service).ok_or("This build of Strata can't sign in to that service.")?;
    let (tx, rx) = channel();
    *app.state::<Waiting>().0.lock().unwrap() = Some(tx);

    #[cfg(mobile)]
    let (sign_in, next) = {
        let link = if service == "onedrive" {
            MICROSOFT_LINK
        } else {
            GOOGLE_LINK
        };
        let s = SignIn::start(reg, link).map_err(|e| e.to_string())?;
        (s, move |d| rx.recv_timeout(d))
    };
    #[cfg(desktop)]
    let (sign_in, next) = {
        let server = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        server.set_nonblocking(true).map_err(|e| e.to_string())?;
        let port = server.local_addr().map_err(|e| e.to_string())?.port();
        // Microsoft accepts any port only for the name `localhost`; Google prefers the address.
        let host = if service == "onedrive" {
            "localhost"
        } else {
            "127.0.0.1"
        };
        let s = SignIn::start(reg, &format!("http://{host}:{port}/")).map_err(|e| e.to_string())?;
        (s, move |d| local_reply(&server, &rx, d))
    };

    app.opener()
        .open_url(&sign_in.url, None::<&str>)
        .map_err(|e| e.to_string())?;
    let until = std::time::Instant::now() + GIVE_UP;
    let reply = loop {
        match next(until.saturating_duration_since(std::time::Instant::now())) {
            Ok(r) if sign_in.matches(&r) => break r,
            Ok(_) => {} // a stray request, or the reply to an older sign-in
            Err(RecvTimeoutError::Timeout) => return Err("The sign-in took too long.".into()),
            Err(RecvTimeoutError::Disconnected) => return Err("Sign-in cancelled.".into()),
        }
    };
    app.state::<Waiting>().cancel();
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_focus();
    }
    sign_in.finish(&reply).map_err(|e| match e {
        strata_sync::ProviderError::Auth => "The sign-in was refused or cancelled.".into(),
        e => e.to_string(),
    })
}

/// The path of the next request to the local address. `rx` carries nothing here; it ends when the
/// sign-in is cancelled.
#[cfg(desktop)]
fn local_reply(
    server: &std::net::TcpListener,
    rx: &std::sync::mpsc::Receiver<String>,
    wait: Duration,
) -> Result<String, RecvTimeoutError> {
    use std::io::{BufRead, BufReader, Write};
    let until = std::time::Instant::now() + wait;
    loop {
        if let Ok((mut s, _)) = server.accept() {
            let _ = s.set_nonblocking(false);
            // A browser may open a spare connection and say nothing on it.
            let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
            let mut reader = BufReader::new(std::io::Read::take(&s, 64 * 1024));
            let mut line = String::new();
            let _ = reader.read_line(&mut line);
            let mut rest = String::new();
            while reader.read_line(&mut rest).is_ok_and(|n| n > 2) {
                rest.clear();
            }
            const PAGE: &str = "<!doctype html><meta charset=utf-8><title>Strata</title><body style=\"font:18px system-ui;margin:4rem\">You can close this tab and go back to Strata.";
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}",
                PAGE.len()
            );
            if let Some(path) = line.split(' ').nth(1) {
                return Ok(path.into());
            }
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Err(RecvTimeoutError::Disconnected) => return Err(RecvTimeoutError::Disconnected),
            _ if std::time::Instant::now() >= until => return Err(RecvTimeoutError::Timeout),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_sign_in_links_count_as_replies() {
        assert!(is_reply("strata://auth?code=1&state=2"));
        assert!(is_reply("app.strata.notes:/oauth2redirect?code=1"));
        assert!(!is_reply("strata://join#token"));
    }

    #[cfg(desktop)]
    #[test]
    fn local_address_reads_the_reply_and_stops_when_cancelled() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        server.set_nonblocking(true).unwrap();
        let addr = server.local_addr().unwrap();
        let browser = std::thread::spawn(move || {
            let mut s = std::net::TcpStream::connect(addr).unwrap();
            s.write_all(b"GET /?code=c&state=s HTTP/1.1\r\nHost: localhost\r\n\r\n")
                .unwrap();
            let mut page = String::new();
            s.read_to_string(&mut page).unwrap();
            page
        });
        let (tx, rx) = channel::<String>();
        let wait = Duration::from_secs(10);
        assert_eq!(
            local_reply(&server, &rx, wait).as_deref(),
            Ok("/?code=c&state=s")
        );
        assert!(browser.join().unwrap().contains("go back to Strata"));
        drop(tx);
        assert_eq!(
            local_reply(&server, &rx, wait),
            Err(RecvTimeoutError::Disconnected)
        );
    }
}
