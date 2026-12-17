//! `uniffi-bindgen-swift`, built from the same UniFFI version as `tresso-ffi`, so the generated Swift always matches
//! the library. Run by native/scripts/build-xcframework.sh.

fn main() {
    uniffi::uniffi_bindgen_swift();
}
