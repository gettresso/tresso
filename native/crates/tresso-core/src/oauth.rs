//! OAuth 2 authorization code flow with PKCE for Tresso's public clients, as `packages/core/src/oauth.ts` does it:
//! the authorization request, the answer coming back to the redirect URI, and the token and revocation requests.

use serde::Deserialize;
use url::Url;

use crate::http::{HttpRequest, HttpResponse, Method};
use crate::pkce;
use crate::tokens::TokenSet;

/// The scopes Tresso's own apps ask for (`USER_SCOPES` in packages/core). Never the chat scopes: our own apps reach
/// chats with the mail scopes (docs/ARCHITECTURE.md, section 3.2).
pub const USER_SCOPES: &[&str] = &[
    "mail:read",
    "mail:write",
    "mail:send",
    "todos:read",
    "todos:write",
    "calendar:read",
    "calendar:write",
    "settings:read",
    "settings:write",
    "signatures:read",
    "signatures:write",
    "teams:read",
    "teams:write",
    "webhooks:manage",
];

/// Which server and client to sign in with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OAuthConfig {
    /// The API's address, such as `https://api.gettresso.com`. The token and revocation endpoints are here.
    pub api_url: String,
    /// The public client, such as `desktop`.
    pub client_id: String,
    /// Where the browser brings the answer, such as `tresso://auth/callback`.
    pub redirect_uri: String,
    /// The scopes to ask for.
    pub scopes: Vec<String>,
    /// Where the browser signs in, when the server's metadata names another address than the API's
    /// (`AUTH_PUBLIC_URL`); `None` for `<api_url>/oauth/authorize`.
    pub authorize_url: Option<String>,
}

impl OAuthConfig {
    /// A configuration with Tresso's own scopes.
    pub fn new(api_url: impl Into<String>, client_id: impl Into<String>, redirect_uri: impl Into<String>) -> Self {
        Self {
            api_url: api_url.into(),
            client_id: client_id.into(),
            redirect_uri: redirect_uri.into(),
            scopes: USER_SCOPES.iter().map(|scope| (*scope).to_owned()).collect(),
            authorize_url: None,
        }
    }

    /// The API address without a trailing slash.
    pub fn api_base(&self) -> &str {
        self.api_url.trim_end_matches('/')
    }

    fn authorize_endpoint(&self) -> String {
        match self.authorize_url.as_deref().map(str::trim) {
            Some(custom) if !custom.is_empty() => custom.to_owned(),
            _ => format!("{}/oauth/authorize", self.api_base()),
        }
    }
}

/// A sign-in under way: the page to open, and what checks the answer.
#[derive(Clone, PartialEq, Eq)]
pub struct PendingAuthorization {
    /// The authorization page, with every parameter.
    pub url: String,
    /// The `state` the answer must carry back.
    pub state: String,
    /// The PKCE verifier the code is exchanged with.
    pub code_verifier: String,
}

impl std::fmt::Debug for PendingAuthorization {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PendingAuthorization").finish_non_exhaustive()
    }
}

/// The authorization server refused, or answered in a way OAuth does not allow.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct OAuthError {
    /// The server's description, or ours.
    pub message: String,
    /// The OAuth error code, when there is one.
    pub code: Option<String>,
}

impl OAuthError {
    fn new(message: impl Into<String>, code: Option<&str>) -> Self {
        Self { message: message.into(), code: code.map(str::to_owned) }
    }
}

/// The token endpoint answers that end a session on every first-party client (`refreshRefusalEndsSession` in
/// packages/core): the refresh token is no longer good, the request will never be accepted, or the server no longer
/// knows or allows the client. Waiting cures none of them.
const SESSION_ENDING_REFRESH_ERRORS: &[&str] =
    &["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client"];

/// Whether a refused refresh ends the session. Anything else (no answer, a timeout, a 5xx, another code) keeps the
/// tokens, and the next request tries again.
pub fn refresh_refusal_ends_session(error: &OAuthError) -> bool {
    error.code.as_deref().is_some_and(|code| SESSION_ENDING_REFRESH_ERRORS.contains(&code))
}

/// Starts a sign-in: a fresh state and verifier, and the authorization page that goes with them. `prompt_login`
/// asks the server for the password again whatever session the browser holds; clients send it for the first sign-in
/// after the user signed out.
///
/// # Errors
///
/// When the configured address is not a URL.
pub fn start_authorization(config: &OAuthConfig, prompt_login: bool) -> Result<PendingAuthorization, OAuthError> {
    let state = pkce::random_token(16);
    let code_verifier = pkce::code_verifier();
    let mut url = Url::parse(&config.authorize_endpoint())
        .map_err(|_| OAuthError::new("The server address is not a valid URL.", Some("invalid_config")))?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("response_type", "code")
            .append_pair("client_id", &config.client_id)
            .append_pair("redirect_uri", &config.redirect_uri)
            .append_pair("scope", &config.scopes.join(" "))
            .append_pair("state", &state)
            .append_pair("code_challenge", &pkce::code_challenge(&code_verifier))
            .append_pair("code_challenge_method", "S256");
        if prompt_login {
            query.append_pair("prompt", "login");
        }
    }
    Ok(PendingAuthorization { url: url.into(), state, code_verifier })
}

/// Checks the answer the browser brought back to the redirect URI and returns the authorization code.
///
/// # Errors
///
/// The server's own error (`access_denied`, ...), `invalid_state` when the state is not the pending sign-in's, and
/// `invalid_response` when there is no code.
pub fn parse_callback(callback_url: &str, expected_state: &str) -> Result<String, OAuthError> {
    let url = Url::parse(callback_url)
        .map_err(|_| OAuthError::new("The sign-in response is not a valid address.", Some("invalid_response")))?;
    let param = |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    if let Some(error) = param("error") {
        let message = param("error_description").unwrap_or_else(|| error.clone());
        return Err(OAuthError::new(message, Some(&error)));
    }
    if param("state").as_deref() != Some(expected_state) {
        return Err(OAuthError::new(
            "The sign-in response does not match the request (state mismatch).",
            Some("invalid_state"),
        ));
    }
    match param("code") {
        Some(code) if !code.is_empty() => Ok(code),
        _ => Err(OAuthError::new("The sign-in response contains no authorization code.", Some("invalid_response"))),
    }
}

/// The request that exchanges an authorization code for tokens.
pub fn exchange_request(config: &OAuthConfig, code: &str, code_verifier: &str) -> HttpRequest {
    form_post(
        format!("{}/oauth/token", config.api_base()),
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", &config.redirect_uri),
            ("client_id", &config.client_id),
            ("code_verifier", code_verifier),
        ],
    )
}

/// The request that renews the tokens with a refresh token.
pub fn refresh_request(config: &OAuthConfig, refresh_token: &str) -> HttpRequest {
    form_post(
        format!("{}/oauth/token", config.api_base()),
        &[("grant_type", "refresh_token"), ("refresh_token", refresh_token), ("client_id", &config.client_id)],
    )
}

/// The request that revokes a refresh token (RFC 7009), and with it the access token issued with it.
pub fn revoke_request(config: &OAuthConfig, refresh_token: &str) -> HttpRequest {
    form_post(
        format!("{}/oauth/revoke", config.api_base()),
        &[("token", refresh_token), ("token_type_hint", "refresh_token"), ("client_id", &config.client_id)],
    )
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: i64,
}

#[derive(Deserialize)]
struct ErrorResponse {
    error: String,
    error_description: Option<String>,
}

/// Reads the token endpoint's answer at `now_ms` into a token set (without a user id: the caller carries it over).
///
/// # Errors
///
/// The server's error code and words for an error answer; a code of `None` when the answer is no OAuth answer at all.
pub fn read_token_response(response: &HttpResponse, now_ms: i64) -> Result<TokenSet, OAuthError> {
    if (200..300).contains(&response.status)
        && let Ok(token) = serde_json::from_slice::<TokenResponse>(&response.body)
    {
        return Ok(TokenSet {
            access_token: token.access_token,
            refresh_token: token.refresh_token,
            expires_at: now_ms.saturating_add(token.expires_in.saturating_mul(1000)),
            user_id: None,
            api_url: None,
        });
    }
    match serde_json::from_slice::<ErrorResponse>(&response.body) {
        Ok(error) => {
            let message =
                error.error_description.unwrap_or_else(|| format!("Token request failed ({}).", response.status));
            Err(OAuthError::new(message, Some(&error.error)))
        }
        Err(_) => Err(OAuthError::new(format!("Token request failed ({}).", response.status), None)),
    }
}

fn form_post(url: String, fields: &[(&str, &str)]) -> HttpRequest {
    let body = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(fields).finish();
    HttpRequest {
        method: Method::Post,
        url,
        headers: vec![
            ("Content-Type".into(), "application/x-www-form-urlencoded".into()),
            ("Accept".into(), "application/json".into()),
        ],
        body: Some(body.into_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> OAuthConfig {
        OAuthConfig::new("https://tresso.test/", "desktop", "tresso://auth/callback")
    }

    fn query(url: &str) -> Vec<(String, String)> {
        Url::parse(url).unwrap().query_pairs().into_owned().collect()
    }

    fn get<'a>(pairs: &'a [(String, String)], name: &str) -> Option<&'a str> {
        pairs.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }

    #[test]
    fn authorization_request_carries_pkce_and_state() {
        let pending = start_authorization(&config(), false).unwrap();
        assert!(pending.url.starts_with("https://tresso.test/oauth/authorize?"));
        let pairs = query(&pending.url);
        assert_eq!(get(&pairs, "response_type"), Some("code"));
        assert_eq!(get(&pairs, "client_id"), Some("desktop"));
        assert_eq!(get(&pairs, "redirect_uri"), Some("tresso://auth/callback"));
        assert_eq!(get(&pairs, "state"), Some(pending.state.as_str()));
        assert_eq!(get(&pairs, "code_challenge_method"), Some("S256"));
        assert_eq!(get(&pairs, "code_challenge"), Some(pkce::code_challenge(&pending.code_verifier).as_str()));
        assert_eq!(get(&pairs, "scope"), Some(USER_SCOPES.join(" ").as_str()));
        assert_eq!(get(&pairs, "prompt"), None);
        // The verifier itself never leaves the device before the exchange.
        assert!(!pending.url.contains(&pending.code_verifier));
    }

    #[test]
    fn prompt_login_after_a_sign_out() {
        let pending = start_authorization(&config(), true).unwrap();
        assert_eq!(get(&query(&pending.url), "prompt"), Some("login"));
    }

    #[test]
    fn follows_a_separate_sign_in_address() {
        let mut config = config();
        config.authorize_url = Some("https://signin.tresso.test/oauth/authorize".into());
        let pending = start_authorization(&config, false).unwrap();
        assert!(pending.url.starts_with("https://signin.tresso.test/oauth/authorize?"));
    }

    #[test]
    fn callback_gives_the_code() {
        assert_eq!(parse_callback("tresso://auth/callback?code=abc&state=s1", "s1").unwrap(), "abc");
    }

    #[test]
    fn callback_with_another_state_is_refused() {
        let error = parse_callback("tresso://auth/callback?code=abc&state=other", "s1").unwrap_err();
        assert_eq!(error.code.as_deref(), Some("invalid_state"));
    }

    #[test]
    fn callback_error_is_the_servers() {
        let error =
            parse_callback("tresso://auth/callback?error=access_denied&error_description=No+thanks&state=s1", "s1")
                .unwrap_err();
        assert_eq!(error.code.as_deref(), Some("access_denied"));
        assert_eq!(error.message, "No thanks");
    }

    #[test]
    fn callback_without_code_is_refused() {
        let error = parse_callback("tresso://auth/callback?state=s1", "s1").unwrap_err();
        assert_eq!(error.code.as_deref(), Some("invalid_response"));
    }

    #[test]
    fn exchange_sends_the_verifier() {
        let request = exchange_request(&config(), "the-code", "the-verifier");
        assert_eq!(request.url, "https://tresso.test/oauth/token");
        assert_eq!(request.header("content-type"), Some("application/x-www-form-urlencoded"));
        let form = request.form();
        assert_eq!(get(&form, "grant_type"), Some("authorization_code"));
        assert_eq!(get(&form, "code"), Some("the-code"));
        assert_eq!(get(&form, "code_verifier"), Some("the-verifier"));
        assert_eq!(get(&form, "client_id"), Some("desktop"));
        assert_eq!(get(&form, "redirect_uri"), Some("tresso://auth/callback"));
    }

    #[test]
    fn token_answer_counts_expiry_from_now() {
        let response = HttpResponse {
            status: 200,
            body: br#"{"token_type":"Bearer","access_token":"a","refresh_token":"r","expires_in":3600}"#.to_vec(),
        };
        let tokens = read_token_response(&response, 1_000).unwrap();
        assert_eq!(tokens.expires_at, 3_601_000);
        assert_eq!(tokens.refresh_token.as_deref(), Some("r"));
    }

    #[test]
    fn error_answer_keeps_code_and_words() {
        let response = HttpResponse {
            status: 400,
            body: br#"{"error":"invalid_grant","error_description":"The refresh token is invalid."}"#.to_vec(),
        };
        let error = read_token_response(&response, 0).unwrap_err();
        assert_eq!(error.code.as_deref(), Some("invalid_grant"));
        assert!(refresh_refusal_ends_session(&error));
    }

    #[test]
    fn a_server_error_does_not_end_the_session() {
        let response = HttpResponse { status: 503, body: b"<html>busy</html>".to_vec() };
        let error = read_token_response(&response, 0).unwrap_err();
        assert_eq!(error.code, None);
        assert!(!refresh_refusal_ends_session(&error));
        let other = OAuthError::new("slow down", Some("temporarily_unavailable"));
        assert!(!refresh_refusal_ends_session(&other));
    }

    #[test]
    fn every_session_ending_code() {
        for code in ["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client"] {
            assert!(refresh_refusal_ends_session(&OAuthError::new("x", Some(code))), "{code}");
        }
    }
}
