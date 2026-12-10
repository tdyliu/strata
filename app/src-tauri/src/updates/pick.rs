//! Which release to offer: pure functions over the GitHub release list.

use serde::Deserialize;

#[derive(Deserialize, Clone, Debug)]
pub struct Asset {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
    #[cfg_attr(desktop, allow(dead_code))]
    pub digest: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Release {
    pub tag_name: String,
    pub draft: bool,
    pub prerelease: bool,
    pub body: Option<String>,
    pub published_at: Option<String>,
    pub assets: Vec<Asset>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    Stable,
    Beta,
}

pub fn version_of(r: &Release) -> Option<semver::Version> {
    semver::Version::parse(r.tag_name.strip_prefix('v').unwrap_or(&r.tag_name)).ok()
}

/// The newest release on `ch` that is strictly newer than `current`, by semver.
pub fn pick_release(rs: &[Release], ch: Channel, current: &semver::Version) -> Option<Release> {
    rs.iter()
        .filter(|r| !r.draft && (ch == Channel::Beta || !r.prerelease))
        .filter_map(|r| version_of(r).map(|v| (v, r)))
        .filter(|(v, _)| v > current)
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, r)| r.clone())
}

pub fn asset<'a>(r: &'a Release, suffix: &str) -> Option<&'a Asset> {
    r.assets.iter().find(|a| a.name.ends_with(suffix))
}

#[cfg_attr(desktop, allow(dead_code))]
/// `"sha256:<hex>"` from GitHub's asset `digest` field, as the hex part.
pub fn sha256_hex(digest: &str) -> Option<&str> {
    digest.strip_prefix("sha256:")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(tag: &str, draft: bool, prerelease: bool) -> Release {
        Release {
            tag_name: tag.into(),
            draft,
            prerelease,
            body: None,
            published_at: None,
            assets: vec![],
        }
    }
    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }
    fn tag(r: Option<Release>) -> Option<String> {
        r.map(|r| r.tag_name)
    }

    #[test]
    fn stable_skips_prereleases() {
        let rs = [
            rel("v0.8.0", false, false),
            rel("v0.9.0-beta.1", false, true),
        ];
        assert_eq!(
            tag(pick_release(&rs, Channel::Stable, &v("0.7.0"))).as_deref(),
            Some("v0.8.0")
        );
    }

    #[test]
    fn beta_takes_prereleases() {
        let rs = [
            rel("v0.8.0", false, false),
            rel("v0.9.0-beta.1", false, true),
        ];
        assert_eq!(
            tag(pick_release(&rs, Channel::Beta, &v("0.7.0"))).as_deref(),
            Some("v0.9.0-beta.1")
        );
    }

    #[test]
    fn drafts_never() {
        assert_eq!(
            tag(pick_release(
                &[rel("v0.9.0", true, false)],
                Channel::Beta,
                &v("0.7.0")
            )),
            None
        );
    }

    #[test]
    fn orders_by_semver_not_list_order() {
        let rs = [
            rel("v0.8.0", false, false),
            rel("v0.10.0", false, false),
            rel("v0.9.0", false, false),
        ];
        assert_eq!(
            tag(pick_release(&rs, Channel::Stable, &v("0.7.0"))).as_deref(),
            Some("v0.10.0")
        );
    }

    #[test]
    fn beta_n_ordering() {
        let rs = [
            rel("v0.8.0-beta.2", false, true),
            rel("v0.8.0-beta.10", false, true),
        ];
        assert_eq!(
            tag(pick_release(&rs, Channel::Beta, &v("0.7.0"))).as_deref(),
            Some("v0.8.0-beta.10")
        );
    }

    #[test]
    fn no_downgrade_from_beta() {
        assert_eq!(
            tag(pick_release(
                &[rel("v0.7.0", false, false)],
                Channel::Stable,
                &v("0.8.0-beta.1")
            )),
            None
        );
    }

    #[test]
    fn equal_is_not_newer() {
        assert_eq!(
            tag(pick_release(
                &[rel("v0.8.0", false, false)],
                Channel::Stable,
                &v("0.8.0")
            )),
            None
        );
    }

    #[test]
    fn bad_tags_ignored() {
        let rs = [rel("nightly", false, false), rel("v0.8.0", false, false)];
        assert_eq!(
            tag(pick_release(&rs, Channel::Stable, &v("0.7.0"))).as_deref(),
            Some("v0.8.0")
        );
    }

    #[test]
    fn digest_parsing() {
        assert_eq!(sha256_hex("sha256:ab12"), Some("ab12"));
        assert_eq!(sha256_hex("md5:x"), None);
    }

    #[test]
    fn asset_by_suffix() {
        let mut r = rel("v0.8.0", false, false);
        r.assets.push(Asset {
            name: "Strata_0.8.0_android.apk".into(),
            browser_download_url: "u".into(),
            size: 3,
            digest: None,
        });
        assert_eq!(asset(&r, "_android.apk").map(|a| a.size), Some(3));
        assert!(asset(&r, "latest.json").is_none());
    }
}
