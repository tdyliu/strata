/** Merging two copies of one note, as `crates/strata-sync/src/merge.rs` does with yrs. */
import * as Y from "yjs";
import type { FileData } from "../../doc/io";
import type { Revision } from "../../doc/manifest";

export class DifferentDoc extends Error {}

/** gc stays off so every revision remains rebuildable. */
function load(update: Uint8Array): Y.Doc {
  const d = new Y.Doc({ gc: false });
  Y.applyUpdate(d, update);
  return d;
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export const latestDevice = (f: FileData) =>
  (f.manifest.revisions ?? []).reduce<Revision | null>((m, r) => (!m || r.ms >= m.ms ? r : m), null)?.device ?? "unknown";

/** `*Changed` says whether that side lacked anything, so needs the merged file. */
export function mergeNotes(local: FileData, remote: FileData, now: number): { note: FileData; localChanged: boolean; remoteChanged: boolean } {
  const [lm, rm] = [local.manifest, remote.manifest];
  if (lm.docId && rm.docId ? lm.docId !== rm.docId : !same(local.doc, remote.doc)) throw new DifferentDoc("the two files are different notes");
  const [l, r, merged] = [load(local.doc), load(remote.doc), load(local.doc)];
  Y.applyUpdate(merged, remote.doc);
  const snap = Y.snapshot(merged);
  let localChanged = !Y.equalSnapshots(Y.snapshot(l), snap);
  let remoteChanged = !Y.equalSnapshots(Y.snapshot(r), snap);

  const newer = rm.modified > lm.modified ? remote : local;
  const pages = merged.getArray<Y.Map<unknown>>("pages").toArray().map((p) => String(p.get("id")));
  const { shareKeys: _old, ...m } = structuredClone(newer.manifest);
  m.docId = lm.docId || rm.docId;
  m.modified = Math.max(lm.modified, rm.modified);
  localChanged ||= m.title !== lm.title;
  remoteChanged ||= m.title !== rm.title;
  m.thumbnails = Object.fromEntries(Object.entries(m.thumbnails).filter(([p]) => pages.includes(p)));
  m.pages = pages;
  const revs = new Map<number, Revision>();
  for (const rev of [...(lm.revisions ?? []), ...(rm.revisions ?? [])]) if (!revs.has(rev.ms)) revs.set(rev.ms, rev);

  // Content-addressed or timestamped names: the same name holds the same bytes on both sides.
  const files = new Map([...remote.files, ...local.files].filter(([k]) => !k.startsWith("thumbs/")));
  for (const name of Object.values(m.thumbnails)) {
    const b = newer.files.get(name);
    if (b) files.set(name, b);
  }
  if (localChanged) {
    files.set(`snapshots/${now}.ysnap`, Y.encodeSnapshot(snap));
    revs.set(now, { ms: now, device: latestDevice(remote) });
  }
  m.revisions = [...revs.values()].sort((a, b) => a.ms - b.ms);
  const note = { manifest: m, doc: Y.encodeStateAsUpdate(merged), files };
  for (const d of [l, r, merged]) d.destroy();
  return { note, localChanged, remoteChanged };
}

/** The update that brings a copy holding state vector `have` up to `merged`. */
export function missingUpdate(have: Uint8Array | undefined, merged: FileData): Uint8Array {
  const d = load(merged.doc);
  const u = Y.encodeStateAsUpdate(d, have?.length ? have : undefined);
  d.destroy();
  return u;
}
