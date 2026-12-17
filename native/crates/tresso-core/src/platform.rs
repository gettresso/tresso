//! What the core asks of the platform it runs on, and the bounds that let it run in the browser too.
//!
//! On the native targets the core's futures are `Send`: UniFFI polls them from Swift tasks (and later Kotlin
//! coroutines) on any thread. In the browser nothing is `Send` (a `fetch` future holds JavaScript values), so there the
//! platform traits ask for nothing of the kind. [`MaybeSendSync`] is `Send + Sync` on native targets and empty on
//! wasm32; the traits use `async_trait` with `?Send` on wasm32 only.

/// `Send + Sync` on the native targets; nothing in the browser, where there is one thread.
#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSendSync: Send + Sync {}
#[cfg(not(target_arch = "wasm32"))]
impl<T: Send + Sync + ?Sized> MaybeSendSync for T {}

/// `Send + Sync` on the native targets; nothing in the browser, where there is one thread.
#[cfg(target_arch = "wasm32")]
pub trait MaybeSendSync {}
#[cfg(target_arch = "wasm32")]
impl<T: ?Sized> MaybeSendSync for T {}

pub use crate::clock::{Clock, Timer};
pub use crate::http::HttpClient;
pub use crate::store::SecureStore;

use std::sync::Arc;

/// Everything a [`crate::session::Session`] needs from the platform.
#[derive(Clone)]
pub struct Platform {
    /// Carries the requests (reqwest on native targets, `fetch` in the browser, a fake in the tests).
    pub http: Arc<dyn HttpClient>,
    /// Keeps the sign-in (the keychain on Apple platforms).
    pub store: Arc<dyn SecureStore>,
    /// Tells the time.
    pub clock: Arc<dyn Clock>,
    /// Waits (tokio's timer on native targets, `setTimeout` in the browser).
    pub timer: Arc<dyn Timer>,
}

/// The platform of the native apps, apart from the store the app brings: reqwest, the system clock and tokio's timer.
#[cfg(not(target_arch = "wasm32"))]
impl Platform {
    /// # Errors
    ///
    /// When the TLS stack cannot be set up.
    pub fn native(store: Arc<dyn SecureStore>) -> Result<Self, crate::http::TransportError> {
        Ok(Self {
            http: Arc::new(crate::http::ReqwestClient::new()?),
            store,
            clock: Arc::new(crate::clock::SystemClock),
            timer: Arc::new(crate::clock::TokioTimer),
        })
    }
}
