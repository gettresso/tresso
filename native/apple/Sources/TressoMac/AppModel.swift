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
    /// The keychain service. `-keychainService <name>` overrides it for a test run: an ad-hoc signed rebuild is
    /// another program to the keychain, which then asks before it hands over the item an earlier build wrote.
    static var keychainService: String {
        UserDefaults.standard.string(forKey: "keychainService") ?? "app.tresso.native.spike"
    }
    static let serverKey = "serverAddress"

    var phase: Phase = .starting
    var serverAddress: String = UserDefaults.standard.string(forKey: AppModel.serverKey) ?? "http://localhost:8787"
    var accounts: [SidebarAccount] = []
    var loading = false
    var loadError: String?
    var selection: String?
    /// Whether the sidebar shows; the View menu's item and the system's fold button both change it.
    var columnVisibility: NavigationSplitViewVisibility = .all
    /// A problem to show once in an alert (the keychain did not keep the sign-in, say).
    var alert: String?

    private var core: TressoCore?

    var isSignedIn: Bool { phase == .signedIn }

    /// Opens the core for the saved server and restores the sign-in the keychain holds.
    func start() async {
        do {
            let core = try makeCore(for: serverAddress)
            let state = try await Self.offMain { try core.restore() }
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

    /// Whether to start signing in at launch: `-signInOnLaunch YES` on the command line, for an unattended run against
    /// the dev server with `--auto-approve` (the screenshot run of docs/native/PROPOSAL.md). Off by default.
    /// Once per launch only, so signing out does not sign in again.
    func takeSignInOnLaunch() -> Bool {
        defer { signInOnLaunchTaken = true }
        return !signInOnLaunchTaken && !isSignedIn && UserDefaults.standard.bool(forKey: "signInOnLaunch")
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
            let page = try await Self.offMain { try core.beginSignIn() }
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

    func loadSidebar() async {
        guard let core else { return }
        loading = true
        defer { loading = false }
        do {
            accounts = try await core.loadSidebar()
            loadError = nil
            if selection == nil || !accounts.contains(where: { $0.folders.contains { $0.id == selection } }) {
                selection = accounts.first?.folders.first(where: { $0.kind == .inbox })?.id
            }
        } catch let error as TressoError {
            loadError = error.message
        } catch {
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
            accounts = []
            selection = nil
            phase = .signedOut(notice: nil)
        case .expired:
            accounts = []
            selection = nil
            phase = .signedOut(notice: String(localized: "Your sign-in has expired. Sign in again."))
        }
    }

    private func makeCore(for address: String) throws -> TressoCore {
        let observer = CoreObserver { [weak self] state in
            Task { @MainActor in self?.apply(state) }
        }
        return try TressoCore(
            config: CoreConfig(apiUrl: address, clientId: Self.clientId, redirectUri: Self.redirectURI),
            keychain: SystemKeychain(service: Self.keychainService),
            observer: observer
        )
    }

    /// Runs a call that may touch the keychain away from the main thread, so the window keeps drawing while the
    /// system asks the user to unlock it.
    @concurrent
    private static func offMain<T: Sendable>(_ work: @Sendable () throws -> T) async throws -> T {
        try work()
    }
}

/// Passes the core's sign-in changes on. Called on the core's threads.
final class CoreObserver: SessionObserver {
    private let onChange: @Sendable (SignInState) -> Void

    init(onChange: @escaping @Sendable (SignInState) -> Void) {
        self.onChange = onChange
    }

    nonisolated func sessionChanged(state: SignInState) {
        onChange(state)
    }
}
