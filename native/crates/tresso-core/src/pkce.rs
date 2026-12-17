//! PKCE (RFC 7636) with S256, and the random strings OAuth needs.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

/// A random string of `byte_length` random bytes, base64url without padding, as `randomToken` in packages/core.
///
/// # Panics
///
/// When the operating system has no random source, which no supported platform lacks.
pub fn random_token(byte_length: usize) -> String {
    let mut bytes = vec![0_u8; byte_length];
    getrandom::fill(&mut bytes).expect("the operating system's random source");
    URL_SAFE_NO_PAD.encode(&bytes)
}

/// A new code verifier: 48 random bytes, 64 characters, inside the 43 to 128 RFC 7636 allows.
pub fn code_verifier() -> String {
    random_token(48)
}

/// The S256 code challenge of a verifier: base64url(SHA-256(verifier)) without padding.
pub fn code_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn challenge_matches_rfc_7636_appendix_b() {
        assert_eq!(
            code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn verifier_is_url_safe_and_long_enough() {
        let verifier = code_verifier();
        assert_eq!(verifier.len(), 64);
        assert!(verifier.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn verifiers_differ() {
        assert_ne!(code_verifier(), code_verifier());
    }
}
