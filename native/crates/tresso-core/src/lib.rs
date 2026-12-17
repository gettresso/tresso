//! Tresso's client core for the native apps, as far as the phase 0 spike goes: signing in with OAuth 2 authorization
//! code plus PKCE, keeping and renewing the tokens by the rules every Tresso client follows (docs/ARCHITECTURE.md,
//! section 3.2), and reading the mail accounts and folders from the API.
//!
//! The core is plain Rust without any binding generator in it: `tresso-ffi` puts it behind UniFFI for Swift (and
//! later Kotlin), and a WebAssembly facade can do the same for the web. What differs per platform comes in through
//! traits, gathered in [`platform::Platform`]: [`http::HttpClient`] (reqwest on native targets, a fake in the tests),
//! [`store::SecureStore`] (the keychain, implemented in Swift), [`clock::Clock`] and [`clock::Timer`]. None of them
//! needs threads or tokio's runtime, so the core also builds for `wasm32-unknown-unknown`.

pub mod api;
pub mod clock;
pub mod error;
pub mod http;
pub mod oauth;
pub mod pkce;
pub mod platform;
pub mod session;
pub mod store;
pub mod tokens;

#[cfg(test)]
mod testing;

pub use error::CoreError;
