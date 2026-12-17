//! The mail accounts and their folders, as the sidebar shows them. Accounts come from `GET /api/v1/mail-accounts`;
//! folders only travel in the delta (`GET /api/v1/sync/changes`, docs/ARCHITECTURE.md section 3.5), which the spike
//! pages through from the start on every load. Phase 1 keeps the cursor and the rows in the local SQLite copy instead.

use std::collections::HashMap;

use serde::Deserialize;

use crate::error::CoreError;
use crate::session::{Session, SignInId};

/// Change numbers per page, as the web client asks.
const PAGE_LIMIT: u32 = 500;

/// More pages than this in one pull means the server keeps answering `hasMore` without moving on.
const MAX_PAGES: usize = 10_000;

/// A connected mail account.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAccount {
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
}

/// What a folder is for. Servers may add roles; an unknown one is shown as a custom folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderRole {
    /// The inbox.
    Inbox,
    /// Drafts.
    Drafts,
    /// Sent mail.
    Sent,
    /// Archive.
    Archive,
    /// Spam.
    Spam,
    /// Trash.
    Trash,
    /// Gmail's All Mail.
    All,
    /// A folder of the user's own.
    #[serde(other)]
    Custom,
}

impl FolderRole {
    /// The sidebar's order: the system folders as Mail lists them, then the user's own.
    fn rank(self) -> u8 {
        match self {
            FolderRole::Inbox => 0,
            FolderRole::Drafts => 1,
            FolderRole::Sent => 2,
            FolderRole::Archive => 3,
            FolderRole::All => 4,
            FolderRole::Spam => 5,
            FolderRole::Trash => 6,
            FolderRole::Custom => 7,
        }
    }
}

/// A folder of a mail account.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    /// The folder's id.
    pub id: String,
    /// The account it belongs to.
    pub mail_account_id: String,
    /// The server's name for it (the IMAP path).
    pub name: String,
    /// The name to show.
    pub display_name: String,
    /// What it is for.
    pub role: FolderRole,
}

/// An account with its folders in sidebar order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountFolders {
    /// The account.
    pub account: MailAccount,
    /// Its folders.
    pub folders: Vec<Folder>,
}

#[derive(Deserialize)]
struct Deleted {
    #[serde(rename = "type")]
    kind: String,
    id: String,
}

/// The parts of a delta page the sidebar needs; the rest of the page is ignored.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePage {
    cursor: u64,
    has_more: bool,
    #[serde(default)]
    folders: Vec<Folder>,
    #[serde(default)]
    deleted: Vec<Deleted>,
}

/// The accounts and their folders, in the order the sidebar shows them: accounts as the server lists them, folders
/// by role and then by name.
///
/// # Errors
///
/// Whatever the session's requests give: not signed in, an ended session, no answer, an unexpected answer.
/// [`CoreError::NotSignedIn`] too when the sign-in changed while the pages came in: every page is read under the
/// sign-in that was there at the start, so two users' accounts never end up in one sidebar.
pub async fn load_sidebar(session: &Session) -> Result<Vec<AccountFolders>, CoreError> {
    let sign_in = session.current_sign_in()?;
    let accounts: Vec<MailAccount> = session.get_json_for(sign_in, "/api/v1/mail-accounts").await?;
    let folders = pull_folders(session, sign_in).await?;
    Ok(arrange(accounts, folders))
}

async fn pull_folders(session: &Session, sign_in: SignInId) -> Result<Vec<Folder>, CoreError> {
    let mut folders: HashMap<String, Folder> = HashMap::new();
    let mut since = 0_u64;
    for _ in 0..MAX_PAGES {
        let page: ChangePage =
            session.get_json_for(sign_in, &format!("/api/v1/sync/changes?since={since}&limit={PAGE_LIMIT}")).await?;
        for folder in page.folders {
            folders.insert(folder.id.clone(), folder);
        }
        for deleted in page.deleted {
            match deleted.kind.as_str() {
                "folder" => {
                    folders.remove(&deleted.id);
                }
                // A deleted account takes its folders along.
                "mailAccount" => folders.retain(|_, folder| folder.mail_account_id != deleted.id),
                _ => {}
            }
        }
        if !page.has_more {
            return Ok(folders.into_values().collect());
        }
        if page.cursor <= since {
            // A cursor that does not move would ask for the same page for ever.
            return Err(CoreError::InvalidAnswer);
        }
        since = page.cursor;
    }
    Err(CoreError::InvalidAnswer)
}

fn arrange(accounts: Vec<MailAccount>, folders: Vec<Folder>) -> Vec<AccountFolders> {
    let mut by_account: HashMap<String, Vec<Folder>> = HashMap::new();
    for folder in folders {
        by_account.entry(folder.mail_account_id.clone()).or_default().push(folder);
    }
    accounts
        .into_iter()
        .map(|account| {
            let mut folders = by_account.remove(&account.id).unwrap_or_default();
            folders.sort_by(|a, b| {
                a.role
                    .rank()
                    .cmp(&b.role.rank())
                    .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
                    .then_with(|| a.id.cmp(&b.id))
            });
            AccountFolders { account, folders }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::*;

    const ACCOUNTS: &str = r#"[
        {"id":"acc-1","emailAddress":"demo@example.com","displayName":"Demo","provider":"imap","status":"active",
         "statusDetail":null,"username":"demo","imap":null,"smtp":null,"calendarUrl":null,"calendarStatus":"unknown",
         "calendarStatusDetail":null,"lastSyncedAt":null,"createdAt":"2026-01-01T00:00:00+00:00","defaultSignatureId":null},
        {"id":"acc-2","emailAddress":"work@example.org","displayName":"","provider":"gmail","status":"active"}
    ]"#;

    fn folder(id: &str, account: &str, name: &str, role: &str) -> String {
        format!(r#"{{"id":"{id}","mailAccountId":"{account}","name":"{name}","displayName":"{name}","role":"{role}"}}"#)
    }

    #[tokio::test]
    async fn pages_through_the_delta_and_orders_the_folders() {
        let h = Harness::signed_in().await;
        h.http.on("/api/v1/mail-accounts", json(200, ACCOUNTS));
        h.http.on(
            "/api/v1/sync/changes",
            json(
                200,
                &format!(
                    r#"{{"cursor":7,"hasMore":true,"latest":12,"mailAccounts":[],"threads":[],"folders":[{},{},{},{}],"deleted":[]}}"#,
                    folder("f-trash", "acc-1", "Trash", "trash"),
                    folder("f-receipts", "acc-1", "receipts", "custom"),
                    folder("f-inbox", "acc-1", "Inbox", "inbox"),
                    folder("f-old", "acc-1", "Old", "custom"),
                ),
            ),
        );
        h.http.on(
            "/api/v1/sync/changes",
            json(
                200,
                &format!(
                    r#"{{"cursor":12,"hasMore":false,"latest":12,"folders":[{},{},{}],"deleted":[{{"type":"folder","id":"f-old"}}]}}"#,
                    folder("f-travel", "acc-1", "Travel", "custom"),
                    folder("f-sent", "acc-1", "Sent", "sent"),
                    folder("g-inbox", "acc-2", "INBOX", "inbox"),
                ),
            ),
        );

        let sidebar = load_sidebar(&h.session).await.unwrap();

        let pulls: Vec<String> = h.http.requests_to("/api/v1/sync/changes").into_iter().map(|r| r.url).collect();
        assert_eq!(
            pulls,
            vec![
                format!("{API}/api/v1/sync/changes?since=0&limit=500"),
                format!("{API}/api/v1/sync/changes?since=7&limit=500"),
            ]
        );
        assert_eq!(sidebar.len(), 2);
        assert_eq!(sidebar[0].account.email_address, "demo@example.com");
        let names: Vec<&str> = sidebar[0].folders.iter().map(|f| f.display_name.as_str()).collect();
        assert_eq!(names, vec!["Inbox", "Sent", "Trash", "receipts", "Travel"]);
        assert_eq!(sidebar[1].folders.len(), 1);
    }

    #[tokio::test]
    async fn an_unknown_role_is_a_custom_folder() {
        let folder: Folder = serde_json::from_str(&folder("f", "a", "Later", "snoozed")).unwrap();
        assert_eq!(folder.role, FolderRole::Custom);
    }

    #[tokio::test]
    async fn a_delta_that_does_not_move_on_is_refused() {
        let h = Harness::signed_in().await;
        h.http.on("/api/v1/mail-accounts", json(200, "[]"));
        h.http.on("/api/v1/sync/changes", json(200, r#"{"cursor":0,"hasMore":true,"folders":[],"deleted":[]}"#));
        assert!(matches!(load_sidebar(&h.session).await.unwrap_err(), CoreError::InvalidAnswer));
    }

    #[tokio::test]
    async fn a_deleted_account_takes_its_folders_along() {
        let h = Harness::signed_in().await;
        h.http.on("/api/v1/mail-accounts", json(200, "[]"));
        h.http.on(
            "/api/v1/sync/changes",
            json(
                200,
                &format!(
                    r#"{{"cursor":3,"hasMore":false,"folders":[{}],"deleted":[{{"type":"mailAccount","id":"acc-1"}}]}}"#,
                    folder("f", "acc-1", "Inbox", "inbox")
                ),
            ),
        );
        let sign_in = h.session.current_sign_in().unwrap();
        let folders = pull_folders(&h.session, sign_in).await.unwrap();
        assert!(folders.is_empty());
    }
}
