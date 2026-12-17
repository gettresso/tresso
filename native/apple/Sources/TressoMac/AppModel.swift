import AuthenticationServices
import Foundation
import Observation
import SwiftUI
import TressoKit

/// The app's state: the core, where the sign-in stands and what the sidebar lists.
@Observable
final class AppModel {
    enum Phase: Equatable {
        /// Reading the keychain.
        case starting
        /// Nobody signed in; `notice` says why when there is something to say.
        case signedOut(notice: String?)
        /// The authentication session or the token exchange is under way.
        case signingIn
        /// Signed in.
        case signedIn
    }

    /// The OAuth client the spike signs in as: the existing public `desktop` client with its registered redirect URI
    /// (docs/native/PROPOSAL.md, "Which OAuth client").
    static let clientId = "desktop"
    static let redirectURI = "tresso://auth/callback"
    static let callbackScheme = "tresso"
    /// The keychain service. In a debug build `-keychainService <name>` overrides it for a test run: an ad-hoc signed
    /// rebuild is another program to the keychain, which then asks before it hands over the item an earlier build
    /// wrote.
    static var keychainService: String {
        #if DEBUG
        if let override = UserDefaults.standard.string(forKey: "keychainService") {
            return override
        }
        #endif
        return "app.tresso.native.spike"
    }
    static let serverKey = "serverAddress"
    /// The server field's first value: the spike's dev server in a debug build, nothing in a release build.
    static var defaultServer: String {
        #if DEBUG
        "http://localhost:8787"
        #else
        ""
        #endif
    }

    var phase: Phase = .starting
    var serverAddress: String = UserDefaults.standard.string(forKey: AppModel.serverKey) ?? AppModel.defaultServer
    var accounts: [SidebarAccount] = []
    var loading = false
    var loadError: String?
    var selection: String?
    /// Whether the sidebar shows; the View menu's item and the system's fold button both change it.
    var columnVisibility: NavigationSplitViewVisibility = .all
    /// Whether the window is in full screen, for the View menu's wording.
    var isFullScreen = false
    /// A problem to show once in an alert (the keychain did not keep the sign-in, say). ContentView shows it whatever
    /// the phase.
    var alert: String?

    private var core: TressoCore?

    var isSignedIn: Bool { phase == .signedIn }

    /// Whether there is a server address to sign in to. A release build starts with none.
    var hasServerAddress: Bool { !serverAddress.trimmingCharacters(in: .whitespaces).isEmpty }

    /// Opens the core for the saved server and restores the sign-in the keychain holds. Without an address there is
    /// nothing to restore: the sign-in screen opens without a notice, and the core is made once one is entered.
    func start() async {
        guard hasServerAddress else {
            phase = .signedOut(notice: nil)
            return
        }
        do {
            let core = try makeCore(for: serverAddress)
            let state = try await core.restore()
            self.core = core
            apply(state)
            if isSignedIn {
                await loadSidebar()
            }
        } catch let error as TressoError {
            phase = .signedOut(notice: error.message)
        } catch {
            phase = .signedOut(notice: error.localizedDescription)
        }
    }

    /// Whether to start signing in at launch: `-signInOnLaunch YES` on the command line of a debug build, for an
    /// unattended run against the dev server with `--auto-approve` (the screenshot run of docs/native/PROPOSAL.md).
    /// Off by default, and never in a release build. Once per launch only, so signing out does not sign in again.
    func takeSignInOnLaunch() -> Bool {
        defer { signInOnLaunchTaken = true }
        #if DEBUG
        return !signInOnLaunchTaken && !isSignedIn && UserDefaults.standard.bool(forKey: "signInOnLaunch")
        #else
        return false
        #endif
    }

    private var signInOnLaunchTaken = false

    /// Signs in with the system's authentication browser: the core makes the authorization page (PKCE, state), the
    /// session brings back the `tresso://auth/callback` answer, and the core exchanges the code.
    func signIn(with session: WebAuthenticationSession) async {
        phase = .signingIn
        do {
            let core = try makeCore(for: serverAddress)
            self.core = core
            UserDefaults.standard.set(serverAddress, forKey: Self.serverKey)
            let page = try await core.beginSignIn()
            guard let url = URL(string: page) else { throw TressoError.InvalidInput(message: "The sign-in page has no valid address.") }
            let callback = try await session.authenticate(
                using: url,
                callback: .customScheme(Self.callbackScheme),
                preferredBrowserSession: .ephemeral,
                additionalHeaderFields: [:]
            )
            let result = try await core.completeSignIn(callbackUrl: callback.absoluteString)
            if !result.kept {
                alert = String(localized: "The keychain did not keep your sign-in, so Tresso will ask you to sign in again after it quits.")
            }
            phase = .signedIn
            await loadSidebar()
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            phase = .signedOut(notice: nil)
        } catch let error as TressoError {
            phase = .signedOut(notice: error.message)
        } catch {
            phase = .signedOut(notice: error.localizedDescription)
        }
    }

    func signOut() async {
        guard let core else { return }
        await core.signOut()
    }

    /// Loads the accounts and folders. An answer that arrives after a sign-out, or after another server's sign-in, is
    /// dropped: it belongs to a sign-in that is no longer there.
    func loadSidebar() async {
        guard let core else { return }
        loading = true
        defer { loading = false }
        do {
            let loaded = try await core.loadSidebar()
            guard core === self.core, isSignedIn else { return }
            accounts = loaded
            loadError = nil
            if selection == nil || !accounts.contains(where: { $0.folders.contains { $0.id == selection } }) {
                selection = accounts.first?.folders.first(where: { $0.kind == .inbox })?.id
            }
        } catch let error as TressoError {
            guard core === self.core, isSignedIn else { return }
            if case .NotSignedIn = error { return }
            loadError = error.message
        } catch {
            guard core === self.core, isSignedIn else { return }
            loadError = error.localizedDescription
        }
    }

    func folder(withId id: String?) -> (SidebarAccount, SidebarFolder)? {
        guard let id else { return nil }
        for account in accounts {
            if let folder = account.folders.first(where: { $0.id == id }) {
                return (account, folder)
            }
        }
        return nil
    }

    /// The core reports changes of the sign-in from its own threads; they are applied here on the main actor.
    func apply(_ state: SignInState) {
        switch state {
        case .signedIn:
            // Whoever signed in loads the sidebar (start or signIn): the observer only follows the state.
            phase = .signedIn
        case .signedOut:
            forgetSidebar()
            phase = .signedOut(notice: nil)
        case .expired:
            forgetSidebar()
            phase = .signedOut(notice: String(localized: "Your sign-in has expired. Sign in again."))
        }
    }

    private func forgetSidebar() {
        accounts = []
        selection = nil
        loadError = nil
    }

    private func makeCore(for address: String) throws -> TressoCore {
        let observer = CoreObserver(
            onChange: { [weak self] state in
                Task { @MainActor in self?.apply(state) }
            },
            onStorageFailure: { [weak self] message in
                Task { @MainActor in self?.alert = message }
            }
        )
        return try TressoCore(
            config: CoreConfig(apiUrl: address, clientId: Self.clientId, redirectUri: Self.redirectURI),
            keychain: SystemKeychain(service: Self.keychainService),
            observer: observer
        )
    }
}

/// Passes the core's sign-in changes and keychain failures on. Called on whatever thread the core runs on (the
/// core's methods are nonisolated, so never the main actor): the closures move to the main actor themselves.
final class CoreObserver: SessionObserver {
    private let onChange: @Sendable (SignInState) -> Void
    private let onStorageFailure: @Sendable (String) -> Void

    init(onChange: @escaping @Sendable (SignInState) -> Void, onStorageFailure: @escaping @Sendable (String) -> Void) {
        self.onChange = onChange
        self.onStorageFailure = onStorageFailure
    }

    nonisolated func sessionChanged(state: SignInState) {
        onChange(state)
    }

    nonisolated func storageFailed(message: String) {
        onStorageFailure(message)
    }
}
