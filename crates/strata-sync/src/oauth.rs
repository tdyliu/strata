//! Browser sign-in (OAuth 2 authorization code + PKCE) and authorized requests for the cloud providers.
//! Only the refresh token is stored, in the OS keychain by the caller; access tokens stay in memory.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use percent_encoding::{percent_decode_str, utf8_percent_encode};
use serde_json::Value;
use sha2::Digest;
use ureq::http::{Request, Response, StatusCode};

use crate::provider::{ProviderError, SaveSecret};
use crate::webdav::SEG;

/// One registered app at one identity service.
#[derive(Debug, Clone)]
pub struct OAuthApp {
    pub client_id: String,
    /// Google's desktop clients have one (it ships in the app, so it proves nothing); others don't.
    pub client_secret: Option<String>,
    pub auth_url: String,
    pub token_url: String,
    pub scope: String,
    /// Forces the account choice (Microsoft) or a fresh refresh token (Google).
    pub prompt: &'static str,
}

impl OAuthApp {
    /// Personal Microsoft accounts: the app-folder permission isn't offered for work accounts.
    pub fn microsoft(client_id: &str) -> Self {
        let base = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
        OAuthApp {
            client_id: client_id.into(),
            client_secret: None,
            auth_url: format!("{base}/authorize"),
            token_url: format!("{base}/token"),
            scope: "Files.ReadWrite.AppFolder offline_access".into(),
            prompt: "select_account",
        }
    }

    pub fn google(client_id: &str, client_secret: Option<&str>) -> Self {
        OAuthApp {
            client_id: client_id.into(),
            client_secret: client_secret.map(String::from),
            auth_url: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token_url: "https://oauth2.googleapis.com/token".into(),
            scope: "https://www.googleapis.com/auth/drive.file".into(),
            prompt: "consent",
        }
    }
}

/// A sign-in waiting for the browser to come back.
pub struct SignIn {
    app: OAuthApp,
    redirect: String,
    verifier: String,
    state: String,
    /// The page to open in the browser.
    pub url: String,
}

fn random() -> Result<String, ProviderError> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| ProviderError::Parse(e.to_string()))?;
    Ok(URL_SAFE_NO_PAD.encode(b))
}

fn form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{k}={}", utf8_percent_encode(v, SEG)))
        .collect::<Vec<_>>()
        .join("&")
}

impl SignIn {
    pub fn start(app: OAuthApp, redirect: &str) -> Result<SignIn, ProviderError> {
        let (verifier, state) = (random()?, random()?);
        let challenge = URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()));
        let query = form(&[
            ("client_id", &app.client_id),
            ("response_type", "code"),
            ("redirect_uri", redirect),
            ("scope", &app.scope),
            ("state", &state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("prompt", app.prompt),
        ]);
        Ok(SignIn {
            url: format!("{}?{query}", app.auth_url),
            app,
            redirect: redirect.into(),
            verifier,
            state,
        })
    }

    /// True when `callback` answers this sign-in (and not an older one, or a stray request).
    pub fn matches(&self, callback: &str) -> bool {
        param(callback, "state").is_some_and(|s| s == self.state)
    }

    /// Trades the callback's code for a refresh token.
    pub fn finish(&self, callback: &str) -> Result<String, ProviderError> {
        if !self.matches(callback) {
            return Err(ProviderError::Parse(
                "that reply belongs to another sign-in".into(),
            ));
        }
        let code = param(callback, "code").ok_or(ProviderError::Auth)?;
        let reply = token_request(
            &agent(),
            &self.app,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", &self.redirect),
                ("code_verifier", &self.verifier),
            ],
        )?;
        reply["refresh_token"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| ProviderError::Parse("no refresh token in the reply".into()))
    }
}

/// A query parameter of a callback URL or request path.
fn param(url: &str, name: &str) -> Option<String> {
    let q = url.split_once('?')?.1;
    q.split('#').next()?.split('&').find_map(|p| {
        let (k, v) = p.split_once('=')?;
        (k == name).then(|| {
            percent_decode_str(&v.replace('+', " "))
                .decode_utf8_lossy()
                .into_owned()
        })
    })
}

fn agent() -> ureq::Agent {
    // No global limit: a large note on a slow line takes as long as it takes.
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_send_body(Some(Duration::from_secs(600)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .timeout_recv_body(Some(Duration::from_secs(600)))
        .build()
        .into()
}

fn offline(e: impl std::fmt::Display) -> ProviderError {
    ProviderError::Offline(e.to_string())
}

fn token_request(
    agent: &ureq::Agent,
    app: &OAuthApp,
    fields: &[(&str, &str)],
) -> Result<Value, ProviderError> {
    let mut all = vec![("client_id", app.client_id.as_str())];
    if let Some(s) = &app.client_secret {
        all.push(("client_secret", s));
    }
    all.extend_from_slice(fields);
    let req = Request::post(&app.token_url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form(&all))
        .map_err(|e| ProviderError::Parse(e.to_string()))?;
    let mut resp = agent.run(req).map_err(offline)?;
    let status = resp.status();
    let text = resp.body_mut().read_to_string().map_err(offline)?;
    if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
        return Err(offline(format!("sign-in service said {status}")));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| ProviderError::Parse(e.to_string()))?;
    if status.is_success() {
        return Ok(v);
    }
    match v["error"].as_str() {
        // Revoked or expired: the user has to sign in again.
        Some("invalid_grant" | "interaction_required" | "access_denied") => {
            Err(ProviderError::Auth)
        }
        e => Err(ProviderError::Server(
            status.as_u16(),
            v["error_description"]
                .as_str()
                .or(e)
                .unwrap_or("sign-in failed")
                .into(),
        )),
    }
}

/// HTTP with a bearer token that renews itself.
pub(crate) struct Rest {
    agent: ureq::Agent,
    app: OAuthApp,
    tokens: Mutex<Tokens>,
    save: SaveSecret,
}

struct Tokens {
    refresh: String,
    /// The access token and when to stop using it.
    access: Option<(String, Instant)>,
}

impl Rest {
    pub fn new(app: OAuthApp, refresh: String, save: SaveSecret) -> Rest {
        Rest {
            agent: agent(),
            app,
            tokens: Mutex::new(Tokens {
                refresh,
                access: None,
            }),
            save,
        }
    }

    fn bearer(&self) -> Result<String, ProviderError> {
        let mut t = self.tokens.lock().unwrap();
        if let Some((a, until)) = &t.access
            && Instant::now() < *until
        {
            return Ok(a.clone());
        }
        let v = token_request(
            &self.agent,
            &self.app,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &t.refresh),
            ],
        )?;
        // Microsoft hands out a new refresh token with each renewal; keep the newest.
        if let Some(r) = v["refresh_token"].as_str().filter(|r| *r != t.refresh) {
            t.refresh = r.into();
            (self.save)(r);
        }
        let a = v["access_token"]
            .as_str()
            .ok_or_else(|| ProviderError::Parse("no access token in the reply".into()))?
            .to_string();
        let secs = v["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
        t.access = Some((a.clone(), Instant::now() + Duration::from_secs(secs)));
        Ok(a)
    }

    /// An authorized request; a 401 gets one retry with a fresh token.
    pub fn send(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: &[u8],
    ) -> Result<Response<ureq::Body>, ProviderError> {
        let auth = format!("Bearer {}", self.bearer()?);
        match self.raw(method, url, headers, body, Some(&auth)) {
            Err(ProviderError::Auth) => {
                self.tokens.lock().unwrap().access = None;
                let auth = format!("Bearer {}", self.bearer()?);
                self.raw(method, url, headers, body, Some(&auth))
            }
            r => r,
        }
    }

    /// One request, without the token when the URL itself is the permission (upload sessions).
    pub fn raw(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: &[u8],
        auth: Option<&str>,
    ) -> Result<Response<ureq::Body>, ProviderError> {
        let mut b = Request::builder().method(method).uri(url);
        if let Some(a) = auth {
            b = b.header("Authorization", a);
        }
        for (k, v) in headers {
            b = b.header(*k, *v);
        }
        let req = b
            .body(body)
            .map_err(|e| ProviderError::Parse(e.to_string()))?;
        let mut resp = self.agent.run(req).map_err(offline)?;
        let s = resp.status();
        if !s.is_client_error() && !s.is_server_error() {
            return Ok(resp);
        }
        let text = resp.body_mut().read_to_string().unwrap_or_default();
        Err(classify(s, &text))
    }

    /// Sends JSON (or nothing) and reads JSON back.
    pub fn json(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&Value>,
    ) -> Result<Value, ProviderError> {
        let bytes = body.map(|b| b.to_string()).unwrap_or_default();
        let mut h = headers.to_vec();
        if body.is_some() {
            h.push(("Content-Type", "application/json"));
        }
        read_json(self.send(method, url, &h, bytes.as_bytes())?)
    }

    pub fn bytes(&self, url: &str) -> Result<Vec<u8>, ProviderError> {
        self.send("GET", url, &[], &[])?
            .body_mut()
            .with_config()
            .limit(u64::MAX)
            .read_to_vec()
            .map_err(offline)
    }
}

pub(crate) fn read_json(mut resp: Response<ureq::Body>) -> Result<Value, ProviderError> {
    let text = resp
        .body_mut()
        .with_config()
        .limit(u64::MAX)
        .read_to_string()
        .map_err(offline)?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| ProviderError::Parse(e.to_string()))
}

/// Both services answer errors as `{"error": {"message": …}}`; Google adds `errors[].reason`.
fn classify(s: StatusCode, body: &str) -> ProviderError {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    let e = &v["error"];
    let reason = e["errors"][0]["reason"]
        .as_str()
        .or(e["code"].as_str())
        .unwrap_or("");
    let message = e["message"]
        .as_str()
        .unwrap_or(s.canonical_reason().unwrap_or(""))
        .to_string();
    match (s.as_u16(), reason) {
        (401, _) => ProviderError::Auth,
        (404 | 410, _) => ProviderError::NotFound,
        (412, _) => ProviderError::Precondition,
        (507, _) | (_, "storageQuotaExceeded" | "quotaLimitReached") => {
            ProviderError::Server(507, "your cloud storage is full".into())
        }
        // Asked to slow down, or a passing fault: try again later, like a dropped connection.
        (429 | 500 | 502 | 503 | 504 | 509, _)
        | (403, "rateLimitExceeded" | "userRateLimitExceeded" | "dailyLimitExceeded") => {
            ProviderError::Offline(message)
        }
        (code, _) => ProviderError::Server(code, message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_in_url_carries_pkce_and_only_accepts_its_own_reply() {
        let s = SignIn::start(OAuthApp::microsoft("id-1"), "http://localhost:5000/").unwrap();
        assert!(
            s.url
                .contains("redirect_uri=http%3A%2F%2Flocalhost%3A5000%2F")
        );
        assert!(s.url.contains("code_challenge_method=S256"));
        assert!(!s.url.contains(&s.verifier));
        assert!(s.matches(&format!("/?code=x&state={}", s.state)));
        assert!(!s.matches("/?code=x&state=other"));
        assert!(!s.matches("/favicon.ico"));
    }

    #[test]
    fn errors_map_to_what_the_engine_should_do() {
        let g = |code, reason: &str| {
            classify(
                StatusCode::from_u16(code).unwrap(),
                &format!(r#"{{"error":{{"message":"m","errors":[{{"reason":"{reason}"}}]}}}}"#),
            )
        };
        assert!(matches!(
            g(403, "rateLimitExceeded"),
            ProviderError::Offline(_)
        ));
        assert!(matches!(
            g(403, "storageQuotaExceeded"),
            ProviderError::Server(507, _)
        ));
        assert!(matches!(g(403, "forbidden"), ProviderError::Server(403, _)));
        assert!(matches!(g(401, ""), ProviderError::Auth));
        assert!(matches!(g(412, ""), ProviderError::Precondition));
    }
}
