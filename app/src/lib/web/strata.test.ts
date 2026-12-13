import { describe, expect, it } from "vitest";
// @ts-expect-error Node built-in; tests only
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { MIME, readStrata, readStrataEntry, readStrataManifest, writeStrata } from "./strata";
import { readZip, writeZip } from "./zip";

const FIX = "../crates/strata-format/tests/fixtures";

describe(".strata in the browser", () => {
  it("reads a file the Rust side wrote", async () => {
    const b = new Uint8Array(readFileSync(`${FIX}/rust-written.strata`));
    const d = await readStrata(b);
    expect(d.manifest.title).toBe("From Rust");
    expect(d.manifest.docId).toBe("11111111-2222-3333-4444-555555555555");
    expect(new TextDecoder().decode(d.doc)).toBe("yjs state yjs state yjs state".repeat(20));
    expect([...d.files.keys()].sort()).toEqual(["assets/abc.png", "snapshots/5.ysnap", "thumbs/p1.png"]);
    expect((await readStrataManifest(b)).pages).toEqual(["p1"]);
    expect([...(await readStrataEntry(b, "thumbs/p1.png"))!]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("writes what it reads, mimetype first and stored, and never share keys", async () => {
    const d = await readStrata(new Uint8Array(readFileSync(`${FIX}/rust-written.strata`)));
    d.manifest.title = "From the web";
    const out = await writeStrata({ ...d, manifest: { ...d.manifest, shareKeys: [{ pub: "P", priv: "S" }] } });
    expect(new TextDecoder().decode(out.subarray(30, 38))).toBe("mimetype");
    expect(readZip(out).map((e) => [e.name, e.deflated])).toEqual([
      ["mimetype", false], ["manifest.json", true], ["doc.yjs", true],
      ["assets/abc.png", false], ["snapshots/5.ysnap", true], ["thumbs/p1.png", false],
    ]);
    const back = await readStrata(out);
    expect(back.manifest.title).toBe("From the web");
    expect(back.manifest.shareKeys).toBeUndefined();
    expect(back.doc).toEqual(d.doc);
    // The Rust tests read this file back (strata-format/tests/web_written.rs).
    if (!existsSync(`${FIX}/web-written.strata`)) writeFileSync(`${FIX}/web-written.strata`, out);
  });

  it("rejects newer formats and bad entry names", async () => {
    const d = await readStrata(new Uint8Array(readFileSync(`${FIX}/rust-written.strata`)));
    await expect(writeStrata({ ...d, files: new Map([["../evil", new Uint8Array()]]) })).rejects.toThrow("not allowed");
    const enc = new TextEncoder();
    const newer = await writeZip([["mimetype", enc.encode(MIME), true], ["manifest.json", enc.encode('{"formatVersion":6,"appVersion":"9","pages":[]}'), false], ["doc.yjs", d.doc, false]]);
    await expect(readStrata(newer)).rejects.toThrow("newer Strata");
    await expect(readStrata(new Uint8Array([1, 2, 3]))).rejects.toThrow("damaged");
  });
});
