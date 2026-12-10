// Phase 8 update check: a local stand-in for GitHub's release list serves a v99.0.0 release.
//
// Desktop (CDP, nothing is installed):
//   pnpm tauri dev --config '{"plugins":{"updater":{"dangerousInsecureTransportProtocol":true}}}'
//     with STRATA_UPDATE_API=http://127.0.0.1:8098 and remote debugging on 9222, then
//   node scripts/check-phase8.mjs [http://127.0.0.1:9222]
// Checks: update_check finds 99.0.0; the app's own schedule downloads it and the pill reads
// "Restart to update"; a bad signature is refused. Ends with a failed download, so quitting
// the dev app afterwards installs nothing. Restores the update prefs.
//
// Install test (serve real builds; a test build made with STRATA_UPDATE_API_BUILD=http://127.0.0.1:8098
// asks here; on Android also run `adb reverse tcp:8098 tcp:8098`):
//   node scripts/check-phase8.mjs --serve <version> [--exe <setup.exe, with .sig beside it>] [--apk <apk>]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

const PORT = 8098;
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = process.env.STRATA_UPDATER_KEY ?? join(homedir(), ".strata-keys", "updater.key");

/** A dummy desktop bundle signed with the real updater key (it is never installed). */
function desktopFiles() {
  const dir = mkdtempSync(join(tmpdir(), "strata-p8-"));
  const exe = join(dir, "Strata_99.0.0_x64-setup.exe");
  writeFileSync(exe, createHash("sha512").update(String(Date.now())).digest().toString("hex").repeat(400));
  // The key goes through the environment, never the command line (and so never into error text).
  const r = spawnSync("pnpm", ["-s", "tauri", "signer", "sign", exe], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: readFileSync(KEY, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" },
    shell: process.platform === "win32",
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`signing failed: ${r.stderr}`);
  // The .sig file is base64 of minisign text; keep the text so a check can damage the signature line.
  return { exe, sig: Buffer.from(readFileSync(`${exe}.sig`, "utf8").trim(), "base64").toString("utf8") };
}

function serve({ exe, sig, apk, version = "99.0.0" }) {
  const state = { badSignature: false };
  const files = {};
  const assets = [];
  if (exe) {
    files["/setup.exe"] = exe;
    assets.push({ name: "latest.json", browser_download_url: `${BASE}/latest.json`, size: 1000, digest: null });
  }
  if (apk) {
    files["/android.apk"] = apk;
    const digest = `sha256:${createHash("sha256").update(readFileSync(apk)).digest("hex")}`;
    assets.push({ name: `Strata_${version}_android.apk`, browser_download_url: `${BASE}/android.apk`, size: statSync(apk).size, digest });
  }
  const release = { tag_name: `v${version}`, draft: false, prerelease: false, body: "Check release", published_at: new Date().toISOString(), assets };
  const latest = () => {
    // A signature over other bytes: valid format, wrong content.
    const lines = sig.split(/\r?\n/);
    if (state.badSignature) lines[1] = lines[1].slice(0, 20) + (lines[1][20] === "A" ? "B" : "A") + lines[1].slice(21);
    const signature = Buffer.from(lines.join("\n")).toString("base64");
    const p = { signature, url: `${BASE}/setup.exe` };
    return { version, notes: "Check release", pub_date: new Date().toISOString(), platforms: { "windows-x86_64": p, "linux-x86_64": p, "darwin-x86_64": p, "darwin-aarch64": p } };
  };
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/releases") return res.end(JSON.stringify([release]));
    if (path === "/latest.json") return res.end(JSON.stringify(latest()));
    if (files[path]) return res.end(readFileSync(files[path]));
    res.statusCode = 404;
    res.end("not found");
  });
  return new Promise((ok) => server.listen(PORT, "127.0.0.1", () => ok({ server, state })));
}

const args = process.argv.slice(2);
if (args[0] === "--serve") {
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const exe = opt("--exe");
  const sig = exe && Buffer.from(readFileSync(`${exe}.sig`, "utf8").trim(), "base64").toString("utf8");
  await serve({ version: args[1], exe, sig, apk: opt("--apk") });
  console.log(`Serving v${args[1]} (${[exe, opt("--apk")].filter(Boolean).map((f) => basename(f)).join(", ")}) on ${BASE}. Ctrl+C to stop.`);
} else {
  const { connect } = await import("./cdp.mjs");
  const { evaluate, sleep } = await connect(args[0]);
  const results = {};
  const ok = (name, pass, detail) => (results[name] = pass ? "ok" : `FAIL ${JSON.stringify(detail)}`);
  const until = async (what, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await what()) return true;
    return false;
  };
  const invoke = (cmd, a = {}) =>
    evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(a)}).then((v) => ({ v }), (e) => ({ e: String(e) }))`);
  const L = "window.__strataLibrary";
  const pill = () => evaluate(`document.querySelector(".pill")?.textContent.trim() ?? ""`);

  const { server, state } = await serve(desktopFiles());
  const saved = await evaluate(`JSON.parse(JSON.stringify(${L}.prefs.updates))`);
  try {
    const found = await invoke("update_check", { channel: "stable" });
    ok("check finds 99.0.0", found.v?.version === "99.0.0", found);
    const beta = await invoke("update_check", { channel: "beta" });
    ok("beta channel sees stable releases too", beta.v?.version === "99.0.0", beta);

    // The app's own schedule: a check is due, mode is auto, so it downloads and offers a restart.
    await evaluate(`${L}.setPref("updates", { ...${L}.prefs.updates, mode: "auto", lastCheck: 0 })`);
    await evaluate("location.reload()");
    await sleep(3000);
    ok("schedule downloads and offers restart", await until(async () => (await pill()) === "Restart to update", 120000), await pill());
    const after = await evaluate(`${L}.prefs.updates.lastCheck`);
    ok("check time saved", after > Date.now() - 300000, after);

    state.badSignature = true;
    await invoke("update_check", { channel: "stable" });
    const bad = await invoke("update_download");
    ok("bad signature refused", /signature/i.test(bad.e ?? ""), bad);
    const install = await invoke("update_install");
    ok("nothing left to install", /no update downloaded/.test(install.e ?? ""), install);
  } finally {
    await evaluate(`${L}.setPref("updates", ${JSON.stringify({ ...saved, lastCheck: Date.now() })})`);
    await evaluate("location.reload()");
    server.close();
  }
  console.log(results);
  process.exit(Object.values(results).every((r) => r === "ok") ? 0 : 1);
}
