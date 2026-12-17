//! A sign-in and its tokens, by the rules every Tresso client keeps (docs/ARCHITECTURE.md, section 3.2):
//!
//! - The access token is renewed before it expires, one refresh at a time: refresh tokens rotate, so a second refresh
//!   with the same token would be refused.
//! - Only an `invalid_grant`, `invalid_request`, `invalid_client` or `unauthorized_client` answer of the token
//!   endpoint, or a 401 from the API that a refresh and one retry do not cure, ends the session. A network error, a
//!   timeout or a 5xx keeps the tokens.
//! - When a refresh answer was lost (no answer, not an error answer) the core asks once more after 2 seconds: the
//!   server answers the old refresh token with the same new pair for 30 seconds.
//! - A refresh that finishes after a sign-out never signs the user back in.
//! - Signing out leaves a mark first, forgets the tokens, then revokes the refresh token at the server, best effort
//!   within 5 seconds. While the mark is there the next sign-in asks for the password again (`prompt=login`).

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::clock::Clock;
use crate::error::CoreError;
use crate::http::{self, HttpClient, HttpRequest, HttpResponse, Method, REQUEST_TIMEOUT, TransportError};
use crate::oauth::{self, OAuthConfig, PendingAuthorization};
use crate::store::{SIGNED_OUT_KEY, SecureStore, TOKENS_KEY};
use crate::tokens::TokenSet;

/// How long after a lost refresh answer the core asks once more.
pub const LOST_ANSWER_RETRY_DELAY: Duration = Duration::from_secs(2);

/// How long a sign-out waits for the server to revoke the refresh token.
pub const REVOKE_TIMEOUT: Duration = Duration::from_secs(5);

/// Where the sign-in stands, as the app shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionState {
    /// No one is signed in, or the user signed out.
    SignedOut,
    /// Signed in; `user_id` once the server confirmed who.
    SignedIn {
        /// The user the server confirmed, when it did.
        user_id: Option<String>,
    },
    /// The server ended the sign-in. The app asks the user to sign in again.
    Expired,
}

/// Hears every change of [`SessionState`]. Called on whatever thread the change happened on.
pub trait SessionListener: Send + Sync {
    /// The sign-in changed.
    fn session_changed(&self, state: SessionState);
}

/// What a completed sign-in left behind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedIn {
    /// The user the server confirmed, when `/api/v1/me` answered.
    pub user_id: Option<String>,
    /// Whether the secure store took the tokens. When it did not, the sign-in lasts only until the app quits, and the
    /// app says so instead of failing quietly.
    pub kept: bool,
}

#[derive(Default)]
struct Inner {
    tokens: Option<TokenSet>,
    pending: Option<PendingAuthorization>,
    /// Bumped by every sign-in, sign-out and ended session, so work that began before one does not act after it.
    generation: u64,
}

/// One sign-in to one Tresso server.
pub struct Session {
    config: OAuthConfig,
    http: Arc<dyn HttpClient>,
    store: Arc<dyn SecureStore>,
    clock: Arc<dyn Clock>,
    listener: Option<Arc<dyn SessionListener>>,
    inner: Mutex<Inner>,
    /// Held for the whole of a refresh, so there is only ever one.
    refresh_gate: tokio::sync::Mutex<()>,
}

#[derive(Deserialize)]
struct Me {
    id: String,
}

impl Session {
    /// A session with nothing loaded yet; call [`Session::restore`] next.
    pub fn new(
        config: OAuthConfig,
        http: Arc<dyn HttpClient>,
        store: Arc<dyn SecureStore>,
        clock: Arc<dyn Clock>,
        listener: Option<Arc<dyn SessionListener>>,
    ) -> Self {
        Self {
            config,
            http,
            store,
            clock,
            listener,
            inner: Mutex::default(),
            refresh_gate: tokio::sync::Mutex::new(()),
        }
    }

    /// The configuration this session signs in with.
    pub fn config(&self) -> &OAuthConfig {
        &self.config
    }

    /// Loads the sign-in the secure store holds. A value that cannot be read counts as no sign-in.
    ///
    /// # Errors
    ///
    /// When the store refused.
    pub fn restore(&self) -> Result<SessionState, CoreError> {
        let stored = self.store.load(TOKENS_KEY).map_err(|error| CoreError::Storage(error.0))?;
        let tokens = stored.and_then(|json| serde_json::from_str::<TokenSet>(&json).ok());
        let state = match &tokens {
            Some(tokens) => SessionState::SignedIn { user_id: tokens.user_id.clone() },
            None => SessionState::SignedOut,
        };
        let mut inner = self.lock();
        inner.tokens = tokens;
        inner.generation += 1;
        Ok(state)
    }

    /// Where the sign-in stands now.
    pub fn state(&self) -> SessionState {
        match &self.lock().tokens {
            Some(tokens) => SessionState::SignedIn { user_id: tokens.user_id.clone() },
            None => SessionState::SignedOut,
        }
    }

    /// Starts a sign-in and returns the authorization page to open in the system's authentication browser. A sign-in
    /// that was under way is replaced: whichever page the user finishes in last decides.
    ///
    /// # Errors
    ///
    /// When the server address is not a URL.
    pub fn begin_sign_in(&self) -> Result<String, CoreError> {
        // After a sign-out the password is asked for again; when the store cannot say, it is asked too.
        let prompt_login = !matches!(self.store.load(SIGNED_OUT_KEY), Ok(None));
        let pending = oauth::start_authorization(&self.config, prompt_login)?;
        let url = pending.url.clone();
        self.lock().pending = Some(pending);
        Ok(url)
    }

    /// Completes the sign-in with the address the browser came back to: exchanges the code with its PKCE verifier,
    /// asks the server who signed in and keeps the tokens.
    ///
    /// # Errors
    ///
    /// [`CoreError::NoSignInUnderWay`] for an answer no sign-in waits for; an OAuth error for a refused or
    /// mismatched answer (a mismatched state leaves the sign-in under way, so the right tab can still finish it); a
    /// transport error when the token endpoint did not answer.
    pub async fn complete_sign_in(&self, callback_url: &str) -> Result<SignedIn, CoreError> {
        let pending = self.lock().pending.clone().ok_or(CoreError::NoSignInUnderWay)?;
        let code = oauth::parse_callback(callback_url, &pending.state)?;
        {
            let mut inner = self.lock();
            if inner.pending.as_ref().map(|p| &p.state) != Some(&pending.state) {
                return Err(CoreError::NoSignInUnderWay);
            }
            inner.pending = None;
        }

        let request = oauth::exchange_request(&self.config, &code, &pending.code_verifier);
        let response = self.send(request).await?;
        let mut tokens = oauth::read_token_response(&response, self.clock.now_ms())?;
        tokens.user_id = self.who_is(&tokens.access_token).await;

        let kept = self.keep(&tokens);
        if kept {
            // Cleared only once the new sign-in is kept, so a sign-in cut off here still asks for the password.
            let _ = self.store.remove(SIGNED_OUT_KEY);
        }
        let user_id = tokens.user_id.clone();
        {
            let mut inner = self.lock();
            inner.tokens = Some(tokens);
            inner.generation += 1;
        }
        self.notify(SessionState::SignedIn { user_id: user_id.clone() });
        Ok(SignedIn { user_id, kept })
    }

    /// Signs out: leaves the mark that asks for the password next time, forgets the tokens and tells the listener,
    /// then revokes the refresh token at the server (best effort, at most [`REVOKE_TIMEOUT`]). An unreachable server
    /// does not keep anyone signed in.
    pub async fn sign_out(&self) {
        let tokens = {
            let mut inner = self.lock();
            inner.pending = None;
            inner.generation += 1;
            inner.tokens.take()
        };
        let _ = self.store.save(SIGNED_OUT_KEY, "1");
        let _ = self.store.remove(TOKENS_KEY);
        self.notify(SessionState::SignedOut);
        if let Some(refresh_token) = tokens.and_then(|tokens| tokens.refresh_token) {
            let request = oauth::revoke_request(&self.config, &refresh_token);
            let _ = http::send_with_timeout(self.http.as_ref(), request, REVOKE_TIMEOUT).await;
        }
    }

    /// GETs an API path (such as `/api/v1/mail-accounts`) with the access token, renewing it first when it is about to
    /// expire, and once more after a 401.
    ///
    /// # Errors
    ///
    /// [`CoreError::NotSignedIn`], [`CoreError::SessionEnded`] when the server ended the sign-in, a transport error,
    /// or [`CoreError::Server`] for any status outside 2xx.
    pub async fn get(&self, path_and_query: &str) -> Result<HttpResponse, CoreError> {
        let (token, generation) = self.valid_access_token().await?;
        let response = self.send(self.api_get(path_and_query, &token)).await?;
        if response.status != 401 {
            return Self::successful(response);
        }
        let (token, generation) = self.refresh_from(&token, generation).await?;
        let response = self.send(self.api_get(path_and_query, &token)).await?;
        if response.status == 401 {
            self.end_session(generation);
            return Err(CoreError::SessionEnded);
        }
        Self::successful(response)
    }

    /// GETs an API path and reads the JSON answer.
    ///
    /// # Errors
    ///
    /// As [`Session::get`], and [`CoreError::InvalidAnswer`] for a body that is not the expected JSON.
    pub async fn get_json<T: DeserializeOwned>(&self, path_and_query: &str) -> Result<T, CoreError> {
        let response = self.get(path_and_query).await?;
        serde_json::from_slice(&response.body).map_err(|error| CoreError::InvalidAnswer(error.to_string()))
    }

    fn successful(response: HttpResponse) -> Result<HttpResponse, CoreError> {
        if (200..300).contains(&response.status) {
            Ok(response)
        } else {
            Err(CoreError::Server { status: response.status })
        }
    }

    /// The access token to use now, renewed first when it is about to expire, and the generation it belongs to.
    async fn valid_access_token(&self) -> Result<(String, u64), CoreError> {
        let (tokens, generation) = self.current()?;
        if tokens.needs_refresh(self.clock.now_ms()) {
            self.refresh_from(&tokens.access_token, generation).await
        } else {
            Ok((tokens.access_token, generation))
        }
    }

    /// Renews the tokens, unless another refresh replaced `stale_access` while this one waited its turn.
    async fn refresh_from(&self, stale_access: &str, generation: u64) -> Result<(String, u64), CoreError> {
        let _gate = self.refresh_gate.lock().await;
        let (tokens, current_generation) = self.current()?;
        if current_generation != generation {
            // A sign-out or a new sign-in came in between: the request began under another sign-in.
            return Err(CoreError::NotSignedIn);
        }
        if tokens.access_token != stale_access && !tokens.needs_refresh(self.clock.now_ms()) {
            return Ok((tokens.access_token, generation));
        }
        let Some(refresh_token) = tokens.refresh_token.clone() else {
            self.end_session(generation);
            return Err(CoreError::SessionEnded);
        };

        let request = oauth::refresh_request(&self.config, &refresh_token);
        let response = match self.send(request.clone()).await {
            Ok(response) => response,
            Err(_) => {
                // The answer was lost, and the server may have rotated the token already: it answers the old one with
                // the same new pair for 30 seconds.
                tokio::time::sleep(LOST_ANSWER_RETRY_DELAY).await;
                self.send(request).await?
            }
        };

        match oauth::read_token_response(&response, self.clock.now_ms()) {
            Ok(mut renewed) => {
                renewed.user_id = tokens.user_id.clone();
                if self.lock().generation != generation {
                    return Err(CoreError::NotSignedIn);
                }
                // Kept before it is used: the old refresh token is dead from now on.
                self.keep(&renewed);
                let mut inner = self.lock();
                if inner.generation != generation {
                    // Signed out while the store saved: the sign-out removed its entry, so remove this one too.
                    drop(inner);
                    let _ = self.store.remove(TOKENS_KEY);
                    return Err(CoreError::NotSignedIn);
                }
                let access = renewed.access_token.clone();
                inner.tokens = Some(renewed);
                Ok((access, generation))
            }
            Err(error) if oauth::refresh_refusal_ends_session(&error) => {
                self.end_session(generation);
                Err(CoreError::SessionEnded)
            }
            Err(error) => Err(error.into()),
        }
    }

    /// Ends the sign-in the server refused, if it is still the one of `generation`.
    fn end_session(&self, generation: u64) {
        {
            let mut inner = self.lock();
            if inner.generation != generation || inner.tokens.is_none() {
                return;
            }
            inner.tokens = None;
            inner.generation += 1;
        }
        let _ = self.store.remove(TOKENS_KEY);
        self.notify(SessionState::Expired);
    }

    /// Asks the server who the token belongs to. `None` when it does not say now; the app asks again later.
    async fn who_is(&self, access_token: &str) -> Option<String> {
        let response = self.send(self.api_get("/api/v1/me", access_token)).await.ok()?;
        if response.status != 200 {
            return None;
        }
        serde_json::from_slice::<Me>(&response.body).ok().map(|me| me.id)
    }

    /// Saves the tokens in the secure store; whether it took them.
    fn keep(&self, tokens: &TokenSet) -> bool {
        match serde_json::to_string(tokens) {
            Ok(json) => self.store.save(TOKENS_KEY, &json).is_ok(),
            Err(_) => false,
        }
    }

    fn api_get(&self, path_and_query: &str, access_token: &str) -> HttpRequest {
        HttpRequest {
            method: Method::Get,
            url: format!("{}{}", self.config.api_base(), path_and_query),
            headers: vec![
                ("Accept".into(), "application/json".into()),
                ("Authorization".into(), format!("Bearer {access_token}")),
            ],
            body: None,
        }
    }

    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        http::send_with_timeout(self.http.as_ref(), request, REQUEST_TIMEOUT).await
    }

    fn current(&self) -> Result<(TokenSet, u64), CoreError> {
        let inner = self.lock();
        inner.tokens.clone().map(|tokens| (tokens, inner.generation)).ok_or(CoreError::NotSignedIn)
    }

    fn notify(&self, state: SessionState) {
        if let Some(listener) = &self.listener {
            listener.session_changed(state);
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic while holding the lock leaves plain data behind; keep going with it.
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests;
