# Phase 8: In-app Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Strata finds new GitHub releases for its channel, downloads them in the background, and installs on quit (desktop) or with one tap (Android).

**Architecture:** A Rust module `updates` picks the newest release for the channel from the GitHub Releases API. Desktop hands that release's `latest.json` to `tauri-plugin-updater` (signature-checked) and installs after the close flow. Android downloads the APK in Rust, checks its SHA-256, and a new Kotlin plugin (`tauri-plugin-strata-updater`) opens the system installer. A Svelte store schedules checks from prefs and drives a pill next to the save status plus a Settings section.

**Tech Stack:** Rust (ureq 3 rustls, semver, sha2, tauri-plugin-updater 2), Kotlin (PackageInstaller, ConnectivityManager), Svelte 5 + TypeScript, vitest, cargo test.

**Spec:** `docs/superpowers/specs/2026-12-10-phase-8-updates-design.md`

## Global Constraints

- Release list: `GET https://api.github.com/repos/tdyliu/strata/releases`, header `User-Agent: Strata-updater`, 15 s timeout. Debug builds only: env `STRATA_UPDATE_API` replaces the base URL `https://api.github.com/repos/tdyliu/strata`.
- Stable skips prereleases; Beta takes both; drafts never; only semver strictly greater than the running version; highest by semver.
- Desktop installs only through `tabs.closeAll()` succeeding first (quit, or "Restart now").
- Android: refuse an APK whose asset has no `digest` or whose SHA-256 differs. APKs live in `<app cache>/updates/`, older ones deleted.
- Prefs `updates: { mode: "auto" | "notify" | "off", channel: "stable" | "beta", every: "day" | "week" | "month", mobileData: boolean, lastCheck: number }`; defaults auto / stable / day / false / 0.
- Intervals: day 86 400 000 ms, week 7×, month 30×. Scheduler ticks on start and every hour.
- No modal, banner or toast for updates. The pill hides while `s.drawing`.
- Nothing new in `app/src-tauri/gen/android/.../AndroidManifest.xml` (regenerated); the permission lives in the plugin's manifest.
- `tauri-plugin-updater` is a desktop-only dependency.
- Version 0.8.0 in `tauri.conf.json`, `app/package.json`, `app/src-tauri/Cargo.toml`.

## Review Focus

1. Offline at check time: Settings shows "Couldn't check", `lastCheck` is unchanged, the next hourly tick retries. (Task 6 test `failed check keeps lastCheck`.)
2. Quit while a download is still running: the app closes normally and installs nothing; the next check downloads again. (Task 7 close-flow step: install only when state is `ready`.)
3. User cancels the close dialog while an update is ready: nothing installs, app stays open. (Task 7: install is after `closeAll()` returns true.)
4. Running a beta, channel switched to Stable: no offer until a stable newer than the beta exists. (Task 1 test `no_downgrade_from_beta`.)
5. Android without "install unknown apps" allowed: the first tap opens the system setting; returning and tapping again installs. (Task 4 `needsPermission` path, Task 8 emulator check.)

---

### Task 1: Release picking (pure Rust)

**Files:**
- Create: `app/src-tauri/src/updates/mod.rs`, `app/src-tauri/src/updates/pick.rs`
- Modify: `app/src-tauri/Cargo.toml` (add `semver = "1"`, `sha2 = "0.10"`, `ureq = { version = "3", default-features = false, features = ["rustls", "json"] }`), `app/src-tauri/src/lib.rs` (`mod updates;`)
- Test: in `pick.rs` (`#[cfg(test)] mod tests`)

**Interfaces:**
- Produces:
  - `#[derive(Deserialize, Clone)] pub struct Asset { pub name: String, pub browser_download_url: String, pub size: u64, pub digest: Option<String> }`
  - `#[derive(Deserialize, Clone)] pub struct Release { pub tag_name: String, pub draft: bool, pub prerelease: bool, pub body: Option<String>, pub published_at: Option<String>, pub assets: Vec<Asset> }`
  - `#[derive(Deserialize, Clone, Copy, PartialEq)] #[serde(rename_all = "lowercase")] pub enum Channel { Stable, Beta }`
  - `pub fn version_of(r: &Release) -> Option<semver::Version>` (strips a leading `v`)
  - `pub fn pick_release(rs: &[Release], ch: Channel, current: &semver::Version) -> Option<Release>`
  - `pub fn asset<'a>(r: &'a Release, suffix: &str) -> Option<&'a Asset>` (name ends with suffix)
  - `pub fn sha256_hex(digest: &str) -> Option<&str>` (`"sha256:<hex>"` → hex; anything else → None)

- [ ] **Step 1: Write failing tests** with a `rel(tag, draft, pre)` helper:
  - `stable_skips_prereleases`: [v0.8.0, v0.9.0-beta.1 (pre)], current 0.7.0, Stable → v0.8.0
  - `beta_takes_prereleases`: same list, Beta → v0.9.0-beta.1
  - `drafts_never`: [v0.9.0 draft] → None
  - `orders_by_semver_not_list_order`: [v0.8.0, v0.10.0, v0.9.0] → v0.10.0
  - `beta_n_ordering`: [v0.8.0-beta.2, v0.8.0-beta.10] Beta, current 0.7.0 → beta.10
  - `no_downgrade_from_beta`: current 0.8.0-beta.1, [v0.7.0], Stable → None
  - `equal_is_not_newer`: current 0.8.0, [v0.8.0] → None
  - `bad_tags_ignored`: [`nightly`, v0.8.0] → v0.8.0
  - `digest_parsing`: `sha256_hex("sha256:ab12") == Some("ab12")`, `sha256_hex("md5:x") == None`
- [ ] **Step 2:** `cd app/src-tauri && cargo test updates::` → FAIL (unresolved)
- [ ] **Step 3:** Implement the five items above.
- [ ] **Step 4:** `cargo test updates::` → PASS
- [ ] **Step 5:** Commit `feat(updates): pick the newest release for a channel`

### Task 2: `update_check` command

**Files:**
- Create: `app/src-tauri/src/updates/github.rs`
- Modify: `app/src-tauri/src/updates/mod.rs`, `app/src-tauri/src/lib.rs` (manage `Updates` state, register commands)
- Test: `github.rs` tests against a `tiny_http` server on 127.0.0.1:0 (add `tiny_http = "0.12"` to `[dev-dependencies]`)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `pub fn api_base() -> String` (`STRATA_UPDATE_API` honoured only under `cfg(debug_assertions)`)
  - `pub fn fetch_releases(base: &str) -> Result<Vec<Release>, String>`
  - `#[derive(Default)] pub struct Updates { pub picked: Mutex<Option<Release>>, /* later tasks add fields */ }`
  - `#[derive(Serialize)] #[serde(rename_all = "camelCase")] pub struct UpdateInfo { pub version: String, pub notes: String, pub published: Option<String>, pub size: u64 }` (size = the platform asset's size: `_android.apk` on Android, else the `latest.json`'s size is fine)
  - `#[tauri::command] async fn update_check(app: AppHandle, channel: Channel) -> Result<Option<UpdateInfo>, String>` — runs the fetch in `tauri::async_runtime::spawn_blocking`, picks against `app.package_info().version`, stores the pick in `Updates.picked`.

- [ ] **Step 1: Write failing tests:** `fetch_parses_release_list` (fixture JSON with two releases → 2 items, digest kept); `fetch_http_error_is_err` (server answers 403 → `Err` containing `403`).
- [ ] **Step 2:** `cargo test updates::github` → FAIL
- [ ] **Step 3:** Implement with ureq 3 (`ureq::Agent` with `timeout_global(Some(15 s))`, header `Accept: application/vnd.github+json`, `?per_page=30`).
- [ ] **Step 4:** `cargo test updates::` → PASS; `cargo clippy -- -D warnings` clean
- [ ] **Step 5:** Commit `feat(updates): check GitHub for a newer release`

### Task 3: Desktop download and install

**Files:**
- Create: `app/src-tauri/src/updates/desktop.rs` (`#[cfg(desktop)]`)
- Modify: `app/src-tauri/Cargo.toml` (desktop target: `tauri-plugin-updater = "2"`), `lib.rs` (`.plugin(tauri_plugin_updater::Builder::new().build())` on desktop; register commands), `updates/mod.rs`

**Interfaces:**
- Consumes: `Updates.picked`, `asset(r, "latest.json")`.
- Produces:
  - `Updates` gains `ready: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>` (desktop only)
  - `#[tauri::command] async fn update_download(app: AppHandle) -> Result<(), String>`: `app.updater_builder().endpoints(vec![latest_json_url])?.build()?.check().await?`; `None` → Err("already current"); download with `on_chunk` emitting `update://progress` `{ done: u64, total: Option<u64> }` (throttle: at most one emit per whole percent); store update + bytes in `ready`.
  - `#[tauri::command] fn update_install(app: AppHandle) -> Result<(), String>`: takes `ready`, `update.install(bytes)`, then `app.restart()` (Windows never returns from install: the installer exits the app).
- Windows install mode: `plugins.updater.windows.installMode = "passive"` in `tauri.conf.json`. Confirm which installer `latest.json`'s `windows-x86_64` entry uses (inspect v0.6.1's `latest.json`); record it in DECISIONS.

- [ ] **Step 1:** Add the dependency, plugin, config, commands; `cargo check` and `cargo clippy -- -D warnings` pass.
- [ ] **Step 2:** Verified end to end in Task 8 (needs a signed fixture). Commit `feat(updates): download and install desktop updates`

### Task 4: Android installer plugin

**Files:**
- Create: `crates/tauri-plugin-strata-updater/` mirroring `crates/tauri-plugin-strata-secrets/` (`Cargo.toml`, `build.rs` with commands `["metered", "install"]`, `src/{lib,desktop,mobile}.rs`, `permissions/`, `android/{build.gradle.kts,settings.gradle,consumer-rules.pro}`), `android/src/main/AndroidManifest.xml`, `android/src/main/java/UpdaterPlugin.kt`
- Modify: `app/src-tauri/Cargo.toml` (path dep), `lib.rs` (`.plugin(tauri_plugin_strata_updater::init())`), `app/src-tauri/capabilities/default.json` (`strata-updater:default`), workspace `Cargo.toml` members if listed

**Interfaces:**
- Produces (Rust, extension trait like secrets): `app.strata_updater().metered() -> Result<bool>`, `app.strata_updater().install(path: String) -> Result<InstallResult>` with `#[derive(Deserialize)] #[serde(rename_all = "camelCase")] pub struct InstallResult { pub needs_permission: bool }`. Desktop impl: `metered` → `Ok(false)`, `install` → `Err("android only")`.
- Kotlin (package `app.strata.updater`):
  - `metered`: resolve `{ value: ConnectivityManager.isActiveNetworkMetered }`.
  - `install(path)`: if `!packageManager.canRequestPackageInstalls()` → start `Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES` with `package:<pkg>`, resolve `{ needsPermission: true }`. Else create a `PackageInstaller` session (`MODE_FULL_INSTALL`), copy the file in, commit with a `PendingIntent` (FLAG_MUTABLE, API 31+) to `InstallReceiver`; resolve `{ needsPermission: false }`.
  - `InstallReceiver : BroadcastReceiver`: on `STATUS_PENDING_USER_ACTION` start `EXTRA_INTENT` with `FLAG_ACTIVITY_NEW_TASK`; other statuses log only.
- Plugin manifest: `<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>` and `<receiver android:name="app.strata.updater.InstallReceiver" android:exported="false"/>`.

- [ ] **Step 1:** Create the crate; `cargo check -p tauri-plugin-strata-updater` passes on desktop.
- [ ] **Step 2:** Android build (`pnpm tauri android build --apk`, env from memory); `aapt dump permissions` on the APK lists `REQUEST_INSTALL_PACKAGES`. Revert the regenerated `AndroidManifest.xml` with `git checkout`.
- [ ] **Step 3:** Commit `feat(updates): Android installer plugin`

### Task 5: Android download and install commands

**Files:**
- Create: `app/src-tauri/src/updates/android.rs` (`#[cfg(mobile)]`)
- Modify: `updates/mod.rs`, `lib.rs` (same command names as Task 3, `cfg`-switched)
- Test: `updates/mod.rs` tests for `verify_file`

**Interfaces:**
- Consumes: Task 1 `asset(r, "_android.apk")`, `sha256_hex`; Task 4 `install`, `metered`.
- Produces:
  - `pub fn verify_file(path: &Path, want_hex: &str) -> Result<(), String>` (shared, unit-tested)
  - `update_download(app)`: stream the asset to `<cache>/updates/Strata_<v>.apk.part` in 64 KiB chunks with the same `update://progress` events; `verify_file`; rename to `.apk`; delete other files in `updates/`; store path in `Updates.apk: Mutex<Option<PathBuf>>`. Missing digest → Err("release has no checksum"); mismatch → delete file, Err("checksum mismatch").
  - `update_install(app) -> Result<bool, String>` → `needs_permission` (desktop version returns `Ok(false)` before exiting, so the frontend type is `boolean` on both).
  - `#[tauri::command] fn update_metered(app) -> bool` (desktop: false)

- [ ] **Step 1: Write failing tests:** `verify_ok` (temp file "abc", hex of sha256("abc")), `verify_mismatch` (wrong hex → Err containing "mismatch").
- [ ] **Step 2:** `cargo test updates::` → FAIL; **Step 3:** implement; **Step 4:** PASS, clippy clean; Android build compiles.
- [ ] **Step 5:** Commit `feat(updates): download and verify Android updates`

### Task 6: Update store and scheduler

**Files:**
- Create: `app/src/lib/updates.svelte.ts`, `app/src/lib/updates.test.ts`
- Modify: `app/src/lib/doc/library.svelte.ts` (`Prefs.updates`, default, nested merge in `loadPrefs`)

**Interfaces:**
- Consumes: commands `update_check(channel)`, `update_download()`, `update_install()`, `update_metered()`; event `update://progress`.
- Produces:
  - `export type UpdatePrefs = { mode: "auto" | "notify" | "off"; channel: "stable" | "beta"; every: "day" | "week" | "month"; mobileData: boolean; lastCheck: number }`
  - `export const EVERY_MS: Record<UpdatePrefs["every"], number>`
  - `export function due(p: UpdatePrefs, now: number): boolean` (false when mode is off)
  - `export type UpdateState = { kind: "idle" } | { kind: "checking" } | { kind: "available"; info: UpdateInfo } | { kind: "waiting-wifi"; info: UpdateInfo } | { kind: "downloading"; info: UpdateInfo; pct: number } | { kind: "ready"; info: UpdateInfo } | { kind: "error"; message: string }`
  - `export class Updates { state: UpdateState; constructor(store: LibraryStore, api?: UpdateApi); tick(now?: number): Promise<void>; checkNow(): Promise<void>; download(force?: boolean): Promise<void>; install(): Promise<boolean>; start(): () => void }` where `UpdateApi` wraps the four invokes (injected in tests).
  - `export const updates: Updates` (singleton, created lazily with the library store)
- Rules: `tick` checks only when `due`; a successful check sets `lastCheck = now` (found or not); a failed one leaves it. After `available`: Auto → `download()`; Notify → stay. `download(force)` on Android when `!mobileData && metered && !force` → `waiting-wifi` (retried on the next tick). `start()` calls `tick()` now and every hour, returns the stop function.

- [ ] **Step 1: Write failing tests** (fake api, fixed `now`):
  - `due respects interval`: lastCheck now−23h day → false; now−25h → true; week at 6 d → false; month at 31 d → true; mode off → false
  - `successful check stores lastCheck`
  - `failed check keeps lastCheck` (api throws → state `error`, lastCheck unchanged)
  - `auto downloads after finding`, `notify does not download`
  - `metered waits for wifi unless forced` (mobileData false, metered true → `waiting-wifi`; `download(true)` → downloads)
  - `old prefs get update defaults` (saved prefs without `updates` → defaults; with partial `updates` → missing keys filled)
- [ ] **Step 2:** `cd app && pnpm vitest run src/lib/updates.test.ts` → FAIL
- [ ] **Step 3:** Implement. **Step 4:** PASS; `pnpm check` clean.
- [ ] **Step 5:** Commit `feat(updates): update store and check schedule`

### Task 7: Pill, Settings section, install on quit

Load frontend-design first; use `docs/DESIGN.md` tokens.

**Files:**
- Create: `app/src/lib/components/UpdatePill.svelte`, `app/src/lib/components/UpdateSettings.svelte`
- Modify: `TabStrip.svelte` (pill after `<SaveStatus>`), `Settings.svelte` (Updates section after Sync), `app/src/routes/+page.svelte` (start the scheduler in `onMount` when `native`; close flow)

**Interfaces:**
- Consumes: Task 6 `updates`, `UpdateState`.
- Pill: renders only for `available` ("Update <v>", tap → `download(true)`), `waiting-wifi` ("Waiting for Wi-Fi", tap → `download(true)`), `downloading` (progress ring, `aria-label="Downloading update, <pct>%"`), `ready` ("Restart to update" desktop / "Install update" Android). Hidden when `s.drawing`. ≥44 px touch target on Android.
- Restart to update: `if (await tabs.closeAll()) await updates.install()`. Android "Install update": `updates.install()` directly (installer replaces the app; notes autosave); if it returns `needsPermission`, the pill reads "Allow installs, then tap again".
- Close flow in `+page.svelte`: `if (await tabs.closeAll()) { if (updates.state.kind === "ready" && !ANDROID) await updates.install(); else await getCurrentWindow().destroy(); }`
- Settings section: current version (`getVersion()`), Mode radios (Automatic / Notify me / Off), Channel (Stable / Beta), Check for updates (Daily / Weekly / Monthly), Download on mobile data (Android only), Check now button, "Last checked <relative time>", status line (error text included).

- [ ] **Step 1:** Build the components and wiring; `pnpm check` clean, `pnpm vitest run` all green.
- [ ] **Step 2:** In the strata-web preview: Settings shows the Updates section; changing each radio persists in `localStorage` prefs (read back via `window.__strataLibrary.prefs.updates`).
- [ ] **Step 3:** Commit `feat(updates): update pill, settings and install on quit`

### Task 8: End-to-end checks, docs, v0.8.0

**Files:**
- Create: `app/scripts/check-phase8.mjs`, `app/scripts/update-fixture.mjs`
- Modify: `CHANGELOG.md`, `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, version files (Global Constraints)

- `update-fixture.mjs <dir> <port>`: node `http` server serving `/releases` (a list with one release `v99.0.0` whose `latest.json` asset points back at the server) and the files in `<dir>`. Fixture prep: `pnpm tauri build --no-bundle` is not enough; build a bundle with `createUpdaterArtifacts`, sign with `TAURI_SIGNING_PRIVATE_KEY` from `C:\Users\tliu4\.strata-keys\updater.key` (never copied into the repo), version bumped to 99.0.0 in a temp config.
- `check-phase8.mjs`: launch the dev app with `STRATA_UPDATE_API=http://127.0.0.1:8098` and CDP; set prefs `lastCheck: 0`; reload; expect state `ready` within 120 s; expect a bad-signature variant (corrupt `.sig`) to end in `error`. Does not install.
- Manual desktop install: run the fixture against the release build, quit, confirm the installer runs and the relaunched app reports 99.0.0, then reinstall the real build.
- Android: install the current APK on `strata36`, fixture via `adb reverse tcp:8098 tcp:8098` serving a 99.0.0 APK signed with the release keystore; tap through permission → installer screen.
- DECISIONS: runtime channel endpoint instead of `releases/latest`; plugin-manifest permission; Windows installer/install mode; check-interval prefs.
- CHANGELOG `## v0.8.0 — Phase 8: in-app updates (<date>)`.

- [ ] **Step 1:** Write the fixture and check script; run the check → PASS.
- [ ] **Step 2:** Manual desktop and emulator runs; note results in the ledger.
- [ ] **Step 3:** Docs and version bump; full `cargo test`, `pnpm vitest run`, `pnpm check`, Playwright smoke → green.
- [ ] **Step 4:** Commit `chore: phase 8 docs, check script, v0.8.0`; merge to main, tag v0.8.0 locally. **Ask the owner before pushing.**
