import type * as Y from "yjs";

/**
 * A page background: a PDF page or an image, stored once as `assets/<sha-256>.<ext>`.
 * Absent means paper colour plus the page's template, as before format 4.
 */
export type Bg = { kind: "pdf"; asset: string; index: number } | { kind: "image"; asset: string; ext?: "png" | "jpg" };

const kinds = new Map<string, { label: string }>();

/** Background kinds, a registry so a plugin can add one. */
export function registerBackground(kind: string, def: { label: string }) {
  kinds.set(kind, def);
}
registerBackground("pdf", { label: "PDF page" });
registerBackground("image", { label: "Image" });

export function backgroundKinds(): string[] {
  return [...kinds.keys()];
}

const SHA = /^[0-9a-f]{64}$/;

export function readBg(page: Y.Map<unknown> | { get(k: string): unknown }): Bg | null {
  const b = page.get("bg") as Partial<Bg> | undefined;
  if (!b || typeof b !== "object" || typeof b.asset !== "string" || !SHA.test(b.asset)) return null;
  if (b.kind === "pdf" && Number.isInteger((b as { index: unknown }).index)) return b as Bg;
  if (b.kind === "image") return b as Bg;
  return null;
}

/** The container entry holding a background's source file. */
export function assetName(bg: Bg): string {
  return `assets/${bg.asset}.${bg.kind === "pdf" ? "pdf" : (bg.ext ?? "png")}`;
}
