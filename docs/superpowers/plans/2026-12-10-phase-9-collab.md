# Phase 9 Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Live co-editing of Strata notes over peer-to-peer WebRTC, with signed invite links (view/edit, expiry, per-guest permissions), presence and cursors, browser guests, LAN sessions, and a setting to turn it off.

**Architecture:** A TypeScript collab module (`app/src/lib/collab/`) runs Yjs sync and awareness over `RTCDataChannel`s in a full mesh, with a handshake that pins the note's share key (from the manifest or the invite) and a per-update filter that enforces roles and permissions on every peer. Peers find each other through a stateless signaling relay: a Cloudflare Worker (default), a self-hosted Node server in Docker, or a small WebSocket server inside the Tauri app for LAN. Browser guests use the same SvelteKit build on GitHub Pages with a guest shell at `/join`.

**Tech Stack:** Yjs 13, `y-protocols` (sync, awareness), `lib0` encoding, WebCrypto ECDSA P-256, browser `RTCPeerConnection`, Cloudflare Workers + Durable Objects + Cloudflare TURN, Node 22 + `ws`, Rust `tokio-tungstenite` (LAN signaling), `tauri-plugin-deep-link`, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-phase-9-collab-design.md`

## Global Constraints

- Branch `phase-9`; tag `v0.9.0` at the end (ask the owner before pushing main or the tag).
- No server stores notes. Signaling relays only offers, answers, ICE candidates and invite-code lookups held while a member is online.
- Invite secrets travel only in the URL fragment: `https://<pages host>/strata/join#<invite>` and `strata://join#<invite>`.
- The trusted public key is never read from the Yjs doc: members use the manifest, guests the invite.
- Roles `view` / `edit`. Expiry options: 1 h, 1 day, 1 week, never.
- Guest permissions (each default on): `ink`, `text`, `images`, `pages`, `others` ("Change others' work").
- Any guest write under the `collab` root map is always dropped.
- Setting "Collaboration": `off` / `join` / `host`, default `host`. With `off`, no `collab/` module is imported (dynamic import only) and no socket opens.
- Setting "Max people when hosting": default 12. Worker hard room limit: 16 sockets.
- Rates: in-progress stroke in awareness about 30 Hz, cursor about 20 Hz; cursors fade after 5 s idle.
- Asset chunks are 16 KB; the receiver checks sha-256 before use.
- Room id = first 32 hex chars of sha-256(`"strata-room:" + docId`).
- Collaboration never writes files; edits reach disk only through the tab's existing save path. Remote updates go through `RemoteInbox` (held while the pen is down) and `NoteDoc.applyRemote` (origin `REMOTE`).
- Secrets (TURN API token) live only in the Worker environment; `.env.example` documents names.
- Built-ins sit behind registries: transports (`registerTransport`), signaling endpoints, settings panels, commands (`registerCommand`).
- Bash heredocs mangle "…" and "→"; write such text with Write or Edit. Many app files have CRLF.

## Review Focus

1. **A guest edit that mixes allowed and disallowed parts** (e.g. a stroke plus a page delete): the whole update is dropped and the guest's doc is not left diverged. The guest is told once, and its local change is undone. Test in Task 5.
2. **A note shared from two members at once** (two keys merged into the manifest list): invites signed by either key verify on every peer. Test in Task 1 (Rust merge) and Task 3.
3. **A guest who closes the tab before any member has the edit**: `beforeunload` warns, and "Saved by" appears only after a member acks the guest's state vector and all of its assets. Test in Task 7.
4. **Expiry passing mid-session** with no new message arriving: the guest is disconnected on a timer, not on the next message. Test in Task 7.
5. **The pen down while a burst of remote updates and an asset arrive**: nothing applies mid-stroke, and all of it applies in order on pen-up. Test in Task 7.

---

### Task 1: Manifest share keys (format and sync merge)

**Files:**
- Modify: `crates/strata-format/src/lib.rs` (`Manifest`)
- Modify: `crates/strata-sync/src/merge.rs` (manifest merge near line 87)
- Modify: `app/src/lib/doc/io.ts` (`Manifest`, `identityOf`)
- Modify: `app/src/lib/doc/manifest.ts` (`Identity`, `nextIdentity`)
- Modify: `app/src/lib/doc/tabs.svelte.ts` (`Tab`, write path near line 523)
- Modify: `docs/FORMAT.md`
- Test: `crates/strata-format/src/lib.rs` tests, `crates/strata-sync/src/merge.rs` tests, `app/src/lib/doc/manifest.test.ts`

**Interfaces:**
- Produces (Rust): `pub struct ShareKey { pub pub_key: String, pub priv_key: String }` (both base64url, JWK-free raw: SPKI and PKCS#8), `Manifest.share_keys: Vec<ShareKey>` with `#[serde(default)]`, serialized as `shareKeys` / `pub` / `priv`.
- Produces (TS): `Manifest.shareKeys?: { pub: string; priv: string }[]`; `Identity.shareKeys: { pub: string; priv: string }[]`; `nextIdentity(...)` returns `shareKeys: []` when it makes a new `docId` (copy or Save as), otherwise keeps the current keys.

- [ ] **Step 1: Write failing tests**
  - Rust `manifest_without_share_keys_reads_empty`: old JSON parses with `share_keys == []`.
  - Rust `merge_unions_share_keys`: merging manifests with keys `[a]` and `[b]` gives `[a, b]` (dedup by `pub_key`, order: older manifest first).
  - TS `nextIdentity drops share keys on copy` and `nextIdentity keeps share keys on plain save`.
- [ ] **Step 2: Run** `cargo test -p strata-format -p strata-sync` and `pnpm -C app test manifest`. Expected: FAIL.
- [ ] **Step 3: Implement** the fields, the union in the manifest merge, and the TS plumbing (`Tab.shareKeys` loaded from `identityOf`, written in the save path).
- [ ] **Step 4: Run the tests.** Expected: PASS. Run `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check`.
- [ ] **Step 5: Commit** `feat(format): share keys in the manifest`.

### Task 2: Collab module skeleton, settings and registry

**Files:**
- Create: `app/src/lib/collab/settings.ts`, `app/src/lib/collab/registry.ts`, `app/src/lib/collab/load.ts`
- Create: `app/src/lib/components/CollabSettings.svelte`
- Modify: `app/src/lib/components/Settings.svelte` (add the panel next to `SyncSettings`)
- Modify: `app/package.json` (add `y-protocols`, `lib0`)
- Test: `app/src/lib/collab/settings.test.ts`

**Interfaces:**
- Produces: `type CollabMode = "off" | "join" | "host"`; `interface CollabPrefs { mode: CollabMode; signaling: string; showCursors: boolean; maxPeople: number }`; `loadCollabPrefs(): CollabPrefs` / `saveCollabPrefs(p: CollabPrefs)` (localStorage key `strata.collab`); `DEFAULT_SIGNALING = "wss://strata-signal.<worker subdomain>.workers.dev"` (constant, filled in Task 10).
- Produces: `registerTransport(t: TransportDef): () => void`, `listTransports(): TransportDef[]`, where `interface TransportDef { id: string; connect(room: string, signal: SignalClient): PeerSource }` (types defined in Task 8).
- Produces: `loadCollab(): Promise<typeof import("./index")>`, the only entry point other code uses. It returns early (`null`) when the mode is `off`.

- [ ] **Step 1: Write failing tests:** defaults `{mode: "host", showCursors: true, maxPeople: 12}`; a corrupt stored value falls back to the defaults; `loadCollab()` resolves `null` when the mode is `off`.
- [ ] **Step 2: Run** `pnpm -C app test collab/settings`. Expected: FAIL.
- [ ] **Step 3: Implement.** The settings panel has a three-way choice "Off / Join only / Join and host", a signaling URL field with "Use default", a cursors toggle, and a max-people number (2 to 16). Use DESIGN.md tokens.
- [ ] **Step 4: Run tests.** Expected: PASS. Confirm `pnpm -C app build` emits `collab/index` as a separate chunk (grep the build output for the chunk name).
- [ ] **Step 5: Commit** `feat(collab): settings and lazy entry point`.

### Task 3: Keys, invites and handshake proofs

**Files:**
- Create: `app/src/lib/collab/keys.ts`
- Test: `app/src/lib/collab/keys.test.ts`

**Interfaces:**
- Produces:
  - `type Perm = "ink" | "text" | "images" | "pages" | "others"`
  - `interface Invite { room: string; pub: string; linkId: string; role: "view" | "edit"; perms: Perm[]; expires: number | null; signaling: string[]; lan?: string; save: boolean }` (`save` = guests can save a copy)
  - `makeShareKey(): Promise<{ pub: string; priv: string }>`
  - `roomOf(docId: string): Promise<string>`
  - `signInvite(inv: Omit<Invite, "pub">, key: { pub: string; priv: string }): Promise<string>` returns base64url of `JSON + "." + sig`
  - `readInvite(token: string): Promise<Invite | null>` verifies against the embedded `pub`; null on tamper or bad shape
  - `proveMember(challenge: Uint8Array, key: { priv: string }): Promise<string>`; `checkMember(challenge: Uint8Array, proof: string, pubs: string[]): Promise<boolean>`
  - `makeGuestKey(): Promise<{ pub: string; priv: string }>` (persisted by the caller); `guestId(pub: string): Promise<string>` (16 hex of sha-256)
  - `signWith(priv: string, data: Uint8Array): Promise<string>`; `verifyWith(pub: string, data: Uint8Array, sig: string): Promise<boolean>`

- [ ] **Step 1: Write failing tests:** round trip of `signInvite`/`readInvite`; a flipped byte in the body gives `null`; an invite re-signed with a different key but claiming the original `pub` gives `null`; `checkMember` accepts a proof from either of two keys in `pubs` (Review Focus 2); `roomOf("abc")` equals the first 32 hex of sha-256 of `strata-room:abc`.
- [ ] **Step 2: Run** `pnpm -C app test collab/keys`. Expected: FAIL.
- [ ] **Step 3: Implement** with `crypto.subtle` ECDSA P-256 / SHA-256, raw signatures base64url.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(collab): signed invites and member proofs`.

### Task 4: Grants and effective access

**Files:**
- Create: `app/src/lib/collab/grants.ts`
- Test: `app/src/lib/collab/grants.test.ts`

**Interfaces:**
- Consumes: `signWith`, `verifyWith`, `Invite`, `Perm` (Task 3).
- Produces:
  - `type Grant = { t: "revoke"; linkId: string } | { t: "role"; guest: string; role: "view" | "edit"; perms: Perm[] } | { t: "remove"; guest: string } | { t: "client"; client: number; guest: string } | { t: "reset" }`, each stored as `{ g: Grant; at: number; sig: string }` in the Yjs array `collab.grants` (root map `collab`, key `grants`).
  - `addGrant(doc: Y.Doc, g: Grant, key: { pub: string; priv: string }): Promise<void>`
  - `readGrants(doc: Y.Doc, pubs: string[]): Promise<Grant[]>`: only records with valid signatures, in `at` order.
  - `interface Access { role: "member" | "view" | "edit" | "none"; perms: Set<Perm>; until: number | null }`
  - `accessOf(peer: { member: boolean; invite?: Invite; guest?: string }, grants: Grant[], now: number): Access`
  - `authorOf(grants: Grant[]): Map<number, string>` (Yjs client id to guest id, from `client` grants)

- [ ] **Step 1: Write failing tests:** a forged grant (bad signature) is ignored; `revoke` of the guest's `linkId` gives `none`; `role` overrides the invite's role and perms; `remove` gives `none`; an expired invite gives `none`, and `until` equals `expires`; a member is always `member` with all perms.
- [ ] **Step 2: Run** `pnpm -C app test collab/grants`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(collab): signed grants and access rules`.

### Task 5: Update filter

**Files:**
- Create: `app/src/lib/collab/filter.ts`
- Test: `app/src/lib/collab/filter.test.ts` (build fixtures with `NoteDoc` methods on a second doc, then `Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))`)

**Interfaces:**
- Consumes: `NoteDoc` schema (`pages[i]` maps with `strokes`, `items`, `layers`; root maps `setup`, `brushes`, `collab`), `Access`, `authorOf` (Task 4).
- Produces: `checkUpdate(doc: Y.Doc, update: Uint8Array, access: Access, guest: string, authors: Map<number, string>): { ok: true } | { ok: false; need: Perm | "collab" | "view" }`

Algorithm (the tests don't fully determine it):
```
if access.role == "member": ok
if access.role in {"view","none"}: fail "view"
{structs, ds} = Y.decodeUpdate(update)
for each Item struct s:
  path = resolve(s.parent, s.parentSub)   // root name, or walk the existing doc via
                                          // doc.store + Y.findIndexSS; parents created in this
                                          // same update resolve through the update's own structs
  "collab/*"                       -> fail "collab"
  "pages" (insert or delete page), "setup/*", page keys other than strokes/items/layers -> need "pages"
  "pages/i/strokes" insert, "brushes/*"                       -> need "ink"
  "pages/i/layers/*"                                          -> need "ink"
  "pages/i/items" insert: kind of the new map ("text"|"sticky" -> "text", "image" -> "images", other -> "text")
  edit inside an existing stroke or item whose creating client's author != guest -> need "others"
for each deleted range in ds:
  owning stroke/item author != guest -> need "others"; a deleted page -> need "pages"
```
Author of a stroke or item = `authors.get(itemId.client)`; unknown clients (members) count as "others".

- [ ] **Step 1: Write failing tests** (one per row above, plus):
  - `member passes anything`
  - `view guest fails with "view"`
  - `stroke with ink perm passes; without ink fails "ink"`
  - `image item without images fails "images"`; `sticky without text fails "text"`
  - `erasing a member's stroke without others fails "others"; erasing own stroke passes`
  - `write under collab fails "collab" even for edit guest with all perms`
  - `mixed update (stroke + page delete) with ink only fails "pages"` (Review Focus 1)
- [ ] **Step 2: Run** `pnpm -C app test collab/filter`. Expected: FAIL.
- [ ] **Step 3: Implement** `checkUpdate` without applying the update to `doc`.
- [ ] **Step 4: Run tests.** Expected: PASS. Add a micro-benchmark test asserting a 200-point stroke update checks in under 2 ms on the dev machine (`performance.now`, skip on CI).
- [ ] **Step 5: Commit** `feat(collab): per-update permission filter`.

### Task 6: Wire protocol and asset transfer

**Files:**
- Create: `app/src/lib/collab/wire.ts`, `app/src/lib/collab/assets.ts`
- Test: `app/src/lib/collab/wire.test.ts`, `app/src/lib/collab/assets.test.ts`

**Interfaces:**
- Produces: `type Msg = { t: "hello"; v: 1; challenge: Uint8Array } | { t: "auth"; member?: string; invite?: string; guestPub?: string; guestSig?: string; client: number; name: string; color: string } | { t: "sync1"; sv: Uint8Array } | { t: "sync2"; update: Uint8Array } | { t: "update"; update: Uint8Array } | { t: "aware"; update: Uint8Array } | { t: "need"; hash: string } | { t: "chunk"; hash: string; i: number; n: number; data: Uint8Array } | { t: "ack"; sv: Uint8Array; assets: string[] } | { t: "denied"; need: string } | { t: "bye"; reason: string }`
- Produces: `encode(m: Msg): Uint8Array`, `decode(b: Uint8Array): Msg | null` (lib0 varuint tag + fields; unknown tag gives `null`).
- Produces: `chunks(hash: string, bytes: Uint8Array): Msg[]` (16 KB); `class AssetAssembler { add(m: Extract<Msg,{t:"chunk"}>): Promise<{ hash: string; bytes: Uint8Array } | null> }`, which resolves when complete and rejects on a sha-256 mismatch.

- [ ] **Step 1: Write failing tests:** encode/decode round trip for every variant; a truncated buffer gives `null`; a 40 KB asset gives 3 chunks and reassembles out of order; a corrupted chunk makes `add` reject.
- [ ] **Step 2: Run** `pnpm -C app test collab/wire collab/assets`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(collab): wire messages and asset chunks`.

### Task 7: Session (peer state machine over abstract channels)

**Files:**
- Create: `app/src/lib/collab/session.ts`, `app/src/lib/collab/fake.ts` (in-memory paired channels for tests)
- Test: `app/src/lib/collab/session.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 6; `RemoteInbox` (`app/src/lib/doc/remote.ts`); `NoteDoc.applyRemote`, `NoteDoc.stateVector`.
- Produces:
  - `interface Channel { send(b: Uint8Array): void; onMessage(f: (b: Uint8Array) => void): void; close(): void; onClose(f: () => void): void }`
  - `interface SessionHost { doc: NoteDoc; files: Map<string, Uint8Array>; busy(): boolean; me: { member?: { pub: string; priv: string }[]; invite?: Invite; inviteToken?: string; guestKey?: { pub: string; priv: string } }; name: string; color: string; maxPeople: number; onAsset(path: string, bytes: Uint8Array): void; onDenied(need: string): void; onSaved(by: string): void; now(): number }`
  - `class Session { constructor(h: SessionHost); addPeer(ch: Channel, initiator: boolean): void; peers(): PeerInfo[]; awareness: awarenessProtocol.Awareness; grant(g: Grant): Promise<void>; destroy(): void }`
  - `interface PeerInfo { id: string; name: string; color: string; access: Access; guest?: string }`

Behaviour: handshake (`hello` with a 32-byte challenge, `auth` with a member proof or an invite and a guest signature over the challenge); a member accepting a guest adds a `client` grant for the guest's Yjs client id; refuse beyond `maxPeople`; then `sync1`/`sync2`; local `update`s (origin not `REMOTE`) broadcast to peers; incoming updates go through `checkUpdate`, then `RemoteInbox`, then `applyRemote`; a denied update sends `denied` back, and the guest reverts its last local transaction with its `UndoManager` and calls `onDenied`; missing assets referenced by `noteAssets` are requested with `need` from members first; members send `ack` after applying a guest's update and receiving its assets; a timer disconnects peers whose `access.until` passes; re-evaluate access whenever `collab.grants` changes.

- [ ] **Step 1: Write failing tests** (three `NoteDoc`s wired with `fake.ts`):
  - `member and edit guest converge after concurrent strokes`
  - `view guest's update is dropped and it gets "denied"`
  - `revoke grant disconnects the guest on every peer`
  - `expiry disconnects with no further traffic` (fake clock; Review Focus 4)
  - `pen down holds remote updates and an asset, applied in order on pen-up` (Review Focus 5)
  - `guest image asset reaches the member; onSaved fires only after the ack covers the state vector and the asset` (Review Focus 3)
  - `ninth connection refused when maxPeople is 8`
  - `denied mixed update leaves the guest doc equal to the member doc` (Review Focus 1)
- [ ] **Step 2: Run** `pnpm -C app test collab/session`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(collab): peer session with enforcement and assets`.

### Task 8: Signaling protocol, client and WebRTC transport

**Files:**
- Create: `server/shared/protocol.ts` (types and the `Room` logic, used by the Worker and Node servers), `server/shared/room.test.ts`
- Create: `app/src/lib/collab/signal.ts`, `app/src/lib/collab/rtc.ts`, `app/src/lib/collab/index.ts`
- Test: `app/src/lib/collab/signal.test.ts`

**Interfaces:**
- Produces (protocol, JSON over WebSocket): client to server `{t:"join", room, peer}`, `{t:"signal", to, data}`, `{t:"code-put", code, token}`, `{t:"code-get", code}`, `{t:"turn"}`; server to client `{t:"peers", ids}`, `{t:"joined", id}`, `{t:"left", id}`, `{t:"signal", from, data}`, `{t:"code", token|null}`, `{t:"turn", iceServers}`, `{t:"full"}`.
- Produces: `class Room { join(peer, send): boolean; leave(peer); relay(from, to, data); putCode(code, token, owner); getCode(code): string | null }` with a 16-socket cap; a code is dropped when its owner leaves.
- Produces: `class SignalClient { constructor(urls: string[]); join(room: string, peer: string): void; on(ev: "joined"|"left"|"signal"|"peers"|"full", f): void; send(to: string, data: unknown): void; putCode(code: string, token: string): void; getCode(code: string): Promise<string | null>; iceServers(): Promise<RTCIceServer[]>; close(): void }`. It tries URLs in order, with reconnect backoff.
- Produces: `rtcTransport: TransportDef` (registered as `"webrtc"`), using perfect negotiation with the lower peer id as polite, one ordered reliable data channel named `strata`, and adapting it to `Channel`.
- Produces in `index.ts`: `startSession(h: SessionHost, room: string, prefs: CollabPrefs): Promise<Session>`.

- [ ] **Step 1: Write failing tests:** `Room` relays only within a room, refuses the 17th socket with `full`, and drops a code when its owner leaves; `SignalClient` falls back to the second URL when the first refuses (fake WebSocket).
- [ ] **Step 2: Run** `pnpm -C app test collab/signal` and `pnpm -C server test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(collab): signaling protocol and WebRTC transport`.

### Task 9: Self-hosted Node signaling server with Docker

**Files:**
- Create: `server/node/index.ts`, `server/package.json` (workspace with `ws`, `vitest`), `server/Dockerfile`, `server/compose.yaml` (signaling plus optional `coturn` profile), `server/.env.example` (`PORT`, `TURN_URLS`, `TURN_SECRET`), `server/README.md` (replace the placeholder: run, reverse proxy, LAN)
- Test: `server/node/index.test.ts`

**Interfaces:**
- Consumes: `Room` and the protocol (Task 8).
- Produces: `startServer(opts: { port: number; turn?: { urls: string[]; secret: string } }): Promise<{ close(): Promise<void>; port: number }>`; TURN credentials use the coturn REST scheme (HMAC-SHA1, 1 h TTL).

- [ ] **Step 1: Write the failing test:** two `ws` clients join one room and relay a `signal`; `turn` returns `iceServers` with a username containing the expiry.
- [ ] **Step 2: Run** `pnpm -C server test`. Expected: FAIL.
- [ ] **Step 3: Implement**, plus the Dockerfile (node:22-alpine, non-root) and compose.
- [ ] **Step 4: Run tests.** Expected: PASS. Run `docker compose -f server/compose.yaml config` (if Docker is installed) to validate the file. Expected: no errors.
- [ ] **Step 5: Commit** `feat(server): self-hosted signaling server`.

### Task 10: Cloudflare Worker signaling

**Files:**
- Create: `server/worker/src/index.ts`, `server/worker/wrangler.toml`, `server/worker/README.md` (deploy steps, the `TURN_KEY_ID` / `TURN_KEY_TOKEN` secrets)
- Modify: `app/src/lib/collab/settings.ts` (`DEFAULT_SIGNALING`)
- Modify: `docs/DECISIONS.md` (record the free-tier limits checked on the day)
- Test: `server/worker/src/index.test.ts` (`@cloudflare/vitest-pool-workers`)

**Interfaces:**
- Consumes: `Room` (Task 8).
- Produces: a Worker routing `GET /ws?room=<id>` to a Durable Object `RoomDO` per room (WebSocket hibernation API) that wraps `Room`. `turn` calls the Cloudflare TURN credentials API with the secrets, using a 1 h TTL.

- [ ] **Step 1: Write the failing test:** two sockets to the same room relay a `signal`; different rooms don't.
- [ ] **Step 2: Run** `pnpm -C server/worker test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check Cloudflare's current free-tier limits for Workers, Durable Objects and TURN, and write them in DECISIONS.md. Deploying needs the owner's Cloudflare account: stop and ask the owner to run `wrangler login` and `wrangler deploy`, then put the URL they get into `DEFAULT_SIGNALING`.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): Cloudflare Worker signaling`.

### Task 11: LAN signaling inside the app

**Files:**
- Create: `app/src-tauri/src/lan_signal.rs`
- Modify: `app/src-tauri/src/lib.rs` (commands `lan_signal_start() -> Result<String, String>` returning `ws://<lan ip>:<port>`, and `lan_signal_stop()`), `app/src-tauri/Cargo.toml` (`tokio-tungstenite`)
- Test: Rust tests in `lan_signal.rs`

**Interfaces:**
- Produces: the same JSON protocol as Task 8 (join, signal, peers, joined, left, full, code-put, code-get); no `turn`. It binds `0.0.0.0` on port 8787 (falls back to any free port) and picks the first private IPv4 address for the returned URL. The server stops when the last hosted session ends.

- [ ] **Step 1: Write failing Rust tests:** two clients relay a signal; the 17th gets `full`.
- [ ] **Step 2: Run** `cargo test -p strata lan_signal`. Expected: FAIL.
- [ ] **Step 3: Implement** on the existing Tauri tokio runtime.
- [ ] **Step 4: Run tests.** Expected: PASS. Run clippy and fmt.
- [ ] **Step 5: Commit** `feat(collab): LAN signaling server in the app`.

### Task 12: App integration: collab store, share sheet, presence and cursors

**Files:**
- Create: `app/src/lib/collab/store.svelte.ts`, `app/src/lib/components/ShareSheet.svelte`, `app/src/lib/components/PresenceBar.svelte`, `app/src/lib/components/CollabCursors.svelte`
- Modify: `app/src/lib/doc/tabs.svelte.ts` (start or stop a session per tab), `app/src/routes/+page.svelte` (share button in the toolbar, presence bar by `TabStrip`, cursor layer over the canvas), `app/src/lib/ink/engine.ts` (an in-progress stroke and pointer position callback, throttled)
- Test: `app/src/lib/collab/store.test.ts`

**Interfaces:**
- Consumes: `loadCollab`, `startSession`, `Session`, `addGrant`, `signInvite`, `makeShareKey`, `roomOf`.
- Produces: `class CollabStore { sessions: Map<string /* tab id */, Session>; share(tabId: string, opts: { role: "view"|"edit"; perms: Perm[]; expires: number | null; save: boolean }): Promise<{ link: string; appLink: string; code: string }>; links(tabId): { linkId: string; role: string; expires: number | null }[]; revoke(tabId, linkId): Promise<void>; setGuest(tabId, guest: string, role: "view"|"edit", perms: Perm[]): Promise<void>; removeGuest(tabId, guest: string): Promise<void>; resetSharing(tabId): Promise<void> }`.
- Produces: the engine hook `onLive?: (p: { x: number; y: number; page: number; stroke?: number[]; color?: string; size?: number } | null) => void`.

Behaviour: a tab whose manifest has share keys joins its room when it opens if the mode is not `off`. With `join`, it joins existing rooms but never makes keys or links, and the Share button is hidden. `share()` makes the first key with `makeShareKey`, writes it through the tab's save path, and starts LAN signaling as well when the mode is `host`. The link list lives in the Yjs `collab` map as `links` (written by members only). Awareness carries `{name, color, cursor, stroke}` at the rates in Global Constraints. Cursors are hidden when `showCursors` is off. The presence menu (members only) has View / Edit, the five permission toggles, and Remove for guests. "Reset sharing" asks for confirmation, then makes a new key, drops the old keys, adds a `reset` grant and clears `links`.

- [ ] **Step 1: Write failing tests:** with mode `join`, `share` throws and no key is made; `share` with mode `host` makes exactly one key and a link that `readInvite` accepts with the chosen perms; `resetSharing` makes old invites fail `accessOf`; a tab with no share keys starts no session.
- [ ] **Step 2: Run** `pnpm -C app test collab/store`. Expected: FAIL.
- [ ] **Step 3: Implement** the store and the three components. The share sheet shows the link, an 8-character invite code (alphabet without 0/O/1/I, registered with `putCode`), and a QR code of the link (the `uqr` package, SVG). It is reachable in 2 taps (toolbar Share, then Copy link), with touch targets of at least 44 px and DESIGN.md tokens. Person colors come from the DESIGN.md palette.
- [ ] **Step 4: Run tests.** Expected: PASS. Run `pnpm -C app check`. Expected: 0 errors.
- [ ] **Step 5: Commit** `feat(collab): share sheet, presence and cursors`.

### Task 13: Guest shell, deep link and Pages deploy

**Files:**
- Create: `app/src/routes/join/+page.svelte`, `app/src/lib/collab/guest.svelte.ts`, `app/src/lib/collab/fixture.ts` (dev-only loader, behind `import.meta.env.DEV`)
- Modify: `app/svelte.config.js` (`paths.base` from `STRATA_BASE`, default `""`), `app/src-tauri/Cargo.toml` + `tauri.conf.json` + `lib.rs` (`tauri-plugin-deep-link`, scheme `strata`, routing `strata://join#...` into the app's join flow), `.github/workflows/pages.yml` (build with `STRATA_BASE=/strata` and deploy on tags)
- Test: `app/src/lib/collab/guest.test.ts`

**Interfaces:**
- Consumes: `readInvite`, `startSession`, `Session`, `CollabPrefs`.
- Produces: `class GuestStore { state: "loading" | "waiting" | "live" | "ended" | "invalid"; saved: string | null; perms: Set<Perm>; role: "view"|"edit"; start(token: string, name: string): Promise<void> }`, and `allowedTools(perms: Set<Perm>, role): Set<string>` (tool ids as used by `+page.svelte` and `InsertMenu.svelte`).

Behaviour: `/join#token` asks for a display name (remembered in localStorage), with "Open in Strata" (`strata://join#token`) and "Continue in browser". Without a member online, it shows "Waiting for someone with the note to come online". The guest shell reuses the canvas, brush, lasso, layers, shapes and object components, minus library, files, sync and settings (only name and pen options). Disallowed tools are hidden, and a disallowed paste shows a short notice. `beforeunload` warns while `saved` is behind. "Save a copy" appears only when `invite.save`. In the app, `strata://join` opens a guest tab that is not saved to the library unless `invite.save`.

- [ ] **Step 1: Write failing tests:** `allowedTools` for view hides every editing tool; with `{ink}` only, text, image and page tools are hidden; `start` with a tampered token sets `invalid`; an expired token sets `ended`.
- [ ] **Step 2: Run** `pnpm -C app test collab/guest`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep the Android manifest regeneration gotcha in mind: put the deep-link config in `tauri.conf.json`, and revert any regenerated `AndroidManifest.xml` intent filters with `git checkout` if they drop the existing file associations.
- [ ] **Step 4: Run tests.** Expected: PASS. Run `STRATA_BASE=/strata pnpm -C app build`. Expected: the build succeeds and `build/join.html` or the SPA fallback exists.
- [ ] **Step 5: Commit** `feat(collab): browser guest shell, deep link and Pages deploy`.

### Task 14: End-to-end checks, docs and release

**Files:**
- Create: `app/tests/collab.spec.ts`, `app/scripts/check-phase9.mjs`
- Modify: `app/playwright.config.ts` (start `server/node` on port 8788 as a second web server), `docs/ARCHITECTURE.md` (Collab relay row, collab module section), `docs/DECISIONS.md`, `docs/FORMAT.md`, `CHANGELOG.md`, version 0.9.0 in `app/package.json`, `app/src-tauri/Cargo.toml`, `tauri.conf.json`

- [ ] **Step 1: Write the Playwright test** `collab.spec.ts`: context A loads the fixture member (`fixture.ts`) and makes an edit link with perms `{ink}`, while context B opens `/join#token`; B draws a stroke and A sees it; A sees B's cursor; B's text tool is hidden; A revokes, and B shows "ended".
- [ ] **Step 2: Run** `pnpm -C app test:e2e collab`. Expected: PASS (iterate until it does).
- [ ] **Step 3: Write `check-phase9.mjs`**: it drives the native app over CDP (pattern from `check-phase8.mjs`), opens a note, shares an edit link using LAN signaling, opens the link in a headless Chromium guest, and checks that ink round-trips both ways and that a guest without `others` can't erase the host's stroke. Run it against `pnpm tauri dev` with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`. Expected: all checks print `ok`.
- [ ] **Step 4: Android:** build the APK, install it on `strata36`, join a desktop-hosted LAN session through `strata://join` (`adb shell am start -d`), draw, and confirm it on the desktop. Revert `AndroidManifest.xml` if it was regenerated. Kill Gradle/Kotlin daemons afterwards.
- [ ] **Step 5: Run the full suite once:** `pnpm -C app test`, `pnpm -C app check`, `cargo test --workspace`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, `pnpm -C server test`. Expected: all green.
- [ ] **Step 6: Docs and version:** update the docs and the CHANGELOG entry for 0.9.0, and bump the versions. Then run `graphify update .`.
- [ ] **Step 7: Commit, merge `phase-9` to main, and tag `v0.9.0` locally.** Ask the owner before pushing.
