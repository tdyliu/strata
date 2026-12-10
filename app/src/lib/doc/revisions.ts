import type { Revision } from "./manifest";
import type { NoteDoc } from "./note";

export interface RevisionEntry {
  ms: number;
  /** Who made it; null for snapshots from before devices were recorded. */
  device: string | null;
  snap: Uint8Array;
}

/** The note's revisions, oldest first, from its `snapshots/<ms>.ysnap` files. */
export function listRevisions(files: Map<string, Uint8Array>, revisions: Revision[]): RevisionEntry[] {
  const who = new Map(revisions.map((r) => [r.ms, r.device]));
  const out: RevisionEntry[] = [];
  for (const [name, snap] of files) {
    const m = /^snapshots\/(\d+)\.ysnap$/.exec(name);
    if (m) out.push({ ms: Number(m[1]), device: who.get(Number(m[1])) ?? null, snap });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

/** "Trip (8 Dec 14-32)": the title for a copy of the revision made at `ms` (local time; no colons, for file names). */
export function revisionCopyName(title: string, ms: number): string {
  const d = new Date(ms);
  return `${title} (${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}-${two(d.getMinutes())})`;
}

/**
 * What a "save as copy" of a past revision writes: that state as a new note. It gets a new identity
 * (the empty docId makes the write pick one) and no history: the old snapshots belong to the original.
 */
export function copySource(past: NoteDoc, files: Map<string, Uint8Array>) {
  return {
    doc: past,
    files: new Map([...files].filter(([k]) => !k.startsWith("snapshots/"))),
    docId: "",
    revisions: [] as Revision[],
  };
}

/** `<dir><name>.strata`, or `<name> 2.strata` and so on when that is taken, so a copy never replaces a note. */
export function freePath(dir: string, name: string, taken: (path: string) => boolean): string {
  let p = `${dir}${name}.strata`;
  for (let i = 2; taken(p); i++) p = `${dir}${name} ${i}.strata`;
  return p;
}
