#!/usr/bin/env bash
# Builds "Tresso Spike.app" into native/apple/build: the Rust core (build-xcframework.sh) and the SwiftUI app on top
# of it, ad-hoc signed. A spike: no Developer ID, no notarization, no Sparkle.
#
# The app declares no URL scheme. Sign-in runs in ASWebAuthenticationSession, which catches the
# tresso://auth/callback answer itself, so the spike never competes with the Tauri app for tresso:// links.
set -euo pipefail

cd "$(dirname "$0")/.."

scripts/build-xcframework.sh

cd apple
swift build -c release --product TressoMac
bin_path="$(swift build -c release --product TressoMac --show-bin-path)"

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
echo "Built native/apple/$app ($(lipo -archs "$app/Contents/MacOS/TressoMac")), ad-hoc signed"
