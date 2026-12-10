# Phase 9: Collaboration (design)

Status: draft for owner approval, 2026-12-10. Tag on completion: v0.9.0.

## Intent

Strata should be a good tool for **tutoring and brainstorming with classmates or coworkers**: two to a dozen people writing on the same note at once, seeing each other's pens, and coming back to the note later. The people who join are often not Strata users, so joining must be as easy as clicking a link.

The owner should not have to host anyone's data. A typical user has no homelab, so the design must not depend on a server that stores notes. Storage stays where it is today: each person's device and their shared cloud folder (Nextcloud now; Google Drive after phase 10).

## Goals

1. Live co-editing of a note: ink, erase, lasso, layers, shapes, objects, pages, all through the existing Yjs document.
2. Live presence: a cursor or pen position per person with name and color, their in-progress stroke while they draw, and a presence list.
3. Join by link or short invite code, either in the Strata app (desktop, Android) or in a browser with no install.
4. Roles: **view** and **edit**. Links can expire (1 h, 1 day, 1 week, never). A host can revoke a link, switch a person between view and edit, or remove them, live.
5. Async collaboration with standing access through a shared cloud folder. People who can open the file there are full members with no expiry.
6. LAN-only sessions work with no internet.
7. A setting to turn collaboration off, or to allow joining but not hosting, so weak devices pay nothing.

## Non-goals

- A server that stores notes or documents. No accounts and no user database.
- Large audiences (a lecture hall). The mesh is sized for about 12 people.
- Text chat, voice or video.
- Google Drive standing access in this phase (it arrives with the Drive provider after phase 10; the design works the same).

## Anti-goals (failure even if it works)

- A guest's edits being lost silently.
- A view-only person being able to change the note on anyone else's device.
- Collaboration code costing frame time on a device that has it turned off.
- An invite secret reaching any server (links carry it in the URL fragment).

## Constraints

- Notes are Yjs docs (`app/src/lib/doc/note.ts`). Remote edits enter through `NoteDoc.applyRemote` with origin `REMOTE` (off the undo stack). `RemoteInbox` (`doc/remote.ts`) holds updates while the pen is down. Collaboration reuses this path.
- Assets (images, PDF pages, brush textures) live in the `.strata` zip, keyed by sha-256, not in the Yjs doc. They must travel separately.
- The manifest has a `docId` (phase 7). Two copies are the same note only when `docId`s match.
- The web build already exists (SvelteKit `adapter-static`, SPA fallback).
- Owner cares about performance on low-end devices.
- Secrets never go in the repo. TURN credentials are minted by the signaling service from its own environment secret.
- Every subsystem keeps built-ins behind a registry a plugin could use (DECISIONS.md). Transports (WebRTC, LAN) and signaling endpoints register this way.

## Approaches considered

1. **`y-webrtc` as-is.** Fastest, proven. Rejected: it applies edits from any peer with the room password, so view-only roles, expiry and revocation cannot be enforced.
2. **Own thin provider on WebRTC in TypeScript, with signed invites.** Uses `y-protocols` sync and awareness messages over `RTCDataChannel`, plus a handshake that checks each peer's invite. Every peer enforces roles. **Chosen by the owner.**
3. **WebRTC in Rust (`webrtc-rs`) merging with yrs.** Would let sessions run with the Android app in the background. Rejected: browser guests still need a TypeScript implementation (two implementations), and `webrtc-rs` adds a lot of weight to the Android build.

Also rejected earlier in the conversation: a central relay that stores notes (Hocuspocus or y-websocket), because a typical user has no server, and the owner does not want to host other people's data.

## Design

### Topology

```
 Strata app ──┐                       ┌── Strata app
 (member)     │  WebRTC data channels │   (member or guest)
              ├────── full mesh ──────┤
 browser ─────┘                       └── browser guest
 guest
        │ finds peers through          │ async edits and storage
        ▼                              ▼
  signaling service              shared cloud folder
  (stores nothing)               (phase 7 sync, members only)
```

- **Signaling service.** A Cloudflare Worker (with a Durable Object per room for WebSockets) relays offers, answers and ICE candidates between peers in a room, and mints short-lived TURN credentials (Cloudflare TURN) from an environment secret. It stores nothing beyond the open sockets. The room id is a hash of the `docId`, so the service never learns note ids. Deployed from `server/worker/` with `wrangler`.
- **Self-host option** (the spec's `server/` requirement). The same signaling protocol as a small Node server, with a Dockerfile and a compose file that can also run coturn, for homelab use behind a reverse proxy. The app setting "Signaling server" defaults to the hosted Worker and accepts a custom URL.
- **LAN.** The host app runs the same signaling protocol on its local IP (a small WebSocket server in Rust on the Tauri side). Invite links and the QR code carry that address as a fallback. Peers on the LAN connect with host candidates only, so no internet is needed.
- **Mesh.** Each peer connects to each other peer. Cap of 12 people per session by default (host setting).

### Identity, roles and invites

- **Share key.** The first time a note is shared, the app makes an ECDSA P-256 key pair (WebCrypto). Both halves go in the `.strata` manifest (`collab.key`, `collab.pub`), outside the Yjs doc, so only people who hold the file have the private key. A browser guest never receives the file, so never sees it. **The trusted public key is never read from the Yjs doc** (an edit guest could overwrite anything there): members take it from the manifest, and guests take it from the invite link. Every signature (handshakes, invites, grants) is checked against that pinned key.
- **Key lifecycle (builder's call).** "Save as copy" and "Save as" make a new `docId` and a new key, so a copy is its own room. If phase 7 merges two manifests that each made a key (two members sharing for the first time at once), the manifest keeps both keys as a list, and signatures from either are accepted. A member action "Reset sharing" makes a new key, drops the old ones and so invalidates every link. It is the way to cut off a member who was removed from the cloud folder but still holds an old copy.
- **Members.** Anyone who holds the file (the creator, or anyone who opened it from the shared cloud folder) proves membership in the handshake by signing a challenge with the share key. Members have edit rights, can host, and can make invites. This is the standing access: it never expires and is managed through the cloud folder's own sharing.
- **Guests.** A guest joins with an invite: `{room, pub, linkId, role, expires, signaling}`, signed with the share key. The link is `https://<web host>/join#<invite>`. The fragment never reaches a server. A short invite code (8 characters) maps to the invite through the signaling service, held only while a member is online.
- **Guest identity.** Each guest device makes its own key pair, saved in the browser's or app's storage, and signs its handshake with it. A guest id is a hash of that public key, so a returning guest keeps the same name, color and role override.
- **Grants.** Revocations, role overrides (per guest id) and removals are small records signed with the share key, stored in the Yjs doc under `collab.grants`. Every peer verifies the signature on read and ignores invalid records, so a guest who writes there changes nothing.
- **Enforcement on every peer.** A peer applies a Yjs update from another peer only if that peer is a member or an edit guest with a valid, unexpired, unrevoked invite and no overriding grant. Otherwise it drops the update. Awareness (cursors, presence) from view guests is accepted. When a grant or expiry changes a peer's role, everyone applies the change at once, and a removed or expired guest is disconnected.
- **What edit guests may add (owner's request).** An edit invite carries a set of permissions the host ticks in the share sheet, each on by default:
  - **Handwriting**: draw ink and shapes, including pasted ink.
  - **Text**: text boxes and sticky notes.
  - **Images and PDFs**: insert or paste images, insert PDF pages, lasso to image.
  - **Pages**: add, delete, reorder pages and change page style.
  - **Change others' work**: erase, move or edit content someone else added. When off, a guest can only change what they added themselves, so a student can't erase the tutor's ink.

  The host can change one guest's permissions live from the presence menu (a signed grant, like a role change). The guest's tools follow their permissions: disallowed tools are hidden, and a disallowed paste shows a short notice.
- **Update inspection.** Since permissions are finer than view or edit, a peer checks each update from an edit guest before applying it. It decodes the update (`Y.decodeUpdate`), resolves where each inserted item lands in the current doc (strokes, text, sticky, image, PDF page, pages list, `collab.grants`), and checks each deletion's author. Authorship comes from Yjs client ids: each guest's handshake binds the client ids it uses, and members' ids are everyone else's. An update that breaks any rule is dropped whole, and the guest is told once. Any write under `collab.*` from a guest is always dropped. This filter is the main TDD target.
- **Revocation is not retroactive (builder's call).** It ends connections and future edits. It does not undo or filter edits the guest made while allowed, including ones that reach a peer later through a member's normal sync. Rejecting by authorship would need per-client tracking and could drop good-faith edits silently (an anti-goal). A member can still erase or use the revision browser.
- **Members are not removed in-app (builder's call).** Members all sign with the note's key, so peers can't tell them apart. A member is removed through the cloud folder's sharing, followed by "Reset sharing" if they kept a copy. The presence menu's "remove" applies to guests only.
- **People cap (builder's call).** Each peer refuses new connections beyond its own "Max people" setting, and the Worker refuses sockets beyond a hard room limit of 16. The Worker stays a pure relay with no room metadata.

### Sync protocol over the data channel

- Message types: Yjs sync step 1 and step 2, Yjs update, awareness update, asset request, asset chunk, and control (handshake, grants).
- **Joining.** After the handshake, peers exchange state vectors and send each other only the missing edits (standard Yjs sync). A guest's first full state comes from whichever peer answers first.
- **Assets.** When a peer's doc references an asset hash it doesn't have, it requests the asset from any connected peer that has it (members first), which sends it in 16 KB chunks. Edit guests can add images and PDFs (builder's call: a student pasting a worksheet photo is a core tutoring case), so assets flow from guest to member too, and "Saved by <member>" covers the guest's assets as well as its doc state. The receiver checks the sha-256 before using it. App peers save received assets into the note's file. Browser guests keep them in memory (IndexedDB cache keyed by hash).
- **Live ink.** Committed strokes travel as normal Yjs updates on pen-up. The in-progress stroke travels in awareness at about 30 Hz, so others see ink appear as it's drawn. Cursor and pen position travel at about 20 Hz.
- **Pen down.** Incoming updates go through `RemoteInbox` and wait until the local pen is up, as with sync.

### App experience

- **Share sheet** (toolbar, ≤2 taps): role picker (view, edit), expiry picker, "Copy link", QR code, invite code, and the list of active links with revoke. It also shows "Anyone with this file in your shared folder can always edit".
- **Presence bar** next to the tabs: avatars (initials in each person's color). For members, a menu on each person: switch view or edit, remove.
- **Cursors** on the canvas: a dot with a name tag in the person's color, plus their in-progress stroke. They fade after 5 s idle. A setting hides other people's cursors.
- **Opening a link in the app.** The `https` join page offers "Open in Strata" (a `strata://join#...` deep link) and "Continue in browser". A guest who joins in the app sees the note in a guest tab that is not saved to their library unless the host allows it.
- **Members who open a shared note** from the cloud folder join the room automatically if collaboration is on, so async and live blend: whoever is online is connected.

### Browser guest

- The same SvelteKit build, published to GitHub Pages by CI, with a guest shell: canvas, brushes, lasso, layers, shapes, objects, page navigation. No library, no file I/O, no sync, no settings beyond display name and pen options.
- If no member is online, the guest sees "Waiting for someone with the note to come online".
- An edit guest's edits persist once any member has received them. The guest shell shows "Saved by <member>" when a member has acknowledged the guest's latest state vector, and warns before closing the tab if it hasn't.
- Guests cannot download the note unless the host turned on "Guests can save a copy" for that link (default off).

### Settings

- **Collaboration**: Off / Join only / Join and host. Default "Join and host". With Off, no collaboration code is loaded (dynamic import), no signaling connection is made, and shared notes open as normal notes.
- **Signaling server**: default (hosted Worker) or a custom URL.
- **Show other people's cursors**: on by default.
- **Max people when hosting**: default 12.
- All four sit behind the settings registry.

### Interaction with sync (phase 7)

A shared note in a WebDAV folder gets edits through both paths. Yjs deduplicates, so the result is the same. The member's autosave writes the merged state, and phase 7 uploads it. Collaboration never writes files on its own. Edits only reach disk through the tab's existing save path.

## Testing

- **TDD units:** invite signing and verification (expiry, revocation, tampering), grant verification, the per-peer update filter, and asset chunking with hash checks.
- **Integration:** two or three in-process Yjs docs over a fake data channel. Convergence, view-guest edits dropped, a live role change, and a mid-stroke update held until pen-up.
- **Playwright:** two browser contexts (one acting as a member through a dev-only fixture loader in the web build that opens a test `.strata` with its key, compiled out of production; one as a guest) against the local Node signaling server. They join, draw, see the stroke and cursor, and a revoke disconnects the guest.
- **Native check** `app/scripts/check-phase9.mjs`: the desktop app hosts, a browser guest joins over LAN signaling, and ink round-trips both ways.
- **Android emulator:** join a desktop-hosted session from `strata36`.

## Left to the builder

- WebRTC wrapper details (perfect negotiation, reconnection backoff, ICE restart).
- Awareness payload format and throttling details within the rates above.
- The exact Durable Object layout and Worker deploy config. Confirm Cloudflare's current free-tier limits for Workers, Durable Objects and TURN before relying on them, and record them in DECISIONS.md.
- Invite code length and alphabet.
- Choice of Rust WebSocket crate for LAN signaling (keep it small).
- Colors for people (from DESIGN.md tokens).
