//! The web view's own context menu on macOS offers Reload, which loads the page again without asking about unsaved
//! settings: Reload in the menu bar asks first (stores/updates.ts), but a reload WebKit does itself cannot be held by the
//! page, as the desktop app has no unload question (useDiscardGuard.ts). So the item is taken out of the menu before it
//! opens, and everything else in it (Copy, Paste, Look Up, Share, Services, Inspect Element in a debug build) stays as
//! WebKit made it.
//!
//! WebKit opens its context menu for the WKWebView itself (`+[NSMenu popUpContextMenu:withEvent:forView:]` in
//! WebContextMenuProxyMac.mm), and AppKit then sends that view `-willOpenMenu:withEvent:`. It covers the app's page and
//! the same-origin frames inside it (a mail, a signature): they are all in that one web view. WebKit names each item by
//! its identifier, which says which one Reload is whatever the language of its title.
//!
//! wry 0.57 makes the web view of a class of its own, `WryWebView`, a WKWebView subclass (wkwebview/class/
//! wry_web_view.rs), which does not answer `-willOpenMenu:withEvent:`; neither does WebKit's WKWebView, so NSView's,
//! which does nothing, runs. The shell gives the class the method once, and calls on to the implementation the class
//! had: its own (put in its place), a superclass's (inherited), or none.
//!
//! Windows and Linux keep their context menus: changing them is not done here (Tauri's `with_webview` hands over the
//! WebKitGTK view and the WebView2 controller, whose menus other crates could change).

/// WebKit's identifier of its Reload item: `_WKMenuItemIdentifierReload` in WebKit's WKMenuItemIdentifiers.mm, set on the
/// item by WebContextMenuProxyMac.mm (WebKit SPI since macOS 10.12; a test keeps this to the installed WebKit).
pub const RELOAD: &str = "WKMenuItemIdentifierReload";

/// An item of a context menu, as far as taking Reload out needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Entry {
  Separator,
  /// An item, with its identifier when it has one.
  Item(Option<String>),
}

/// The items to take out of a context menu, by their index, highest first: WebKit's Reload, and a separator that taking
/// it out would leave at the start or the end of the menu or right after another separator. A menu without Reload stays
/// as it is.
pub fn to_remove(entries: &[Entry]) -> Vec<usize> {
  let is_reload = |entry: &Entry| matches!(entry, Entry::Item(Some(identifier)) if identifier == RELOAD);
  let mut remove: Vec<usize> = (0..entries.len()).filter(|&index| is_reload(&entries[index])).collect();
  if remove.is_empty() {
    return remove;
  }
  let all: Vec<usize> = (0..entries.len()).collect();
  let kept: Vec<usize> = all.iter().copied().filter(|index| !remove.contains(index)).collect();
  // Only separators the removal leaves out of place: one that already stood so (WebKit makes none) stays too.
  let before = dangling_separators(entries, &all);
  remove.extend(dangling_separators(entries, &kept).into_iter().filter(|index| !before.contains(index)));
  remove.sort_unstable_by(|a, b| b.cmp(a));
  remove
}

/// The separators among `shown` (indices into `entries`, in order) that stand at the start or the end, or right after
/// another separator.
fn dangling_separators(entries: &[Entry], shown: &[usize]) -> Vec<usize> {
  let mut dangling = Vec::new();
  // The start counts as a separator: one right after it is out of place.
  let mut after_separator = true;
  let mut last_separator = None;
  for &index in shown {
    if entries[index] == Entry::Separator {
      if after_separator {
        dangling.push(index);
      } else {
        last_separator = Some(index);
      }
      after_separator = true;
    } else {
      after_separator = false;
      last_separator = None;
    }
  }
  // A separator no item follows ends the menu.
  dangling.extend(last_separator);
  dangling
}

/// Keeps Reload out of the context menu of the window's web view (macOS). Main thread, where Tauri runs the closure.
#[cfg(target_os = "macos")]
pub fn setup(window: &tauri::WebviewWindow) {
  let given = window.with_webview(|webview| {
    // SAFETY: the WKWebView of the window's web view, alive while the web view is; `with_webview` runs this on the main
    // thread.
    let Some(view) = (unsafe { webview.inner().cast::<objc2::runtime::AnyObject>().as_ref() }) else {
      log::error!("The window has no web view whose context menu could keep Reload out");
      return;
    };
    // `-class`, not the object's own class, so the method stays on WryWebView should key-value observing ever be set up
    // on the view (wry does so only for a page title handler, which this app does not set): that moves the object into a
    // subclass made for it, which goes away when the observing ends, and `-class` names the class behind that one.
    // SAFETY: `-class` (NSObject) returns the receiver's class.
    let class: &objc2::runtime::AnyClass = unsafe { objc2::msg_send![view, class] };
    appkit::install(class);
  });
  if let Err(error) = given {
    log::error!("The web view's context menu could not be set up to keep Reload out: {error}");
  }
}

#[cfg(target_os = "macos")]
mod appkit {
  use std::ffi::CStr;
  use std::sync::{Mutex, PoisonError};

  use objc2::rc::Retained;
  use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
  use objc2::{msg_send, sel};
  use objc2_foundation::NSString;

  use super::{Entry, to_remove};

  /// The classes given the method, each with the implementation it had (none when neither it nor a superclass had one).
  /// One class per class hierarchy: the one implementation is shared, and finds what to call on by the receiver's class.
  static GIVEN: Mutex<Vec<(usize, Option<Imp>)>> = Mutex::new(Vec::new());

  /// `-willOpenMenu:withEvent:`'s type encoding (returns void, takes the menu and the event) for a class without the
  /// method above it; otherwise the existing method's own is used.
  const WILL_OPEN_MENU_TYPES: &CStr = c"v@:@@";

  type WillOpenMenu = extern "C-unwind" fn(&AnyObject, Sel, Option<&AnyObject>, Option<&AnyObject>);

  fn key(class: &AnyClass) -> usize {
    std::ptr::from_ref(class) as usize
  }

  /// `class` and its superclasses.
  fn lineage(class: &AnyClass) -> impl Iterator<Item = &AnyClass> {
    std::iter::successors(Some(class), |class| class.superclass())
  }

  /// Gives `class` `-willOpenMenu:withEvent:` that takes Reload out first, then calls on to the implementation the class
  /// had. Once: a second call for the class, or one for a class above or below it, changes nothing (a subclass has the
  /// method through its superclass, and two in one line would call each other). Returns whether it was given now.
  pub(super) fn install(class: &AnyClass) -> bool {
    let mut given = GIVEN.lock().unwrap_or_else(PoisonError::into_inner);
    // SAFETY: the keys are classes, which the runtime never deallocates.
    let related = |other: usize| lineage(class).any(|class| key(class) == other) || lineage(unsafe { &*(other as *const AnyClass) }).any(|other| key(other) == key(class));
    if given.iter().any(|(other, _)| related(*other)) {
      return false;
    }
    let selector = sel!(willOpenMenu:withEvent:);
    // SAFETY: the same function pointer type with the argument and return types Imp leaves out; the runtime calls it with
    // the arguments of `-willOpenMenu:withEvent:` (the receiver, the selector, the menu, the event).
    let imp = unsafe { std::mem::transmute::<WillOpenMenu, Imp>(will_open_menu) };
    // SAFETY: the runtime's own functions on a registered class: the method the class has (its own or a superclass's),
    // its implementation and type encoding; adding a method to a registered class, or replacing the implementation of
    // the class's own method, with one of the same signature.
    unsafe {
      let method = objc2::ffi::class_getInstanceMethod(class, selector);
      let previous = if method.is_null() { None } else { objc2::ffi::method_getImplementation(method) };
      let types = if method.is_null() { WILL_OPEN_MENU_TYPES.as_ptr() } else { objc2::ffi::method_getTypeEncoding(method) };
      // A class that inherits the method gets one of its own; one that has it gets this in its place.
      if !objc2::ffi::class_addMethod(std::ptr::from_ref(class).cast_mut(), selector, imp, types).as_bool() {
        objc2::ffi::method_setImplementation(method, imp);
      }
      given.push((key(class), previous));
    }
    true
  }

  /// The implementation the class of `object` (or the superclass that was given the method) had.
  fn previous(object: &AnyObject) -> Option<Imp> {
    let given = GIVEN.lock().unwrap_or_else(PoisonError::into_inner);
    lineage(object.class()).find_map(|class| given.iter().find(|(other, _)| *other == key(class)).map(|(_, previous)| *previous))?
  }

  extern "C-unwind" fn will_open_menu(this: &AnyObject, selector: Sel, menu: Option<&AnyObject>, event: Option<&AnyObject>) {
    if let Some(menu) = menu {
      // Nothing may unwind into AppKit: should taking Reload out fail that way, the menu opens as WebKit made it.
      let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| take_out_reload(menu)));
    }
    if let Some(previous) = previous(this) {
      // SAFETY: the implementation the class had for this selector, called with the arguments it was sent.
      let previous = unsafe { std::mem::transmute::<Imp, WillOpenMenu>(previous) };
      previous(this, selector, menu, event);
    }
  }

  /// Takes Reload (and a separator it would leave out of place) out of the menu.
  fn take_out_reload(menu: &AnyObject) {
    // SAFETY: NSMenu's -numberOfItems (NSInteger), -itemAtIndex: (an NSMenuItem or nil) and -removeItemAtIndex:, and
    // NSMenuItem's -isSeparatorItem (BOOL) and -identifier (NSUserInterfaceItemIdentification: an NSString or nil).
    unsafe {
      let count: isize = msg_send![menu, numberOfItems];
      let entries: Vec<Entry> = (0..count)
        .map(|index| {
          let item: Option<Retained<AnyObject>> = msg_send![menu, itemAtIndex: index];
          let Some(item) = item else { return Entry::Item(None) };
          let separator: bool = msg_send![&*item, isSeparatorItem];
          if separator {
            return Entry::Separator;
          }
          let identifier: Option<Retained<NSString>> = msg_send![&*item, identifier];
          Entry::Item(identifier.map(|identifier| identifier.to_string()))
        })
        .collect();
      for index in to_remove(&entries) {
        let index = isize::try_from(index).unwrap_or(isize::MAX);
        let _: () = msg_send![menu, removeItemAtIndex: index];
      }
    }
  }

  #[cfg(test)]
  mod tests {
    use std::ffi::CStr;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, NSObject, Sel};
    use objc2::{ClassType, msg_send, sel};
    use objc2_foundation::NSString;

    use super::install;

    static CALLS: AtomicUsize = AtomicUsize::new(0);

    extern "C-unwind" fn counted(_this: &AnyObject, _selector: Sel, _menu: Option<&AnyObject>, _event: Option<&AnyObject>) {
      CALLS.fetch_add(1, Ordering::SeqCst);
    }

    /// A new class under NSObject, with a `-willOpenMenu:withEvent:` of its own that counts its calls when `counts`.
    fn class(name: &CStr, counts: bool) -> &'static AnyClass {
      let mut builder = ClassBuilder::new(name, NSObject::class()).unwrap();
      if counts {
        // SAFETY: the method's signature, as counted declares it.
        unsafe {
          builder.add_method(sel!(willOpenMenu:withEvent:), counted as extern "C-unwind" fn(_, _, _, _));
        }
      }
      builder.register()
    }

    fn send(class: &AnyClass) {
      let nothing: Option<&AnyObject> = None;
      // SAFETY: +new on an NSObject subclass; -willOpenMenu:withEvent: with no menu and no event, which it takes.
      unsafe {
        let object: Retained<AnyObject> = msg_send![class, new];
        let _: () = msg_send![&*object, willOpenMenu: nothing, withEvent: nothing];
      }
    }

    /// Given once, the method calls the implementation the class had exactly once per menu, also after a second install
    /// (which would otherwise make it call itself); a subclass has it through its superclass, and a class that had none
    /// gets one that calls nothing on.
    #[test]
    fn the_method_is_given_once_and_calls_on_to_what_the_class_had() {
      // Its own: put in its place.
      let own = class(c"TressoContextMenuTestOwn", true);
      assert!(install(own));
      assert!(!install(own));
      let before = CALLS.load(Ordering::SeqCst);
      send(own);
      assert_eq!(CALLS.load(Ordering::SeqCst), before + 1);

      // A subclass (as key-value observing would make of the web view): it has the method through its superclass already.
      let below = ClassBuilder::new(c"TressoContextMenuTestBelow", own).unwrap().register();
      assert!(!install(below));
      let before = CALLS.load(Ordering::SeqCst);
      send(below);
      assert_eq!(CALLS.load(Ordering::SeqCst), before + 1);

      // Inherited: given one of its own, which calls on to the superclass's.
      let above = class(c"TressoContextMenuTestAbove", true);
      let inherits = ClassBuilder::new(c"TressoContextMenuTestInherits", above).unwrap().register();
      assert!(install(inherits));
      assert!(!install(above), "a class above one that has it is not given it too");
      let before = CALLS.load(Ordering::SeqCst);
      send(inherits);
      assert_eq!(CALLS.load(Ordering::SeqCst), before + 1);

      // Neither the class nor one above it has the method: no call on, and no crash.
      let none = class(c"TressoContextMenuTestNone", false);
      assert!(install(none));
      let before = CALLS.load(Ordering::SeqCst);
      send(none);
      assert_eq!(CALLS.load(Ordering::SeqCst), before);
    }

    /// RELOAD is the identifier the installed WebKit gives its Reload item (WebKit exports it as SPI).
    #[test]
    fn the_reload_identifier_is_webkits() {
      // SAFETY: dlopen loads WebKit (linked already, so this only finds it); dlsym looks the symbol up, which is an
      // `NSString * const`.
      let identifier = unsafe {
        libc::dlopen(c"/System/Library/Frameworks/WebKit.framework/WebKit".as_ptr(), libc::RTLD_LAZY);
        let symbol = libc::dlsym(libc::RTLD_DEFAULT, c"_WKMenuItemIdentifierReload".as_ptr());
        assert!(!symbol.is_null(), "WebKit no longer exports _WKMenuItemIdentifierReload");
        let string = *symbol.cast::<*const NSString>();
        (*string).to_string()
      };
      assert_eq!(identifier, super::super::RELOAD);
    }
  }
}

#[cfg(test)]
mod tests {
  use super::{Entry, RELOAD, to_remove};

  fn item(identifier: &str) -> Entry {
    Entry::Item(Some(identifier.to_string()))
  }

  fn reload() -> Entry {
    item(RELOAD)
  }

  #[test]
  fn reload_goes_and_every_other_item_stays() {
    // A click on the page: Back, Forward, Reload.
    assert_eq!(to_remove(&[item("WKMenuItemIdentifierGoBack"), item("WKMenuItemIdentifierGoForward"), reload()]), [2]);
    // A selection: Look Up, Copy, Share, Services (AppKit's items carry no WebKit identifier).
    let selection = [item("WKMenuItemIdentifierLookUp"), Entry::Separator, item("WKMenuItemIdentifierCopy"), Entry::Separator, item("WKMenuItemIdentifierShareMenu"), Entry::Item(None)];
    assert_eq!(to_remove(&selection), Vec::<usize>::new());
    // Editable text: Paste stays.
    assert_eq!(to_remove(&[item("WKMenuItemIdentifierPaste"), Entry::Separator, reload()]), [2, 1]);
    // An item named "Reload" by another identifier, or by none, is not WebKit's Reload.
    assert_eq!(to_remove(&[item("Reload"), Entry::Item(None)]), Vec::<usize>::new());
  }

  #[test]
  fn a_separator_taking_reload_out_leaves_out_of_place_goes_too() {
    // Reload first: the separator after it would start the menu.
    assert_eq!(to_remove(&[reload(), Entry::Separator, item("WKMenuItemIdentifierInspectElement")]), [1, 0]);
    // Reload last: the separator before it would end the menu.
    assert_eq!(to_remove(&[item("WKMenuItemIdentifierCopy"), Entry::Separator, reload()]), [2, 1]);
    // Reload alone between two separators: one of them goes.
    assert_eq!(to_remove(&[item("WKMenuItemIdentifierCopy"), Entry::Separator, reload(), Entry::Separator, item("WKMenuItemIdentifierLookUp")]), [3, 2]);
    // Reload next to other items: the separators stay.
    assert_eq!(
      to_remove(&[item("WKMenuItemIdentifierGoBack"), reload(), Entry::Separator, item("WKMenuItemIdentifierInspectElement")]),
      [1]
    );
    // Only Reload: the menu ends up empty.
    assert_eq!(to_remove(&[reload()]), [0]);
  }

  #[test]
  fn a_separator_that_stood_out_of_place_before_stays() {
    assert_eq!(to_remove(&[Entry::Separator, item("WKMenuItemIdentifierCopy"), reload()]), [2]);
  }
}
