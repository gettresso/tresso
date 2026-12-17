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

    let url = h.session.begin_sign_in().await.unwrap();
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
    assert_eq!(stored.api_url.as_deref(), Some(API), "the tokens are tied to their server");
    assert_eq!(h.store.get(SIGNED_OUT_KEY), None, "a completed sign-in clears the mark");
    assert_eq!(h.recorder.states(), vec![SessionState::SignedIn { user_id: Some("u1".into()) }]);
}

#[tokio::test]
async fn a_first_sign_in_does_not_ask_for_the_password_again() {
    let h = Harness::new();
    let url = h.session.begin_sign_in().await.unwrap();
    assert_eq!(query_param(&url, "prompt"), None);
}

#[tokio::test]
async fn a_store_that_cannot_say_asks_for_the_password() {
    let h = Harness::new();
    h.store.refuse.store(true, Ordering::SeqCst);
    let url = h.session.begin_sign_in().await.unwrap();
    assert_eq!(query_param(&url, "prompt").as_deref(), Some("login"));
}

#[tokio::test]
async fn an_answer_for_another_sign_in_leaves_this_one_waiting() {
    let h = Harness::new();
    h.http.on("/oauth/token", token_answer("a1", "r1", 3600));
    h.http.on("/api/v1/me", json(200, r#"{"id":"u1"}"#));
    let url = h.session.begin_sign_in().await.unwrap();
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
    let url = h.session.begin_sign_in().await.unwrap();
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
    let url = h.session.begin_sign_in().await.unwrap();
    let state = query_param(&url, "state").unwrap();
    h.store.refuse.store(true, Ordering::SeqCst);
    let signed_in = h.session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await.unwrap();
    assert!(!signed_in.kept);
    assert_eq!(h.session.state(), SessionState::SignedIn { user_id: Some("u1".into()) });
}

#[tokio::test]
async fn a_valid_token_is_used_as_it_is() {
    let h = Harness::signed_in().await;
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));
    h.session.get("/api/v1/mail-accounts").await.unwrap();
    assert!(h.http.requests_to("/oauth/token").is_empty());
    assert_eq!(bearer(&h.http.requests()[0]).as_deref(), Some("Bearer a1"));
}

#[tokio::test]
async fn renews_before_expiry_and_keeps_the_rotated_pair() {
    let h = Harness::signed_in().await;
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
    let h = Harness::signed_in().await;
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
        let h = Harness::signed_in().await;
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
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", json(503, "<html>maintenance</html>"));
    let error = h.session.get("/api/v1/mail-accounts").await.unwrap_err();
    assert!(matches!(error, CoreError::OAuth { code: None, .. }), "{error:?}");
    assert_eq!(h.stored_tokens().unwrap().refresh_token.as_deref(), Some("r1"));
    assert!(h.recorder.states().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_lost_refresh_answer_is_asked_for_once_more_after_two_seconds() {
    let h = Harness::signed_in().await;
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
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", Step::Hang);
    h.http.on("/oauth/token", Step::Hang);

    let started = tokio::time::Instant::now();
    let error = h.session.get("/api/v1/mail-accounts").await.unwrap_err();

    assert!(matches!(error, CoreError::Transport(_)), "{error:?}");
    assert!(started.elapsed() >= TOKEN_TIMEOUT * 2 + LOST_ANSWER_RETRY_DELAY);
    assert_eq!(h.stored_tokens().unwrap().refresh_token.as_deref(), Some("r1"));
    assert!(h.recorder.states().is_empty());
}

#[tokio::test]
async fn a_401_is_cured_by_one_refresh_and_one_retry() {
    let h = Harness::signed_in().await;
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
    let h = Harness::signed_in().await;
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
    let h = Harness::signed_in().await;
    h.http.on("/api/v1/mail-accounts", json(500, "{}"));
    assert_eq!(h.session.get("/api/v1/mail-accounts").await.unwrap_err(), CoreError::Server { status: 500 });
    assert!(h.stored_tokens().is_some());
}

#[tokio::test]
async fn sign_out_marks_forgets_then_revokes() {
    let h = Harness::signed_in().await;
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
    let h = Harness::signed_in().await;
    h.http.on("/oauth/revoke", Step::Hang);
    let started = tokio::time::Instant::now();
    h.session.sign_out().await;
    assert!(started.elapsed() <= REVOKE_TIMEOUT + std::time::Duration::from_millis(10));
    assert_eq!(h.stored_tokens(), None);
    assert_eq!(h.session.state(), SessionState::SignedOut);
}

#[tokio::test]
async fn a_refresh_that_finishes_after_sign_out_does_not_sign_back_in() {
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    let gate = Arc::new(Notify::new());
    h.http.on(
        "/oauth/token",
        Step::After(gate.clone(), 200, r#"{"access_token":"a2","refresh_token":"r2","expires_in":3600}"#.into()),
    );
    h.http.on("/oauth/revoke", json(200, ""));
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
    assert_eq!(revoked(&h), vec!["r1", "r2"], "the refresh token the late answer brought is revoked too");
}

fn revoked(h: &Harness) -> Vec<String> {
    h.http.requests_to("/oauth/revoke").iter().filter_map(|request| form_param(request, "token")).collect()
}

async fn sign_in_again(h: &Harness, access: &str, refresh: &str) -> Result<SignedIn, CoreError> {
    h.http.on("/oauth/token", token_answer(access, refresh, 3600));
    h.http.on("/api/v1/me", json(200, r#"{"id":"u2"}"#));
    let url = h.session.begin_sign_in().await.unwrap();
    let state = query_param(&url, "state").unwrap();
    h.session.complete_sign_in(&format!("tresso://auth/callback?code=c2&state={state}")).await
}

#[tokio::test]
async fn a_sign_out_that_was_cut_off_is_finished_at_the_next_start() {
    let h = Harness::new();
    h.store.put(TOKENS_KEY, &Harness::stored_sign_in(API));
    h.store.put(SIGNED_OUT_KEY, "1");
    h.http.on("/oauth/revoke", json(200, ""));

    assert_eq!(h.session.restore().await.unwrap(), SessionState::SignedOut);

    assert_eq!(h.stored_tokens(), None, "the leftover tokens are removed");
    assert_eq!(revoked(&h), vec!["r1"], "and their refresh token revoked");
    assert_eq!(h.store.get(SIGNED_OUT_KEY).as_deref(), Some("1"), "the next sign-in still asks for the password");
    assert_eq!(h.session.get("/api/v1/mail-accounts").await.unwrap_err(), CoreError::NotSignedIn);
    assert!(h.recorder.storage_failures().is_empty());
}

#[tokio::test]
async fn a_keychain_that_will_not_remove_the_tokens_does_not_sign_back_in() {
    let h = Harness::signed_in().await;
    h.http.on("/oauth/revoke", json(200, ""));
    h.http.on("/oauth/revoke", json(200, ""));
    h.store.refuse_remove.store(true, Ordering::SeqCst);

    h.session.sign_out().await;
    assert!(h.stored_tokens().is_some(), "the keychain kept them");
    assert_eq!(h.recorder.storage_failures().len(), 1, "the user is told");

    // The next start: the mark wins over the tokens that stayed.
    assert_eq!(h.session.restore().await.unwrap(), SessionState::SignedOut);
    assert_eq!(h.session.state(), SessionState::SignedOut);
    assert_eq!(h.recorder.storage_failures().len(), 2, "the removal failed again, and the user is told again");
}

#[tokio::test]
async fn tokens_of_another_server_are_not_used() {
    let h = Harness::new();
    h.store.put(TOKENS_KEY, &Harness::stored_sign_in("https://elsewhere.test"));
    assert_eq!(h.session.restore().await.unwrap(), SessionState::SignedOut);
    assert_eq!(h.session.get("/api/v1/mail-accounts").await.unwrap_err(), CoreError::NotSignedIn);
    assert!(h.http.requests().is_empty(), "the bearer token never leaves for this server");

    let older = Harness::new();
    older.store.put(TOKENS_KEY, &format!(r#"{{"accessToken":"a1","refreshToken":"r1","expiresAt":{NOW}}}"#));
    assert_eq!(older.session.restore().await.unwrap(), SessionState::SignedOut, "a set without a server is no one's");
}

#[tokio::test(start_paused = true)]
async fn an_api_request_may_take_two_minutes() {
    let h = Harness::signed_in().await;
    h.http.on("/api/v1/sync/changes", Step::Hang);

    let started = tokio::time::Instant::now();
    let error = h.session.get("/api/v1/sync/changes?since=0&limit=500").await.unwrap_err();

    assert!(matches!(error, CoreError::Transport(_)), "{error:?}");
    assert!(started.elapsed() >= API_TIMEOUT, "not cut off at the token endpoint's 20 seconds");
    assert!(started.elapsed() < API_TIMEOUT + std::time::Duration::from_secs(1));
    assert_eq!(API_TIMEOUT, std::time::Duration::from_secs(120));
    assert_eq!(TOKEN_TIMEOUT, std::time::Duration::from_secs(20));
}

#[tokio::test]
async fn an_answer_that_arrives_after_a_sign_out_is_dropped() {
    let h = Harness::signed_in().await;
    let gate = Arc::new(Notify::new());
    h.http.on("/api/v1/mail-accounts", Step::After(gate.clone(), 200, r#"[{"id":"acc-1"}]"#.into()));
    h.http.on("/oauth/revoke", json(200, ""));

    let request = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await;
    h.session.sign_out().await;
    gate.notify_one();

    assert_eq!(request.await.unwrap().unwrap_err(), CoreError::NotSignedIn);
}

#[tokio::test]
async fn work_pinned_to_a_sign_in_stops_when_another_one_comes() {
    let h = Harness::signed_in().await;
    let first = h.session.current_sign_in().unwrap();
    h.http.on("/oauth/revoke", json(200, ""));
    h.session.sign_out().await;
    sign_in_again(&h, "a3", "r3").await.unwrap();

    let error = h.session.get_for(first, "/api/v1/sync/changes").await.unwrap_err();
    assert_eq!(error, CoreError::NotSignedIn, "the second user's pages never join the first user's");
    assert!(h.http.requests_to("/api/v1/sync/changes").is_empty());
}

#[tokio::test]
async fn a_late_refresh_leaves_a_newer_sign_in_alone() {
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    let gate = Arc::new(Notify::new());
    h.http.on(
        "/oauth/token",
        Step::After(gate.clone(), 200, r#"{"access_token":"a2","refresh_token":"r2","expires_in":3600}"#.into()),
    );
    h.http.on("/oauth/revoke", json(200, ""));
    h.http.on("/oauth/revoke", json(200, ""));

    let request = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await;
    h.session.sign_out().await;
    h.clock.0.store(NOW, Ordering::SeqCst);
    sign_in_again(&h, "a3", "r3").await.unwrap();
    gate.notify_one();

    assert_eq!(request.await.unwrap().unwrap_err(), CoreError::NotSignedIn);
    let stored = h.stored_tokens().unwrap();
    assert_eq!((stored.access_token.as_str(), stored.refresh_token.as_deref()), ("a3", Some("r3")));
    assert_eq!(h.session.state(), SessionState::SignedIn { user_id: Some("u2".into()) });
    assert_eq!(revoked(&h), vec!["r1", "r2"]);
}

#[tokio::test]
async fn a_sign_out_waits_for_a_refresh_that_is_being_kept() {
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", token_answer("a2", "r2", 3600));
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));
    h.http.on("/oauth/revoke", json(200, ""));
    let gate = Arc::new(Notify::new());
    *h.store.save_gate.lock().unwrap() = Some(gate.clone());

    let request = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await;
    let sign_out = tokio::spawn({
        let session = h.session.clone();
        async move { session.sign_out().await }
    });
    tokio::task::yield_now().await;
    gate.notify_one();
    let _ = request.await.unwrap();
    sign_out.await.unwrap();

    assert_eq!(h.stored_tokens(), None, "the sign-out removed what the refresh had just kept");
    assert_eq!(h.session.state(), SessionState::SignedOut);
    assert_eq!(revoked(&h), vec!["r2"], "the sign-out revoked the renewed refresh token");
}

#[tokio::test(start_paused = true)]
async fn a_lost_refresh_answer_is_not_asked_for_again_after_a_sign_out() {
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", Step::Fail);
    h.http.on("/oauth/revoke", json(200, ""));

    let request = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await; // the first refresh failed; waiting the 2 seconds
    h.session.sign_out().await;

    assert_eq!(request.await.unwrap().unwrap_err(), CoreError::NotSignedIn);
    assert_eq!(h.http.requests_to("/oauth/token").len(), 1, "no second refresh under a sign-in that ended");
}

#[tokio::test]
async fn a_refusal_after_a_sign_out_is_no_expiry() {
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    let gate = Arc::new(Notify::new());
    h.http.on("/oauth/token", Step::After(gate.clone(), 400, r#"{"error":"invalid_grant"}"#.into()));
    h.http.on("/oauth/revoke", json(200, ""));

    let request = tokio::spawn({
        let session = h.session.clone();
        async move { session.get("/api/v1/mail-accounts").await }
    });
    tokio::task::yield_now().await;
    h.session.sign_out().await;
    gate.notify_one();

    assert_eq!(request.await.unwrap().unwrap_err(), CoreError::NotSignedIn);
    assert_eq!(h.recorder.states(), vec![SessionState::SignedOut], "signed out, not expired");
}

#[tokio::test]
async fn a_renewed_sign_in_the_keychain_did_not_keep_is_used_and_reported() {
    let h = Harness::signed_in().await;
    h.clock.0.store(NOW + 3_600_000, Ordering::SeqCst);
    h.http.on("/oauth/token", token_answer("a2", "r2", 3600));
    h.http.on("/api/v1/mail-accounts", json(200, "[]"));
    h.store.refuse_save.store(true, Ordering::SeqCst);

    h.session.get("/api/v1/mail-accounts").await.unwrap();

    assert_eq!(bearer(&h.http.requests_to("/api/v1/mail-accounts")[0]).as_deref(), Some("Bearer a2"));
    assert_eq!(h.recorder.storage_failures(), vec![NOT_KEPT_AFTER_REFRESH.to_owned()]);
}

#[tokio::test]
async fn a_sign_out_during_the_exchange_calls_the_sign_in_off() {
    let h = Harness::new();
    let gate = Arc::new(Notify::new());
    h.http.on(
        "/oauth/token",
        Step::After(gate.clone(), 200, r#"{"access_token":"a1","refresh_token":"r1","expires_in":3600}"#.into()),
    );
    h.http.on("/api/v1/me", json(200, r#"{"id":"u1"}"#));
    h.http.on("/oauth/revoke", json(200, ""));
    let url = h.session.begin_sign_in().await.unwrap();
    let state = query_param(&url, "state").unwrap();

    let completing = tokio::spawn({
        let session = h.session.clone();
        async move { session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await }
    });
    tokio::task::yield_now().await;
    h.session.sign_out().await;
    gate.notify_one();

    assert_eq!(completing.await.unwrap().unwrap_err(), CoreError::NoSignInUnderWay);
    assert_eq!(h.stored_tokens(), None);
    assert_eq!(h.session.state(), SessionState::SignedOut);
    assert_eq!(revoked(&h), vec!["r1"]);
}

#[tokio::test]
async fn a_mark_the_keychain_will_not_remove_means_the_sign_in_is_not_kept() {
    let h = Harness::new();
    h.store.put(SIGNED_OUT_KEY, "1");
    h.store.refuse_remove.store(true, Ordering::SeqCst);
    let signed_in = sign_in_again(&h, "a1", "r1").await.unwrap();
    assert!(!signed_in.kept, "the mark would end this sign-in at the next start");
}

#[tokio::test]
async fn a_stored_value_that_cannot_be_read_counts_as_signed_out() {
    let h = Harness::new();
    h.store.put(TOKENS_KEY, "not json");
    assert_eq!(h.session.restore().await.unwrap(), SessionState::SignedOut);
}

#[tokio::test]
async fn an_unreadable_answer_does_not_quote_the_body() {
    let h = Harness::signed_in().await;
    h.http.on("/api/v1/mail-accounts", json(200, r#"{"note":"private words"}"#));
    let error = h.session.get_json::<Vec<String>>("/api/v1/mail-accounts").await.unwrap_err();
    assert_eq!(error, CoreError::InvalidAnswer);
    assert!(!error.to_string().contains("private"), "{error}");
}

#[tokio::test]
async fn a_cut_off_sign_out_never_sends_another_servers_token_here() {
    let h = Harness::new();
    h.store.put(TOKENS_KEY, &Harness::stored_sign_in("https://elsewhere.test"));
    h.store.put(SIGNED_OUT_KEY, "1");

    assert_eq!(h.session.restore().await.unwrap(), SessionState::SignedOut);

    assert_eq!(h.stored_tokens(), None, "the leftover item is still removed");
    assert!(h.http.requests().is_empty(), "but its refresh token is not revoked at this server");
}

#[tokio::test]
async fn a_sign_in_is_kept_before_the_server_says_who_it_is() {
    let h = Harness::new();
    let gate = Arc::new(Notify::new());
    h.http.on("/oauth/token", token_answer("a1", "r1", 3600));
    h.http.on("/api/v1/me", Step::After(gate.clone(), 200, r#"{"id":"u1"}"#.into()));
    let url = h.session.begin_sign_in().await.unwrap();
    let state = query_param(&url, "state").unwrap();

    let completing = tokio::spawn({
        let session = h.session.clone();
        async move { session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await }
    });
    tokio::task::yield_now().await;
    let waiting = h.stored_tokens().expect("kept while /me is under way");
    assert_eq!((waiting.refresh_token.as_deref(), waiting.user_id.as_deref()), (Some("r1"), None));

    gate.notify_one();
    assert_eq!(completing.await.unwrap().unwrap(), SignedIn { user_id: Some("u1".into()), kept: true });
    assert_eq!(h.stored_tokens().unwrap().user_id.as_deref(), Some("u1"), "the confirmed user is kept too");
}

#[tokio::test]
async fn a_sign_out_while_the_server_is_asked_who_wins() {
    let h = Harness::new();
    let gate = Arc::new(Notify::new());
    h.http.on("/oauth/token", token_answer("a1", "r1", 3600));
    h.http.on("/api/v1/me", Step::After(gate.clone(), 503, "{}".into()));
    h.http.on("/oauth/revoke", json(200, ""));
    let url = h.session.begin_sign_in().await.unwrap();
    let state = query_param(&url, "state").unwrap();

    let completing = tokio::spawn({
        let session = h.session.clone();
        async move { session.complete_sign_in(&format!("tresso://auth/callback?code=c1&state={state}")).await }
    });
    tokio::task::yield_now().await;
    h.session.sign_out().await;
    gate.notify_one();

    assert_eq!(completing.await.unwrap().unwrap_err(), CoreError::NoSignInUnderWay);
    assert_eq!(h.session.state(), SessionState::SignedOut);
    assert_eq!(h.recorder.states().last(), Some(&SessionState::SignedOut), "no signed in after the sign-out");
    assert_eq!(h.stored_tokens(), None);
    assert_eq!(revoked(&h), vec!["r1"]);
}
