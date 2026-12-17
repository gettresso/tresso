//! The token set of a sign-in, as kept in the secure store.

use serde::{Deserialize, Serialize};

/// How long before the access token expires the core renews it, so a request does not leave with a token that
/// expires on the way. The same 30 seconds as the web and phone apps (`REFRESH_MARGIN_MS`), so a shared conformance
/// case holds for every client.
pub const REFRESH_MARGIN_MS: i64 = 30_000;

/// The tokens of a sign-in, and who they belong to once the server said so.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenSet {
    /// The bearer token for the API.
    pub access_token: String,
    /// The token that renews it; rotates on every refresh.
    pub refresh_token: Option<String>,
    /// When the access token expires, in epoch milliseconds.
    pub expires_at: i64,
    /// The user the server confirmed for these tokens (`GET /api/v1/me`); `None` until it did. A refresh carries it
    /// over, a new sign-in starts without it.
    #[serde(default)]
    pub user_id: Option<String>,
    /// The API these tokens belong to (without a trailing slash). A session for another address does not use them,
    /// so a changed server address never carries the bearer token to another host. `None` in a set kept before this
    /// field existed, which then counts as belonging to no server.
    #[serde(default)]
    pub api_url: Option<String>,
}

impl TokenSet {
    /// Whether the access token should be renewed before it is used at `now_ms`.
    pub fn needs_refresh(&self, now_ms: i64) -> bool {
        self.expires_at - REFRESH_MARGIN_MS <= now_ms
    }
}

/// Never the tokens themselves in a debug form.
impl std::fmt::Debug for TokenSet {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenSet")
            .field("access_token", &"[redacted]")
            .field("refresh_token", &self.refresh_token.as_ref().map(|_| "[redacted]"))
            .field("expires_at", &self.expires_at)
            .field("user_id", &self.user_id)
            .field("api_url", &self.api_url)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_form_hides_the_tokens() {
        let tokens = TokenSet {
            access_token: "secret-access".into(),
            refresh_token: Some("secret-refresh".into()),
            expires_at: 1,
            user_id: None,
            api_url: None,
        };
        let shown = format!("{tokens:?}");
        assert!(!shown.contains("secret"));
    }

    #[test]
    fn keeps_the_stored_shape() {
        let json =
            r#"{"accessToken":"a","refreshToken":"r","expiresAt":5,"userId":"u","apiUrl":"https://tresso.test"}"#;
        let tokens: TokenSet = serde_json::from_str(json).unwrap();
        assert_eq!(tokens.user_id.as_deref(), Some("u"));
        assert_eq!(serde_json::to_string(&tokens).unwrap(), json);
    }

    #[test]
    fn renews_thirty_seconds_before_expiry() {
        let tokens = TokenSet {
            access_token: "a".into(),
            refresh_token: None,
            expires_at: 100_000,
            user_id: None,
            api_url: None,
        };
        assert!(!tokens.needs_refresh(69_999));
        assert!(tokens.needs_refresh(70_000));
    }
}
