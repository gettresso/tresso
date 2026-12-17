//! The token rules of section 3.2, against the fakes in `crate::testing`.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use tokio::sync::Notify;

use super::*;
use crate::pkce;
use crate::store::{SIGNED_OUT_KEY, TOKENS_KEY};
use crate::testing::*;

fn query_param(url: &str, name: &str) -> Option<String> {
    url::Url::parse(url).unwrap().query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
}

fn form_param(request: &HttpRequest, name: &str) -> Option<String> {
    request.form().into_iter().find(|(key, _)| key == name).map(|(_, value)| value)
}

fn bearer(request: &HttpRequest) -> Option<String> {
    request.header("authorization").map(str::to_owned)
}

#[tokio::test]
async fn sign_in_exchanges_the_code_with_its_verifier_and_keeps_the_tokens() {
    let h = Harness::new();
    h.store.put(SIGNED_OUT_KEY, "1");
    h.http.on("/oauth/token", token_answer("a1", "r1", 3600));
    h.http.on(
        "/api/v1/me",
        json(
            200,
            r#"{"id":"u1","email":"demo@example.com","displayName":"Demo","createdAt":"2026-01-01T00:00:00+00:00"}"#,
        ),
    );

    let url = h.session.begin_sign_in().unwrap();
    let state = query_param(&url, "state").unwrap();
    let challenge = query_param(&url, "code_challenge").unwrap();
    assert_eq!(query_param(&url, "prompt").as_deref(), Some("login"), "the first sign-in after a sign-out asks again");

    let signed_in = h.session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await.unwrap();
    assert_eq!(signed_in, SignedIn { user_id: Some("u1".into()), kept: true });

    let exchange = &h.http.requests_to("/oauth/token")[0];
    assert_eq!(form_param(exchange, "code").as_deref(), Some("c1"));
    let verifier = form_param(exchange, "code_verifier").unwrap();
    assert_eq!(pkce::code_challenge(&verifier), challenge, "the verifier belongs to the challenge sent");
    assert_eq!(bearer(&h.http.requests_to("/api/v1/me")[0]).as_deref(), Some("Bearer a1"));

    let stored = h.stored_tokens().unwrap();
    assert_eq!(stored.access_token, "a1");
    assert_eq!(stored.refresh_token.as_deref(), Some("r1"));
    assert_eq!(stored.expires_at, NOW + 3_600_000);
    assert_eq!(stored.user_id.as_deref(), Some("u1"));
    assert_eq!(h.store.get(SIGNED_OUT_KEY), None, "a completed sign-in clears the mark");
    assert_eq!(h.recorder.states(), vec![SessionState::SignedIn { user_id: Some("u1".into()) }]);
}

#[tokio::test]
async fn a_first_sign_in_does_not_ask_for_the_password_again() {
    let h = Harness::new();
    let url = h.session.begin_sign_in().unwrap();
    assert_eq!(query_param(&url, "prompt"), None);
}

#[tokio::test]
async fn a_store_that_cannot_say_asks_for_the_password() {
    let h = Harness::new();
    h.store.refuse.store(true, Ordering::SeqCst);
    let url = h.session.begin_sign_in().unwrap();
    assert_eq!(query_param(&url, "prompt").as_deref(), Some("login"));
}

#[tokio::test]
async fn an_answer_for_another_sign_in_leaves_this_one_waiting() {
    let h = Harness::new();
    h.http.on("/oauth/token", token_answer("a1", "r1", 3600));
    h.http.on("/api/v1/me", json(200, r#"{"id":"u1"}"#));
    let url = h.session.begin_sign_in().unwrap();
    let state = query_param(&url, "state").unwrap();

    let stray = h.session.complete_sign_in("tresso://auth/callback?code=x&state=not-ours").await.unwrap_err();
    assert!(matches!(stray, CoreError::OAuth { code: Some(ref code), .. } if code == "invalid_state"));
    assert!(h.http.requests().is_empty(), "nothing is exchanged for a stray answer");

    h.session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await.unwrap();
    let again = h.session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await;
    assert_eq!(again.unwrap_err(), CoreError::NoSignInUnderWay, "each answer is taken once");
}

#[tokio::test]
async fn an_answer_without_a_sign_in_under_way_is_ignored() {
    let h = Harness::new();
    let error = h.session.complete_sign_in("tresso://auth/callback?code=c&state=s").await.unwrap_err();
    assert_eq!(error, CoreError::NoSignInUnderWay);
}

#[tokio::test]
async fn a_refused_exchange_is_the_servers_error() {
    let h = Harness::new();
    h.http.on("/oauth/token", json(400, r#"{"error":"invalid_grant","error_description":"The code has expired."}"#));
    let url = h.session.begin_sign_in().unwrap();
    let state = query_param(&url, "state").unwrap();
    let error = h.session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await.unwrap_err();
    assert_eq!(error, CoreError::OAuth { message: "The code has expired.".into(), code: Some("invalid_grant".into()) });
    assert_eq!(h.session.state(), SessionState::SignedOut);
}

#[tokio::test]
async fn a_keychain_that_refuses_still_signs_in_but_says_it_will_not_last() {
    let h = Harness::new();
    h.http.on("/oauth/token", token_answer("a1", "r1", 3600));
    h.http.on("/api/v1/me", json(200, r#"{"id":"u1"}"#));
    let url = h.session.begin_sign_in().unwrap();
    let state = query_param(&url, "state").unwrap();
    h.store.refuse.store(true, Ordering::SeqCst);
    let signed_in = h.session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await.unwrap();
    assert!(!signed_in.kept);
    assert_eq!(h.session.state(), SessionState::SignedIn { user_id: Some("u1".into()) });
}

#[tokio::test]
async fn a_valid_token_is_used_as_it_is() {
    let h = Harness::signed_in();
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));
    h.session.get("/api/v1/mail-accounts").await.unwrap();
    assert!(h.http.requests_to("/oauth/token").is_empty());
    assert_eq!(bearer(&h.http.requests()[0]).as_deref(), Some("Bearer a1"));
}

#[tokio::test]
async fn renews_before_expiry_and_keeps_the_rotated_pair() {
    let h = Harness::signed_in();
    h.clock.0.store(NOW + 3_600_000 - 30_000, Ordering::SeqCst); // 30 seconds left
    h.http.on("/oauth/token", token_answer("a2", "r2", 3600));
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));

    h.session.get("/api/v1/mail-accounts").await.unwrap();

    let refresh = &h.http.requests_to("/oauth/token")[0];
    assert_eq!(form_param(refresh, "grant_type").as_deref(), Some("refresh_token"));
    assert_eq!(form_param(refresh, "refresh_token").as_deref(), Some("r1"));
    assert_eq!(form_param(refresh, "client_id").as_deref(), Some("desktop"));
    assert_eq!(bearer(&h.http.requests_to("/api/v1/mail-accounts")[0]).as_deref(), Some("Bearer a2"));
    let stored = h.stored_tokens().unwrap();
    assert_eq!((stored.access_token.as_str(), stored.refresh_token.as_deref()), ("a2", Some("r2")));
    assert_eq!(stored.user_id.as_deref(), Some("u1"), "a refresh carries the confirmed user over");
}

#[tokio::test]
async fn requests_at_the_same_time_share_one_refresh() {
    let h = Harness::signed_in();
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst); // expired
    let gate = Arc::new(Notify::new());
    h.http.on(
        "/oauth/token",
        Step::After(gate.clone(), 200, r#"{"access_token":"a2","refresh_token":"r2","expires_in":3600}"#.into()),
    );
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));

    let first = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    let second = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await;
    gate.notify_one();
    first.await.unwrap().unwrap();
    second.await.unwrap().unwrap();

    assert_eq!(h.http.requests_to("/oauth/token").len(), 1, "refresh tokens rotate: never two refreshes at once");
    for request in h.http.requests_to("/api/v1/mail-accounts") {
        assert_eq!(bearer(&request).as_deref(), Some("Bearer a2"));
    }
    assert!(h.http.unused().is_empty(), "{:?}", h.http.unused());
}

#[tokio::test]
async fn a_refused_refresh_ends_the_session() {
    for code in ["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client"] {
        let h = Harness::signed_in();
        h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
        h.http.on("/oauth/token", json(400, &format!(r#"{{"error":"{code}"}}"#)));

        let error = h.session.get("/api/v1/mail-accounts").await.unwrap_err();

        assert_eq!(error, CoreError::SessionEnded, "{code}");
        assert_eq!(h.stored_tokens(), None, "{code}");
        assert_eq!(h.recorder.states(), vec![SessionState::Expired], "{code}");
        assert_eq!(h.store.get(SIGNED_OUT_KEY), None, "an expired sign-in is no sign-out: {code}");
    }
}

#[tokio::test]
async fn a_server_error_on_refresh_keeps_the_tokens() {
    let h = Harness::signed_in();
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", json(503, "<html>maintenance</html>"));
    let error = h.session.get("/api/v1/mail-accounts").await.unwrap_err();
    assert!(matches!(error, CoreError::OAuth { code: None, .. }), "{error:?}");
    assert_eq!(h.stored_tokens().unwrap().refresh_token.as_deref(), Some("r1"));
    assert!(h.recorder.states().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_lost_refresh_answer_is_asked_for_once_more_after_two_seconds() {
    let h = Harness::signed_in();
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", Step::Fail);
    h.http.on("/oauth/token", token_answer("a2", "r2", 3600));
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));

    let started = tokio::time::Instant::now();
    h.session.get("/api/v1/mail-accounts").await.unwrap();

    assert!(started.elapsed() >= LOST_ANSWER_RETRY_DELAY);
    let refreshes = h.http.requests_to("/oauth/token");
    assert_eq!(refreshes.len(), 2);
    assert_eq!(form_param(&refreshes[1], "refresh_token").as_deref(), Some("r1"), "the same old token, once more");
    assert_eq!(h.stored_tokens().unwrap().access_token, "a2");
    assert!(h.http.unused().is_empty(), "{:?}", h.http.unused());
}

#[tokio::test(start_paused = true)]
async fn a_refresh_that_never_answers_times_out_and_keeps_the_tokens() {
    let h = Harness::signed_in();
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", Step::Hang);
    h.http.on("/oauth/token", Step::Hang);

    let started = tokio::time::Instant::now();
    let error = h.session.get("/api/v1/mail-accounts").await.unwrap_err();

    assert!(matches!(error, CoreError::Transport(_)), "{error:?}");
    assert!(started.elapsed() >= REQUEST_TIMEOUT * 2 + LOST_ANSWER_RETRY_DELAY);
    assert_eq!(h.stored_tokens().unwrap().refresh_token.as_deref(), Some("r1"));
    assert!(h.recorder.states().is_empty());
}

#[tokio::test]
async fn a_401_is_cured_by_one_refresh_and_one_retry() {
    let h = Harness::signed_in();
    h.http.on("/api/v1/mail-accounts", json(401, r#"{"error":"invalid_token"}"#));
    h.http.on("/oauth/token", token_answer("a2", "r2", 3600));
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));

    h.session.get("/api/v1/mail-accounts").await.unwrap();

    let calls = h.http.requests_to("/api/v1/mail-accounts");
    assert_eq!(bearer(&calls[0]).as_deref(), Some("Bearer a1"));
    assert_eq!(bearer(&calls[1]).as_deref(), Some("Bearer a2"));
    assert!(h.http.unused().is_empty(), "{:?}", h.http.unused());
}

#[tokio::test]
async fn a_401_that_a_refresh_does_not_cure_ends_the_session() {
    let h = Harness::signed_in();
    h.http.on("/api/v1/mail-accounts", json(401, "{}"));
    h.http.on("/oauth/token", token_answer("a2", "r2", 3600));
    h.http.on("/api/v1/mail-accounts", json(401, "{}"));

    let error = h.session.get("/api/v1/mail-accounts").await.unwrap_err();

    assert_eq!(error, CoreError::SessionEnded);
    assert_eq!(h.stored_tokens(), None);
    assert_eq!(h.recorder.states(), vec![SessionState::Expired]);
}

#[tokio::test]
async fn another_error_status_is_reported_and_keeps_the_sign_in() {
    let h = Harness::signed_in();
    h.http.on("/api/v1/mail-accounts", json(500, "{}"));
    assert_eq!(h.session.get("/api/v1/mail-accounts").await.unwrap_err(), CoreError::Server { status: 500 });
    assert!(h.stored_tokens().is_some());
}

#[tokio::test]
async fn sign_out_marks_forgets_then_revokes() {
    let h = Harness::signed_in();
    h.http.on("/oauth/revoke", json(200, ""));

    h.session.sign_out().await;

    assert_eq!(h.stored_tokens(), None);
    assert_eq!(h.store.get(SIGNED_OUT_KEY).as_deref(), Some("1"));
    assert_eq!(h.recorder.states(), vec![SessionState::SignedOut]);
    let revoke = &h.http.requests_to("/oauth/revoke")[0];
    assert_eq!(form_param(revoke, "token").as_deref(), Some("r1"));
    assert_eq!(form_param(revoke, "token_type_hint").as_deref(), Some("refresh_token"));
    assert_eq!(form_param(revoke, "client_id").as_deref(), Some("desktop"));
    assert_eq!(h.session.get("/api/v1/mail-accounts").await.unwrap_err(), CoreError::NotSignedIn);
}

#[tokio::test(start_paused = true)]
async fn an_unreachable_server_does_not_keep_anyone_signed_in() {
    let h = Harness::signed_in();
    h.http.on("/oauth/revoke", Step::Hang);
    let started = tokio::time::Instant::now();
    h.session.sign_out().await;
    assert!(started.elapsed() <= REVOKE_TIMEOUT + std::time::Duration::from_millis(10));
    assert_eq!(h.stored_tokens(), None);
    assert_eq!(h.session.state(), SessionState::SignedOut);
}

#[tokio::test]
async fn a_refresh_that_finishes_after_sign_out_does_not_sign_back_in() {
    let h = Harness::signed_in();
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    let gate = Arc::new(Notify::new());
    h.http.on(
        "/oauth/token",
        Step::After(gate.clone(), 200, r#"{"access_token":"a2","refresh_token":"r2","expires_in":3600}"#.into()),
    );
    h.http.on("/oauth/revoke", json(200, ""));

    let request = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await;
    h.session.sign_out().await;
    gate.notify_one();

    assert_eq!(request.await.unwrap().unwrap_err(), CoreError::NotSignedIn);
    assert_eq!(h.stored_tokens(), None);
    assert_eq!(h.session.state(), SessionState::SignedOut);
    assert!(h.http.requests_to("/api/v1/mail-accounts").is_empty());
}

#[tokio::test]
async fn a_stored_value_that_cannot_be_read_counts_as_signed_out() {
    let h = Harness::new();
    h.store.put(TOKENS_KEY, "not json");
    assert_eq!(h.session.restore().unwrap(), SessionState::SignedOut);
}
