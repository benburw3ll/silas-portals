// Random tokens from the system's cryptographic generator.
use windows_sys::Win32::Security::Cryptography::{
    BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
};

/// A fresh "wb_" token with 256 random bits, in hex. The prefix is core's, so a leaked token is
/// easy to spot (the pre-commit hook looks for it).
pub fn token() -> String {
    let mut bytes = [0u8; 32];
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    assert!(status == 0, "BCryptGenRandom failed ({status:#x})");
    let mut out = String::from("wb_");
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::token;

    #[test]
    fn tokens_are_long_and_different() {
        let (a, b) = (token(), token());
        assert_eq!(a.len(), 3 + 64);
        assert!(a.starts_with("wb_"));
        assert_ne!(a, b);
    }
}
