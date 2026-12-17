//! A stand-in for the Tresso API on this computer, with made-up demo data, so the native spike can sign in and fill
//! its sidebar without a real server and without anyone's real mail. It speaks the parts of the API the spike uses,
//! in the API's wire format:
//!
//! - `GET /.well-known/oauth-authorization-server`
//! - `GET /oauth/authorize`: checks the request as the API does (known public client, its registered redirect URI,
//!   PKCE with S256) and shows a page with one button; `--auto-approve` sends the browser back at once instead.
//! - `POST /oauth/token`: `authorization_code` (checks the PKCE verifier) and `refresh_token` (rotates), with the
//!   API's error codes.
//! - `POST /oauth/revoke`: always 200, as RFC 7009 asks.
//! - `GET /api/v1/me`, `GET /api/v1/mail-accounts`, `GET /api/v1/sync/changes` (accounts and folders, over two
//!   pages so paging is exercised).
//!
//! It is not the API: no database, no consent screen, every token forgotten on exit. It listens on 127.0.0.1 only.
//!
//! ```text
//! cargo run -p tresso-dev-server -- [--port 8787] [--auto-approve] [--token-lifetime 3600]
//! ```

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tiny_http::{Header, Method, Request, Response, Server};
use tresso_core::pkce;

/// The public clients the API bootstraps (BootstrapOAuthClientsCommand) and the redirect URI of both.
const CLIENTS: &[&str] = &["desktop", "mobile"];
const REDIRECT_URI: &str = "tresso://auth/callback";

const USER_ID: &str = "0193f2a0-0000-7000-8000-00000000demo";

struct Grant {
    client_id: String,
    challenge: String,
    issued: Instant,
}

struct Server_ {
    base: String,
    auto_approve: bool,
    token_lifetime: u64,
    codes: HashMap<String, Grant>,
    access: HashMap<String, Instant>,
    refresh: HashMap<String, String>,
}

fn main() {
    let mut port = 8787_u16;
    let mut auto_approve = false;
    let mut token_lifetime = 3600_u64;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => port = args.next().and_then(|v| v.parse().ok()).expect("--port needs a number"),
            "--auto-approve" => auto_approve = true,
            "--token-lifetime" => {
                token_lifetime = args.next().and_then(|v| v.parse().ok()).expect("--token-lifetime needs seconds");
            }
            other => {
                eprintln!("unknown argument {other}");
                std::process::exit(64);
            }
        }
    }
    let server = Server::http(("127.0.0.1", port)).expect("the port is free");
    let mut state = Server_ {
        base: format!("http://localhost:{port}"),
        auto_approve,
        token_lifetime,
        codes: HashMap::new(),
        access: HashMap::new(),
        refresh: HashMap::new(),
    };
    println!("Tresso dev server with demo data on {} (auto-approve: {auto_approve})", state.base);
    for mut request in server.incoming_requests() {
        let mut body = String::new();
        let _ = request.as_reader().read_to_string(&mut body);
        let response = state.handle(&request, &body);
        println!("{} {} -> {}", request.method(), path_of(request.url()), response.0);
        let _ = request.respond(response.1);
    }
}

type Answer = (u16, Response<std::io::Cursor<Vec<u8>>>);

fn path_of(url: &str) -> &str {
    url.split('?').next().unwrap_or(url)
}

fn query(url: &str) -> HashMap<String, String> {
    let raw = url.split_once('?').map(|(_, q)| q).unwrap_or("");
    url::form_urlencoded::parse(raw.as_bytes()).into_owned().collect()
}

fn json_answer(status: u16, value: &Value) -> Answer {
    let response = Response::from_data(value.to_string().into_bytes())
        .with_status_code(status)
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap())
        .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap());
    (status, response)
}

fn oauth_error(status: u16, code: &str, description: &str) -> Answer {
    json_answer(status, &json!({"error": code, "error_description": description}))
}

fn html(status: u16, body: String) -> Answer {
    let response = Response::from_data(body.into_bytes())
        .with_status_code(status)
        .with_header(Header::from_bytes("Content-Type", "text/html; charset=utf-8").unwrap());
    (status, response)
}

fn redirect(location: &str) -> Answer {
    let response = Response::from_data(Vec::new())
        .with_status_code(302)
        .with_header(Header::from_bytes("Location", location.as_bytes()).unwrap());
    (302, response)
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

impl Server_ {
    fn handle(&mut self, request: &Request, body: &str) -> Answer {
        let url = request.url().to_owned();
        match (request.method(), path_of(&url)) {
            (Method::Get, "/.well-known/oauth-authorization-server") => json_answer(
                200,
                &json!({
                    "issuer": self.base,
                    "authorization_endpoint": format!("{}/oauth/authorize", self.base),
                    "token_endpoint": format!("{}/oauth/token", self.base),
                    "revocation_endpoint": format!("{}/oauth/revoke", self.base),
                    "code_challenge_methods_supported": ["S256"],
                    "grant_types_supported": ["authorization_code", "refresh_token"],
                }),
            ),
            (Method::Get, "/oauth/authorize") => self.authorize(&query(&url)),
            (Method::Get, "/oauth/authorize/approve") => self.approve(&query(&url)),
            (Method::Post, "/oauth/token") => {
                self.token(&url::form_urlencoded::parse(body.as_bytes()).into_owned().collect())
            }
            (Method::Post, "/oauth/revoke") => {
                let form: HashMap<String, String> = url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
                if let Some(token) = form.get("token") {
                    self.refresh.remove(token);
                }
                (200, Response::from_data(Vec::new()))
            }
            (Method::Get, path) if path.starts_with("/api/v1/") => {
                if !self.authorized(request) {
                    return json_answer(401, &json!({"error": "invalid_token"}));
                }
                self.api(path, &query(&url))
            }
            _ => json_answer(404, &json!({"title": "Not Found"})),
        }
    }

    fn authorize(&mut self, params: &HashMap<String, String>) -> Answer {
        let get = |name: &str| params.get(name).map(String::as_str).unwrap_or("");
        if !CLIENTS.contains(&get("client_id")) {
            return html(400, "<p>Unknown client.</p>".into());
        }
        if get("redirect_uri") != REDIRECT_URI {
            return html(400, "<p>This redirect URI is not registered for the client.</p>".into());
        }
        if get("response_type") != "code" || get("code_challenge_method") != "S256" || get("code_challenge").len() < 43
        {
            return html(400, "<p>The request needs response_type=code and PKCE with S256.</p>".into());
        }
        if self.auto_approve {
            return self.approve(params);
        }
        let query: String = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(params.iter()).finish();
        html(
            200,
            format!(
                "<!doctype html><meta name=viewport content='width=device-width'><title>Tresso dev server</title>\
                 <body style='font: 15px -apple-system; max-width: 26em; margin: 4em auto'>\
                 <h1 style='font-size: 22px'>Sign in to the Tresso dev server</h1>\
                 <p>This server on your computer holds made-up demo data only.</p>\
                 <p><a id=approve href='/oauth/authorize/approve?{}' style='display: inline-block; padding: .5em 1em; \
                 background: #0a66d8; color: white; border-radius: 8px; text-decoration: none'>Sign in as Demo Person</a></p>\
                 <p style='color: #666'>prompt: {}</p>",
                escape(&query),
                escape(params.get("prompt").map_or("none", String::as_str)),
            ),
        )
    }

    fn approve(&mut self, params: &HashMap<String, String>) -> Answer {
        let code = pkce::random_token(24);
        self.codes.insert(
            code.clone(),
            Grant {
                client_id: params.get("client_id").cloned().unwrap_or_default(),
                challenge: params.get("code_challenge").cloned().unwrap_or_default(),
                issued: Instant::now(),
            },
        );
        let answer: String = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("code", &code)
            .append_pair("state", params.get("state").map_or("", String::as_str))
            .finish();
        redirect(&format!("{REDIRECT_URI}?{answer}"))
    }

    fn token(&mut self, form: &HashMap<String, String>) -> Answer {
        let get = |name: &str| form.get(name).map(String::as_str).unwrap_or("");
        if !CLIENTS.contains(&get("client_id")) {
            return oauth_error(401, "invalid_client", "Client authentication failed");
        }
        match get("grant_type") {
            "authorization_code" => {
                let Some(grant) = self.codes.remove(get("code")) else {
                    return oauth_error(400, "invalid_grant", "The authorization code is invalid or used already.");
                };
                if grant.issued.elapsed() > Duration::from_secs(600) || grant.client_id != get("client_id") {
                    return oauth_error(400, "invalid_grant", "The authorization code has expired.");
                }
                if get("redirect_uri") != REDIRECT_URI {
                    return oauth_error(400, "invalid_grant", "The redirect URI does not match.");
                }
                if pkce::code_challenge(get("code_verifier")) != grant.challenge {
                    return oauth_error(400, "invalid_grant", "Failed to verify `code_verifier`.");
                }
                self.issue(get("client_id"))
            }
            "refresh_token" => {
                let Some(client) = self.refresh.remove(get("refresh_token")) else {
                    return oauth_error(400, "invalid_grant", "The refresh token is invalid.");
                };
                self.issue(&client)
            }
            _ => oauth_error(400, "unsupported_grant_type", "The grant type is not supported."),
        }
    }

    fn issue(&mut self, client_id: &str) -> Answer {
        let access = format!("dev-at-{}", pkce::random_token(24));
        let refresh = format!("dev-rt-{}", pkce::random_token(24));
        self.access.insert(access.clone(), Instant::now() + Duration::from_secs(self.token_lifetime));
        self.refresh.insert(refresh.clone(), client_id.to_owned());
        json_answer(
            200,
            &json!({"token_type": "Bearer", "expires_in": self.token_lifetime, "access_token": access, "refresh_token": refresh}),
        )
    }

    fn authorized(&self, request: &Request) -> bool {
        request
            .headers()
            .iter()
            .find(|header| header.field.equiv("Authorization"))
            .and_then(|header| header.value.as_str().strip_prefix("Bearer "))
            .and_then(|token| self.access.get(token))
            .is_some_and(|expires| *expires > Instant::now())
    }

    fn api(&self, path: &str, params: &HashMap<String, String>) -> Answer {
        match path {
            "/api/v1/me" => json_answer(
                200,
                &json!({"id": USER_ID, "email": "demo@example.com", "displayName": "Demo Person", "createdAt": "2026-01-05T09:00:00+00:00"}),
            ),
            "/api/v1/mail-accounts" => json_answer(200, &Value::Array(demo_accounts())),
            "/api/v1/sync/changes" => {
                let since: u64 = params.get("since").and_then(|v| v.parse().ok()).unwrap_or(0);
                json_answer(200, &changes(since))
            }
            _ => json_answer(404, &json!({"title": "Not Found"})),
        }
    }
}

fn account(id: &str, email: &str, name: &str, provider: &str) -> Value {
    let password_account = provider == "imap";
    json!({
        "id": id, "emailAddress": email, "displayName": name, "provider": provider, "status": "active",
        "statusDetail": null, "username": if password_account { Value::from(email) } else { Value::Null },
        "imap": if password_account { json!({"host": "imap.example.com", "port": 993, "security": "tls"}) } else { Value::Null },
        "smtp": if password_account { json!({"host": "smtp.example.com", "port": 465, "security": "tls"}) } else { Value::Null },
        "calendarUrl": null, "calendarStatus": "unknown", "calendarStatusDetail": null,
        "lastSyncedAt": "2026-12-17T08:58:00+00:00", "createdAt": "2026-01-05T09:00:00+00:00", "defaultSignatureId": null,
    })
}

fn demo_accounts() -> Vec<Value> {
    vec![
        account("0193f2a0-0001-7000-8000-000000000001", "demo@example.com", "Demo Person", "imap"),
        account("0193f2a0-0002-7000-8000-000000000002", "demo.work@example.org", "Example Works", "gmail"),
    ]
}

fn folder(id: &str, account: &str, name: &str, display: &str, role: &str) -> Value {
    json!({"id": id, "mailAccountId": account, "name": name, "displayName": display, "role": role})
}

/// The delta: the accounts and the first account's folders up to change 20, the second account's after it.
fn changes(since: u64) -> Value {
    let a1 = "0193f2a0-0001-7000-8000-000000000001";
    let a2 = "0193f2a0-0002-7000-8000-000000000002";
    let empty = json!([]);
    let mut page = json!({
        "mailAccounts": [], "folders": [], "threads": [], "messages": [], "outgoingMessages": [], "signatures": [],
        "drafts": [], "smartInboxes": [], "calendars": [], "calendarEvents": [], "notifications": [], "eventNotes": [],
        "todos": [], "mailNotifications": [], "handOvers": [], "deleted": empty, "latest": 40,
    });
    if since < 20 {
        page["cursor"] = json!(20);
        page["hasMore"] = json!(true);
        page["folders"] = json!([
            folder("f-1-inbox", a1, "INBOX", "Inbox", "inbox"),
            folder("f-1-drafts", a1, "Drafts", "Drafts", "drafts"),
            folder("f-1-sent", a1, "Sent", "Sent", "sent"),
            folder("f-1-archive", a1, "Archive", "Archive", "archive"),
            folder("f-1-junk", a1, "Junk", "Junk", "spam"),
            folder("f-1-trash", a1, "Trash", "Trash", "trash"),
            folder("f-1-receipts", a1, "Receipts", "Receipts", "custom"),
            folder("f-1-travel", a1, "Travel", "Travel", "custom"),
        ]);
    } else if since < 40 {
        page["cursor"] = json!(40);
        page["hasMore"] = json!(false);
        page["folders"] = json!([
            folder("f-2-inbox", a2, "INBOX", "Inbox", "inbox"),
            folder("f-2-drafts", a2, "[Gmail]/Drafts", "Drafts", "drafts"),
            folder("f-2-sent", a2, "[Gmail]/Sent Mail", "Sent", "sent"),
            folder("f-2-all", a2, "[Gmail]/All Mail", "All Mail", "all"),
            folder("f-2-spam", a2, "[Gmail]/Spam", "Spam", "spam"),
            folder("f-2-trash", a2, "[Gmail]/Trash", "Trash", "trash"),
            folder("f-2-clients", a2, "Clients", "Clients", "custom"),
        ]);
    } else {
        page["cursor"] = json!(since);
        page["hasMore"] = json!(false);
    }
    page
}
