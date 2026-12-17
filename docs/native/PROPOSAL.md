# Native apps: proposal (phase 0)

Status: proposal for Sherin's go-ahead, 17 December 2026, with the decisions Sherin took since written in. Nothing in
here changes the web app, the Tauri app, the Expo app or `packages/core`. The server stays as it is, with one agreed
exception: sending pushes through APNs, added to the API in phase 4 (section 5.8).

The decision this builds on: the macOS app and the iOS app become native SwiftUI apps over one shared Rust core. The
API, the sync service, the database and the MCP server stay as they are in architecture; the Rust core is one more
client of the same API and takes the place of `packages/core` in the native apps.

Decided by Sherin since the first version of this proposal:

- **One stack everywhere.** Every client runs on the same Rust core: SwiftUI on macOS and iOS (this proposal), later an
  Android app in Kotlin, a Windows app in WinUI 3 with C#, and the web app on WebAssembly. The web app moving onto the
  core is decided, so the core is shaped for the browser from the start (section 2.4). Those three are later phases,
  planned when their turn comes (section 6, "Later phases").
- **No Tauri anywhere.** `apps/desktop` goes when the native macOS app replaces it, also for Windows and Linux. Windows
  users use the web app until the WinUI 3 app exists; Linux gets the web app until decided otherwise.
- **Android keeps the React Native app** until the Kotlin app exists. `apps/mobile` is therefore removed only then, not
  when the iOS app ships.
- **The server stays as it is**; APNs sending in phase 4 is the agreed exception.
- **Minimum iOS is iOS 26**, matching macOS 26.
- **The folder `native/` and the commit scope `native`** are approved.
- **The macOS app gets pushes while it is closed**, through the same Apple push route as the iOS app.
- **Push for self-hosted servers goes through a relay run by Tresso.** The self-hosted server sends the relay a wake-up
  signal with no mail content, the relay passes it to Apple, and the app fetches the mail from its own server. Not
  push only on Tresso Cloud, and not Expo's service. Until the relay exists, self-hosted servers have no push and the
  app fetches when it opens. The relay is a phase of its own that starts with a design piece (section 6, phase 6).
- **An Apple Development certificate for local builds** is agreed. Sherin signs in to Xcode once; that is needed from
  phase 2 on.

The spike that goes with this proposal is in `native/` (section 8). It signs in with OAuth plus PKCE through the
system's authentication browser, keeps the tokens in the keychain, reads the mail accounts and folders from the API and
shows them in the system sidebar of a SwiftUI app for macOS 26.

## Look and wording (the rule for every phase)

- Follow the system. The sidebar is the system's own `NavigationSplitView` sidebar, edge to edge, with no background or
  card of our own, the system's selection, section headers and fold button in its default place, SF Symbols in the
  system's sidebar tint and plain counts. No tint of Tresso's own: the system accent colour.
- Everything is in sentence case: menu items, buttons, sidebar rows, window titles, section headers and every other
  label. Only names keep their capitals ("About Tresso", "Hide Tresso", "AutoFill"). This departs from the macOS
  title case convention on purpose, menus included.
- SwiftUI and AppKit title their standard menu items in title case. The app replaces those command groups with the same
  actions in its own words, turns off the items AppKit adds by itself (dictation, emoji, tabs, the automatic full
  screen item) and gives the few AppKit items no group replaces (such as Bring all to front) their sentence case
  wording, submenus included, at launch, whenever a menu opens and whenever AppKit adds an item, with a list of words
  that are names. The Services menu (other apps' services in their own words) and the Window menu's list of windows
  (their titles) are left alone: they hold names. The spike does this (`TressoMacApp.swift`).
- Words shown to the user live in Swift and are localized there.

Contents:

1. What goes into the Rust core and what stays in Swift
2. The FFI layer
3. Crate layout, Apple builds, CI and release
4. Keeping the Rust core and `packages/core` doing the same thing
5. The hard parts
6. Phases 1 to 6, in pieces
7. Questions for Sherin
8. The spike

## 1. What goes into the Rust core and what stays in Swift

The rule: everything a second platform would have to write again goes into Rust. That is wire formats, the rules of
signing in and renewing, the local copy and its sync, the business rules (triage, calendar recurrence, the composer's
reply and forward logic), and the decisions that are now unit tested in `packages/core`. What stays in Swift is what
the platform does better or what has to look native: views, words shown to the user and their translations, date and
number formatting, the keychain, web views, notifications, the menu bar, updates.

A module "moves to Rust" means its logic and its tests move; the TypeScript stays where it is for the web, the Tauri
app and the Expo app until they are replaced.

### 1.1 `packages/core/src` (top level)

| Module | Lines | Native | Notes |
|---|---:|---|---|
| `oauth.ts` | 250 | Rust | Done in the spike: PKCE, authorization request, callback check, exchange, refresh, revoke, the session-ending rule. |
| `requests.ts` | 71 | Rust | The 120 second limit of an API request (`REQUEST_TIMEOUT_MS`); the token endpoint has its own 20 seconds (`TOKEN_TIMEOUT_MS` in the apps). Both in the spike's `http.rs`. |
| `serverClock.ts` | 37 | Rust | Server time from the `Date` header. |
| `ids.ts` | 29 | Rust | UUIDv7 for drafts and other client-made ids. |
| `domain.ts` | 25 | Rust | The do, hand over or know outcome. |
| `accounts.ts` | 440 | Rust, words in Swift | Wire format and the rules of connecting an account. The text it builds (dates in sentences) is UI-side. |
| `accountImports.ts` | 240 | Rust | Working through an import list. |
| `actions.ts` | 284 | Rust | Message actions, the optimistic change to the local copy and the undo plan (tested in `undo.test.ts`). |
| `batches.ts` | 109 | Rust | Wire format; what clients show of it in Swift. |
| `billing.ts` | 85 | Rust | Wire format. |
| `brief.ts` | 125 | Rust | Wire format of the daily brief settings. |
| `bulk.ts` | 256 | Rust | Bulk actions and selections. |
| `compose.ts` | 309 | Rust | `POST /api/v1/outgoing-messages`. |
| `composer.ts` | 1340 | Rust, editor in Swift | Send delay and undo, reply and forward quoting, recipients, signatures. The editor itself is a web view (section 5.2). |
| `drafts.ts` | 572 | Rust | Draft storage and upload. The attachment type becomes a platform file handle passed in from Swift. |
| `drafts.fake.ts` | 141 | Not needed | The fake draft API of the TypeScript tests. The Rust tests bring their own fakes. |
| `files.ts` | 25 | Swift | The words for a scan status. The status itself already comes with the attachment. |
| `handOvers.ts` | 526 | Rust | Hand-over rules and wire format. |
| `notifications.ts` | 226 | Rust | Wire format, device registration, settings. Showing a notification is Swift. |
| `personalAccessTokens.ts` | 82 | Rust | Wire format. |
| `search.ts` | 104 | Rust | Wire format and the search box syntax. |
| `signatures.ts` | 27 | Rust | Wire format. |
| `smartInboxes.ts` | 170 | Rust | Wire format and helpers. |
| `timeZone.ts` | 60 | Rust | Saving the reminder time zone; the zone itself comes from Swift (`TimeZone.current`). |
| `todos.ts` | 284 | Rust | Wire format and helpers. |
| `triage.ts` | 156 | Rust | Pure state of a triage round. |
| `triageSession.ts` | 502 | Rust | The round as both clients run it. |
| `appActivity.ts` | 231 | Rust, words in Swift | Wire format in Rust; "the words the Apps pages make" are UI strings. |
| `connectedApps.ts` | 23 | Rust | Wire format. |
| `index.ts` | 46 | Not needed | The barrel file. |

### 1.2 `store/`

| Module | Native | Notes |
|---|---|---|
| `sqlite.ts` (1384 lines) | Rust | The schema, its migrations and every query. Rust owns SQLite (rusqlite, bundled), so the apps never send SQL across the boundary. |
| `mailStore.ts` | Rust | The store's interface becomes a Rust trait. |
| `rules.ts` | Rust | Recipient suggestions. |
| `contract.ts` (1573 lines) | Rust and shared data | The store's test data; it becomes the first conformance cases (section 4). |
| `sql.ts` | Not needed | The "each platform brings its own SQLite" seam. Rust brings one for all, the browser included (section 5.4). |
| `memorySql.ts` | Not needed | sql.js for TypeScript tests. Rust tests use SQLite in memory. |

### 1.3 `sync/`

| Module | Native | Notes |
|---|---|---|
| `engine.ts` | Rust | Delta pulls into the local copy, one transaction per page. |
| `types.ts` | Rust | The delta's wire format, with serde. Absent and unknown fields are tolerated as the TypeScript does. |
| `realtime.ts`, `sse.ts` | Rust | The Mercure stream: token, `text/event-stream` parser, reconnecting, renewing the token. |
| `status.ts` | Rust, words in Swift | Catching up, offline, behind by N: the state in Rust, the sentence in Swift. |
| `conversation.ts` | Rust | Which senders a conversation shows. |
| `index.ts` | Not needed | Barrel file. |
| `frame.ts` | Rust, hosted in Swift | The frame document and its Content-Security-Policy are one pure function; keeping it in the core keeps the policy the same on every platform. The web view that shows it is Swift (section 5.1). |

### 1.4 `calendar/`

| Module | Native | Notes |
|---|---|---|
| `occurrences.ts`, `rules.ts`, `editing.ts` | Rust | Recurrence, overrides, "this and following". The riskiest logic to port; first in line for conformance cases. |
| `zones.ts` | Rust | Today it reads the platform's `Intl` data. Rust uses `jiff` with its bundled time zone database, so iOS and macOS agree with each other and with a fixed tzdb version in the tests. |
| `layout.ts` | Rust, drawing in Swift | Day boundaries and the columns of overlapping events in Rust; points and frames in SwiftUI. |
| `todoBlocks.ts`, `proposedTime.ts`, `calendars.ts`, `types.ts`, `assistant.ts` | Rust | Logic and wire formats. |
| `meeting.ts` and `meeting-links.json` | Rust | Meeting link detection; the JSON is already data and becomes a shared case file as it is. |
| `format.ts` | Swift, week number in Rust | Clock and date text come from Foundation's formatters (they follow the user's locale and 24 hour setting). The ISO week number is logic. |

### 1.5 `chat/`

| Module | Native | Notes |
|---|---|---|
| `api.ts`, `types.ts` | Rust | Wire formats. |
| `serverBackend.ts`, `localBackend.ts`, `relay.ts`, `backfill.ts`, `rows.ts` | Rust | The two chat modes and the relay from the bridge's store to the server. macOS only for the local mode and the relay. |
| `format.ts` | Rust | Matching a sent reply to the stored own message. |
| `importable-jids.json` | Rust | Data. |
| `texts.ts` | Swift | Shared words; they become localized strings. |
| `qr.ts`, `qr.fixtures.ts` | Not needed | Draws the QR code as terminal half blocks, as old bridges printed it, and its test data. Swift draws the pairing string with Core Image. |
| `index.ts` | Not needed | Barrel file. |

### 1.6 The Rust in `apps/desktop/src-tauri/src`

| File | Lines | Native | Notes |
|---|---:|---|---|
| `tokens.rs` | 479 | Falls away; its rules stay | Keychain access through `keyring-core`, split entries for the Windows Credential Manager, one command at a time off the main thread, a five second wait at quit. The native apps keep the keychain in Swift (section 5.3); the rules (off the main thread, in order, wait at quit, say so when the keychain refuses) carry over. The Windows splitting is not needed on Apple platforms; the Windows app of a later phase needs it again for the Credential Manager's size limit. |
| `sql.rs` | 514 | Falls away; parts reused | Tauri commands that run SQL the web client sends. In the core, SQLite is called directly. Reusable as they are: the copy names (`tresso-mail-<user id>[-<server tag>]`), the name check, listing other users' copies, one writer plus one reader connection in WAL mode. |
| `whatsapp.rs` | 4905 | Mostly reused | Starting, watching and stopping the bridge, reading its store read only, its REST API on 127.0.0.1, downloads with a SHA-256 check, the pairing QR. Little of it is Tauri: the `Emit` plumbing and the commands fall away, the rest moves into a macOS-only crate (section 5.5). |
| `mcp_install.rs` | 191 | Reused as it is | Checking an MCP endpoint and building Cursor's install link is plain Rust; it moves into the core. |
| `updates.rs` | 459 | Falls away | Loads Sparkle at runtime through Objective-C for Tauri. A SwiftUI app uses Sparkle directly (section 5.6). The relaunch handshake (save the draft, wait for uploads, ask about unsaved settings) is kept, in Swift. |
| `menu.rs` | 1207 | Falls away; its spec stays | The menu bar as data, with tests for order, ids and shortcuts. SwiftUI `Commands` build the same menus; the data and its tests are the reference for phase 2 and 3, for order, ids and shortcuts. The words change to sentence case (see "Look and wording"). |
| `quit.rs` | 843 | Falls away | Works around Tauri not implementing `applicationShouldTerminate:`. AppKit gives the native app that directly. |
| `glass.rs` | 604 | Falls away | Places `NSGlassEffectView`s under the web view. The system `NavigationSplitView` sidebar has Liquid Glass by itself. |
| `context_menu.rs`, `accessibility.rs`, `lib.rs`, `main.rs` | | Fall away | WebKit context menu surgery, the reduced transparency setting for the web view, Tauri setup. |

## 2. The FFI layer

### 2.1 What Tresso needs from it

- Many calls. Phase 3 alone covers compose, triage, todos, hand-overs, the brief, the calendar, chats and settings:
  a few hundred methods and types by the end. Writing and keeping two sides of each by hand costs the most here.
- Async work. Almost every call waits for the network or SQLite. Swift wants `async` methods, Kotlin `suspend`
  functions; neither should block a thread per call.
- Change notifications from the core to the UI: the sync landed a page, the sign-in ended, a draft was sent, the
  WhatsApp bridge changed state. The core has to call into Swift.
- Swift implementations of things the core needs: the keychain, later the file picker's handles and the system's
  network reachability.
- Later Kotlin and WebAssembly, from the same core.

### 2.2 The options

**Hand-written C interface with JSON**, as Wii Disc Drawer does (`crates/drawer-ffi`: `drawer_call(method, request,
progress, context)` and `drawer_free`, JSON both ways, a method table in `api.rs`). Its strengths are real: two C
functions, a boundary anyone can read, no generator, serde on one side and `Codable` on the other. For Wii Disc Drawer
(a handful of long running operations with progress) it is the right size. For Tresso it runs into each need above:

- every method needs a Rust table entry, a request and answer type in Rust, the same types again in Swift (and again
  in Kotlin), kept in step by hand; a renamed field fails at runtime, not at build time;
- the call blocks a thread; async needs a hand-made completion callback per call plus cancellation;
- calls from the core into Swift need hand-written function pointer tables and lifetime rules for the context
  pointers;
- WebAssembly would need a different boundary anyway (wasm-bindgen does not use a C ABI).

**Generated bindings with UniFFI** (Mozilla, used by Firefox for iOS and Android, Matrix's rust-sdk, Bitwarden,
1Password's core and others). The interface is written once in Rust with attributes; UniFFI generates the C layer
and idiomatic Swift and Kotlin. Checked against the current documentation and changelog (UniFFI 0.33.0, released 20
November 2026):

- async Rust functions become Swift `async` and Kotlin `suspend` functions; the foreign side drives them: the
  generated Swift polls the Rust future from the calling Swift task, so the Rust code runs on that task's thread.
  `#[uniffi::export(async_runtime = "tokio")]` only wraps each future so reqwest and tokio's timer find a tokio
  runtime (the changelog: it wraps the future in `async_compat::Compat`); it does not move the work onto tokio's
  threads;
- traits exported with `#[uniffi::export(foreign)]` are implemented in Swift or Kotlin and passed to Rust as
  `Arc<dyn Trait>` (the "with_foreign" spelling was deprecated in 0.32); the generated Swift protocols are `Sendable`;
- Swift 6 strict concurrency: 0.31.2 and 0.33.0 fixed the remaining errors; the issue that blocked async foreign traits
  in Swift 6 mode (mozilla/uniffi-rs#2929) is closed;
- `uniffi-bindgen-swift` generates the Swift sources, the C header and the module map from the compiled library
  (library mode), so the bindings always match the binary;
- Kotlin is built in (and 0.33 adds an experimental JNI generator);
- WebAssembly: uniffi-rs ships no JavaScript generator of its own and points to `uniffi-bindgen-react-native`
  (repository `jhugman/uniffi-bindgen-react-native`), which generates a wasm-bindgen crate and TypeScript for the
  browser. It is third party and the least mature part of the story; a rename to `uniffi-bindgen-javascript` was
  announced, which this proposal did not check.

**Others considered.** `swift-bridge` generates good Swift but only Swift. `flutter_rust_bridge` is for Dart.
`diplomat` (ICU4X) targets C, C++, JS and Kotlin well but is weaker on async and callbacks. Crux is a full
architecture (the core owns the app's state and the shells render it), a bigger commitment than a binding generator,
and its bindings are UniFFI underneath anyway.

### 2.3 Recommendation: UniFFI, with the core kept free of it

Use UniFFI 0.33 with proc macros (no UDL file). It meets every need in 2.1 with generated, type checked code on both
sides, it is the only option that covers Swift, Kotlin and (through its JavaScript generator) WebAssembly from one
interface definition, and the spike proves it on the parts that matter: async Rust methods called with Swift `await`
(restore, sign-in, sign-out, sidebar), two Swift implementations of Rust traits called from inside the core's futures
(the keychain and the session observer), and Rust errors arriving as Swift errors.

To keep the risk small:

- `tresso-core` does not depend on UniFFI. `tresso-ffi` is a thin layer that turns core types into UniFFI records and
  Swift objects into core traits (the spike's `tresso-ffi/src/lib.rs` is 391 lines including docs and tests). If the
  JavaScript generator turns out not good enough for the web, a `tresso-wasm` crate with plain wasm-bindgen can sit
  next to it over the same core.
- Change notifications travel as small "what changed" events through one observer trait (like the Mercure
  notification: no data, the UI reads what it needs through query methods). That keeps callbacks rare and cheap and
  avoids re-entering Rust from inside a callback.
- The generator is pinned in the workspace (`crates/uniffi-bindgen`), so the bindings come from the same UniFFI as the
  library.

Three things the spike found that the plan accounts for:

- The generated `errorDescription` of a Swift error is a debug string, not the Rust message. The spike adds a
  `message` property in `TressoKit` (`Messages.swift`); phase 1 does the same for every error type, with the words
  localized in Swift.
- `--xcframework` on `uniffi-bindgen-swift` writes a `framework module`, which is for an XCFramework of framework
  bundles. An XCFramework of a static library with headers needs the plain module map (the spike's build script says
  so where it calls the generator).
- Where the core's code runs: inside the Swift task that awaits it. The keychain calls the core makes therefore block
  a thread of Swift's cooperative pool for as long as the keychain takes, never the main thread, as long as the app
  calls the core from nonisolated code. TressoKit's generated methods are nonisolated; the app target's default
  isolation (`MainActor`) does not reach them. Phase 1 keeps it that way and says so in TressoKit.

### 2.4 Shaped for the browser from the start

The web app moves onto this core (decided), so `tresso-core` builds for `wasm32-unknown-unknown` now, before its
surface grows. The spike's core does, and `cargo check -p tresso-core --target wasm32-unknown-unknown` is part of the
CI job from phase 1 on (piece 1.1). What that takes, all in the spike:

- **No runtime of its own.** The core uses only tokio's async mutex (which needs no runtime). Waiting and time limits
  go through a `Timer` trait, the time through a `Clock` trait: tokio's timer and the system clock on native targets,
  `setTimeout` and `Date.now` in the browser, where the standard library's clock and tokio's timer do not work.
- **No `Send` where the browser cannot give it.** A `fetch` future holds JavaScript values and is never `Send`. The
  platform traits (`HttpClient`, `SecureStore`, `Clock`, `Timer`, the session listener) ask for `MaybeSendSync`, which
  is `Send + Sync` on native targets (UniFFI needs `Send` futures) and nothing on wasm32, and use `async_trait` with
  `?Send` on wasm32 only.
- **An async store.** Browser storage is asynchronous, so `SecureStore` is async; on Apple platforms the keychain
  answers within one poll.
- **Randomness** from `getrandom` with its `wasm_js` feature (the browser's `crypto.getRandomValues`) on wasm32.
- **Platform code behind `cfg`.** reqwest, tokio's timer and the system clock are dependencies of the native targets
  only, so the plain `cargo check` above needs no feature flags.

The browser facade itself (a `tresso-wasm` crate, through `uniffi-bindgen-react-native` or plain wasm-bindgen) is part
of the web phase. The local copy in the browser is answered in section 5.4.

## 3. Crate layout, Apple builds, CI and release

### 3.1 Where it lives

A new top-level folder `native/`, apart from `apps/` and `packages/` so that nothing the current apps build or release
changes:

```
native/
  Cargo.toml              Rust workspace (separate from apps/desktop/src-tauri)
  rustfmt.toml
  crates/
    tresso-core/          the core: oauth, session, http, api, store, sync, calendar, chat, ...
    tresso-ffi/           UniFFI layer (staticlib for Apple, later cdylib for Android and Windows)
    tresso-wasm/          later: the browser facade of the web phase (section 2.4)
    tresso-whatsapp/      macOS only: the bridge supervisor ported from whatsapp.rs (phase 3)
    tresso-dev-server/    a stand-in API with demo data, for development and screenshot runs
    uniffi-bindgen/       the pinned generator
  conformance/            shared cases (section 4); or a top-level conformance/, see question 4
  apple/
    Package.swift         TressoKit (generated bindings + platform glue) and the macOS app
    Sources/TressoKit/
    Sources/TressoMac/
    Resources/
  scripts/
    build-xcframework.sh
    build-mac-app.sh
  screenshots/            one PNG per ported screen
```

`tresso-core` may be split into crates (`tresso-api`, `tresso-store`, `tresso-sync`, `tresso-calendar`, `tresso-chat`)
once it grows, for build times and clear dependencies; a single crate is right until then.

For phase 4 the Apple side gets an Xcode project next to the package (iOS needs an app target with entitlements, a
Notification Service Extension and TestFlight signing, which SwiftPM alone does not do well). The libraries stay in the
Swift package; the app targets live in the project, generated or hand-kept.

### 3.2 How the core is built for macOS and iOS

`scripts/build-xcframework.sh` (in the spike):

1. `cargo build -p tresso-ffi --release --target <triple>` per architecture, with `MACOSX_DEPLOYMENT_TARGET=26.0`
   (and `IPHONEOS_DEPLOYMENT_TARGET` for iOS);
2. `lipo` the macOS slices into one static library (arm64, plus x86_64 with `UNIVERSAL=1`);
3. `uniffi-bindgen-swift` generates the header and module map, and the Swift sources into
   `apple/Sources/TressoKit/Generated`;
4. `xcodebuild -create-xcframework` makes `apple/build/TressoFFI.xcframework`, which `Package.swift` uses as a binary
   target.

For iOS, phase 4 adds the `aarch64-apple-ios` slice and an `aarch64-apple-ios-sim` slice (plus `x86_64-apple-ios` only
if Intel Macs still matter for the simulator) to the same XCFramework. The generated Swift and the XCFramework are
build output and not committed; CI builds them. Should the iOS app ever be built by people without a Rust toolchain,
the XCFramework can be published as a release asset and fetched by checksum, the way Sparkle is fetched now.

The core links statically, so the app bundle stays one signed binary (plus the WhatsApp bridge), and signing the app
signs the core.

### 3.3 CI, without disturbing the current jobs

Add one job to `ci.yml`, `native`, on a macOS runner with Xcode 26 or later selected:

- `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --locked` in `native/`;
- `cargo check -p tresso-core --target wasm32-unknown-unknown`, so nothing that cannot run in the browser gets into
  the core (section 2.4);
- the conformance cases (the Rust side; the TypeScript side runs in the existing `typescript` job once its runner
  exists);
- `scripts/build-xcframework.sh` and `swift build` of the package, later `xcodebuild test` for the Swift tests;
- its own `Swatinem/rust-cache` key with `workspaces: native`, so it never shares a cache with the Tauri job.

The existing jobs (api, sync, whatsapp-bridge, images, typescript, website, desktop, scripts) stay exactly as they
are. `ci.yml` has no path filters today; the `native` job can run on every push like the others, or get a path filter
on `native/**` and `conformance/**` if macOS runner minutes matter.

### 3.4 Release, without disturbing the current release

`release.yml` keeps building the Tauri app for every platform until phase 5. Native builds get their own workflow
(`native-release.yml`, `workflow_dispatch` and later tags of their own) that reuses the same secrets: the Developer ID
certificate and the notarization key for macOS, and, in phase 4, App Store Connect for TestFlight. It publishes nothing
under the Tauri app's names: no `appcast.xml`, no `Tresso-<version>.dmg` (`scripts/ci/make-dmg.sh`). Only in phase 5 does the macOS job of `release.yml`
switch to the native build (section 5.6 says how existing users move over).

## 4. Keeping the Rust core and `packages/core` doing the same thing

While both exist, every rule lives twice. Shared conformance cases make the two prove they agree:

- **Format.** JSON files of cases, each with a `name`, an `input` and the `expected` result, grouped per area
  (`conformance/oauth/refresh-refusal.json`, `conformance/sync/delta-apply.json`, ...). Inputs are wire format JSON as
  the API sends it, so the files double as a record of the API's shapes.
- **Runners.** One small runner per suite: a Rust test that reads every file of an area and calls the core, and a
  vitest file in `packages/core` that does the same with the TypeScript. A case that fails in one suite and passes in
  the other is a divergence, found before any app ships it.
- **Where the cases come from.** Existing TypeScript test tables first (`store/contract.ts` is already test data,
  `calendar/meeting-links.json` is already a case file), then cases captured from a real development server, then
  every bug fixed in either core becomes a case.
- **Rule.** A change to a rule in either core adds or changes a case first. Phase 1 counts as done for an area only
  when its cases pass in both suites.

The first areas, in order of risk:

1. Sign-in and tokens: which token answers end a session, reading token answers, the callback check, the stored token
   set. (The spike's Rust tests cover these and are the first cases to move into data.)
2. The delta: applying pages to the copy, tombstones (a deleted account takes its folders, threads and messages),
   cursors, `hasMore` and `latest`, unknown fields.
3. The local copy: `store/contract.ts` as data (threads, messages, flags, folder membership, smart inboxes, recipient
   suggestions).
4. Calendar: occurrences of recurring events across DST changes in several zones, overrides, excluded dates, "this and
   following" edits, all-day events, proposed times in mail.
5. Triage: a round's state transitions.
6. Composer: reply, reply all and forward (recipients, quoting, subject prefixes, signatures).
7. Search syntax, folder and sidebar ordering, meeting link detection, the mail frame document.

## 5. The hard parts

### 5.1 Mail HTML rendering

Today the API sanitizes the HTML and the web client shows it in a sandboxed iframe without scripts, with a
Content-Security-Policy as the second layer (`sync/frame.ts`, `MessageFrame.vue`).

Native answer: a `WKWebView` per conversation (one web view showing the stacked messages is far cheaper than one per
message, and matches how the reading pane folds messages), configured as:

- `WKWebpagePreferences.allowsContentJavaScript = false`: the page runs no script; the app's own measuring script runs
  in its own content world;
- a non-persistent `WKWebsiteDataStore`: no cookies, no storage, nothing kept between messages;
- the frame document from the core (the same CSP as the web), plus a `WKContentRuleList` that blocks every load from
  the internet until the reader allows remote content: a third layer that does not depend on the CSP being parsed;
- the navigation delegate cancels every navigation inside the view and opens http, https and mailto links with
  `NSWorkspace` (macOS) or `UIApplication.open` (iOS); anything else is refused, as the desktop app does now;
- height measured after load so the reading pane scrolls as one;
- signed attachment URLs work as they are (they need no token).

### 5.2 The compose editor

Today the web client uses Tiptap, and the Expo app runs the same Tiptap editor in a web view, talking to the app
through JSON messages (`apps/mobile/editor/editor.ts`, `src/compose/editorProtocol.ts`), so both write the same HTML.

Native answer: do what the phone does. Bundle the existing editor (`apps/mobile/editor`, built to one HTML file) as a
resource and host it in a `WKWebView`; Swift implements the same JSON protocol. The toolbar, the Format menu and the
keyboard shortcuts are native and send editor commands; spell checking and text substitutions come from WebKit. This
keeps one editor and one HTML dialect across web, phone and Mac. A fully native editor (TextKit 2 with an
`AttributedString` to HTML conversion) is possible later but loses fidelity with what the web writes (quotes, lists,
signatures, pasted HTML); it is not worth it for the first release. To decide: question 3.

### 5.3 Token storage in the keychain

Native answer (built in the spike): the core asks for a `SecureStore` (load, save, remove by key, async for the
browser's sake); Swift implements it with the keychain (`SystemKeychain.swift`: generic password items under one
service). The core calls it from inside its futures, so on a Swift cooperative thread, never the main thread (section
2.3). Two entries: the token set (the shape the other clients keep, `accessToken`, `refreshToken`, `expiresAt`,
`userId`, plus `apiUrl`: the address the tokens belong to, so a changed server address never sends them to another
host) and the signed-out mark. While the mark is there, stored tokens are not used: a sign-out that was cut off, or
whose removal the keychain refused, is finished at the next start, as the phone app does. The next sign-in asks for
the password again.

Where the items go: on iOS the data protection keychain, with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` and
an access group shared with the Notification Service Extension. On macOS the spike sets no
`kSecUseDataProtectionKeychain`, so its items go to the login keychain, where the accessibility attribute has no
effect and access is decided per program. The data protection keychain on macOS needs a keychain access group
entitlement, which an ad-hoc signed build cannot have; piece 2.1 moves the macOS app there with its signed builds.

What the spike found: an ad-hoc signed build that is rebuilt is a different program to the keychain, which then asks
the user before it hands over an item the earlier build wrote. A Developer ID signed app keeps the same designated
requirement across updates, so this happens only in development. Phase 2 therefore signs development builds with an
Apple Development certificate (agreed; Sherin signs in to Xcode once), and the shipped app with Developer ID as now.

Carrying the sign-in over: if the native macOS app keeps the Tauri app's bundle identifier and team (question 2), the
keychain's access rules match, and the native app can read the Tauri app's `oauth-tokens` entry (service
`app.tresso.desktop`) once and move it to its own entries, adding the server address the Tauri app saved as `apiUrl`:
nobody has to sign in again. The same holds for the iOS app
and the Expo app's three `expo-secure-store` entries if it keeps `app.tresso.mobile`.

### 5.4 The local SQLite copy and its sign-in and sign-out rules

Native answer: rusqlite (with SQLite bundled, the same version on every platform) inside the core, the schema and
migrations ported from `store/sqlite.ts`, one writer and one reader connection in WAL mode as `sql.rs` does. Files in
the app's Application Support folder (on iOS with `NSFileProtectionCompleteUntilFirstUserAuthentication`, so a
background refresh can write), named as now (`tresso-mail-<user id>[-<server tag>].sqlite`).

The rules of docs/ARCHITECTURE.md section 3.10 move into the core as they are, each with a test:

- the copy of the user the server last confirmed opens before the server answers, read only: no pull, no realtime, no
  writes, drafts kept locally until confirmed;
- a sign-out removes the copy; an expired sign-in keeps it (unsent drafts survive);
- when the server names another user, the open copy is closed, theirs opens, and copies of other users are removed;
- an answer about a token set that was replaced while it was asked is not taken.

The UI never runs SQL: it calls query methods and hears "these kinds of rows changed" events.

In the browser (the web phase): the web app keeps its copy in IndexedDB today (`apps/web/src/mail/db.ts`), not in
SQLite. Proposed answer: the same SQLite schema and queries, compiled to WebAssembly with the core, in a dedicated
worker where the browser's Origin Private File System gives synchronous file access (SQLite's OPFS "SyncAccessHandle
pool" storage, which needs no cross-origin isolation headers); the core runs in that worker and the page talks to it
through messages. One tab writes, chosen with the Web Locks API, as one writer connection does on native targets; other
tabs ask that worker. Where OPFS is missing or refused (some private windows), the copy lives in memory for the
session and is filled by a fresh sync. The copy rules above stay the same. Moving existing web users over: they start
with a fresh sync, after the web app made sure its drafts reached the server, as the Tauri hand-over does. Which Rust
crates carry SQLite to wasm32 (rusqlite over a wasm build of SQLite, or a dedicated crate) is checked in the web phase's
first piece; the core keeps SQL behind its own store trait so the choice does not reach the rest of it.

### 5.5 The WhatsApp bridge

Native answer: the Go bridge stays as it is (`apps/whatsapp-bridge`), shipped inside the app bundle as now and signed
with the app. The supervisor in `whatsapp.rs` moves into a macOS-only crate `tresso-whatsapp` with its rules and tests
intact (found from the running executable only, an environment of HOME and TMPDIR plus the port, 127.0.0.1 only, the
token from the OS's random source, the store read only, downloads checked by SHA-256). The relay logic of
`packages/core/src/chat` moves into the core. The UI (pairing with a QR code, chat list, conversation) is SwiftUI.

The server lets only the `desktop` OAuth client relay chats (`FirstPartyClients::DESKTOP_ATTRIBUTE`,
`apps/api/src/ApiResource/ChatRelay.php`). That settles which client the native macOS app is (section 8.2): with
`desktop` the relay works without a server change. The iOS app has no bridge; it reads chats from the server as the
phone does now.

### 5.6 Sparkle updates

Native answer: Sparkle 2 as a Swift package (ChatKeep does exactly this), `SPUStandardUpdaterController` behind "Check
for updates…" in the app menu, the same EdDSA public key and an appcast. The relaunch handshake of `updates.rs` and
`quit.rs` becomes an `SPUUpdaterDelegate` that postpones the relaunch until the draft is saved, uploads and a send
under way are done, and the user answered the unsaved settings question.

Moving existing users over in phase 5: the last Tauri release's appcast offers the native app as an ordinary update.
That works without the user doing anything if the native app keeps the bundle identifier `app.tresso.desktop` and the
Developer ID team (question 2). Before it installs, the Tauri app's existing handshake makes sure every draft has gone
up to the server, so the native app can start with a fresh sync instead of migrating the Tauri app's copy (question
5).

### 5.7 Deep links (`tresso://auth/callback`)

Native answer (built in the spike): sign-in runs in `ASWebAuthenticationSession` with the callback scheme `tresso`.
The session catches the `tresso://auth/callback` answer itself; the app does not register the scheme with Launch
Services at all. That matters while both apps are installed: the Tauri app claims `tresso://` today, and two apps
claiming one scheme means the system picks one. Connecting a Gmail or Microsoft account, whose answer comes back to
the same redirect URI (`returnTo: native`), uses the same kind of session.

The other `tresso://` links the clients use (`compose`, `update`, `unsaved`) and `mailto:` handling get registered in
the native app's Info.plist only in phase 5, when the Tauri app goes. Links from notifications open through the
notification's payload, not through a URL scheme.

On iOS the spike's choice of `.ephemeral` for the session should be revisited: the shared session lets existing
browser sign-ins and password managers work (the desktop app opens the system browser for this reason), at the cost
of a system prompt before the page opens.

### 5.8 Push through APNs

This is the one agreed exception to "the server stays as it is": the API learns to send through APNs itself, in phase
4. Nothing else on the server changes.

Today the API sends phone notifications through Expo's push service (`ExpoPushSender`), which hands them to APNs or
FCM. The native iOS app and the native macOS app (which gets pushes while it is closed, decided) get APNs device
tokens instead. The Android app stays the Expo app until the Kotlin app exists, so `ExpoPushSender` and FCM
through Expo keep working for Android as they are. What the API needs, described here and built in phase 4:

- a new `DeviceKind` case `apns`, registered through the existing `POST /api/v1/notification-devices` with the device
  token (hex), the environment (`sandbox` or `production`), the app's bundle identifier (the APNs topic) and the
  platform (`ios` or `macos`);
- an `ApnsPushSender` next to `ExpoPushSender`, chosen by the device's kind: HTTP/2 `POST
  https://api.push.apple.com/3/device/<token>` (or `api.sandbox.push.apple.com`), token based authentication with an
  ES256 JWT signed by the team's `.p8` key (new settings `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`), the JWT
  cached and renewed between 20 and 60 minutes as Apple requires;
- headers `apns-topic`, `apns-push-type: alert`, `apns-priority`, `apns-expiration`, and `apns-collapse-id` per
  conversation; the payload's `aps.alert`, `thread-id` per conversation, and the deep link path the phone uses now;
- answers mapped onto the existing `PushResult`: 200 is sent, 410 `Unregistered` and 400 `BadDeviceToken` are gone (the
  device is removed as Expo's `DeviceNotRegistered` is now), 429 and 5xx are failed and retried, 403
  `InvalidProviderToken` is a configuration error worth an alert;
- Symfony's HTTP client speaks HTTP/2 through curl; the existing tests of `ExpoPushSender` show how to test it with a
  mock client.

One real constraint: APNs accepts only the key of the team that signs the app. Tresso Cloud can hold that key; a
self-hosted server cannot. Today self-hosted servers reach phones through Expo. Decided: a relay run by Tresso. The
self-hosted server sends it a wake-up signal with no mail content, the relay passes it to Apple with Tresso's key, and
the app fetches the mail from its own server. Until the relay exists, self-hosted servers send no pushes and the apps
fetch when they open. The relay gets its own phase (phase 6), designed before anything is built.

## 6. Phases 1 to 6, in pieces

Each piece ends with its tests passing, a short note of what was done, and, for a screen, a screenshot under
`native/screenshots/` in light mode with the window active. Each phase ends with an independent audit and Sherin's
go-ahead.

### Phase 1: the Rust core

| Piece | Done means |
|---|---|
| 1.1 Workspace and CI | `native` job in `ci.yml` green with fmt, clippy, tests, `cargo check -p tresso-core --target wasm32-unknown-unknown` and the Apple build; nothing else in CI changed. |
| 1.2 Conformance runners | The Rust runner and the vitest runner both run `conformance/oauth/*.json`; one deliberate divergence fails one suite. Needs question 4. |
| 1.3 Sign-in and session | The spike's session hardened: server metadata (`authorization_endpoint`, `AUTH_PUBLIC_URL`), the `/me` confirmation rules, an "ask again" for a user id the server did not confirm yet. Tests and cases. |
| 1.3a API answers | The reference behaviours the spike leaves out, each with a test: the 402 payment required state, problem details errors (`application/problem+json`) with their words, and `Retry-After` on 429 and 503. |
| 1.3b A refresh that outlives its caller | Dropping a core future in the middle of a refresh (a Swift task cancelled, a view gone) cannot strand the sign-in: the refresh runs to its end, keeps the rotated pair and wakes whoever waits, even when the caller that started it is gone. A test drops the future after the request left and before the answer came. Found by the second audit of phase 0. |
| 1.4 Delta wire types | Every list of `ChangePage` parsed with serde, tolerant of absent and unknown fields; cases from a real development server. |
| 1.5 Local copy | Schema and migrations ported from `store/sqlite.ts`; `store/contract.ts` as cases passing in both suites. |
| 1.6 Sync engine and status | Pulls into the copy one transaction per page, status with fractions from `latest`; delta cases pass in both suites. |
| 1.7 Realtime | SSE parser, Mercure token renewal, reconnect with backoff; tested against the dev server and a recorded stream. |
| 1.8 Copy lifecycle | The section 3.10 rules (confirmed user, offline read only, sign-out removal, other users' copies), each a test. |
| 1.9 Reading APIs | Threads per folder and smart inbox, conversation view model, message body and frame document, search; cases for ordering and search syntax. |
| 1.10 FFI surface for phase 2 | Query methods, the change observer, Swift `message` texts for errors, Swift tests against the dev server. |
| 1.11 Real server check | The core signs in to the real Symfony stack in Docker with the `desktop` client and pulls a seeded account. |

### Phase 2: macOS app, reading

| Piece | Done means |
|---|---|
| 2.1 App shell | Bundle identifier settled (question 2), Developer ID signing and notarization in a manual workflow, the keychain items in the data protection keychain with an access group (section 5.3), menu bar skeleton after `menu.rs` in sentence case, minimum macOS 26. |
| 2.2 Sign-in | Server field, metadata discovery, sign-in, signed-out and expired states, keychain carry-over from the Tauri app if question 2 allows. Screenshot. |
| 2.3 Sidebar | Accounts, folders, smart inboxes and the fixed places, plain unread counts, system look as decided. Screenshot. |
| 2.4 Mail list | Threads with sender, subject, snippet, time, unread and flags; keyboard navigation; fast with 10 000 threads. Screenshot. |
| 2.5 Reading pane | Conversation in a `WKWebView` as in 5.1, attachments, the remote content question. Screenshot. |
| 2.6 Search | The search field with the search syntax; results list. Screenshot. |
| 2.7 Offline and sync status | The banner and the catching up state; offline start. Screenshot. |

### Phase 3: macOS app, acting

| Piece | Done means |
|---|---|
| 3.1 Message actions | Read, flag, archive, trash, move, undo; the Message menu enabled as in `menu.rs`. |
| 3.2 Compose | The Tiptap editor hosted as in 5.2, recipients and suggestions, attachments, signatures, send delay and undo, drafts. |
| 3.3 Triage | Rounds as `triageSession.ts` runs them, with D, H, K and T. |
| 3.4 To-dos and hand-overs | Lists, editing, hand over from a conversation. |
| 3.5 Daily brief, batches, waiting on, clean up | The fixed places of the sidebar. |
| 3.6 Calendar | Day, week and month views, event editing with recurrence, invitations in mail, to-dos in the calendar. Split further when it starts. |
| 3.7 Chats and the WhatsApp bridge | `tresso-whatsapp` crate, pairing, chats, replies, the relay. |
| 3.8 Notifications | Local notifications while running. Pushes while closed come with phase 4 (4.5 and 4.6), through the same route as iOS. |
| 3.9 Settings | Every settings page, Apps and AI assistants (with the MCP install link), personal access tokens. |
| 3.10 Updates and release | Sparkle as in 5.6, `native-release.yml` producing a signed, notarized DMG and an appcast of its own. |

### Phase 4: iOS app

| Piece | Done means |
|---|---|
| 4.1 iOS slices | `aarch64-apple-ios` and simulator slices in the XCFramework; the core's tests run on the simulator. |
| 4.2 App target | Xcode project, bundle identifier (question 2), signing, minimum iOS 26, TestFlight from CI. |
| 4.3 Reading | Sign-in, mailboxes, list, conversation, search, laid out for iPhone and iPad. Screenshots. |
| 4.4 Acting | Compose in a web view, actions, triage, to-dos, hand-overs, brief, calendar, chats from the server. |
| 4.5 APNs in the API | The agreed server exception (section 5.8): `DeviceKind::Apns`, `ApnsPushSender`, settings, tests; Expo's sender stays for Android. Tresso Cloud's pushes only; self-hosted servers wait for the relay (phase 6). |
| 4.6 Push in the apps | iOS and macOS: registration, a Notification Service Extension if needed, opening the right conversation from a notification, background refresh. |

### Phase 5: replace the old apps

| Piece | Done means |
|---|---|
| 5.1 macOS hand-over | The last Tauri release offers the native app through Sparkle; drafts confirmed uploaded first; sign-in carried over. |
| 5.2 Release workflow | The macOS job of `release.yml` builds the native app; the Tauri builds removed for every platform. Windows and Linux users are pointed to the web app (Windows until the WinUI 3 app exists). |
| 5.3 iOS hand-over | The native iOS app ships as an update of the Expo app's App Store entry if question 2 allows. The Expo app keeps shipping for Android. |
| 5.4 Clean-up | `apps/desktop` removed after Sherin agrees; `apps/mobile` stays for Android until the Kotlin app replaces it; the conformance runners' TypeScript side kept for the web; docs updated. |

### Phase 6: push relay for self-hosted servers

| Piece | Done means |
|---|---|
| 6.1 Design | A written design, agreed by Sherin before anything is built: what the wake-up signal contains (no mail content: at most an opaque device reference and a kind), how a self-hosted server registers with the relay and proves it may wake a device, how a device's token reaches the relay without the self-hosted server learning more than it needs, abuse limits (rates per server and per device, revocation of a server), what the relay logs and keeps, and how Tresso runs it. |
| 6.2 Relay | The relay as designed, with its tests and limits. |
| 6.3 Server and apps | A self-hosted server sends wake-up signals through the relay when configured to; the apps fetch from their own server on a wake-up. Until this piece, self-hosted servers have no push and the apps fetch when they open. |

### Later phases

Planned in pieces when their turn comes, each over the same Rust core (one stack everywhere):

- **Android in Kotlin.** `tresso-ffi` as a cdylib with UniFFI's Kotlin bindings, the `mobile` OAuth client, FCM. When
  it ships, `apps/mobile` goes.
- **Windows in WinUI 3 with C#.** The core through a C# binding of the same interface (UniFFI has no C# generator of
  its own; a third-party generator or a thin C layer is that phase's first decision), the Windows Credential Manager as
  the secure store.
- **The web app on WebAssembly.** The `tresso-wasm` facade (section 2.4), the local copy in the browser (section 5.4),
  and the TypeScript of `packages/core` retired once the web app runs on the core.

## 7. Questions for Sherin

Settled since the first version and therefore no longer asked: minimum iOS 26, the commit scope `native`, the folder
`native/`, Windows and Linux after Tauri, pushes for the macOS app while it is closed, the push relay for self-hosted
servers and development signing (see the decisions at the top). Open, each with the proposed answer:

1. **OAuth clients.** Proposed: the macOS app is the existing `desktop` client and the iOS app the existing `mobile`
   client, both with `tresso://auth/callback`. No server change, and the chat relay (which only `desktop` may do)
   works. A new client per app (`macos`, `ios`) would need changes in `BootstrapOAuthClientsCommand`,
   `FirstPartyClients` and the chat relay checks.
2. **Bundle identifiers.** Proposed: the native macOS app takes over `app.tresso.desktop` and the iOS app
   `app.tresso.mobile`. Then Sparkle and the App Store deliver it as an update, and the sign-in in the keychain
   carries over. The spike uses `app.tresso.native.spike` so it never touches the real apps' data. The Android app
   keeps `app.tresso.mobile` on Google Play either way.
3. **Compose editor.** Proposed: the existing Tiptap editor in a web view (section 5.2). The alternative is a native
   editor, later.
4. **Conformance runners in `packages/core`.** The TypeScript side of section 4 is one new vitest file (and the case
   files) in `packages/core`. Is that allowed during phase 1, given that `packages/core` is otherwise left alone?
   And should the cases live in `conformance/` at the top level (used by both) or in `native/conformance/`?
   Proposed: allowed, and `conformance/` at the top level, since the web app will run the same cases.
5. **Drafts at the hand-over.** Proposed: the last Tauri release uploads every draft before installing the native
   app, which then starts with a fresh sync, instead of migrating the Tauri app's local copy.
6. **The dev server.** Proposed: keep `tresso-dev-server` as a development tool (screenshots per screen, UI tests
   without Docker), next to piece 1.11's checks against the real stack.

## 8. The spike

### 8.1 What it is

| Part | Where | What it does |
|---|---|---|
| Rust core | `native/crates/tresso-core` | PKCE (S256), authorization request with state and `prompt=login` after a sign-out, callback check, code exchange, `/me`, token renewal by the rules of section 3.2 (one refresh at a time, renew 30 seconds before expiry as the other clients do, the four session-ending codes, a lost answer asked once more after 2 seconds, a 401 cured by one refresh and one retry, 20 seconds for the token endpoint and 120 for the API), nothing acting after the sign-in it began under ended (answers dropped, late refresh tokens revoked, store writes one at a time), sign-out with the mark that the next start honours and best effort revocation, tokens tied to their API address, the keychain refusing reported to the app, accounts from `/api/v1/mail-accounts`, folders from the delta pages under one sign-in. Platform traits (`HttpClient`, `SecureStore`, `Clock`, `Timer`) with reqwest, tokio's timer and the system clock on native targets and scripted fakes in the tests; builds for `wasm32-unknown-unknown` (section 2.4). |
| FFI | `native/crates/tresso-ffi` | UniFFI: `TressoCore` (constructor, async `restore`, `beginSignIn`, `completeSignIn`, `signOut` and `loadSidebar`), the foreign traits `Keychain` and `SessionObserver` (with `storageFailed`), records and errors. Checks the server address (https, or http on this computer only; no user, path, query or fragment). |
| Generator | `native/crates/uniffi-bindgen` | `uniffi-bindgen-swift` of the workspace's UniFFI version. |
| Dev server | `native/crates/tresso-dev-server` | A stand-in API on 127.0.0.1 with made-up demo data: metadata, authorize (checks client, redirect URI and S256), token (checks the PKCE verifier, rotates refresh tokens), revoke, `/me`, mail accounts, a two page delta. `--auto-approve` sends the browser back at once for unattended runs. |
| macOS app | `native/apple` | SwiftUI, macOS 26: sign-in with `ASWebAuthenticationSession`, `SystemKeychain`, a `NavigationSplitView` with the system sidebar (sections per account, SF Symbols, system selection and fold button, no own background or tint), every menu item in sentence case with "Sign out" in the app menu and "Hide sidebar" or "Show sidebar" and "Enter full screen" or "Exit full screen" in the View menu, the keychain alert shown whatever the screen. The test switches (`-signInOnLaunch`, `-keychainService`, `-printMenuTitles`, the dev server as the default address) exist in debug builds only. |
| Scripts | `native/scripts` | `build-xcframework.sh` (core, bindings, XCFramework), `build-mac-app.sh` (the app bundle, ad-hoc signed; a debug build of the Swift app unless `CONFIGURATION=release`). |

### 8.2 Which OAuth client

The spike signs in as the existing `desktop` client with its registered redirect URI `tresso://auth/callback`. That
client works as it is for a native app: it is public, requires PKCE with S256, is approved without a consent screen as
a first-party client, and is the only client the server lets relay WhatsApp chats. Using it needs no change on any
server. The spike only ever talked to the local dev server, which accepts the same client id and redirect URI as the
API's bootstrap command; nothing was registered anywhere. Whether to keep `desktop` or give the native apps clients of
their own is question 1.

### 8.3 How to run it

```bash
cd native && cargo test
```

```bash
cd native && scripts/build-mac-app.sh
```

```bash
cd native && cargo run -p tresso-dev-server -- --port 8787
```

```bash
open "native/apple/build/Tresso Spike.app"
```

The app's server field defaults to `http://localhost:8787` in the debug build the script makes by default. Signing in opens the dev server's page in the
authentication sheet; "Sign in as Demo Person" completes it. For an unattended run, start the server with
`--auto-approve` and the app with `--args -signInOnLaunch YES` (debug builds only).

### 8.4 What was verified, and what was not

Verified on 17 December 2026 on this Mac (macOS 27.2, Xcode 27.3, Swift 6.4.4, Rust 1.98.1), after the fixes of the
independent audit of phase 0, with clippy and the tests run from a cold target directory:

- `cargo test --locked` in `native/`: 60 tests of `tresso-core` and 2 of `tresso-ffi` pass;
  `cargo clippy --all-targets --locked -- -D warnings` is clean; `cargo fmt --check` finds nothing.
- `cargo check --locked -p tresso-core --target wasm32-unknown-unknown` passes (section 2.4).
- `scripts/build-mac-app.sh` builds the XCFramework, the Swift package (a debug build) and the app bundle without
  warnings; a cold debug build and a cold release build of the Swift package also build without warnings, and the
  release binary holds none of the test switches.
- Unattended runs against the dev server: the authorization request, the redirect back through
  `ASWebAuthenticationSession`, the PKCE exchange, `/me`, the mail accounts and both delta pages, in that order (the
  dev server's request log); a second launch of the same build restored the sign-in from the keychain and loaded the
  sidebar without the token endpoint.
- The expired path, by accident in an earlier run: the dev server was restarted, forgot its tokens and refused the
  refresh with `invalid_grant`; the app ended the sign-in, removed the token set from the keychain and showed "Your
  sign-in has expired. Sign in again."
- The menu wording: the app run with `-printMenuTitles YES` lists every menu item, submenus included (such as the
  AutoFill submenu's "Credit card…"), in sentence case except names and one-word items.
- The screenshot `native/screenshots/macos-sidebar-light.png`: the sidebar of the final build in light mode with the
  window active, after a restore from the keychain.

Not verified:

- Against the real Symfony API: no Tresso Docker stack existed on this Mac, and building it was out of proportion for
  phase 0 (piece 1.11).
- Signing out from the app's menu, the menu items' actions, the keychain alert on screen and the full screen item's
  change of words (the core's sign-out, the keychain failures and the dropped late answers are covered by unit tests;
  no menu item was clicked).
- The Window menu's move and tile submenus: AppKit did not put them in the menu bar of these runs, so the printed list
  could not show their wording.
- The sign-in page's button in the authentication sheet: the runs used `--auto-approve`, because nobody was at the
  computer to approve control of the app.
- The core built for iOS (the iOS Rust targets are not installed here).
- The `ephemeral` authentication session versus the shared one (section 5.7).
- The keychain behaviour of a Developer ID signed build, and the data protection keychain on macOS (section 5.3). An
  ad-hoc rebuilt app did trigger a keychain question for an item an earlier build wrote, twice in phase 0; both runs
  were stopped without answering it, and later runs used a keychain service of their own (`-keychainService`).
