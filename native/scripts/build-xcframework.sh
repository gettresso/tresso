#!/usr/bin/env bash
# Builds the Rust core for the Apple apps: tresso-ffi as a static library, the Swift bindings UniFFI generates for
# it, and an XCFramework the Swift package links (apple/build/TressoFFI.xcframework). The generated Swift lands in
# apple/Sources/TressoKit/Generated. Both are build output, not committed.
#
#   UNIVERSAL=1   macOS for Apple Silicon and Intel in one library (releases); default: this Mac's architecture
#   PROFILE=debug a debug build of the core (default: release)
#
# iOS slices (aarch64-apple-ios, aarch64-apple-ios-sim) join the same XCFramework in phase 4; see
# docs/native/PROPOSAL.md.
set -euo pipefail

cd "$(dirname "$0")/.."

profile="${PROFILE:-release}"
cargo_profile=()
if [ "$profile" = "release" ]; then
    cargo_profile=(--release)
fi

if [ "${UNIVERSAL:-0}" = "1" ]; then
    targets=(aarch64-apple-darwin x86_64-apple-darwin)
else
    case "$(uname -m)" in
        arm64) targets=(aarch64-apple-darwin) ;;
        *) targets=(x86_64-apple-darwin) ;;
    esac
fi

export MACOSX_DEPLOYMENT_TARGET=26.0
for target in "${targets[@]}"; do
    cargo build -p tresso-ffi --locked --target "$target" ${cargo_profile[@]+"${cargo_profile[@]}"}
done

build="apple/build"
rm -rf "$build/rust" "$build/headers" "$build/TressoFFI.xcframework"
mkdir -p "$build/rust" "$build/headers"

libraries=()
for target in "${targets[@]}"; do
    libraries+=("target/$target/$profile/libtresso_ffi.a")
done
library="$build/rust/libtresso_ffi.a"
lipo -create "${libraries[@]}" -output "$library"

# The bindings come from the library's own metadata (UniFFI's library mode), by the generator of the same UniFFI
# version (crates/uniffi-bindgen).
bindgen=(cargo run -q --locked -p uniffi-bindgen --bin uniffi-bindgen-swift --)
"${bindgen[@]}" "${libraries[0]}" "$build/headers" --headers
# A plain module, not --xcframework: that flag writes a framework module, for an XCFramework of framework bundles,
# while this one holds a static library and its headers.
"${bindgen[@]}" "${libraries[0]}" "$build/headers" --modulemap --module-name tresso_ffiFFI \
    --modulemap-filename module.modulemap
generated="apple/Sources/TressoKit/Generated"
rm -rf "$generated"
mkdir -p "$generated"
"${bindgen[@]}" "${libraries[0]}" "$generated" --swift-sources

xcodebuild -create-xcframework -library "$library" -headers "$build/headers" \
    -output "$build/TressoFFI.xcframework" > /dev/null
echo "Built $build/TressoFFI.xcframework ($(lipo -archs "$library")) and $generated"
