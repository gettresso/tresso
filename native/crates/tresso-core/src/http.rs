//! The HTTP layer under the core. The core builds requests and reads answers; an [`HttpClient`] only carries them, so
//! every rule (timeouts, retries, which answers end a sign-in) lives in the core and is tested against a fake.

use std::time::Duration;

use async_trait::async_trait;

use crate::clock::{self, Timer};
use crate::platform::MaybeSendSync;

/// How long a request to the API may take, the whole answer included (`REQUEST_TIMEOUT_MS` in packages/core): a page
/// of 500 changes from a slow server still arrives.
pub const API_TIMEOUT: Duration = Duration::from_secs(120);

/// How long a request to the token endpoint may take (`TOKEN_TIMEOUT_MS` in the apps, the 20 seconds of
/// docs/ARCHITECTURE.md, section 3.2): a refresh holds every other request up, so it gives up sooner.
pub const TOKEN_TIMEOUT: Duration = Duration::from_secs(20);

/// The HTTP method.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    /// GET
    Get,
    /// POST
    Post,
}

/// A request as the core builds it.
#[derive(Clone, PartialEq, Eq)]
pub struct HttpRequest {
    /// GET or POST.
    pub method: Method,
    /// The full address.
    pub url: String,
    /// Header names and values.
    pub headers: Vec<(String, String)>,
    /// The body, for a POST.
    pub body: Option<Vec<u8>>,
}

impl HttpRequest {
    /// The value of a header, by name in any case.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }

    /// The body read as `application/x-www-form-urlencoded` pairs.
    pub fn form(&self) -> Vec<(String, String)> {
        self.body.as_deref().map(|body| url::form_urlencoded::parse(body).into_owned().collect()).unwrap_or_default()
    }
}

/// Requests carry tokens in headers and bodies, so their debug form names only the method and the address.
impl std::fmt::Debug for HttpRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpRequest").field("method", &self.method).field("url", &self.url).finish_non_exhaustive()
    }
}

/// An answer: its status and body.
#[derive(Clone, PartialEq, Eq)]
pub struct HttpResponse {
    /// The HTTP status.
    pub status: u16,
    /// The body as it came.
    pub body: Vec<u8>,
}

/// Answers carry tokens, so their debug form names only the status.
impl std::fmt::Debug for HttpResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpResponse").field("status", &self.status).finish_non_exhaustive()
    }
}

/// No answer: the server was not reached, or did not answer in time. The server may still have acted on the request.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TransportError {
    /// The connection failed or broke off.
    #[error("The server could not be reached ({0}).")]
    Unreachable(String),
    /// No whole answer within the time limit.
    #[error("The server took too long to answer.")]
    Timeout,
}

/// Carries a request to the server and brings the answer back. Redirects are not followed: the API never sends one to
/// a client of ours, and a redirect to another host would drop the `Authorization` header.
#[cfg_attr(target_arch = "wasm32", async_trait(?Send))]
#[cfg_attr(not(target_arch = "wasm32"), async_trait)]
pub trait HttpClient: MaybeSendSync {
    /// Sends the request and returns the answer, whatever its status.
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError>;
}

/// Sends with a time limit around the whole exchange.
pub(crate) async fn send_within(
    client: &dyn HttpClient,
    timer: &dyn Timer,
    request: HttpRequest,
    limit: Duration,
) -> Result<HttpResponse, TransportError> {
    clock::within(timer, limit, client.send(request)).await.unwrap_or(Err(TransportError::Timeout))
}

/// The HTTP client of the native apps: reqwest with rustls and the system's certificate store.
#[cfg(not(target_arch = "wasm32"))]
pub struct ReqwestClient {
    client: reqwest::Client,
}

#[cfg(not(target_arch = "wasm32"))]
impl ReqwestClient {
    /// A client that follows no redirects. It sets no time limit of its own: the core puts one around every request
    /// ([`API_TIMEOUT`], [`TOKEN_TIMEOUT`]).
    ///
    /// # Errors
    ///
    /// When the TLS stack cannot be set up.
    pub fn new() -> Result<Self, TransportError> {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Tresso-native/", env!("CARGO_PKG_VERSION")))
            .build()
            .map(|client| Self { client })
            .map_err(|error| TransportError::Unreachable(error.without_url().to_string()))
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[async_trait]
impl HttpClient for ReqwestClient {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let method = match request.method {
            Method::Get => reqwest::Method::GET,
            Method::Post => reqwest::Method::POST,
        };
        let mut builder = self.client.request(method, &request.url);
        for (name, value) in &request.headers {
            builder = builder.header(name, value);
        }
        if let Some(body) = request.body {
            builder = builder.body(body);
        }
        // Never the address in the error: it is the server's, but the error text may end up in a log.
        let classify = |error: reqwest::Error| {
            if error.is_timeout() {
                TransportError::Timeout
            } else {
                TransportError::Unreachable(error.without_url().to_string())
            }
        };
        let response = builder.send().await.map_err(classify)?;
        let status = response.status().as_u16();
        let body = response.bytes().await.map_err(classify)?.to_vec();
        Ok(HttpResponse { status, body })
    }
}
