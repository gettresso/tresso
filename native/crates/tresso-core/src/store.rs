//! Where the sign-in is kept: the platform's secure store (the keychain on Apple platforms), implemented by the app.

/// Entries of a small secure key-value store. On Apple platforms the app implements it with the keychain
/// (`kSecClassGenericPassword`, one item per key). Calls may block while the system asks the user to unlock it, so
/// the core never calls it while holding a lock other work waits for.
pub trait SecureStore: Send + Sync {
    /// The value under `key`, or `None` when there is none.
    ///
    /// # Errors
    ///
    /// When the store refused (locked, no access).
    fn load(&self, key: &str) -> Result<Option<String>, StoreError>;

    /// Saves `value` under `key`, replacing what was there.
    ///
    /// # Errors
    ///
    /// When the store refused.
    fn save(&self, key: &str, value: &str) -> Result<(), StoreError>;

    /// Removes `key`. Removing what is not there is no error.
    ///
    /// # Errors
    ///
    /// When the store refused.
    fn remove(&self, key: &str) -> Result<(), StoreError>;
}

/// The store refused, in its own words.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct StoreError(pub String);

/// The key of the token set (JSON of [`crate::tokens::TokenSet`]).
pub const TOKENS_KEY: &str = "oauth-tokens";

/// The key of the mark a sign-out leaves: while it is there, the next authorization request asks for the password
/// again (`prompt=login`). Cleared once a sign-in completes.
pub const SIGNED_OUT_KEY: &str = "signed-out";
