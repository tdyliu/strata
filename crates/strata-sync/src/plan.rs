//! What to do with one path, from what was last synced and what each side holds now. Pure.

/// Notes merge; everything else (PDFs, images) can only be copied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Note,
    Other,
}

impl Kind {
    pub fn of(path: &str) -> Kind {
        if path.to_ascii_lowercase().ends_with(".strata") {
            Kind::Note
        } else {
            Kind::Other
        }
    }
}

/// Both sides as they were at the last successful sync of this path.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Base {
    pub etag: String,
    /// sha-256 of the local bytes.
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalFile {
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub kind: Kind,
    pub base: Option<Base>,
    pub local: Option<LocalFile>,
    /// The server's etag, if the file is there.
    pub remote: Option<String>,
    /// Open in a tab: the tab owns the local file.
    pub open: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Nothing,
    Upload,
    Download,
    /// Merge both copies and write the result to both sides.
    Merge,
    /// Merge into the open tab (the tab saves; its save uploads).
    MergeOpen,
    /// Keep both: the local one under a conflict name. With no base, identical bytes just link up.
    ConflictCopy,
    TrashRemote,
    TrashLocal,
    /// Deleted here but edited there: the edit wins, so it comes back.
    Resurrect,
    /// Gone on both sides: drop the record.
    Forget,
}

pub fn plan(s: &Seen) -> Action {
    use Action::*;
    let merge = || if s.open { MergeOpen } else { Merge };
    let both = || {
        if s.kind == Kind::Note {
            merge()
        } else {
            ConflictCopy
        }
    };
    let Some(base) = &s.base else {
        return match (&s.local, &s.remote) {
            (Some(_), None) => Upload,
            (None, Some(_)) => Download,
            (Some(_), Some(_)) => both(),
            (None, None) => Nothing,
        };
    };
    let local_changed = s.local.as_ref().map(|l| l.hash != base.hash);
    let remote_changed = s.remote.as_ref().map(|e| *e != base.etag);
    match (local_changed, remote_changed) {
        (Some(false), Some(false)) => Nothing,
        (Some(true), Some(false)) => Upload,
        (Some(false), Some(true)) => {
            if s.kind == Kind::Note {
                merge()
            } else {
                Download
            }
        }
        (Some(true), Some(true)) => both(),
        (None, Some(false)) => TrashRemote,
        (None, Some(true)) => Resurrect,
        // Edit beats delete, and an open note stays put.
        (Some(lc), None) => {
            if lc || s.open {
                Upload
            } else {
                TrashLocal
            }
        }
        (None, None) => Forget,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;

    const B: &str = "base";

    /// (kind, base?, local: None | Some(changed?), remote: None | Some(changed?), open) -> action
    fn seen(kind: Kind, base: bool, local: Option<bool>, remote: Option<bool>, open: bool) -> Seen {
        Seen {
            kind,
            base: base.then(|| Base {
                etag: "e0".into(),
                hash: B.into(),
            }),
            local: local.map(|ch| LocalFile {
                hash: if ch { "new".into() } else { B.into() },
            }),
            remote: remote.map(|ch| if ch { "e1".into() } else { "e0".into() }),
            open,
        }
    }

    #[test]
    fn plan_table() {
        use Kind::{Note as N, Other as O};
        let rows: &[(Seen, Action)] = &[
            // Synced before.
            (seen(N, true, Some(false), Some(false), false), Nothing),
            (seen(N, true, Some(true), Some(false), false), Upload),
            (seen(N, true, Some(true), Some(false), true), Upload),
            (seen(O, true, Some(false), Some(true), false), Download),
            (seen(N, true, Some(false), Some(true), false), Merge),
            (seen(N, true, Some(false), Some(true), true), MergeOpen),
            (seen(N, true, Some(true), Some(true), false), Merge),
            (seen(N, true, Some(true), Some(true), true), MergeOpen),
            (seen(O, true, Some(true), Some(true), false), ConflictCopy),
            (seen(N, true, None, Some(false), false), TrashRemote),
            (seen(O, true, Some(false), None, false), TrashLocal),
            (seen(N, true, None, Some(true), false), Resurrect),
            (seen(N, true, Some(true), None, false), Upload),
            // A note open in a tab is never binned from under the user.
            (seen(N, true, Some(false), None, true), Upload),
            (seen(N, true, None, None, false), Forget),
            // Never synced.
            (seen(N, false, Some(true), None, false), Upload),
            (seen(O, false, None, Some(true), false), Download),
            (seen(N, false, Some(true), Some(true), false), Merge),
            (seen(N, false, Some(true), Some(true), true), MergeOpen),
            (seen(O, false, Some(true), Some(true), false), ConflictCopy),
            (seen(O, false, None, None, false), Nothing),
        ];
        for (i, (s, want)) in rows.iter().enumerate() {
            assert_eq!(plan(s), *want, "row {i}: {s:?}");
        }
    }

    #[test]
    fn kind_by_extension() {
        assert_eq!(Kind::of("Work/Trip.STRATA"), Kind::Note);
        assert_eq!(Kind::of("a.pdf"), Kind::Other);
    }
}
