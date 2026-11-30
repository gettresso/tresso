//! Updates. The macOS app updates through Sparkle: its own windows ask, show the release notes, download, verify the
//! EdDSA signature and relaunch. The framework is bundled (tauri.macos.conf.json) and loaded at runtime, so a
//! development build without it simply has no updater. Windows and Linux update through Tauri's updater plugin, which
//! the web client drives.
//!
//! Before Sparkle relaunches into an update it asks the web client (UPDATE_RELAUNCH_REQUESTED), which saves the open
//! draft, waits for uploads and a send under way, and, while a settings page holds unsaved changes, asks the user
//! ("Restart anyway" or "Cancel", quit.rs); it then answers with `update_relaunch`. Held back, the relaunch waits for
//! that answer, and Sparkle still installs the update when the app quits. Once the web client let the relaunch go, the
//! quit request Sparkle's installer sends goes ahead without a second question. Sparkle does not ask when it resumes an
//! update whose earlier relaunch was put off: it then restarts at once. The drafts are on this device as they are typed
//! (saved shortly after typing stops), so that loses at most the last moment of typing, and unsaved settings are asked
//! about when the installer's quit request comes (quit.rs).

use std::sync::atomic::{AtomicBool, Ordering};

/// Sent to the main window when Sparkle wants to relaunch for an update; the web client answers with
/// `update_relaunch`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const UPDATE_RELAUNCH_REQUESTED: &str = "tresso://update-relaunch-requested";

/// Whether the web client listens for UPDATE_RELAUNCH_REQUESTED. Until it does (or when it never loads), nobody could
/// answer, so Sparkle relaunches right away rather than wait forever. Every page load of the main window clears it
/// (lib.rs): a reload, or a sign-in page of a mail provider, has no listener until the app's page says so again.
#[derive(Default)]
pub struct UpdateListener(AtomicBool);

impl UpdateListener {
  #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
  fn is_listening(&self) -> bool {
    self.0.load(Ordering::SeqCst)
  }

  /// The main window started loading a page.
  pub fn page_loading(&self) {
    self.0.store(false, Ordering::SeqCst);
  }
}

#[cfg(target_os = "macos")]
mod sparkle {
  use std::cell::{Cell, RefCell};

  use block2::{Block, RcBlock};
  use objc2::rc::{Allocated, Retained};
  use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
  use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
  use objc2_foundation::{NSBundle, NSString};

  /// Asked when Sparkle wants to relaunch: true when the web client was told and answers through
  /// [`continue_relaunch`].
  pub type Ask = Box<dyn Fn() -> bool>;

  /// Told when Sparkle gave an update up (an installer error, a cancelled authorization).
  pub type Aborted = Box<dyn Fn()>;

  struct Sparkle {
    /// The SPUStandardUpdaterController, which lives as long as the app.
    controller: Retained<AnyObject>,
    /// Sparkle keeps its delegate weakly: this keeps it alive.
    _delegate: Retained<Delegate>,
  }

  thread_local! {
    /// Main thread only: the running updater.
    static SPARKLE: RefCell<Option<Sparkle>> = const { RefCell::new(None) };
    /// Main thread only: the block Sparkle gave to continue a relaunch it holds back.
    static RELAUNCH: RefCell<Option<RcBlock<dyn Fn()>>> = const { RefCell::new(None) };
    /// Main thread only: the web client was asked about the held relaunch and has not answered. "Later" answers too,
    /// so a page that loads again takes over only a question nobody answered, never a relaunch put off on purpose.
    static ASKED: Cell<bool> = const { Cell::new(false) };
  }

  #[doc(hidden)]
  pub struct DelegateIvars {
    ask: Ask,
    aborted: Aborted,
  }

  define_class!(
    // SAFETY: NSObject has no subclassing requirements and Delegate does not implement Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    // Objective-C class names are global: a plain "Delegate" could clash.
    #[name = "TressoSparkleUpdaterDelegate"]
    #[ivars = DelegateIvars]
    struct Delegate;

    // SAFETY: NSObjectProtocol has no requirements beyond being an NSObject.
    unsafe impl NSObjectProtocol for Delegate {}

    impl Delegate {
      /// SPUUpdaterDelegate: holds the relaunch back while the web client gets ready; NO (relaunch now) when nobody
      /// can answer.
      // SAFETY: the selector takes the updater, the appcast item and a `void (^)(void)` block, and returns BOOL, as
      // declared here.
      #[unsafe(method(updater:shouldPostponeRelaunchForUpdate:untilInvokingBlock:))]
      fn postpone_relaunch(&self, _updater: &AnyObject, _item: &AnyObject, install: &Block<dyn Fn()>) -> Bool {
        RELAUNCH.with(|slot| *slot.borrow_mut() = Some(install.copy()));
        if (self.ivars().ask)() {
          Bool::YES
        } else {
          RELAUNCH.with(|slot| slot.borrow_mut().take());
          Bool::NO
        }
      }

      /// SPUUpdaterDelegate: the update cycle stopped (an installer error, a cancelled authorization). A relaunch held
      /// from it can no longer continue, so it is forgotten, and so is a relaunch the user let go: no quit request of
      /// Sparkle's installer is let through for it any more.
      // SAFETY: the selector takes the updater and an NSError, and returns void.
      #[unsafe(method(updater:didAbortWithError:))]
      fn did_abort(&self, _updater: &AnyObject, error: &AnyObject) {
        gave_up(is_no_update_error(error), &*self.ivars().aborted);
      }
    }
  );

  /// Sparkle ended an update cycle (`no_update`: only because no new update was found, which says nothing about an
  /// update already held). Otherwise a relaunch held from it can no longer continue, so it is forgotten, and `aborted`
  /// is told.
  pub(super) fn gave_up(no_update: bool, aborted: &dyn Fn()) {
    if !no_update {
      RELAUNCH.with(|slot| slot.borrow_mut().take());
      aborted();
    }
  }

  impl Delegate {
    fn new(mtm: MainThreadMarker, ask: Ask, aborted: Aborted) -> Retained<Self> {
      let this = Self::alloc(mtm).set_ivars(DelegateIvars { ask, aborted });
      // SAFETY: NSObject's designated initializer on a freshly allocated instance whose ivars are set.
      unsafe { msg_send![super(this), init] }
    }
  }

  /// Sparkle's "no new update was found" error (SUSparkleErrorDomain, SUNoUpdateError in SUErrors.h).
  const NO_UPDATE_ERROR: isize = 1001;

  pub(super) fn is_no_update_error(error: &AnyObject) -> bool {
    let domain = NSString::from_str("SUSparkleErrorDomain");
    // SAFETY: `code` is NSError's NSInteger getter and `domain` its NSString getter; isEqualToString: compares two
    // NSStrings and returns BOOL.
    unsafe {
      let code: isize = msg_send![error, code];
      let error_domain: Retained<NSString> = msg_send![error, domain];
      code == NO_UPDATE_ERROR && error_domain.isEqualToString(&domain)
    }
  }

  /// Loads Sparkle from the app's Frameworks folder and starts its updater, which then checks on its own schedule
  /// (SUEnableAutomaticChecks in Info.plist). Must run on the main thread. Returns whether Sparkle runs.
  pub fn start(ask: Ask, aborted: Aborted) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
      eprintln!("Sparkle must start on the main thread");
      return false;
    };
    if running() {
      return true;
    }
    let Some(frameworks) = NSBundle::mainBundle().privateFrameworksPath() else {
      return false;
    };
    let path = NSString::from_str(&format!("{frameworks}/Sparkle.framework"));
    let Some(bundle) = NSBundle::bundleWithPath(&path) else {
      eprintln!("Sparkle is not bundled; this build does not update itself");
      return false;
    };
    // SAFETY: loading a framework the app ships, from its own bundle.
    if !unsafe { bundle.load() } {
      eprintln!("Sparkle is bundled but could not be loaded");
      return false;
    }
    let Some(class) = AnyClass::get(c"SPUStandardUpdaterController") else {
      eprintln!("Sparkle loaded without SPUStandardUpdaterController");
      return false;
    };
    let delegate = Delegate::new(mtm, ask, aborted);
    let nil: Option<&AnyObject> = None;
    // SAFETY: -initWithStartingUpdater:updaterDelegate:userDriverDelegate: is Sparkle 2's designated initializer (BOOL,
    // an SPUUpdaterDelegate, an optional SPUStandardUserDriverDelegate) and returns the controller or nil. The delegate
    // implements only optional protocol methods, with the signatures Sparkle declares.
    let controller: Option<Retained<AnyObject>> = unsafe {
      let allocated: Allocated<AnyObject> = msg_send![class, alloc];
      msg_send![allocated, initWithStartingUpdater: Bool::YES, updaterDelegate: &*delegate, userDriverDelegate: nil]
    };
    let Some(controller) = controller else {
      eprintln!("Sparkle's updater controller did not start");
      return false;
    };
    SPARKLE.with(|slot| *slot.borrow_mut() = Some(Sparkle { controller, _delegate: delegate }));
    true
  }

  /// Opens Sparkle's "Check for Updates" window. Must run on the main thread; does nothing without Sparkle.
  pub fn check() {
    SPARKLE.with(|slot| {
      if let Some(sparkle) = slot.borrow().as_ref() {
        let nil: Option<&AnyObject> = None;
        // SAFETY: -checkForUpdates: is the IBAction behind Sparkle's own "Check for Updates…" menu item.
        let _: () = unsafe { msg_send![&*sparkle.controller, checkForUpdates: nil] };
      }
    });
  }

  pub fn running() -> bool {
    SPARKLE.with(|slot| slot.borrow().is_some())
  }

  /// Sparkle's objects live on the main thread, and so does what this module keeps (thread locals): anywhere else it
  /// would see no updater and no held relaunch. Sync commands run there; this says so loudly should that change.
  pub fn on_main_thread() -> bool {
    let main = MainThreadMarker::new().is_some();
    if !main {
      eprintln!("Sparkle was called off the main thread; the call does nothing");
    }
    main
  }

  /// True while Sparkle holds a relaunch back for the web client's answer (main thread).
  pub fn relaunch_pending() -> bool {
    RELAUNCH.with(|slot| slot.borrow().is_some())
  }

  /// Notes that the web client was asked (true) or answered (false).
  pub fn set_asked(asked: bool) {
    ASKED.with(|cell| cell.set(asked));
  }

  /// A held relaunch the web client was asked about and did not answer (main thread).
  pub fn unanswered() -> bool {
    ASKED.with(Cell::get) && relaunch_pending()
  }

  /// Lets Sparkle install and relaunch the relaunch it holds back; false when none is held.
  pub fn continue_relaunch() -> bool {
    let install = RELAUNCH.with(|slot| slot.borrow_mut().take());
    match install {
      Some(install) => {
        install.call(());
        true
      }
      None => false,
    }
  }
}

/// Asks the web client to get ready for the relaunch Sparkle wants; false when it is not listening, so nobody would
/// answer.
#[cfg(target_os = "macos")]
fn request_relaunch<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
  use tauri::{Emitter, Manager};

  let asked = app.state::<UpdateListener>().is_listening()
    && app.get_webview_window("main").is_some_and(|window| window.emit(UPDATE_RELAUNCH_REQUESTED, ()).is_ok());
  if asked {
    sparkle::set_asked(true);
    // The web client may have to say what it waits for (files on their way, a send): a closed window comes back.
    crate::menu::show_main_window(app);
  }
  asked
}

/// "Check for Updates…" (the app menu, menu.rs, and Settings): with an update already downloaded and waiting for the
/// web client, asks it again instead, so the update is one click away rather than downloaded twice. Main thread.
#[cfg(target_os = "macos")]
pub(crate) fn check_or_relaunch<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
  if !sparkle::on_main_thread() {
    return;
  }
  if !(sparkle::relaunch_pending() && request_relaunch(app)) {
    sparkle::check();
  }
}

/// Starts Sparkle (macOS) and returns whether it runs, so "Check for Updates…" in the app menu (menu.rs) can act.
/// Elsewhere the updater plugin is registered in lib.rs instead.
#[cfg(target_os = "macos")]
pub fn setup(app: &tauri::App) -> bool {
  // A debug bundle (tauri build --debug) would otherwise offer to replace itself with the latest release.
  if cfg!(debug_assertions) {
    return false;
  }
  let handle = app.handle().clone();
  sparkle::start(Box::new(move || request_relaunch(&handle)), relaunch_given_up(app.handle().clone()))
}

/// What Sparkle's delegate tells when Sparkle gave an update up: a relaunch the user let go no longer comes, so no quit
/// request of Sparkle's installer is let through for it any more (quit.rs).
#[cfg(target_os = "macos")]
fn relaunch_given_up<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> sparkle::Aborted {
  Box::new(move || {
    use tauri::Manager;
    app.state::<crate::quit::QuitGuard>().agree_to_relaunch(false);
  })
}

/// How this build updates itself: "sparkle" (macOS), "tauri" (the Windows setup and the Linux AppImage) or "none".
/// None covers macOS without Sparkle (a development build), and the .deb and .msi: the releases only sign the setup
/// and the AppImage, so an update would fail on a .deb and install a second copy next to an .msi. Those update by
/// installing the new release. The web client shows its own update card only for "tauri".
#[tauri::command]
pub fn update_channel() -> &'static str {
  #[cfg(target_os = "macos")]
  {
    if sparkle::running() { "sparkle" } else { "none" }
  }
  #[cfg(not(target_os = "macos"))]
  {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    match bundle_type() {
      Some(BundleType::AppImage | BundleType::Nsis) => "tauri",
      _ => "none",
    }
  }
}

/// Opens Sparkle's check window (macOS), for the button in Settings. A sync command, so it runs on the main thread.
#[tauri::command]
pub fn check_for_updates_natively<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
  #[cfg(target_os = "macos")]
  check_or_relaunch(&app);
  #[cfg(not(target_os = "macos"))]
  let _ = app;
}

/// The web client listens for UPDATE_RELAUNCH_REQUESTED from now on. Returns whether Sparkle holds a relaunch whose
/// question went unanswered because the page went away (a reload, a provider's sign-in page): the web client then
/// answers that one. A relaunch put off with "Later" stays held until "Check for Updates…". A sync command, so it runs
/// on the main thread, where Sparkle lives.
#[tauri::command]
pub fn update_listening(listener: tauri::State<'_, UpdateListener>) -> bool {
  listener.0.store(true, Ordering::SeqCst);
  #[cfg(target_os = "macos")]
  {
    sparkle::on_main_thread() && sparkle::unanswered()
  }
  #[cfg(not(target_os = "macos"))]
  {
    false
  }
}

/// The web client's answer to UPDATE_RELAUNCH_REQUESTED: `proceed` lets Sparkle install and relaunch now; otherwise
/// the relaunch stays held, for "Check for Updates…" to offer again, and the update installs when the app quits.
/// Before it proceeds, the web client asked the user about unsaved settings, so the quit request Sparkle's installer
/// then sends goes ahead without asking again (quit.rs). Returns whether a relaunch went ahead. A sync command, so it
/// runs on the main thread, where Sparkle lives.
#[tauri::command]
pub fn update_relaunch(proceed: bool, guard: tauri::State<'_, crate::quit::QuitGuard>) -> bool {
  #[cfg(target_os = "macos")]
  {
    if !sparkle::on_main_thread() {
      return false;
    }
    sparkle::set_asked(false);
    answer_relaunch(proceed, sparkle::relaunch_pending(), &guard, sparkle::continue_relaunch)
  }
  #[cfg(not(target_os = "macos"))]
  {
    let _ = (proceed, guard);
    false
  }
}

/// Lets the relaunch Sparkle holds (`held`) go on when the web client says so (`proceed`), through `continue_relaunch`,
/// which says whether it went on. The quit guard learns that Sparkle's installer may end the app without the question
/// before Sparkle goes on, so the installer's request finds it however soon it comes; it is undone when no relaunch
/// went on. Returns whether one did.
#[cfg(any(target_os = "macos", test))]
fn answer_relaunch(proceed: bool, held: bool, guard: &crate::quit::QuitGuard, continue_relaunch: impl FnOnce() -> bool) -> bool {
  guard.agree_to_relaunch(proceed && held);
  let relaunched = proceed && continue_relaunch();
  if !relaunched {
    guard.agree_to_relaunch(false);
  }
  relaunched
}

#[cfg(test)]
mod tests {
  use super::answer_relaunch;
  use crate::quit::{QuitGuard, Reply, Requester};

  /// The guard as the installer's quit request finds it: Now when it may end the app without the question.
  fn installer_may_quit(guard: &QuitGuard) -> bool {
    guard.listen();
    let reply = guard.reply(Requester::Updater);
    guard.close_question();
    reply == Reply::Now
  }

  #[test]
  fn a_relaunch_the_web_client_lets_go_is_not_asked_about_again() {
    let guard = QuitGuard::default();
    let mut agreed_before_sparkle_went_on = false;
    assert!(answer_relaunch(true, true, &guard, || {
      agreed_before_sparkle_went_on = installer_may_quit(&guard);
      true
    }));
    assert!(agreed_before_sparkle_went_on);
    assert!(installer_may_quit(&guard));
  }

  #[test]
  fn a_relaunch_that_stays_held_or_did_not_go_on_is_asked_about() {
    let guard = QuitGuard::default();
    // "Later", "Cancel", or a draft that could not be saved: Sparkle is not told to go on.
    assert!(!answer_relaunch(false, true, &guard, || panic!("Sparkle went on without the web client's yes")));
    assert!(!installer_may_quit(&guard));
    // Sparkle no longer held one (it gave it up meanwhile).
    assert!(!answer_relaunch(true, false, &guard, || false));
    assert!(!installer_may_quit(&guard));
    // A relaunch let go earlier does not carry over to one that did not go on.
    assert!(answer_relaunch(true, true, &guard, || true));
    assert!(!answer_relaunch(true, true, &guard, || false));
    assert!(!installer_may_quit(&guard));
  }

  /// When Sparkle gives an update up (an installer error, a cancelled authorization), a relaunch the user let go is
  /// forgotten: Sparkle's delegate tells the guard, and its installer's later quit request is asked about again. Only "no
  /// new update was found" says nothing about it.
  #[cfg(target_os = "macos")]
  #[test]
  fn sparkle_giving_an_update_up_ends_the_agreement() {
    use std::cell::Cell;

    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::NSString;
    use tauri::Manager;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    app.manage(QuitGuard::default());
    let guard = app.state::<QuitGuard>();
    let told = super::relaunch_given_up(app.handle().clone());
    assert!(answer_relaunch(true, true, &guard, || true));

    // "No new update was found" ends a check too: the agreement stays.
    let error = |domain: &str, code: isize| -> Retained<AnyObject> {
      let class = AnyClass::get(c"NSError").unwrap();
      let nothing: Option<&AnyObject> = None;
      // SAFETY: +errorWithDomain:code:userInfo: takes an NSString, an NSInteger and an optional dictionary (NSError.h).
      unsafe { msg_send![class, errorWithDomain: &*NSString::from_str(domain), code: code, userInfo: nothing] }
    };
    let called = Cell::new(false);
    super::sparkle::gave_up(super::sparkle::is_no_update_error(&error("SUSparkleErrorDomain", 1001)), &|| called.set(true));
    assert!(!called.get());
    assert!(installer_may_quit(&guard));

    // An installer error ends it.
    assert!(!super::sparkle::is_no_update_error(&error("SUSparkleErrorDomain", 4005)));
    assert!(!super::sparkle::is_no_update_error(&error("NSCocoaErrorDomain", 1001)));
    super::sparkle::gave_up(super::sparkle::is_no_update_error(&error("SUSparkleErrorDomain", 4005)), &*told);
    assert!(!installer_may_quit(&guard));
  }
}
