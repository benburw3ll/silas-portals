// Random tokens and nonces from the system's cryptographic generator, and the HMAC that checks an
// answer came from the shell's own core (core_api.rs, ui_file).
use windows_sys::Win32::Security::Cryptography::{
    BCRYPT_HMAC_SHA256_ALG_HANDLE, BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom, BCryptHash,
};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            N as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    assert!(status == 0, "BCryptGenRandom failed ({status:#x})");
    bytes
}

/// A fresh "wb_" token with 256 random bits, in hex. The prefix is core's, so a leaked token is
/// easy to spot (the pre-commit hook looks for it).
pub fn token() -> String {
    format!("wb_{}", hex(&random::<32>()))
}

/// 128 random bits in hex: a nonce, used once.
pub fn nonce() -> String {
    hex(&random::<16>())
}

/// HMAC-SHA256 of `message` with `key`, in lowercase hex (as node:crypto's digest('hex')).
pub fn hmac_sha256_hex(key: &[u8], message: &[u8]) -> String {
    let mut out = [0u8; 32];
    // The HMAC pseudo-handle needs no provider to be opened (Windows 10 and later).
    let status = unsafe {
        BCryptHash(
            BCRYPT_HMAC_SHA256_ALG_HANDLE,
            key.as_ptr(),
            u32::try_from(key.len()).unwrap_or(u32::MAX),
            message.as_ptr(),
            u32::try_from(message.len()).unwrap_or(u32::MAX),
            out.as_mut_ptr(),
            out.len() as u32,
        )
    };
    assert!(status == 0, "BCryptHash failed ({status:#x})");
    hex(&out)
}

/// Compares two strings in time that depends only on their lengths.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_long_and_different() {
        let (a, b) = (token(), token());
        assert_eq!(a.len(), 3 + 64);
        assert!(a.starts_with("wb_"));
        assert_ne!(a, b);
        assert_eq!(nonce().len(), 32);
        assert_ne!(nonce(), nonce());
    }

    #[test]
    fn hmac_matches_the_standard_vector() {
        // RFC 4231, test case 2.
        assert_eq!(
            hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
    }
}
