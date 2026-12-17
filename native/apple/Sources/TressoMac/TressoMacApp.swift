import AppKit
import SwiftUI

@main
struct TressoMacApp: App {
    @NSApplicationDelegateAdaptor private var delegate: AppDelegate
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup("Tresso") {
            ContentView()
                .environment(model)
                .task { await model.start() }
                .onReceive(NotificationCenter.default.publisher(for: NSWindow.didEnterFullScreenNotification)) { _ in
                    model.isFullScreen = true
                }
                .onReceive(NotificationCenter.default.publisher(for: NSWindow.didExitFullScreenNotification)) { _ in
                    model.isFullScreen = false
                }
        }
        .defaultSize(width: 980, height: 620)
        .commands { SentenceCaseCommands(model: model) }
    }
}

/// Every label in sentence case, menus included; only names keep their capitals (docs/native/PROPOSAL.md, "Look
/// and wording"). SwiftUI and AppKit add their standard items in the macOS title case, so the groups that have a
/// two-word or longer item are replaced here with the same actions in our own words. One-word items (Undo, Cut,
/// Minimize, Zoom, Services) need nothing.
struct SentenceCaseCommands: Commands {
    let model: AppModel

    var body: some Commands {
        // One window: no "New window" item; a mail app's File menu gets "New message" in phase 3.
        CommandGroup(replacing: .newItem) {}
        CommandGroup(replacing: .saveItem) {
            Button("Close") { NSApp.keyWindow?.performClose(nil) }
                .keyboardShortcut("w")
        }
        CommandGroup(replacing: .sidebar) {
            Button(model.columnVisibility == .detailOnly ? "Show sidebar" : "Hide sidebar") {
                model.columnVisibility = model.columnVisibility == .detailOnly ? .all : .detailOnly
            }
            .keyboardShortcut("s", modifiers: [.command, .control])
            .disabled(!model.isSignedIn)
        }
        // No help book yet, so no Help item that would only say help is not available.
        CommandGroup(replacing: .help) {}
        CommandGroup(replacing: .appInfo) {
            Button("About Tresso Spike") { NSApp.orderFrontStandardAboutPanel(nil) }
        }
        CommandGroup(after: .appSettings) {
            Button("Sign out") {
                Task { await model.signOut() }
            }
            .disabled(!model.isSignedIn)
        }
        CommandGroup(replacing: .appVisibility) {
            Button("Hide Tresso Spike") { NSApp.hide(nil) }
                .keyboardShortcut("h")
            Button("Hide others") { NSApp.hideOtherApplications(nil) }
                .keyboardShortcut("h", modifiers: [.command, .option])
            Button("Show all") { NSApp.unhideAllApplications(nil) }
        }
        CommandGroup(replacing: .appTermination) {
            Button("Quit Tresso Spike") { NSApp.terminate(nil) }
                .keyboardShortcut("q")
        }
        CommandGroup(replacing: .pasteboard) {
            Button("Cut") { send(#selector(NSText.cut(_:))) }
                .keyboardShortcut("x")
            Button("Copy") { send(#selector(NSText.copy(_:))) }
                .keyboardShortcut("c")
            Button("Paste") { send(#selector(NSText.paste(_:))) }
                .keyboardShortcut("v")
            Button("Paste and match style") { send(#selector(NSTextView.pasteAsPlainText(_:))) }
                .keyboardShortcut("v", modifiers: [.command, .option, .shift])
            Button("Delete") { send(#selector(NSText.delete(_:))) }
            Button("Select all") { send(#selector(NSText.selectAll(_:))) }
                .keyboardShortcut("a")
        }
        CommandGroup(replacing: .toolbar) {
            Button(model.isFullScreen ? "Exit full screen" : "Enter full screen") { NSApp.keyWindow?.toggleFullScreen(nil) }
                .keyboardShortcut("f", modifiers: [.command, .control])
        }
    }

    /// Sends a standard action to whatever has the focus, as AppKit's own items do.
    private func send(_ action: Selector) {
        NSApp.sendAction(action, to: nil, from: nil)
    }
}

/// Turns off the items AppKit adds to the menus by itself in title case: the full screen item (the View menu has
/// our own), the tab items, and the Edit menu's dictation, emoji and AutoFill items.
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        UserDefaults.standard.register(defaults: [
            "NSFullScreenMenuItemEverywhere": false,
            "NSDisabledDictationMenuItem": true,
            "NSDisabledCharacterPaletteMenuItem": true,
            "NSDisabledAutoFillMenuItem": true,
        ])
        NSWindow.allowsAutomaticWindowTabbing = false
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // AppKit adds some items itself (Bring all to front, the Window menu's move and tile submenus) that no command
        // group replaces. They get our wording at launch, whenever a menu opens and whenever AppKit adds an item, as
        // SwiftUI may rebuild the bar and AppKit fills some submenus only when they open.
        MenuWording.apply()
        for name in [NSMenu.didBeginTrackingNotification, NSMenu.didAddItemNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { MenuWording.apply() }
            }
        }
        #if DEBUG
        // `-printMenuTitles YES` (debug builds only): lists every menu item, submenus included, to check the wording
        // without clicking through the menus.
        guard UserDefaults.standard.bool(forKey: "printMenuTitles"), let menu = NSApp.mainMenu else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            MenuWording.apply()
            MenuWording.print(menu, depth: 0)
            fflush(stdout)
        }
        #endif
    }
}

/// Sentence case for menu items AppKit titles itself: every word after the first in lower case, except names.
enum MenuWording {
    /// Words that are names and keep their capitals.
    static let names: Set<String> = ["Tresso", "Spike", "AutoFill", "Mac"]

    static func apply() {
        guard let menu = NSApp.mainMenu else { return }
        for top in menu.items {
            if let submenu = top.submenu {
                apply(to: submenu)
            }
        }
    }

    /// Every item of `menu` and of its submenus, except what holds other programs' or windows' names: the Services
    /// menu lists services in their apps' own words, and the Window menu lists windows by their titles.
    private static func apply(to menu: NSMenu) {
        guard menu !== NSApp.servicesMenu else { return }
        for item in menu.items where !item.isSeparatorItem {
            if item.action != #selector(NSWindow.makeKeyAndOrderFront(_:)) {
                let wording = sentenceCase(item.title)
                if wording != item.title {
                    item.title = wording
                }
            }
            if let submenu = item.submenu {
                apply(to: submenu)
            }
        }
    }

    #if DEBUG
    static func print(_ menu: NSMenu, depth: Int) {
        for item in menu.items where !item.isSeparatorItem {
            let indent = String(repeating: "  ", count: depth)
            Swift.print(depth == 0 ? "[\(item.title)]" : "\(indent)\(item.title)")
            if let submenu = item.submenu, submenu !== NSApp.servicesMenu {
                print(submenu, depth: depth + 1)
            }
        }
    }
    #endif

    /// The Window menu's "Move to" items end in a device or display name ("Move to iPad"), which stays as AppKit
    /// writes it.
    static let movePrefix = "Move to "

    static func sentenceCase(_ title: String) -> String {
        if title.hasPrefix(movePrefix) {
            return title
        }
        let words = title.split(separator: " ", omittingEmptySubsequences: false)
        return words.enumerated().map { index, word in
            index == 0 || isName(word) ? String(word) : word.lowercased()
        }.joined(separator: " ")
    }

    /// A word on the list of names, or one written with a capital after its first letter (iPad, AutoFill, LG): a
    /// name, which keeps its capitals.
    private static func isName(_ word: Substring) -> Bool {
        names.contains(String(word)) || word.dropFirst().contains(where: \.isUppercase)
    }
}
