//! Quitting the app, restarting it for an update and reloading it from the menu bar ask first while a settings page
//! holds unsaved changes or a save of one is on its way: "You have unsaved changes in Settings." with "Quit anyway"
//! (or "Restart anyway", "Reload anyway") and "Cancel". The page knows (`hasUnsavedChanges` in
//! apps/web/src/components/useDiscardGuard.ts); the shell shows the system's own question on the window.
//!
//! How a quit reaches the app, in Tauri 2 on tao 0.37:
//! - macOS: the Quit item and ⌘Q (AppKit's `terminate:`), the Dock's Quit and a script's quit (a quit Apple event), the
//!   system logging out, restarting or shutting down (a quit Apple event with a reason), and Sparkle's installer before
//!   it relaunches into an update (a quit Apple event its agent sends) all go through `-[NSApplication terminate:]`,
//!   which asks the application delegate's `applicationShouldTerminate:`. Tao's delegate does not implement it: it only
//!   hears `applicationWillTerminate:`, which Tauri turns into `RunEvent::Exit`, when it is too late to stay. So none of
//!   these is a `RunEvent::ExitRequested`, and `ExitRequestApi::prevent_exit` cannot stop them: Tauri raises
//!   ExitRequested only when the last window is destroyed (never here: closing the window hides it, menu.rs) or for
//!   `AppHandle::exit` and `restart` (and `prevent_exit` is ignored for a restart). The shell therefore gives tao's
//!   delegate `applicationShouldTerminate:` itself ([`appkit`]).
//! - Windows and Linux have no menu bar: closing the only window quits there, as before, and nothing here is built for
//!   it. The restart for an update asks there as on macOS: the web client asks ([`ask_before_leaving`]) before it
//!   installs the update, which on Windows ends the app at once.
//!
//! A quit request on macOS:
//! - from the system (a logout, restart or shutdown) goes ahead at once. The system must not be held up: AppKit wants
//!   the terminate request answered promptly, and loginwindow gives the whole logout up when an app has not answered
//!   within 45 seconds.
//! - from the user is put off (NSTerminateCancel, so AppKit is answered at once) while the page is asked. Without
//!   unsaved changes the app quits; with them the question opens on the window: "Quit anyway" quits, "Cancel" (or a
//!   question that went away unanswered) keeps the app open. While no page can answer (one is loading, or a provider's
//!   sign-in page is in the window) the app quits at once, and an answer that does not come within [`ANSWER_TIMEOUT`]
//!   (the page hangs, or left meanwhile) holds the quit no longer: the app quits as before.
//! - from Sparkle's installer, for a relaunch the web client let go after it asked about unsaved changes itself
//!   (stores/updates.ts, then `update_relaunch`), goes ahead. One Sparkle sends without asking (it resumes an update
//!   whose relaunch was put off) is asked about as a restart.
//!
//! The app then ends the way Tauri ends it itself ([`quit`]), from the thread that waited: not through `terminate:`
//! again, which from the main thread's task queue would run inside tao's event handler and reach its
//! `applicationWillTerminate:`, which needs that handler.
//!
//! The restart for an update and the menu bar's Reload start in the web client, which knows its own state: it asks the
//! user through [`ask_before_leaving`], with the same question.

#[cfg(any(target_os = "macos", test))]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, mpsc};
#[cfg(any(target_os = "macos", test))]
use std::time::Duration;

/// Sent to the main window, with the question's id, before the app quits; the page answers with
/// [`unsaved_changes_answer`] (apps/web/src/platform/desktop.ts).
#[cfg(any(target_os = "macos", test))]
pub const UNSAVED_CHANGES_QUESTION: &str = "tresso://unsaved-changes-question";

/// How long a quit waits for the page's answer. The page answers at once; one that hangs, or that went away after it was
/// asked (a reload), does not hold the quit longer.
#[cfg(any(target_os = "macos", test))]
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(3);

/// The question.
pub const UNSAVED_CHANGES: &str = "You have unsaved changes in Settings.";

/// The question's button that keeps the app as it is.
pub const CANCEL: &str = "Cancel";

/// The app's name, the caption of the question on Windows.
pub const APP_NAME: &str = "Tresso";

/// Sparkle's installer agent (Updater.app inside Sparkle.framework): it asks the app to quit before it relaunches it
/// into an update (a test keeps this to the bundled framework).
#[cfg(any(target_os = "macos", test))]
pub const SPARKLE_UPDATER: &str = "org.sparkle-project.Sparkle.Updater";

/// What would end the session with the unsaved changes in it. The web client asks for a restart or a reload
/// ([`ask_before_leaving`]); only the shell asks about a quit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Leave {
  /// The app quits (macOS).
  #[cfg(any(target_os = "macos", test))]
  #[serde(skip)]
  Quit,
  /// The app restarts into an update.
  Restart,
  /// The page loads again (Reload in the menu bar).
  Reload,
}

impl Leave {
  /// The question's button that goes ahead.
  pub fn go_label(self) -> &'static str {
    match self {
      #[cfg(any(target_os = "macos", test))]
      Leave::Quit => "Quit anyway",
      Leave::Restart => "Restart anyway",
      Leave::Reload => "Reload anyway",
    }
  }
}

/// The question as the system's dialog shows it: its title and its message. macOS and Linux show the title as the
/// alert's own text (and no message under it); Windows shows the title as the window's caption, so there the app's name
/// is the caption and the question the message.
pub fn dialog_text(windows: bool) -> (&'static str, &'static str) {
  if windows { (APP_NAME, UNSAVED_CHANGES) } else { (UNSAVED_CHANGES, "") }
}

/// Who asks the app to quit (macOS tells them apart by the Apple event AppKit is handling, [`requester`]).
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Requester {
  /// The user: the Quit item or ⌘Q, the Dock's Quit, a script.
  User,
  /// The system: a logout, restart or shutdown.
  System,
  /// Sparkle's installer, to relaunch the app into an update.
  Updater,
}

/// What the Apple event behind a terminate request says, as far as the guard needs it.
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct QuitEvent {
  /// It is a quit (kCoreEventClass, kAEQuitApplication).
  pub quit: bool,
  /// It carries a reason (kAEQuitReason): the system sends one when it logs out, restarts or shuts down, never the
  /// Dock or a script.
  pub reason: bool,
  /// The bundle identifier of the app that sent it, when it has one.
  pub sender: Option<String>,
}

/// Who asked, from the Apple event AppKit is handling; none when the Quit item or ⌘Q asked.
#[cfg(any(target_os = "macos", test))]
pub fn requester(event: Option<&QuitEvent>) -> Requester {
  match event {
    Some(event) if event.quit && event.reason => Requester::System,
    Some(event) if event.quit && event.sender.as_deref() == Some(SPARKLE_UPDATER) => Requester::Updater,
    _ => Requester::User,
  }
}

/// The answer to a terminate request.
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reply {
  /// Quit now, as the app did before the guard.
  Now,
  /// Not now: ask the page about unsaved changes, then quit or ask the user.
  Ask(Leave),
  /// Not now: the question about an earlier request is open, and its answer covers this one too.
  Wait,
}

/// What the guard knows when a terminate request comes.
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Situation {
  /// The page in the main window answers the question.
  pub listening: bool,
  /// A question about unsaved changes is open.
  pub asking: bool,
  /// The user let Sparkle's relaunch go (after the web client asked about unsaved changes).
  pub relaunch_agreed: bool,
}

/// How a terminate request is answered. The system is never held up; a relaunch the user let go is not asked about
/// again; while a question is open it answers every request; a page that cannot answer holds nothing.
#[cfg(any(target_os = "macos", test))]
pub fn decide(requester: Requester, situation: Situation) -> Reply {
  if requester == Requester::System || (requester == Requester::Updater && situation.relaunch_agreed) {
    Reply::Now
  } else if situation.asking {
    Reply::Wait
  } else if !situation.listening {
    Reply::Now
  } else if requester == Requester::Updater {
    Reply::Ask(Leave::Restart)
  } else {
    Reply::Ask(Leave::Quit)
  }
}

/// What follows the page's answer.
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
  /// Quit (or let the relaunch happen).
  Go,
  /// Ask the user.
  Question(Leave),
}

/// `unsaved`: the page's answer, or None when it did not answer in time. Only a page that says it holds unsaved changes
/// makes the user decide; one that does not answer quits as the app did before.
#[cfg(any(target_os = "macos", test))]
pub fn after_answer(leave: Leave, unsaved: Option<bool>) -> Next {
  if unsaved == Some(true) { Next::Question(leave) } else { Next::Go }
}

/// The page's answer to the question it was asked, or None when none came within [`ANSWER_TIMEOUT`].
#[cfg(any(target_os = "macos", test))]
fn page_answer(answered: &mpsc::Receiver<bool>) -> Option<bool> {
  answered.recv_timeout(ANSWER_TIMEOUT).ok()
}

/// Shows a question with `show` (which hands the user's answer to the callback it gets) and waits for the answer: true to
/// go ahead. A question that went away without an answer (its dialog dropped the callback) keeps things as they are.
pub fn ask_user(show: impl FnOnce(Box<dyn FnOnce(bool) + Send>)) -> bool {
  let (answer, answered) = mpsc::channel();
  show(Box::new(move |go| {
    let _ = answer.send(go);
  }));
  answered.recv().unwrap_or(false)
}

/// What the thread that waited does with a quit request once the page answered (`unsaved`, None without an answer):
/// true to quit. With unsaved changes it asks the user (`ask`); when the user does not say to go ahead, the question
/// closes, so the next quit request asks again.
#[cfg(any(target_os = "macos", test))]
fn settle_quit(guard: &QuitGuard, leave: Leave, unsaved: Option<bool>, ask: impl FnOnce(Leave) -> bool) -> bool {
  match after_answer(leave, unsaved) {
    Next::Go => true,
    Next::Question(leave) => {
      let go = ask(leave);
      if !go {
        guard.close_question();
      }
      go
    }
  }
}

/// The guard's state. Managed once (lib.rs).
#[derive(Default)]
pub struct QuitGuard {
  /// The page in the main window answers UNSAVED_CHANGES_QUESTION. Cleared when a page starts loading (lib.rs): a
  /// reload, or a provider's sign-in page, has nobody to answer until the app's page says it listens again.
  #[cfg(any(target_os = "macos", test))]
  listening: AtomicBool,
  state: Mutex<State>,
}

#[derive(Default)]
struct State {
  /// The id of the next question to the page.
  #[cfg(any(target_os = "macos", test))]
  next_id: u64,
  /// The question the page has not answered yet, and where its answer goes.
  waiting: Option<(u64, mpsc::Sender<bool>)>,
  /// A question about unsaved changes is open: the one to the page, or the user's.
  asking: bool,
  /// The user let Sparkle's relaunch go: its installer's quit request goes ahead.
  #[cfg(any(target_os = "macos", test))]
  relaunch_agreed: bool,
}

impl QuitGuard {
  /// The main window started loading a page.
  #[cfg(any(target_os = "macos", test))]
  pub fn page_loading(&self) {
    self.listening.store(false, Ordering::SeqCst);
  }

  /// The app's page answers the question from now on.
  #[cfg(any(target_os = "macos", test))]
  pub fn listen(&self) {
    self.listening.store(true, Ordering::SeqCst);
  }

  /// The state, also after a panic elsewhere left the lock poisoned: every change to it is a single assignment.
  fn state(&self) -> MutexGuard<'_, State> {
    self.state.lock().unwrap_or_else(PoisonError::into_inner)
  }

  /// Answers a terminate request ([`decide`]); an Ask opens the question.
  #[cfg(any(target_os = "macos", test))]
  pub fn reply(&self, requester: Requester) -> Reply {
    let mut state = self.state();
    let situation = Situation { listening: self.listening.load(Ordering::SeqCst), asking: state.asking, relaunch_agreed: state.relaunch_agreed };
    let reply = decide(requester, situation);
    if matches!(reply, Reply::Ask(_)) {
      state.asking = true;
    }
    reply
  }

  /// A new question to the page: the id it goes out with, and where the answer to it arrives.
  #[cfg(any(target_os = "macos", test))]
  pub fn ask_page(&self) -> (u64, mpsc::Receiver<bool>) {
    let mut state = self.state();
    let id = state.next_id;
    state.next_id += 1;
    let (answer, answered) = mpsc::channel();
    state.waiting = Some((id, answer));
    (id, answered)
  }

  /// The page's answer to question `id`: whether a page holds unsaved changes. Returns whether a question waited for it
  /// (an answer that comes after the wait gave up, or to an earlier question, goes nowhere).
  pub fn answer(&self, id: u64, unsaved: bool) -> bool {
    let mut state = self.state();
    match state.waiting.take() {
      Some((waiting, answer)) if waiting == id => answer.send(unsaved).is_ok(),
      other => {
        state.waiting = other;
        false
      }
    }
  }

  /// Opens a question of the caller's own (the web client's restart or reload); false while another question is open.
  pub fn open_question(&self) -> bool {
    let mut state = self.state();
    !std::mem::replace(&mut state.asking, true)
  }

  /// The open question ended without the app ending: the next request asks again.
  pub fn close_question(&self) {
    let mut state = self.state();
    state.asking = false;
    state.waiting = None;
  }

  /// Whether Sparkle's installer may end the app without the question: the user let the relaunch go, after the web client
  /// asked about unsaved changes. Undone when the relaunch stays held or Sparkle gives the update up (updates.rs).
  #[cfg(any(target_os = "macos", test))]
  pub fn agree_to_relaunch(&self, agreed: bool) {
    self.state().relaunch_agreed = agreed;
  }
}

/// The page in the main window answers UNSAVED_CHANGES_QUESTION from now on. Until it says so (and again after a page
/// starts loading), nobody could answer, so a quit does not wait for an answer. Only macOS asks before it quits; elsewhere
/// nothing waits for the answer.
#[tauri::command]
pub fn unsaved_changes_listening(guard: tauri::State<'_, QuitGuard>) {
  #[cfg(target_os = "macos")]
  guard.listen();
  #[cfg(not(target_os = "macos"))]
  let _ = guard;
}

/// The page's answer to UNSAVED_CHANGES_QUESTION `id`: whether a page holds changes that are not saved, or is saving
/// them.
#[tauri::command]
pub fn unsaved_changes_answer(guard: tauri::State<'_, QuitGuard>, id: u64, unsaved: bool) {
  guard.answer(id, unsaved);
}

/// Asks the user before a restart for an update or a reload while a settings page holds unsaved changes (the web client
/// asks it: before it lets Sparkle relaunch on macOS, before it installs the update on Windows and Linux, and before
/// Reload in the menu bar loads the page again). True for "Restart anyway" or "Reload anyway"; false for "Cancel", for
/// a question that went away unanswered, and while another such question is open, which answers for it too.
#[tauri::command]
pub async fn ask_before_leaving<R: tauri::Runtime>(app: tauri::AppHandle<R>, leave: Leave) -> bool {
  use tauri::Manager;

  if !app.state::<QuitGuard>().open_question() {
    return false;
  }
  let asking = app.clone();
  let go = tauri::async_runtime::spawn_blocking(move || ask_user(|answered| show_question(&asking, leave, answered))).await.unwrap_or(false);
  app.state::<QuitGuard>().close_question();
  go
}

/// Shows the question on the main window, which comes back first (it may be closed, which only hides it on macOS, or
/// minimized). `answered` gets true for the button that goes ahead, false for "Cancel" (also Escape).
pub fn show_question<R: tauri::Runtime>(app: &tauri::AppHandle<R>, leave: Leave, answered: impl FnOnce(bool) + Send + 'static) {
  use tauri::Manager;
  use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

  crate::menu::show_main_window(app);
  let (title, message) = dialog_text(cfg!(windows));
  let mut dialog = app
    .dialog()
    .message(message)
    .title(title)
    .kind(MessageDialogKind::Warning)
    // "Cancel" is the second button: the dialog plugin reads Escape, or a dialog closed without a button, as that one.
    .buttons(MessageDialogButtons::OkCancelCustom(leave.go_label().to_string(), CANCEL.to_string()));
  if let Some(window) = app.get_webview_window("main") {
    // A sheet on the window in macOS, so the app is not locked in a modal question while the system wants it to quit.
    dialog = dialog.parent(&window);
  }
  dialog.show(answered);
}

/// Ends the app the way Tauri ends it itself: RunEvent::Exit runs (lib.rs), then the process ends. Sparkle's installer,
/// when it waits for that, then installs and relaunches.
#[cfg(target_os = "macos")]
fn quit(app: &tauri::AppHandle) {
  app.exit(0);
}

/// Asks the page about unsaved changes for a quit request that was put off, then quits or asks the user (macOS).
#[cfg(target_os = "macos")]
fn ask(app: &tauri::AppHandle, leave: Leave) {
  use tauri::{Emitter, Manager};

  let (id, answered) = app.state::<QuitGuard>().ask_page();
  let asked = match app.emit_to("main", UNSAVED_CHANGES_QUESTION, id) {
    Ok(()) => true,
    Err(error) => {
      log::error!("Asking the page about unsaved changes before quitting failed: {error}");
      false
    }
  };
  let app = app.clone();
  let waiting = std::thread::Builder::new().name("unsaved-changes-answer".into()).spawn({
    let app = app.clone();
    move || {
      let unsaved = if asked { page_answer(&answered) } else { None };
      let guard = app.state::<QuitGuard>();
      if settle_quit(&guard, leave, unsaved, |leave| ask_user(|answered| show_question(&app, leave, answered))) {
        quit(&app);
      }
    }
  });
  if let Err(error) = waiting {
    log::error!("Waiting for the page's answer before quitting failed: {error}");
    quit(&app);
  }
}

/// Gives tao's application delegate `applicationShouldTerminate:` once the app has launched (lib.rs, at the main window's
/// first page load: before it, no page could answer anyway).
#[cfg(target_os = "macos")]
pub fn install(app: &tauri::AppHandle) {
  appkit::install(app);
}

/// `-applicationShouldTerminate:` for tao's application delegate.
#[cfg(target_os = "macos")]
mod appkit {
  use std::ffi::CStr;
  use std::sync::{Once, OnceLock};

  use objc2::rc::Retained;
  use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
  use objc2::{MainThreadMarker, msg_send, sel};
  use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
  use objc2_foundation::NSString;

  use super::{QuitEvent, QuitGuard, Reply};

  /// The app the delegate method asks.
  static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
  static INSTALL: Once = Once::new();

  /// The method's type encoding: it returns an NSApplicationTerminateReply (NSUInteger) and takes the application.
  pub(super) const SHOULD_TERMINATE_TYPES: &CStr = c"Q@:@";

  const fn four_char_code(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
  }

  /// kCoreEventClass and kAEQuitApplication: the quit Apple event.
  pub(super) const CORE_EVENT_CLASS: u32 = four_char_code(b"aevt");
  pub(super) const QUIT_APPLICATION: u32 = four_char_code(b"quit");
  /// kAEQuitReason: "if present is the reason the quit is being sent" (kAEQuitAll, kAEShutDown, kAERestart,
  /// kAEReallyLogOut), AERegistry.h. Apple's own sample reads it as an attribute of the event (as kEventParamReason);
  /// the header calls it a parameter. Either says the system sent the quit.
  pub(super) const QUIT_REASON: u32 = four_char_code(b"why?");
  /// keySenderPIDAttr: the process that sent the event, AEDataModel.h.
  const SENDER_PID: u32 = four_char_code(b"spid");

  type ShouldTerminate = extern "C-unwind" fn(&AnyObject, Sel, Option<&AnyObject>) -> NSApplicationTerminateReply;

  /// Adds the method to the class of the app's delegate (tao's), once. AppKit may take note of what a delegate answers
  /// when it is set, so the delegate is set again afterwards. Not during `applicationDidFinishLaunching:` (where setup
  /// runs): that notification is being delivered then, and could reach the delegate set again a second time. Main thread.
  pub fn install(app: &tauri::AppHandle) {
    INSTALL.call_once(|| {
      let Some(mtm) = MainThreadMarker::new() else {
        log::error!("Quitting can only be set up to ask about unsaved changes on the main thread");
        return;
      };
      let application = NSApplication::sharedApplication(mtm);
      let Some(delegate) = application.delegate() else {
        log::error!("The app has no delegate to ask before it quits; quitting does not ask about unsaved changes");
        return;
      };
      let _ = APP.set(app.clone());
      let object: &AnyObject = delegate.as_ref();
      let class: &AnyClass = object.class();
      // SAFETY: the same function pointer type with the argument and return types Imp leaves out; the runtime calls it
      // with the arguments of `applicationShouldTerminate:` (the receiver, the selector, the application).
      let imp = unsafe { std::mem::transmute::<ShouldTerminate, Imp>(should_terminate) };
      // SAFETY: adding a method to a registered class is allowed; the implementation matches the method's signature and
      // SHOULD_TERMINATE_TYPES is its type encoding. It adds nothing when the class implements the method already.
      let added = unsafe { objc2::ffi::class_addMethod(std::ptr::from_ref(class).cast_mut(), sel!(applicationShouldTerminate:), imp, SHOULD_TERMINATE_TYPES.as_ptr()) };
      if !added.as_bool() {
        log::error!("The app's delegate answers applicationShouldTerminate: already; quitting does not ask about unsaved changes");
        return;
      }
      application.setDelegate(None);
      application.setDelegate(Some(&*delegate));
    });
  }

  extern "C-unwind" fn should_terminate(_this: &AnyObject, _cmd: Sel, _sender: Option<&AnyObject>) -> NSApplicationTerminateReply {
    // Nothing may unwind into AppKit: should anything here fail that way, the app quits as it did before the guard.
    std::panic::catch_unwind(answer).unwrap_or(NSApplicationTerminateReply::TerminateNow)
  }

  fn answer() -> NSApplicationTerminateReply {
    use tauri::Manager;

    let Some(app) = APP.get() else {
      return NSApplicationTerminateReply::TerminateNow;
    };
    let Some(guard) = app.try_state::<QuitGuard>() else {
      return NSApplicationTerminateReply::TerminateNow;
    };
    let event = current_apple_event().map(|event| describe(&event));
    match guard.reply(super::requester(event.as_ref())) {
      Reply::Now => NSApplicationTerminateReply::TerminateNow,
      Reply::Wait => NSApplicationTerminateReply::TerminateCancel,
      Reply::Ask(leave) => {
        super::ask(app, leave);
        NSApplicationTerminateReply::TerminateCancel
      }
    }
  }

  /// The Apple event AppKit is handling on this thread (the quit event of the Dock, a script, a logout or Sparkle's
  /// installer); none when the Quit item or ⌘Q asked.
  fn current_apple_event() -> Option<Retained<AnyObject>> {
    let manager = AnyClass::get(c"NSAppleEventManager")?;
    // SAFETY: +sharedAppleEventManager returns the shared NSAppleEventManager and -currentAppleEvent the
    // NSAppleEventDescriptor being handled on this thread, or nil (NSAppleEventManager.h).
    unsafe {
      let manager: Retained<AnyObject> = msg_send![manager, sharedAppleEventManager];
      msg_send![&*manager, currentAppleEvent]
    }
  }

  /// What the guard needs to know of an Apple event (an NSAppleEventDescriptor).
  pub(super) fn describe(event: &AnyObject) -> QuitEvent {
    // SAFETY: NSAppleEventDescriptor's getters (NSAppleEventDescriptor.h): -eventClass and -eventID return FourCharCodes,
    // -attributeDescriptorForKeyword: and -paramDescriptorForKeyword: take an AEKeyword (a FourCharCode) and return a
    // descriptor or nil, -int32Value returns an SInt32.
    let (class, id, reason, sender) = unsafe {
      let class: u32 = msg_send![event, eventClass];
      let id: u32 = msg_send![event, eventID];
      let reason_attribute: Option<Retained<AnyObject>> = msg_send![event, attributeDescriptorForKeyword: QUIT_REASON];
      let reason_parameter: Option<Retained<AnyObject>> = msg_send![event, paramDescriptorForKeyword: QUIT_REASON];
      let sender: Option<Retained<AnyObject>> = msg_send![event, attributeDescriptorForKeyword: SENDER_PID];
      let sender: Option<i32> = sender.map(|sender| msg_send![&*sender, int32Value]);
      (class, id, reason_attribute.is_some() || reason_parameter.is_some(), sender)
    };
    QuitEvent { quit: class == CORE_EVENT_CLASS && id == QUIT_APPLICATION, reason, sender: sender.and_then(bundle_identifier) }
  }

  /// The bundle identifier of a running app, by its process id.
  pub(super) fn bundle_identifier(pid: i32) -> Option<String> {
    let class = AnyClass::get(c"NSRunningApplication")?;
    // SAFETY: +runningApplicationWithProcessIdentifier: takes a pid_t and returns the NSRunningApplication or nil, and
    // -bundleIdentifier returns an NSString or nil (NSRunningApplication.h).
    let identifier: Option<Retained<NSString>> = unsafe {
      let application: Option<Retained<AnyObject>> = msg_send![class, runningApplicationWithProcessIdentifier: pid];
      match application {
        Some(application) => msg_send![&*application, bundleIdentifier],
        None => None,
      }
    };
    identifier.map(|identifier| identifier.to_string())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const EVERY_SITUATION: [Situation; 8] = [
    Situation { listening: false, asking: false, relaunch_agreed: false },
    Situation { listening: true, asking: false, relaunch_agreed: false },
    Situation { listening: false, asking: true, relaunch_agreed: false },
    Situation { listening: true, asking: true, relaunch_agreed: false },
    Situation { listening: false, asking: false, relaunch_agreed: true },
    Situation { listening: true, asking: false, relaunch_agreed: true },
    Situation { listening: false, asking: true, relaunch_agreed: true },
    Situation { listening: true, asking: true, relaunch_agreed: true },
  ];

  const LISTENING: Situation = Situation { listening: true, asking: false, relaunch_agreed: false };

  /// A question whose dialog went away without calling back.
  fn question_dropped(callback: Box<dyn FnOnce(bool) + Send>) {
    drop(callback);
  }

  #[test]
  fn the_question_says_what_is_at_stake_and_what_each_button_does() {
    assert_eq!(UNSAVED_CHANGES, "You have unsaved changes in Settings.");
    assert_eq!((Leave::Quit.go_label(), Leave::Restart.go_label(), Leave::Reload.go_label(), CANCEL), ("Quit anyway", "Restart anyway", "Reload anyway", "Cancel"));
    // The alert's own text on macOS and Linux; the message under the app's name on Windows, whose caption is the title.
    assert_eq!(dialog_text(false), (UNSAVED_CHANGES, ""));
    assert_eq!(dialog_text(true), ("Tresso", UNSAVED_CHANGES));
  }

  /// The web client names a restart or a reload; it cannot ask the shell about quitting.
  #[test]
  fn the_web_client_asks_about_a_restart_or_a_reload_only() {
    assert_eq!(serde_json::from_str::<Leave>("\"restart\"").unwrap(), Leave::Restart);
    assert_eq!(serde_json::from_str::<Leave>("\"reload\"").unwrap(), Leave::Reload);
    assert!(serde_json::from_str::<Leave>("\"quit\"").is_err());
  }

  #[test]
  fn dirty_means_ask() {
    assert_eq!(decide(Requester::User, LISTENING), Reply::Ask(Leave::Quit));
    assert_eq!(after_answer(Leave::Quit, Some(true)), Next::Question(Leave::Quit));
    // The user's answer decides.
    let guard = QuitGuard::default();
    assert!(settle_quit(&guard, Leave::Quit, Some(true), |leave| ask_user(|answered| answered(leave == Leave::Quit))));
    assert!(!settle_quit(&guard, Leave::Quit, Some(true), |_| ask_user(|answered| answered(false))));
  }

  #[test]
  fn clean_means_quit() {
    assert_eq!(after_answer(Leave::Quit, Some(false)), Next::Go);
    assert_eq!(after_answer(Leave::Restart, Some(false)), Next::Go);
    // Nobody is asked.
    let guard = QuitGuard::default();
    assert!(settle_quit(&guard, Leave::Quit, Some(false), |_| panic!("asked without unsaved changes")));
  }

  #[test]
  fn no_answer_means_quit() {
    // The page did not answer in time (it hangs).
    assert_eq!(after_answer(Leave::Quit, None), Next::Go);
    let guard = QuitGuard::default();
    assert!(settle_quit(&guard, Leave::Quit, None, |_| panic!("asked without an answer from the page")));
    // No page listens (one is loading, or a provider's sign-in page is in the window): nothing to wait for.
    assert_eq!(decide(Requester::User, Situation { listening: false, ..LISTENING }), Reply::Now);
    guard.listen();
    guard.page_loading();
    assert_eq!(guard.reply(Requester::User), Reply::Now);
    // An answer after the wait gave up goes nowhere.
    guard.listen();
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
    let (id, answered) = guard.ask_page();
    drop(answered);
    assert!(!guard.answer(id, true));
  }

  /// A page that does not answer holds the quit for ANSWER_TIMEOUT (three seconds), not longer; one that answers in
  /// time is heard.
  #[test]
  fn the_wait_for_the_page_ends_after_three_seconds() {
    assert_eq!(ANSWER_TIMEOUT, Duration::from_secs(3));
    let guard = QuitGuard::default();
    let (_, answered) = guard.ask_page();
    let (done, waited) = mpsc::channel();
    std::thread::spawn(move || {
      let started = std::time::Instant::now();
      let _ = done.send((page_answer(&answered), started.elapsed()));
    });
    // Watched from here, so a wait that never ends fails the test instead of hanging it.
    let (answer, elapsed) = waited.recv_timeout(ANSWER_TIMEOUT * 4).expect("the wait for the page's answer did not end");
    assert_eq!(answer, None);
    assert!(elapsed >= ANSWER_TIMEOUT, "{elapsed:?}");

    // An answer that comes while the wait runs ends it.
    let (id, answered) = guard.ask_page();
    std::thread::scope(|scope| {
      scope.spawn(|| {
        std::thread::sleep(Duration::from_millis(50));
        assert!(guard.answer(id, true));
      });
      assert_eq!(page_answer(&answered), Some(true));
    });
  }

  /// A question whose dialog dropped its callback is a "Cancel": the app stays, and the next quit request asks again
  /// instead of being swallowed by a question nobody can answer.
  #[test]
  fn a_question_that_went_away_unanswered_does_not_hold_the_next_quit() {
    assert!(!ask_user(question_dropped));
    assert!(ask_user(|answered| answered(true)));
    assert!(!ask_user(|answered| answered(false)));

    let guard = QuitGuard::default();
    guard.listen();
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
    assert!(!settle_quit(&guard, Leave::Quit, Some(true), |_| ask_user(question_dropped)));
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
    // The same after "Cancel".
    assert!(!settle_quit(&guard, Leave::Quit, Some(true), |_| ask_user(|answered| answered(false))));
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
  }

  #[test]
  fn system_shutdown_is_not_held() {
    for situation in EVERY_SITUATION {
      assert_eq!(decide(Requester::System, situation), Reply::Now, "{situation:?}");
    }
    // Also while the question about the user's own quit is open, and whatever the page would say.
    let guard = QuitGuard::default();
    guard.listen();
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
    assert_eq!(guard.reply(Requester::System), Reply::Now);
  }

  #[test]
  fn update_restart_asks() {
    // Sparkle's installer, for a relaunch nobody asked about (Sparkle resumed an update whose relaunch was put off).
    assert_eq!(decide(Requester::Updater, LISTENING), Reply::Ask(Leave::Restart));
    assert_eq!(after_answer(Leave::Restart, Some(true)), Next::Question(Leave::Restart));
    // The web client asked before it let the relaunch go: the installer's request is not asked about again.
    assert_eq!(decide(Requester::Updater, Situation { relaunch_agreed: true, ..LISTENING }), Reply::Now);
    // An agreement to a relaunch is not one to quit.
    assert_eq!(decide(Requester::User, Situation { relaunch_agreed: true, ..LISTENING }), Reply::Ask(Leave::Quit));

    let guard = QuitGuard::default();
    guard.listen();
    guard.agree_to_relaunch(true);
    assert_eq!(guard.reply(Requester::Updater), Reply::Now);
    guard.agree_to_relaunch(false);
    assert_eq!(guard.reply(Requester::Updater), Reply::Ask(Leave::Restart));
  }

  #[test]
  fn an_open_question_answers_every_request_until_it_closes() {
    let guard = QuitGuard::default();
    guard.listen();
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
    assert_eq!(guard.reply(Requester::User), Reply::Wait);
    assert_eq!(guard.reply(Requester::Updater), Reply::Wait);
    // The web client's restart or reload question waits too: the open one answers for it.
    assert!(!guard.open_question());
    guard.close_question();
    assert!(guard.open_question());
    assert_eq!(guard.reply(Requester::User), Reply::Wait);
    guard.close_question();
    assert_eq!(guard.reply(Requester::User), Reply::Ask(Leave::Quit));
  }

  #[test]
  fn an_answer_reaches_only_the_question_it_answers() {
    let guard = QuitGuard::default();
    let (first, _) = guard.ask_page();
    let (second, answered) = guard.ask_page();
    assert_ne!(first, second);
    assert!(!guard.answer(first, true));
    assert!(guard.answer(second, true));
    assert_eq!(answered.recv_timeout(ANSWER_TIMEOUT).ok(), Some(true));
    // Answered once: a second answer goes nowhere.
    assert!(!guard.answer(second, false));
  }

  /// The web client listens for the question and calls the commands by these names.
  #[test]
  fn the_web_client_answers_by_these_names() {
    let desktop = include_str!("../../../web/src/platform/desktop.ts");
    assert!(desktop.contains(&format!("'{UNSAVED_CHANGES_QUESTION}'")));
    for command in ["unsaved_changes_listening", "unsaved_changes_answer"] {
      assert!(desktop.contains(&format!("'{command}'")), "the web client does not call {command}");
    }
    assert!(include_str!("../../../web/src/platform/updates.ts").contains("'ask_before_leaving'"));
  }

  #[test]
  fn tells_who_asks_to_quit_from_the_apple_event() {
    let quit = |reason: bool, sender: Option<&str>| QuitEvent { quit: true, reason, sender: sender.map(str::to_string) };
    // The Quit item and ⌘Q come without an Apple event.
    assert_eq!(requester(None), Requester::User);
    assert_eq!(requester(Some(&quit(false, Some("com.apple.dock")))), Requester::User);
    assert_eq!(requester(Some(&quit(false, None))), Requester::User);
    assert_eq!(requester(Some(&quit(true, Some("com.apple.loginwindow")))), Requester::System);
    assert_eq!(requester(Some(&quit(true, None))), Requester::System);
    assert_eq!(requester(Some(&quit(false, Some(SPARKLE_UPDATER)))), Requester::Updater);
    // Another event AppKit handles while something asks to terminate is no quit request of its own.
    assert_eq!(requester(Some(&QuitEvent { quit: false, reason: true, sender: Some(SPARKLE_UPDATER.to_string()) })), Requester::User);
  }

  /// The type encoding the method is added with is the one objc2 gives its signature.
  #[cfg(target_os = "macos")]
  #[test]
  fn the_method_is_added_with_its_own_type_encoding() {
    use objc2::encode::Encode;
    use objc2::runtime::{AnyObject, Sel};
    use objc2_app_kit::NSApplicationTerminateReply;

    let expected = format!("{}{}{}{}", NSApplicationTerminateReply::ENCODING, <&AnyObject>::ENCODING, Sel::ENCODING, <Option<&AnyObject>>::ENCODING);
    assert_eq!(appkit::SHOULD_TERMINATE_TYPES.to_str().unwrap(), expected);
  }

  /// Through Foundation's own Apple events: a quit with a reason is the system's (the reason read as the attribute Apple's
  /// sample reads, and as the parameter AERegistry.h names), one without is the user's, and an event of another kind is
  /// no quit.
  #[cfg(target_os = "macos")]
  #[test]
  fn reads_the_quit_apple_event() {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};

    let class = AnyClass::get(c"NSAppleEventDescriptor").unwrap();
    let nothing: Option<&AnyObject> = None;
    // SAFETY: +appleEventWithEventClass:eventID:targetDescriptor:returnID:transactionID: takes two FourCharCodes, an
    // optional target, an SInt16 (kAutoGenerateReturnID) and an SInt32 (kAnyTransactionID); +descriptorWithEnumCode:
    // takes a FourCharCode (NSAppleEventDescriptor.h).
    let event = |class_code: u32, id: u32| -> Retained<AnyObject> {
      unsafe { msg_send![class, appleEventWithEventClass: class_code, eventID: id, targetDescriptor: nothing, returnID: -1i16, transactionID: 0i32] }
    };
    let reason = |code: &[u8; 4]| -> Retained<AnyObject> { unsafe { msg_send![class, descriptorWithEnumCode: u32::from_be_bytes(*code)] } };
    let quit = event(appkit::CORE_EVENT_CLASS, appkit::QUIT_APPLICATION);
    assert_eq!(appkit::describe(&quit), QuitEvent { quit: true, reason: false, sender: None });
    assert_eq!(requester(Some(&appkit::describe(&quit))), Requester::User);

    let logout = event(appkit::CORE_EVENT_CLASS, appkit::QUIT_APPLICATION);
    // SAFETY: -setAttributeDescriptor:forKeyword: takes a descriptor and an AEKeyword (NSAppleEventDescriptor.h).
    unsafe {
      let _: () = msg_send![&*logout, setAttributeDescriptor: &*reason(b"rlgo"), forKeyword: appkit::QUIT_REASON];
    }
    assert_eq!(appkit::describe(&logout), QuitEvent { quit: true, reason: true, sender: None });
    assert_eq!(requester(Some(&appkit::describe(&logout))), Requester::System);

    let shutdown = event(appkit::CORE_EVENT_CLASS, appkit::QUIT_APPLICATION);
    // SAFETY: -setParamDescriptor:forKeyword: takes a descriptor and an AEKeyword (NSAppleEventDescriptor.h).
    unsafe {
      let _: () = msg_send![&*shutdown, setParamDescriptor: &*reason(b"shut"), forKeyword: appkit::QUIT_REASON];
    }
    assert_eq!(appkit::describe(&shutdown), QuitEvent { quit: true, reason: true, sender: None });
    assert_eq!(requester(Some(&appkit::describe(&shutdown))), Requester::System);

    let open_url = event(u32::from_be_bytes(*b"GURL"), u32::from_be_bytes(*b"GURL"));
    assert!(!appkit::describe(&open_url).quit);
    // Asking who a running process is does not fail, and this test is not Sparkle's installer.
    assert_ne!(appkit::bundle_identifier(i32::try_from(std::process::id()).unwrap()).as_deref(), Some(SPARKLE_UPDATER));
  }

  /// SPARKLE_UPDATER is the bundle identifier of the agent in the bundled Sparkle (apps/desktop/.sparkle, which
  /// scripts/fetch-sparkle.mjs fetches before a macOS build).
  #[cfg(target_os = "macos")]
  #[test]
  fn the_updater_is_the_agent_of_the_bundled_sparkle() {
    let plist = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../.sparkle/Sparkle.framework/Updater.app/Contents/Info.plist")).unwrap();
    let key = plist.find("<key>CFBundleIdentifier</key>").unwrap();
    let value = plist[key..].split("<string>").nth(1).unwrap().split("</string>").next().unwrap();
    assert_eq!(value, SPARKLE_UPDATER);
  }
}
