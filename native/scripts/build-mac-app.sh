#!/usr/bin/env bash
# Builds "Tresso Spike.app" into native/apple/build: the Rust core (build-xcframework.sh) and the SwiftUI app on top
# of it, ad-hoc signed. A spike: no Developer ID, no notarization, no Sparkle.
#
# The app declares no URL scheme. Sign-in runs in ASWebAuthenticationSession, which catches the
# tresso://auth/callback answer itself, so the spike never competes with the Tauri app for tresso:// links.
#
#   CONFIGURATION=release  a release build of the Swift app (default: debug). The spike's test switches
#                          (-signInOnLaunch, -keychainService, -printMenuTitles, the dev server as the default
#                          address) exist in debug builds only, so the unattended run needs the default.
set -euo pipefail

cd "$(dirname "$0")/.."

scripts/build-xcframework.sh

configuration="${CONFIGURATION:-debug}"
cd apple
swift build -c "$configuration" --product TressoMac
bin_path="$(swift build -c "$configuration" --product TressoMac --show-bin-path)"

app="build/Tresso Spike.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin_path/TressoMac" "$app/Contents/MacOS/TressoMac"
for bundle in "$bin_path"/*.bundle; do
    [ -d "$bundle" ] || continue
    ditto "$bundle" "$app/Contents/Resources/$(basename "$bundle")"
done
cp Resources/Info.plist "$app/Contents/Info.plist"

# The core is linked in statically, so signing the app signs it all.
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
echo "Built native/apple/$app ($(lipo -archs "$app/Contents/MacOS/TressoMac"), $configuration), ad-hoc signed"
