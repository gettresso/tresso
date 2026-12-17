//! The fakes the tests run the core against: an HTTP layer that answers per path from a script and records every
//! request, a secure store in memory, a clock that stands still and a listener that records.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use tokio::sync::Notify;

use crate::clock::{Clock, TokioTimer};
use crate::http::{HttpClient, HttpRequest, HttpResponse, TransportError};
use crate::oauth::OAuthConfig;
use crate::platform::Platform;
use crate::session::{Session, SessionListener, SessionState};
use crate::store::{SecureStore, StoreError};

pub const API: &str = "https://tresso.test";

/// One scripted answer.
pub enum Step {
    /// Answer with this status and body.
    Answer(u16, String),
    /// No answer: the connection failed.
    Fail,
    /// Never answer (the request times out).
    Hang,
    /// Answer once the gate is opened.
    After(Arc<Notify>, u16, String),
}

pub fn json(status: u16, body: &str) -> Step {
    Step::Answer(status, body.to_owned())
}

pub fn token_answer(access: &str, refresh: &str, expires_in: i64) -> Step {
    json(
        200,
        &format!(
            r#"{{"token_type":"Bearer","access_token":"{access}","refresh_token":"{refresh}","expires_in":{expires_in}}}"#
        ),
    )
}

#[derive(Default)]
pub struct FakeHttp {
    script: Mutex<HashMap<String, VecDeque<Step>>>,
    seen: Mutex<Vec<HttpRequest>>,
}

impl FakeHttp {
    /// Queues an answer for the next request to `path` (the URL's path, without the query).
    pub fn on(&self, path: &str, step: Step) -> &Self {
        self.script.lock().unwrap().entry(path.to_owned()).or_default().push_back(step);
        self
    }

    pub fn requests(&self) -> Vec<HttpRequest> {
        self.seen.lock().unwrap().clone()
    }

    pub fn requests_to(&self, path: &str) -> Vec<HttpRequest> {
        self.requests().into_iter().filter(|request| path_of(&request.url) == path).collect()
    }

    pub fn unused(&self) -> Vec<String> {
        self.script
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, steps)| !steps.is_empty())
            .map(|(path, steps)| format!("{path} ({} left)", steps.len()))
            .collect()
    }
}

fn path_of(url: &str) -> String {
    url::Url::parse(url).map(|url| url.path().to_owned()).unwrap_or_default()
}

#[async_trait]
impl HttpClient for FakeHttp {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let path = path_of(&request.url);
        self.seen.lock().unwrap().push(request);
        let step = self.script.lock().unwrap().get_mut(&path).and_then(VecDeque::pop_front);
        match step {
            Some(Step::Answer(status, body)) => Ok(HttpResponse { status, body: body.into_bytes() }),
            Some(Step::Fail) => Err(TransportError::Unreachable("connection refused".into())),
            Some(Step::Hang) => std::future::pending().await,
            Some(Step::After(gate, status, body)) => {
                gate.notified().await;
                Ok(HttpResponse { status, body: body.into_bytes() })
            }
            None => panic!("no answer scripted for {path}"),
        }
    }
}

#[derive(Default)]
pub struct MemoryStore {
    values: Mutex<HashMap<String, String>>,
    /// Refuse every call.
    pub refuse: AtomicBool,
    /// Refuse saves only.
    pub refuse_save: AtomicBool,
    /// Refuse removals only.
    pub refuse_remove: AtomicBool,
    /// Opened before a save of the tokens goes through, when set: lets a test hold a save half way.
    pub save_gate: Mutex<Option<Arc<Notify>>>,
}

impl MemoryStore {
    pub fn get(&self, key: &str) -> Option<String> {
        self.values.lock().unwrap().get(key).cloned()
    }

    pub fn put(&self, key: &str, value: &str) {
        self.values.lock().unwrap().insert(key.to_owned(), value.to_owned());
    }
}

#[async_trait]
impl SecureStore for MemoryStore {
    async fn load(&self, key: &str) -> Result<Option<String>, StoreError> {
        if self.refuse.load(Ordering::SeqCst) {
            return Err(StoreError("locked".into()));
        }
        Ok(self.get(key))
    }

    async fn save(&self, key: &str, value: &str) -> Result<(), StoreError> {
        let gate = self.save_gate.lock().unwrap().clone();
        if let Some(gate) = gate
            && key == crate::store::TOKENS_KEY
        {
            gate.notified().await;
        }
        if self.refuse.load(Ordering::SeqCst) || self.refuse_save.load(Ordering::SeqCst) {
            return Err(StoreError("locked".into()));
        }
        self.put(key, value);
        Ok(())
    }

    async fn remove(&self, key: &str) -> Result<(), StoreError> {
        if self.refuse.load(Ordering::SeqCst) || self.refuse_remove.load(Ordering::SeqCst) {
            return Err(StoreError("locked".into()));
        }
        self.values.lock().unwrap().remove(key);
        Ok(())
    }
}

pub struct FixedClock(pub AtomicI64);

impl Clock for FixedClock {
    fn now_ms(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

#[derive(Default)]
pub struct Recorder {
    states: Mutex<Vec<SessionState>>,
    storage: Mutex<Vec<String>>,
}

impl Recorder {
    pub fn states(&self) -> Vec<SessionState> {
        self.states.lock().unwrap().clone()
    }

    pub fn storage_failures(&self) -> Vec<String> {
        self.storage.lock().unwrap().clone()
    }
}

impl SessionListener for Recorder {
    fn session_changed(&self, state: SessionState) {
        self.states.lock().unwrap().push(state);
    }

    fn storage_failed(&self, message: String) {
        self.storage.lock().unwrap().push(message);
    }
}

/// A session against the fakes, at time 1 000 000 ms.
pub struct Harness {
    pub http: Arc<FakeHttp>,
    pub store: Arc<MemoryStore>,
    pub clock: Arc<FixedClock>,
    pub recorder: Arc<Recorder>,
    pub session: Arc<Session>,
}

pub const NOW: i64 = 1_000_000;

impl Harness {
    pub fn new() -> Self {
        let http = Arc::new(FakeHttp::default());
        let store = Arc::new(MemoryStore::default());
        let clock = Arc::new(FixedClock(AtomicI64::new(NOW)));
        let recorder = Arc::new(Recorder::default());
        let platform =
            Platform { http: http.clone(), store: store.clone(), clock: clock.clone(), timer: Arc::new(TokioTimer) };
        let session = Arc::new(Session::new(
            OAuthConfig::new(API, "desktop", "tresso://auth/callback"),
            platform,
            Some(recorder.clone()),
        ));
        Self { http, store, clock, recorder, session }
    }

    /// Access token `a1` (valid for an hour) and refresh token `r1` of user `u1`, as stored for `api`.
    pub fn stored_sign_in(api: &str) -> String {
        format!(
            r#"{{"accessToken":"a1","refreshToken":"r1","expiresAt":{},"userId":"u1","apiUrl":"{api}"}}"#,
            NOW + 3_600_000
        )
    }

    /// A session that is signed in with access token `a1` (valid for an hour) and refresh token `r1`.
    pub async fn signed_in() -> Self {
        let harness = Self::new();
        harness.store.put(crate::store::TOKENS_KEY, &Self::stored_sign_in(API));
        harness.session.restore().await.unwrap();
        harness
    }

    pub fn stored_tokens(&self) -> Option<crate::tokens::TokenSet> {
        self.store.get(crate::store::TOKENS_KEY).map(|json| serde_json::from_str(&json).unwrap())
    }
}
