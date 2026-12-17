import AuthenticationServices
import SwiftUI
import TressoKit

struct ContentView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            switch model.phase {
            case .starting:
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .signedOut, .signingIn:
                SignInView()
            case .signedIn:
                MailView()
            }
        }
        // Here and not on one of the phases' views: the keychain alert of a sign-in comes as the phase changes.
        .alert(model.alert ?? "", isPresented: Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }
}

/// The system's split view: the sidebar edge to edge with the system's material, selection, section headers and fold
/// button; nothing drawn of our own.
struct MailView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationSplitView(columnVisibility: $model.columnVisibility) {
            List(selection: $model.selection) {
                ForEach(model.accounts, id: \.id) { account in
                    Section(account.displayName.isEmpty ? account.emailAddress : account.displayName) {
                        ForEach(account.folders, id: \.id) { folder in
                            Label(folder.displayName, systemImage: folder.kind.symbol)
                                .tag(folder.id)
                        }
                    }
                }
            }
            .overlay {
                if model.accounts.isEmpty && model.loading {
                    ProgressView()
                }
            }
            .navigationSplitViewColumnWidth(min: 180, ideal: 220, max: 320)
        } detail: {
            FolderDetail()
        }
    }
}

struct FolderDetail: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if let error = model.loadError {
                ContentUnavailableView {
                    Label(error, systemImage: "exclamationmark.triangle")
                } actions: {
                    Button("Try again") { Task { await model.loadSidebar() } }
                }
            } else if let (_, folder) = model.folder(withId: model.selection) {
                ContentUnavailableView(folder.displayName, systemImage: folder.kind.symbol)
                    .navigationTitle(folder.displayName)
            } else {
                ContentUnavailableView("No folder selected", systemImage: "tray")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 16) {
            Text("Sign in to Tresso")
                .font(.title2.weight(.semibold))
            if case let .signedOut(notice?) = model.phase {
                Text(notice)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            Form {
                TextField("Server", text: $model.serverAddress)
                    .textContentType(.URL)
                    .disabled(model.phase == .signingIn)
            }
            .formStyle(.columns)
            .frame(width: 340)
            Button {
                Task { await model.signIn(with: webAuthenticationSession) }
            } label: {
                if model.phase == .signingIn {
                    ProgressView().controlSize(.small)
                } else {
                    Text("Sign in")
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .keyboardShortcut(.defaultAction)
            .disabled(model.phase == .signingIn || !model.hasServerAddress)
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            if model.takeSignInOnLaunch() {
                await model.signIn(with: webAuthenticationSession)
            }
        }
    }
}

extension FolderKind {
    /// The SF Symbol Mail uses for the folder.
    var symbol: String {
        switch self {
        case .inbox: "tray"
        case .drafts: "doc"
        case .sent: "paperplane"
        case .archive: "archivebox"
        case .all: "tray.full"
        case .spam: "xmark.bin"
        case .trash: "trash"
        case .custom: "folder"
        }
    }
}
