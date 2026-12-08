# `.strata` file format

_Draft. Specified fully in phase 2._

A `.strata` file is a ZIP container (MIME `application/vnd.strata.notes+zip`):

| Entry | Purpose |
|---|---|
| `manifest.json` | `formatVersion`, `appVersion`, `pages` (ids, in order), thumbnail index |
| `doc.yjs` | Yjs update log: the full revision history |
| `snapshots/` | periodic compacted Yjs states for fast open |
| `assets/` | images, embedded PDFs, custom brushes used by the document |
| `thumbs/` | page thumbnails |

`formatVersion` is currently **1** (`strata_format::FORMAT_VERSION`). Readers must refuse versions newer than they know. Older versions are migrated on open.
