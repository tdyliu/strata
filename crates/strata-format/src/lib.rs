//! `.strata` container format. Full spec: `docs/FORMAT.md`.
//! Phase 0 holds only the manifest. Phase 2 adds the zip container.

use serde::{Deserialize, Serialize};

/// File extension, without the dot.
pub const EXTENSION: &str = "strata";
/// MIME type registered for open-with / share intents.
pub const MIME: &str = "application/vnd.strata.notes+zip";
/// Current on-disk schema version. Bump on breaking changes and add a migration.
pub const FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format_version: u32,
    pub app_version: String,
    pub pages: Vec<String>,
}

impl Manifest {
    pub fn new(app_version: impl Into<String>) -> Self {
        Self {
            format_version: FORMAT_VERSION,
            app_version: app_version.into(),
            pages: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_roundtrips_as_camel_case_json() {
        let m = Manifest {
            pages: vec!["p1".into()],
            ..Manifest::new("0.1.0")
        };
        let json = serde_json::to_string(&m).unwrap();
        assert!(json.contains("\"formatVersion\":1"));
        assert_eq!(serde_json::from_str::<Manifest>(&json).unwrap(), m);
    }
}
