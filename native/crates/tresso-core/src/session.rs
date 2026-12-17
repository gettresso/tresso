//! A sign-in and its tokens, by the rules every Tresso client keeps (docs/ARCHITECTURE.md, section 3.2):
//!
//! - The access token is renewed before it expires, one refresh at a time: refresh tokens rotate, so a second refresh
//!   with the same token would be refused.
//! - Only an `invalid_grant`, `invalid_request`, `invalid_client` or `unauthorized_client` answer of the token
//!   endpoint, or a 401 from the API that a refresh and one retry do not cure, ends the session. A network error, a
//!   timeout or a 5xx keeps the tokens.
//! - When a refresh answer was lost (no answer, not an error answer) the core asks once more after 2 seconds: the
//!   server answers the old refresh token with the same new pair for 30 seconds.
//! - Nothing that began under one sign-in acts after it ended: an API answer that arrives after a sign-out is dropped,
//!   and a refresh that finishes after one is not kept but revoked.
//! - Signing out leaves a mark first, forgets the tokens, then revokes the refresh token at the server, best effort
//!   within 5 seconds. While the mark is there no stored tokens are used: a sign-out that was cut off (or whose
//!   keychain removal failed) is finished at the next start. The next sign-in asks for the password again
//!   (`prompt=login`).
//! - Writes of the sign-in to the secure store happen one at a time, each under the sign-in it belongs to, so a late
//!   refresh never overwrites or removes a newer sign-in.
//! - Stored tokens belong to one API address; a session for another address does not use them.

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::error::CoreError;
use crate::http::{self, API_TIMEOUT, HttpRequest, HttpResponse, Method, TOKEN_TIMEOUT, TransportError};
use crate::oauth::{self, OAuthConfig, PendingAuthorization};
use crate::platform::{MaybeSendSync, Platform};
use crate::store::{SIGNED_OUT_KEY, StoreError, TOKENS_KEY};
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

/// Hears every change of [`SessionState`], and the secure store refusing. Called on whatever thread the change
/// happened on.
pub trait SessionListener: MaybeSendSync {
    /// The sign-in changed.
    fn session_changed(&self, state: SessionState);

    /// The secure store did not keep or remove the sign-in. `message` says, in words to show, what that means for the
    /// user; the sign-in itself goes on as it was. A sign-in that is not kept is reported by
    /// [`SignedIn::kept`] instead.
    fn storage_failed(&self, message: String);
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

/// One sign-in, from the moment it began to the moment it ended. Work that reads several pages holds on to it, so
/// all of them come from the same sign-in ([`Session::get_json_for`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SignInId(u64);

/// What the user is told when the store refused.
const NOT_KEPT_AFTER_REFRESH: &str = "Your sign-in was renewed, but the keychain did not keep it, so you will be asked to sign in again after Tresso quits.";
const NOT_REMOVED_AFTER_SIGN_OUT: &str =
    "You are signed out here, but the sign-in could not be removed from the keychain. It is removed at the next start.";
const NOT_REMOVED_AFTER_EXPIRY: &str = "Your sign-in has expired, but it could not be removed from the keychain.";

#[derive(Default)]
struct Inner {
    tokens: Option<TokenSet>,
    pending: Option<PendingAuthorization>,
    /// Bumped by every restore, sign-in, sign-out and ended session, so work that began before one does not act after
    /// it. Only ever bumped while `store_gate` is held.
    generation: u64,
}

/// One sign-in to one Tresso server.
pub struct Session {
    config: OAuthConfig,
    platform: Platform,
    listener: Option<std::sync::Arc<dyn SessionListener>>,
    inner: Mutex<Inner>,
    /// Held for the whole of a refresh, so there is only ever one.
    refresh_gate: tokio::sync::Mutex<()>,
    /// Held while the sign-in is written to the secure store (and the generation changes), so writes happen one at a
    /// time and each under the sign-in it belongs to. Taken after `refresh_gate` when both are needed.
    store_gate: tokio::sync::Mutex<()>,
}

#[derive(Deserialize)]
struct Me {
    id: String,
}

impl Session {
    /// A session with nothing loaded yet; call [`Session::restore`] next.
    pub fn new(config: OAuthConfig, platform: Platform, listener: Option<std::sync::Arc<dyn SessionListener>>) -> Self {
        Self {
            config,
            platform,
            listener,
            inner: Mutex::default(),
            refresh_gate: tokio::sync::Mutex::new(()),
            store_gate: tokio::sync::Mutex::new(()),
        }
    }

    /// The configuration this session signs in with.
    pub fn config(&self) -> &OAuthConfig {
        &self.config
    }

    /// Loads the sign-in the secure store holds. A value that cannot be read, or tokens of another API address, count
    /// as no sign-in. When a sign-out left its mark, stored tokens are not used: the sign-out is finished (the tokens
    /// removed and revoked, at most [`REVOKE_TIMEOUT`]) and the state is signed out.
    ///
    /// # Errors
    ///
    /// When the store refused to load.
    pub async fn restore(&self) -> Result<SessionState, CoreError> {
        let writes = self.store_gate.lock().await;
        let store = &self.platform.store;
        let signed_out = store.load(SIGNED_OUT_KEY).await.map_err(storage)?.is_some();
        let stored = store.load(TOKENS_KEY).await.map_err(storage)?;
        let stored = stored.and_then(|json| serde_json::from_str::<TokenSet>(&json).ok());
        let (tokens, leftover) = match stored {
            Some(tokens) if signed_out => (None, Some(tokens)),
            Some(tokens) if tokens.api_url.as_deref() == Some(self.config.api_base()) => (Some(tokens), None),
            _ => (None, None),
        };
        let state = match &tokens {
            Some(tokens) => SessionState::SignedIn { user_id: tokens.user_id.clone() },
            None => SessionState::SignedOut,
        };
        {
            let mut inner = self.lock();
            inner.tokens = tokens;
            inner.generation += 1;
        }
        if let Some(leftover) = leftover {
            let removed = store.remove(TOKENS_KEY).await;
            drop(writes);
            if removed.is_err() {
                self.storage_failed(NOT_REMOVED_AFTER_SIGN_OUT);
            }
            // Revoked only at the server it came from: another server's refresh token never leaves for this one.
            if leftover.api_url.as_deref() == Some(self.config.api_base()) {
                self.revoke(leftover.refresh_token).await;
            }
        }
        Ok(state)
    }

    /// Where the sign-in stands now.
    pub fn state(&self) -> SessionState {
        match &self.lock().tokens {
            Some(tokens) => SessionState::SignedIn { user_id: tokens.user_id.clone() },
            None => SessionState::SignedOut,
        }
    }

    /// The sign-in that is there now, for work that reads several pages under it.
    ///
    /// # Errors
    ///
    /// [`CoreError::NotSignedIn`].
    pub fn current_sign_in(&self) -> Result<SignInId, CoreError> {
        self.current().map(|(_, generation)| SignInId(generation))
    }

    /// Starts a sign-in and returns the authorization page to open in the system's authentication browser. A sign-in
    /// that was under way is replaced: whichever page the user finishes in last decides.
    ///
    /// # Errors
    ///
    /// When the server address is not a URL.
    pub async fn begin_sign_in(&self) -> Result<String, CoreError> {
        // After a sign-out the password is asked for again; when the store cannot say, it is asked too.
        let prompt_login = !matches!(self.platform.store.load(SIGNED_OUT_KEY).await, Ok(None));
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
    /// [`CoreError::NoSignInUnderWay`] for an answer no sign-in waits for, or when a sign-out came in while the code
    /// was exchanged; an OAuth error for a refused or mismatched answer (a mismatched state leaves the sign-in under
    /// way, so the right tab can still finish it); a transport error when the token endpoint did not answer.
    pub async fn complete_sign_in(&self, callback_url: &str) -> Result<SignedIn, CoreError> {
        let pending = self.lock().pending.clone().ok_or(CoreError::NoSignInUnderWay)?;
        let code = oauth::parse_callback(callback_url, &pending.state)?;
        let generation = {
            let mut inner = self.lock();
            if inner.pending.as_ref().map(|p| &p.state) != Some(&pending.state) {
                return Err(CoreError::NoSignInUnderWay);
            }
            inner.pending = None;
            inner.generation
        };

        let request = oauth::exchange_request(&self.config, &code, &pending.code_verifier);
        let response = self.send_token(request).await?;
        let mut tokens = oauth::read_token_response(&response, self.platform.clock.now_ms())?;
        tokens.api_url = Some(self.config.api_base().to_owned());

        // Kept before the server is asked who signed in, as the phone app does (`session.ts` saves right after the
        // exchange): an app that quits while `/me` is under way leaves a stored sign-in, not a valid refresh token
        // that is neither kept nor revoked.
        let writes = self.store_gate.lock().await;
        if self.lock().generation != generation {
            // Signed out (or signed in again elsewhere) while the code was exchanged: this sign-in was called off.
            drop(writes);
            self.revoke(tokens.refresh_token).await;
            return Err(CoreError::NoSignInUnderWay);
        }
        // The mark is cleared only once the new sign-in is kept, so a sign-in cut off here still asks for the
        // password. A mark that stays would end this sign-in at the next start, so then it does not count as kept.
        let mut kept = self.keep(&tokens).await && self.platform.store.remove(SIGNED_OUT_KEY).await.is_ok();
        let access_token = tokens.access_token.clone();
        let generation = {
            let mut inner = self.lock();
            inner.tokens = Some(tokens);
            inner.generation += 1;
            inner.generation
        };
        drop(writes);

        let user_id = self.who_is(&access_token).await;
        let writes = self.store_gate.lock().await;
        let confirmed = {
            let mut inner = self.lock();
            let same = inner.generation == generation;
            match inner.tokens.as_mut() {
                // Still this sign-in (a refresh meanwhile keeps the generation and carries the user over).
                Some(current) if same => {
                    if user_id.is_some() {
                        current.user_id.clone_from(&user_id);
                        Some(Some(current.clone()))
                    } else {
                        Some(None)
                    }
                }
                _ => None,
            }
        };
        match confirmed {
            Some(Some(current)) => kept = self.keep(&current).await && kept,
            Some(None) => {}
            // Signed out (or signed in again) while `/me` was asked: that sign-out took care of these tokens.
            None => return Err(CoreError::NoSignInUnderWay),
        }
        drop(writes);
        self.notify(SessionState::SignedIn { user_id: user_id.clone() });
        Ok(SignedIn { user_id, kept })
    }

    /// Signs out: leaves the mark that asks for the password next time, forgets the tokens and tells the listener,
    /// then revokes the refresh token at the server (best effort, at most [`REVOKE_TIMEOUT`]). An unreachable server
    /// does not keep anyone signed in, and neither does a keychain that will not remove the tokens: the mark makes the
    /// next start finish the sign-out.
    pub async fn sign_out(&self) {
        let writes = self.store_gate.lock().await;
        let tokens = {
            let mut inner = self.lock();
            inner.pending = None;
            inner.generation += 1;
            inner.tokens.take()
        };
        let marked = self.platform.store.save(SIGNED_OUT_KEY, "1").await;
        let removed = self.platform.store.remove(TOKENS_KEY).await;
        drop(writes);
        self.notify(SessionState::SignedOut);
        if removed.is_err() {
            if marked.is_ok() {
                self.storage_failed(NOT_REMOVED_AFTER_SIGN_OUT);
            } else {
                self.storage_failed(
                    "You are signed out here, but the keychain refused to remove the sign-in. Remove the Tresso \
                     item in Keychain Access to be sure.",
                );
            }
        }
        if let Some(tokens) = tokens {
            self.revoke(tokens.refresh_token).await;
        }
    }

    /// GETs an API path (such as `/api/v1/mail-accounts`) with the access token, renewing it first when it is about to
    /// expire, and once more after a 401.
    ///
    /// # Errors
    ///
    /// [`CoreError::NotSignedIn`] (also when the sign-in ended while the request was out: its answer is dropped),
    /// [`CoreError::SessionEnded`] when the server ended the sign-in, a transport error, or [`CoreError::Server`] for
    /// any status outside 2xx.
    pub async fn get(&self, path_and_query: &str) -> Result<HttpResponse, CoreError> {
        self.get_under(None, path_and_query).await
    }

    /// As [`Session::get`], under the given sign-in only: [`CoreError::NotSignedIn`] when another one is there now.
    ///
    /// # Errors
    ///
    /// As [`Session::get`].
    pub async fn get_for(&self, sign_in: SignInId, path_and_query: &str) -> Result<HttpResponse, CoreError> {
        self.get_under(Some(sign_in.0), path_and_query).await
    }

    /// GETs an API path and reads the JSON answer.
    ///
    /// # Errors
    ///
    /// As [`Session::get`], and [`CoreError::InvalidAnswer`] for a body that is not the expected JSON.
    pub async fn get_json<T: DeserializeOwned>(&self, path_and_query: &str) -> Result<T, CoreError> {
        Self::read_json(&self.get(path_and_query).await?)
    }

    /// As [`Session::get_json`], under the given sign-in only.
    ///
    /// # Errors
    ///
    /// As [`Session::get_json`].
    pub async fn get_json_for<T: DeserializeOwned>(
        &self,
        sign_in: SignInId,
        path_and_query: &str,
    ) -> Result<T, CoreError> {
        Self::read_json(&self.get_for(sign_in, path_and_query).await?)
    }

    fn read_json<T: DeserializeOwned>(response: &HttpResponse) -> Result<T, CoreError> {
        serde_json::from_slice(&response.body).map_err(|_| CoreError::InvalidAnswer)
    }

    async fn get_under(&self, expected: Option<u64>, path_and_query: &str) -> Result<HttpResponse, CoreError> {
        let (token, generation) = self.valid_access_token(expected).await?;
        let response = self.send_api(self.api_get(path_and_query, &token)).await?;
        self.still(generation)?;
        if response.status != 401 {
            return Self::successful(response);
        }
        let (token, generation) = self.refresh_from(&token, generation).await?;
        let response = self.send_api(self.api_get(path_and_query, &token)).await?;
        self.still(generation)?;
        if response.status == 401 {
            self.end_session(generation).await;
            return Err(CoreError::SessionEnded);
        }
        Self::successful(response)
    }

    fn successful(response: HttpResponse) -> Result<HttpResponse, CoreError> {
        if (200..300).contains(&response.status) {
            Ok(response)
        } else {
            Err(CoreError::Server { status: response.status })
        }
    }

    /// The access token to use now, renewed first when it is about to expire, and the generation it belongs to.
    async fn valid_access_token(&self, expected: Option<u64>) -> Result<(String, u64), CoreError> {
        let (tokens, generation) = self.current()?;
        if expected.is_some_and(|expected| expected != generation) {
            return Err(CoreError::NotSignedIn);
        }
        if tokens.needs_refresh(self.platform.clock.now_ms()) {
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
        if tokens.access_token != stale_access && !tokens.needs_refresh(self.platform.clock.now_ms()) {
            return Ok((tokens.access_token, generation));
        }
        let Some(refresh_token) = tokens.refresh_token.clone() else {
            self.end_session(generation).await;
            return Err(CoreError::SessionEnded);
        };

        let request = oauth::refresh_request(&self.config, &refresh_token);
        let response = match self.send_token(request.clone()).await {
            Ok(response) => response,
            Err(first) => {
                // The answer was lost, and the server may have rotated the token already: it answers the old one with
                // the same new pair for 30 seconds. Not when the sign-in ended meanwhile.
                self.still(generation)?;
                self.platform.timer.sleep(LOST_ANSWER_RETRY_DELAY).await;
                self.still(generation)?;
                match self.send_token(request).await {
                    Ok(response) => response,
                    Err(_) if self.still(generation).is_err() => return Err(CoreError::NotSignedIn),
                    Err(_) => return Err(first.into()),
                }
            }
        };

        match oauth::read_token_response(&response, self.platform.clock.now_ms()) {
            Ok(mut renewed) => {
                renewed.user_id = tokens.user_id.clone();
                renewed.api_url = Some(self.config.api_base().to_owned());
                let writes = self.store_gate.lock().await;
                if self.still(generation).is_err() {
                    // The sign-in ended while this was under way: the new refresh token is not kept, so it should
                    // not stay valid at the server either.
                    drop(writes);
                    self.revoke(renewed.refresh_token).await;
                    return Err(CoreError::NotSignedIn);
                }
                // Kept before it is used: the old refresh token is dead from now on. The generation cannot change
                // while `store_gate` is held.
                let kept = self.keep(&renewed).await;
                let access = renewed.access_token.clone();
                self.lock().tokens = Some(renewed);
                drop(writes);
                if !kept {
                    self.storage_failed(NOT_KEPT_AFTER_REFRESH);
                }
                Ok((access, generation))
            }
            Err(_) if self.still(generation).is_err() => Err(CoreError::NotSignedIn),
            Err(error) if oauth::refresh_refusal_ends_session(&error) => {
                self.end_session(generation).await;
                Err(CoreError::SessionEnded)
            }
            Err(error) => Err(error.into()),
        }
    }

    /// Ends the sign-in the server refused, if it is still the one of `generation`.
    async fn end_session(&self, generation: u64) {
        let writes = self.store_gate.lock().await;
        {
            let mut inner = self.lock();
            if inner.generation != generation || inner.tokens.is_none() {
                return;
            }
            inner.tokens = None;
            inner.generation += 1;
        }
        let removed = self.platform.store.remove(TOKENS_KEY).await;
        drop(writes);
        self.notify(SessionState::Expired);
        if removed.is_err() {
            self.storage_failed(NOT_REMOVED_AFTER_EXPIRY);
        }
    }

    /// Asks the server who the token belongs to. `None` when it does not say now; the app asks again later.
    async fn who_is(&self, access_token: &str) -> Option<String> {
        let response = self.send_api(self.api_get("/api/v1/me", access_token)).await.ok()?;
        if response.status != 200 {
            return None;
        }
        serde_json::from_slice::<Me>(&response.body).ok().map(|me| me.id)
    }

    /// Saves the tokens in the secure store; whether it took them. Called with `store_gate` held.
    async fn keep(&self, tokens: &TokenSet) -> bool {
        match serde_json::to_string(tokens) {
            Ok(json) => self.platform.store.save(TOKENS_KEY, &json).await.is_ok(),
            Err(_) => false,
        }
    }

    /// Revokes a refresh token at the server, best effort within [`REVOKE_TIMEOUT`]: when the server cannot be told,
    /// the token runs out on its own.
    async fn revoke(&self, refresh_token: Option<String>) {
        if let Some(refresh_token) = refresh_token {
            let request = oauth::revoke_request(&self.config, &refresh_token);
            let _ =
                http::send_within(self.platform.http.as_ref(), self.platform.timer.as_ref(), request, REVOKE_TIMEOUT)
                    .await;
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

    async fn send_api(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        http::send_within(self.platform.http.as_ref(), self.platform.timer.as_ref(), request, API_TIMEOUT).await
    }

    async fn send_token(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        http::send_within(self.platform.http.as_ref(), self.platform.timer.as_ref(), request, TOKEN_TIMEOUT).await
    }

    /// Whether the sign-in of `generation` is still the one there.
    fn still(&self, generation: u64) -> Result<(), CoreError> {
        if self.lock().generation == generation { Ok(()) } else { Err(CoreError::NotSignedIn) }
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

    fn storage_failed(&self, message: &str) {
        if let Some(listener) = &self.listener {
            listener.storage_failed(message.to_owned());
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic while holding the lock leaves plain data behind; keep going with it.
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn storage(error: StoreError) -> CoreError {
    CoreError::Storage(error.0)
}

#[cfg(test)]
mod tests;
