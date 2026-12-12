//! Desktop: the OS credential store (Windows Credential Manager, macOS Keychain, Secret Service).

const SERVICE: &str = "Strata";

/// Windows keeps at most 1280 UTF-16 units per entry and cloud sign-ins can be longer, so a long
/// value is split over `key`, `key#1`, … and the first entry starts with how many there are.
const PART: usize = 1000;
const MARK: char = '\u{1}';

fn split(value: &str) -> Vec<String> {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= PART {
        return vec![value.into()];
    }
    let mut parts: Vec<String> = chars.chunks(PART).map(|c| c.iter().collect()).collect();
    parts[0] = format!("{MARK}{}{MARK}{}", parts.len(), parts[0]);
    parts
}

/// How many entries a value takes, and its text in the first one.
fn first_part(v: &str) -> (usize, &str) {
    v.strip_prefix(MARK)
        .and_then(|r| r.split_once(MARK))
        .and_then(|(n, rest)| Some((n.parse().ok()?, rest)))
        .unwrap_or((1, v))
}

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
        let Some(first) = Self::read(key)? else {
            return Ok(None);
        };
        let (n, text) = first_part(&first);
        let mut out = text.to_string();
        for i in 1..n {
            match Self::read(&format!("{key}#{i}"))? {
                Some(p) => out += &p,
                None => return Ok(None),
            }
        }
        Ok(Some(out))
    }

    fn read(key: &str) -> Result<Option<String>, String> {
        match Self::entry(key)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        for (i, part) in split(value).iter().enumerate() {
            let name = if i == 0 {
                key.into()
            } else {
                format!("{key}#{i}")
            };
            Self::entry(&name)?
                .set_password(part)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn delete(&self, key: &str) -> Result<(), String> {
        let n = Self::read(key)?.map_or(1, |v| first_part(&v).0);
        for i in 1..n {
            Self::remove(&format!("{key}#{i}"))?;
        }
        Self::remove(key)
    }

    fn remove(key: &str) -> Result<(), String> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_values_split_below_the_windows_limit() {
        for n in [5, PART, PART + 1, 3 * PART + 7] {
            let v: String = ('a'..='z').cycle().take(n).collect();
            let parts = split(&v);
            assert!(parts.iter().all(|p| p.encode_utf16().count() <= 1280));
            let (count, text) = first_part(&parts[0]);
            assert_eq!(count, parts.len());
            assert_eq!(format!("{text}{}", parts[1..].concat()), v);
        }
    }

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
