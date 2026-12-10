//! Desktop: the OS credential store (Windows Credential Manager, macOS Keychain, Secret Service).

const SERVICE: &str = "Strata";

pub struct Secrets<R: tauri::Runtime>(std::marker::PhantomData<fn() -> R>);

impl<R: tauri::Runtime> Default for Secrets<R> {
    fn default() -> Self {
        Self(std::marker::PhantomData)
    }
}

impl<R: tauri::Runtime> Secrets<R> {
    fn entry(key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, key).map_err(|e| e.to_string())
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        match Self::entry(key)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        Self::entry(key)?
            .set_password(value)
            .map_err(|e| e.to_string())
    }

    pub fn delete(&self, key: &str) -> Result<(), String> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Touches the real credential store, so it runs only when asked: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn desktop_set_get_delete_round_trip() {
        let s = Secrets::<tauri::Wry>::default();
        let key = format!("strata-test-{}", std::process::id());
        assert_eq!(s.get(&key).unwrap(), None);
        s.set(&key, "app password ✓").unwrap();
        assert_eq!(s.get(&key).unwrap().as_deref(), Some("app password ✓"));
        s.delete(&key).unwrap();
        assert_eq!(s.get(&key).unwrap(), None);
        s.delete(&key).unwrap(); // deleting twice is fine
    }
}
