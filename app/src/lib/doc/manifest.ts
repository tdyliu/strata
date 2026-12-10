/** Who wrote a revision marker (`snapshots/<ms>.ysnap`). */
export interface Revision {
  ms: number;
  device: string;
}

/** A note's identity across devices: sync merges two copies only when their docIds match. */
export interface Identity {
  docId: string;
  revisions: Revision[];
}

/** The identity a write should record: copies and id-less (pre-v0.7) notes get a fresh docId. */
export function nextIdentity(
  cur: Identity,
  o: { copy: boolean; snapshot: boolean; now: number; device: string },
): Identity {
  const docId = o.copy || !cur.docId ? crypto.randomUUID() : cur.docId;
  const revisions = o.snapshot ? [...cur.revisions, { ms: o.now, device: o.device }] : cur.revisions;
  return { docId, revisions };
}

/** This device's name for revision markers and conflict copies (wired to sync settings in phase 7). */
export async function deviceLabel(): Promise<string> {
  return "this device";
}
