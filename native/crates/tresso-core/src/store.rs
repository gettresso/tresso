//! Where the sign-in is kept: the platform's secure store (the keychain on Apple platforms), implemented by the app.

use async_trait::async_trait;

use crate::platform::MaybeSendSync;

/// Entries of a small secure key-value store. On Apple platforms the app implements it with the keychain
/// (`kSecClassGenericPassword`, one item per key); in the browser it is asynchronous storage. A call may take a while
/// (the system may ask the user to unlock the keychain), so only work that writes the sign-in waits for another
/// write: requests never wait for the store.
#[cfg_attr(target_arch = "wasm32", async_trait(?Send))]
#[cfg_attr(not(target_arch = "wasm32"), async_trait)]
pub trait SecureStore: MaybeSendSync {
    /// The value under `key`, or `None` when there is none.
    ///
    /// # Errors
    ///
    /// When the store refused (locked, no access).
    async fn load(&self, key: &str) -> Result<Option<String>, StoreError>;

    /// Saves `value` under `key`, replacing what was there.
    ///
    /// # Errors
    ///
    /// When the store refused.
    async fn save(&self, key: &str, value: &str) -> Result<(), StoreError>;

    /// Removes `key`. Removing what is not there is no error.
    ///
    /// # Errors
    ///
    /// When the store refused.
    async fn remove(&self, key: &str) -> Result<(), StoreError>;
}

/// The store refused, in its own words.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct StoreError(pub String);

/// The key of the token set (JSON of [`crate::tokens::TokenSet`]).
pub const TOKENS_KEY: &str = "oauth-tokens";

/// The key of the mark a sign-out leaves. While it is there, no stored tokens are used (a sign-out that was cut off is
/// finished at the next start) and the next authorization request asks for the password again (`prompt=login`).
/// Cleared once a sign-in completes.
pub const SIGNED_OUT_KEY: &str = "signed-out";
