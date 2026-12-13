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

/** A note's collaboration key, kept by the app and never in the note's file (strata_sync's `keys.rs`): base64url SPKI public and PKCS#8 private ECDSA P-256 keys. */
export interface ShareKey {
  pub: string;
  priv: string;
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

let label: string | null = null;

/** This device's name for revision markers and conflict copies (sync settings can change it). */
export async function deviceLabel(): Promise<string> {
  if (label) return label;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    label = await invoke<string>("device_label");
  } catch {
    label = "this device"; // browser preview
  }
  return label;
}

/** Forget the cached label after sync settings change it. */
export function resetDeviceLabel() {
  label = null;
}
