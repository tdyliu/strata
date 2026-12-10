//! The GitHub Releases API: the list of releases the app picks from.

use std::time::Duration;

use super::pick::Release;

const API: &str = "https://api.github.com/repos/tdyliu/strata";

/// The API base. Debug builds read `STRATA_UPDATE_API` at run time; an install test build can
/// bake one in with `STRATA_UPDATE_API_BUILD` at compile time (CI never sets it, so releases use GitHub).
pub fn api_base() -> String {
    #[cfg(debug_assertions)]
    if let Ok(base) = std::env::var("STRATA_UPDATE_API") {
        return base;
    }
    option_env!("STRATA_UPDATE_API_BUILD").unwrap_or(API).into()
}

pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(15)))
        .user_agent("Strata-updater")
        .build()
        .into()
}

pub fn fetch_releases(base: &str) -> Result<Vec<Release>, String> {
    let mut resp = agent()
        .get(format!("{base}/releases?per_page=30"))
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("GitHub answered {}", status.as_u16()));
    }
    resp.body_mut().read_json().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    /// A one-request server on a free port; returns its base URL.
    fn serve(status: u16, body: &'static str) -> String {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        thread::spawn(move || {
            let req = server.recv().unwrap();
            req.respond(tiny_http::Response::from_string(body).with_status_code(status))
                .unwrap();
        });
        format!("http://127.0.0.1:{port}")
    }

    const LIST: &str = r#"[
      {"tag_name":"v0.8.0","draft":false,"prerelease":false,"body":"notes","published_at":"2026-12-10T00:00:00Z",
       "assets":[{"name":"latest.json","browser_download_url":"http://x/latest.json","size":10,"digest":"sha256:ab"}]},
      {"tag_name":"v0.9.0-beta.1","draft":false,"prerelease":true,"body":null,"published_at":null,"assets":[]}
    ]"#;

    #[test]
    fn fetch_parses_release_list() {
        let rs = fetch_releases(&serve(200, LIST)).unwrap();
        assert_eq!(rs.len(), 2);
        assert_eq!(rs[0].assets[0].digest.as_deref(), Some("sha256:ab"));
    }

    #[test]
    fn fetch_http_error_is_err() {
        let e = fetch_releases(&serve(403, "rate limited")).unwrap_err();
        assert!(e.contains("403"), "{e}");
    }
}
