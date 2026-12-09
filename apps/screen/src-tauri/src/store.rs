// Where the device token lives: only in the OS key store (the Keychain on macOS, Credential
// Manager on Windows). Never in a file, the log or a page's script. Tests and dev runs with
// --memory-store use the memory store.
use std::sync::Mutex;

pub trait TokenStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, token: &str) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

/// The OS key store: one entry per hub, under the app's identifier and the hub's origin, so a
/// token only ever goes back to the hub that gave it.
pub struct KeyStore {
    service: String,
    account: String,
}

impl KeyStore {
    pub fn new(service: &str, hub_origin: &str) -> KeyStore {
        KeyStore {
            service: service.to_string(),
            account: hub_origin.to_string(),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, &self.account).map_err(|e| format!("key store: {e}"))
    }
}

impl TokenStore for KeyStore {
    fn get(&self) -> Result<Option<String>, String> {
        match self.entry()?.get_password() {
            Ok(t) => Ok(Some(t)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("key store: {e}")),
        }
    }

    fn set(&self, token: &str) -> Result<(), String> {
        self.entry()?
            .set_password(token)
            .map_err(|e| format!("key store: {e}"))
    }

    fn clear(&self) -> Result<(), String> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("key store: {e}")),
        }
    }
}

/// The token in memory only: the tests, and a dev run with --memory-store (loopback hubs only).
#[derive(Default)]
pub struct MemoryStore(Mutex<Option<String>>);

impl TokenStore for MemoryStore {
    fn get(&self) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn set(&self, token: &str) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(token.to_string());
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

/// A shared store is a store: the app hands one out per hub (main.rs).
impl<T: TokenStore + ?Sized> TokenStore for std::sync::Arc<T> {
    fn get(&self) -> Result<Option<String>, String> {
        (**self).get()
    }

    fn set(&self, token: &str) -> Result<(), String> {
        (**self).set(token)
    }

    fn clear(&self) -> Result<(), String> {
        (**self).clear()
    }
}
