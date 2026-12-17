//! The HTTP layer under the core. The core builds requests and reads answers; an [`HttpClient`] only carries them, so
//! every rule (timeouts, retries, which answers end a sign-in) lives in the core and is tested against a fake.

use std::time::Duration;

use async_trait::async_trait;

/// How long one request may take, the whole answer included, before it is given up (as `REQUEST_TIMEOUT_MS` in
/// packages/core and the 20 seconds of docs/ARCHITECTURE.md, section 3.2).
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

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
    /// No whole answer within [`REQUEST_TIMEOUT`].
    #[error("The server took too long to answer.")]
    Timeout,
}

/// Carries a request to the server and brings the answer back. Redirects are not followed: the API never sends one to
/// a client of ours, and a redirect to another host would drop the `Authorization` header.
#[async_trait]
pub trait HttpClient: Send + Sync {
    /// Sends the request and returns the answer, whatever its status.
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError>;
}

/// Sends with the time limit of [`REQUEST_TIMEOUT`] around the whole exchange.
pub(crate) async fn send_with_timeout(
    client: &dyn HttpClient,
    request: HttpRequest,
    limit: Duration,
) -> Result<HttpResponse, TransportError> {
    match tokio::time::timeout(limit, client.send(request)).await {
        Ok(result) => result,
        Err(_) => Err(TransportError::Timeout),
    }
}

/// The HTTP client of the apps: reqwest with rustls and the system's certificate store.
#[cfg(feature = "reqwest")]
pub struct ReqwestClient {
    client: reqwest::Client,
}

#[cfg(feature = "reqwest")]
impl ReqwestClient {
    /// A client that follows no redirects and gives up after [`REQUEST_TIMEOUT`].
    ///
    /// # Errors
    ///
    /// When the TLS stack cannot be set up.
    pub fn new() -> Result<Self, TransportError> {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .user_agent(concat!("Tresso-native/", env!("CARGO_PKG_VERSION")))
            .build()
            .map(|client| Self { client })
            .map_err(|error| TransportError::Unreachable(error.without_url().to_string()))
    }
}

#[cfg(feature = "reqwest")]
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
