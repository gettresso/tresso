//! The errors the core gives the apps.

use crate::http::TransportError;
use crate::oauth::OAuthError;

/// What went wrong, in words an app can show and a kind it can act on.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CoreError {
    /// No one is signed in.
    #[error("Not signed in.")]
    NotSignedIn,
    /// The server ended the sign-in (a refused refresh, or a 401 a refresh did not cure). The tokens are gone.
    #[error("The sign-in has expired. Sign in again.")]
    SessionEnded,
    /// An answer to signing in arrived while no sign-in is under way (one finished already, or a stray link).
    #[error("No sign-in is under way.")]
    NoSignInUnderWay,
    /// The authorization server refused or the answer was not what OAuth expects.
    #[error("{message}")]
    OAuth {
        /// The server's words, or ours.
        message: String,
        /// The OAuth error code (`invalid_grant`, `access_denied`, `invalid_state`, ...), when there is one.
        code: Option<String>,
    },
    /// The server could not be reached or took too long. Nothing was decided: the next request tries again.
    #[error("{0} The next attempt tries again.")]
    Transport(String),
    /// The API answered with a status the call does not expect.
    #[error("The server answered with HTTP {status}.")]
    Server {
        /// The HTTP status.
        status: u16,
    },
    /// The answer could not be read. The details stay out of the message, which an app shows: a parser's words can
    /// quote the body.
    #[error("The server's answer could not be read.")]
    InvalidAnswer,
    /// The keychain refused.
    #[error("The keychain refused: {0}")]
    Storage(String),
    /// The app passed something the core cannot use (a server address that is no address, say).
    #[error("{0}")]
    InvalidInput(String),
}

impl From<TransportError> for CoreError {
    fn from(error: TransportError) -> Self {
        CoreError::Transport(error.to_string())
    }
}

impl From<OAuthError> for CoreError {
    fn from(error: OAuthError) -> Self {
        CoreError::OAuth { message: error.message, code: error.code }
    }
}
