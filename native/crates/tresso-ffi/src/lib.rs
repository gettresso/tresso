//! The interface the native apps call, generated for Swift by UniFFI (`uniffi-bindgen-swift`, see
//! native/scripts/build-xcframework.sh). It is a thin layer: every rule is in `tresso-core`; this crate only turns the
//! core's types into records and enums UniFFI can carry, and the app's keychain and observer into the core's traits.
//!
//! - [`TressoCore`] is one sign-in to one server. Its async methods become Swift `async` methods. The Swift side
//!   drives them: the generated code polls the Rust future from the calling Swift task, so the core's code (and the
//!   keychain calls it makes) runs on whatever thread that task runs on. `async_runtime = "tokio"` only wraps each
//!   future so reqwest and tokio's timer find a tokio runtime; it does not move the work onto tokio's threads.
//!   TressoKit's generated methods are nonisolated, so from the app they run on Swift's cooperative pool, never on the
//!   main thread.
//! - [`Keychain`] and [`SessionObserver`] are implemented in Swift and called by the core (UniFFI foreign traits).

use std::sync::Arc;

use tresso_core::CoreError;
use tresso_core::api::{self, FolderRole};
use tresso_core::oauth::OAuthConfig;
use tresso_core::platform::Platform;
use tresso_core::session::{Session, SessionListener, SessionState};
use tresso_core::store::{SecureStore, StoreError};

uniffi::setup_scaffolding!();

/// What went wrong, as Swift sees it (a Swift `Error` with these cases).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum TressoError {
    /// No one is signed in.
    #[error("Not signed in.")]
    NotSignedIn,
    /// The server ended the sign-in; sign in again.
    #[error("The sign-in has expired. Sign in again.")]
    SessionEnded,
    /// An answer to signing in arrived while no sign-in is under way.
    #[error("No sign-in is under way.")]
    NoSignInUnderWay,
    /// The authorization server refused.
    #[error("{message}")]
    OAuth {
        /// The words to show.
        message: String,
        /// The OAuth error code, when there is one.
        code: Option<String>,
    },
    /// The server could not be reached or took too long.
    #[error("{message}")]
    Transport {
        /// The words to show.
        message: String,
    },
    /// The API answered with an unexpected status.
    #[error("The server answered with HTTP {status}.")]
    Server {
        /// The HTTP status.
        status: u16,
    },
    /// The answer could not be read.
    #[error("{message}")]
    InvalidAnswer {
        /// The words to show.
        message: String,
    },
    /// The keychain refused.
    #[error("{message}")]
    Storage {
        /// The words to show.
        message: String,
    },
    /// The app passed something the core cannot use.
    #[error("{message}")]
    InvalidInput {
        /// The words to show.
        message: String,
    },
}

impl From<CoreError> for TressoError {
    fn from(error: CoreError) -> Self {
        let message = error.to_string();
        match error {
            CoreError::NotSignedIn => TressoError::NotSignedIn,
            CoreError::SessionEnded => TressoError::SessionEnded,
            CoreError::NoSignInUnderWay => TressoError::NoSignInUnderWay,
            CoreError::OAuth { message, code } => TressoError::OAuth { message, code },
            CoreError::Transport(_) => TressoError::Transport { message },
            CoreError::Server { status } => TressoError::Server { status },
            CoreError::InvalidAnswer => TressoError::InvalidAnswer { message },
            CoreError::Storage(_) => TressoError::Storage { message },
            CoreError::InvalidInput(_) => TressoError::InvalidInput { message },
        }
    }
}

/// The keychain refused, in its own words.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum KeychainError {
    /// Locked, no access, or another failure of the system.
    #[error("{message}")]
    Refused {
        /// The system's words (`SecCopyErrorMessageString`).
        message: String,
    },
}

impl From<uniffi::UnexpectedUniFFICallbackError> for KeychainError {
    fn from(error: uniffi::UnexpectedUniFFICallbackError) -> Self {
        KeychainError::Refused { message: error.reason }
    }
}

/// The app's secure store: on Apple platforms the keychain, one generic password item per key. Called synchronously
/// from inside the core's futures, so on the thread of the Swift task that awaits the core: never the main thread as
/// long as the app calls the core from nonisolated code (TressoKit's generated methods are).
#[uniffi::export(foreign)]
pub trait Keychain: Send + Sync {
    /// The value under `key`, or nil.
    fn load(&self, key: String) -> Result<Option<String>, KeychainError>;
    /// Saves `value` under `key`.
    fn save(&self, key: String, value: String) -> Result<(), KeychainError>;
    /// Removes `key`; removing what is not there is no error.
    fn remove(&self, key: String) -> Result<(), KeychainError>;
}

/// Where the sign-in stands.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum SignInState {
    /// No one is signed in.
    SignedOut,
    /// Signed in; `user_id` once the server confirmed who.
    SignedIn {
        /// The confirmed user.
        user_id: Option<String>,
    },
    /// The server ended the sign-in.
    Expired,
}

impl From<SessionState> for SignInState {
    fn from(state: SessionState) -> Self {
        match state {
            SessionState::SignedOut => SignInState::SignedOut,
            SessionState::SignedIn { user_id } => SignInState::SignedIn { user_id },
            SessionState::Expired => SignInState::Expired,
        }
    }
}

/// Hears the core change the sign-in (an ended session in the middle of a request, say). Called on whatever thread
/// the change happened on: the app moves to the main actor itself.
#[uniffi::export(foreign)]
pub trait SessionObserver: Send + Sync {
    /// The sign-in changed.
    fn session_changed(&self, state: SignInState);
    /// The keychain did not keep or remove the sign-in; `message` is the text to show.
    fn storage_failed(&self, message: String);
}

/// Which server and OAuth client to sign in with.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CoreConfig {
    /// The API's address: https, or http on this computer only.
    pub api_url: String,
    /// The public OAuth client, such as `desktop`.
    pub client_id: String,
    /// The redirect URI registered for that client, such as `tresso://auth/callback`.
    pub redirect_uri: String,
}

/// What a completed sign-in left behind.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SignInResult {
    /// The user the server confirmed, when it did.
    pub user_id: Option<String>,
    /// Whether the keychain took the tokens; when not, the sign-in lasts until the app quits.
    pub kept: bool,
}

/// What a folder is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FolderKind {
    /// Inbox.
    Inbox,
    /// Drafts.
    Drafts,
    /// Sent.
    Sent,
    /// Archive.
    Archive,
    /// All mail.
    All,
    /// Spam.
    Spam,
    /// Trash.
    Trash,
    /// The user's own.
    Custom,
}

impl From<FolderRole> for FolderKind {
    fn from(role: FolderRole) -> Self {
        match role {
            FolderRole::Inbox => FolderKind::Inbox,
            FolderRole::Drafts => FolderKind::Drafts,
            FolderRole::Sent => FolderKind::Sent,
            FolderRole::Archive => FolderKind::Archive,
            FolderRole::All => FolderKind::All,
            FolderRole::Spam => FolderKind::Spam,
            FolderRole::Trash => FolderKind::Trash,
            FolderRole::Custom => FolderKind::Custom,
        }
    }
}

/// A folder in the sidebar.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SidebarFolder {
    /// The folder's id.
    pub id: String,
    /// The name to show.
    pub display_name: String,
    /// What it is for.
    pub kind: FolderKind,
}

/// An account in the sidebar, with its folders in order.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SidebarAccount {
    /// The account's id.
    pub id: String,
    /// Its address.
    pub email_address: String,
    /// The name the user gave it; may be empty.
    pub display_name: String,
    /// `imap`, `gmail` or `microsoft`.
    pub provider: String,
    /// `active`, `paused`, `auth_failed` or `error`.
    pub status: String,
    /// Its folders.
    pub folders: Vec<SidebarFolder>,
}

/// The keychain as the core's store. The keychain answers synchronously (and in a moment, unless the system asks the
/// user to unlock it), so each call completes within one poll.
struct KeychainStore(Arc<dyn Keychain>);

#[async_trait::async_trait]
impl SecureStore for KeychainStore {
    async fn load(&self, key: &str) -> Result<Option<String>, StoreError> {
        self.0.load(key.to_owned()).map_err(|error| StoreError(error.to_string()))
    }

    async fn save(&self, key: &str, value: &str) -> Result<(), StoreError> {
        self.0.save(key.to_owned(), value.to_owned()).map_err(|error| StoreError(error.to_string()))
    }

    async fn remove(&self, key: &str) -> Result<(), StoreError> {
        self.0.remove(key.to_owned()).map_err(|error| StoreError(error.to_string()))
    }
}

struct ObserverListener(Arc<dyn SessionObserver>);

impl SessionListener for ObserverListener {
    fn session_changed(&self, state: SessionState) {
        self.0.session_changed(state.into());
    }

    fn storage_failed(&self, message: String) {
        self.0.storage_failed(message);
    }
}

/// Checks the server address: https, or plain http only on this computer (as the API and the sign-in screens of the
/// other apps allow); no user or password, and nothing after the host and port (API paths are added to it).
fn checked_api_url(raw: &str) -> Result<String, TressoError> {
    let invalid = |message: &str| TressoError::InvalidInput { message: message.to_owned() };
    let url = url::Url::parse(raw.trim())
        .map_err(|_| invalid("Enter the server's address, such as https://api.gettresso.com."))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err(invalid("The server's address must start with https://.")),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("The server's address cannot hold a user name or password."));
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid("Enter only the server's address, such as https://api.gettresso.com."));
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// One sign-in to one Tresso server.
#[derive(uniffi::Object)]
pub struct TressoCore {
    session: Session,
}

#[uniffi::export(async_runtime = "tokio")]
impl TressoCore {
    /// A core for `config`, keeping its sign-in in `keychain` and telling `observer` when it changes. Call
    /// [`TressoCore::restore`] next.
    #[uniffi::constructor]
    pub fn new(
        config: CoreConfig,
        keychain: Arc<dyn Keychain>,
        observer: Arc<dyn SessionObserver>,
    ) -> Result<Arc<Self>, TressoError> {
        let api_url = checked_api_url(&config.api_url)?;
        let platform = Platform::native(Arc::new(KeychainStore(keychain)))
            .map_err(|error| TressoError::Transport { message: error.to_string() })?;
        let session = Session::new(
            OAuthConfig::new(api_url, config.client_id, config.redirect_uri),
            platform,
            Some(Arc::new(ObserverListener(observer))),
        );
        Ok(Arc::new(Self { session }))
    }

    /// Loads the sign-in the keychain holds, and finishes a sign-out that was cut off.
    pub async fn restore(&self) -> Result<SignInState, TressoError> {
        Ok(self.session.restore().await?.into())
    }

    /// Starts a sign-in; returns the authorization page to open in `ASWebAuthenticationSession`.
    pub async fn begin_sign_in(&self) -> Result<String, TressoError> {
        Ok(self.session.begin_sign_in().await?)
    }

    /// Completes the sign-in with the address the authentication session came back with.
    pub async fn complete_sign_in(&self, callback_url: String) -> Result<SignInResult, TressoError> {
        let signed_in = self.session.complete_sign_in(&callback_url).await?;
        Ok(SignInResult { user_id: signed_in.user_id, kept: signed_in.kept })
    }

    /// Signs out: forgets the tokens at once, then revokes them at the server (at most 5 seconds).
    pub async fn sign_out(&self) {
        self.session.sign_out().await;
    }

    /// The mail accounts and their folders, in sidebar order.
    pub async fn load_sidebar(&self) -> Result<Vec<SidebarAccount>, TressoError> {
        let accounts = api::load_sidebar(&self.session).await?;
        Ok(accounts
            .into_iter()
            .map(|entry| SidebarAccount {
                id: entry.account.id,
                email_address: entry.account.email_address,
                display_name: entry.account.display_name,
                provider: entry.account.provider,
                status: entry.account.status,
                folders: entry
                    .folders
                    .into_iter()
                    .map(|folder| SidebarFolder {
                        id: folder.id,
                        display_name: folder.display_name,
                        kind: folder.role.into(),
                    })
                    .collect(),
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_is_required_except_on_this_computer() {
        assert_eq!(checked_api_url("https://api.gettresso.com/").unwrap(), "https://api.gettresso.com");
        assert_eq!(checked_api_url("http://localhost:8787").unwrap(), "http://localhost:8787");
        assert_eq!(checked_api_url("http://127.0.0.1:8080/").unwrap(), "http://127.0.0.1:8080");
        assert!(checked_api_url("http://tresso.example.com").is_err());
        assert!(checked_api_url("https://user:pass@tresso.example.com").is_err());
        assert!(checked_api_url("not an address").is_err());
        assert!(
            checked_api_url("https://tresso.example.com/api").is_err(),
            "a path would be put before every API path"
        );
        assert!(checked_api_url("https://tresso.example.com/?a=1").is_err());
        assert!(checked_api_url("https://tresso.example.com/#top").is_err());
    }

    #[test]
    fn errors_keep_their_kind() {
        assert_eq!(TressoError::from(CoreError::SessionEnded), TressoError::SessionEnded);
        assert_eq!(TressoError::from(CoreError::Server { status: 502 }), TressoError::Server { status: 502 });
    }
}
