/**
 * Exporters: what "Export" can write. Built-ins register in builtins.ts; a plugin registers its
 * own the same way. An exporter turns pages of a note into files; the sheet asks where.
 */
import type { Component } from "svelte";
import type { NoteDoc } from "../doc/note";

export interface ExportCtx {
  doc: NoteDoc;
  files: Map<string, Uint8Array>;
  title: string;
  /** Page indices to export, in order. */
  pages: number[];
}

/** One file to write: bytes, or zip entries (name, bytes, stored uncompressed). */
export type ExportFile =
  | { name: string; bytes: Uint8Array }
  | { name: string; zip: [string, Uint8Array, boolean][] }
  /** The note itself as a .strata copy (written by the tab, with thumbnails and assets). */
  | { name: string; note: true };

export interface Exporter {
  id: string;
  label: string;
  /** File extension, without the dot. */
  ext: string;
  /** One file per page (PNG, SVG…) rather than one for the whole note. */
  perPage: boolean;
  /** Simple options the sheet draws (a choice or a switch). */
  fields?: OptionField[];
  /** Options a plugin draws itself, under the fields; it edits `opts`. */
  options?: Component<{ opts: Record<string, unknown> }>;
  defaults?: Record<string, unknown>;
  /** Files in page order; `name` is a suggestion the sheet replaces with the chosen path. */
  run(ctx: ExportCtx, opts: Record<string, unknown>): Promise<ExportFile[]>;
}

export type OptionField =
  | { key: string; label: string; kind: "select"; choices: [value: string | number, label: string][] }
  | { key: string; label: string; kind: "toggle" }
  | { key: string; label: string; kind: "range"; min: number; max: number; step: number };

const list: Exporter[] = [];

/** Adds an exporter (replacing one with the same id); returns its unregister. */
export function registerExporter(e: Exporter): () => void {
  const i = list.findIndex((x) => x.id === e.id);
  if (i >= 0) list[i] = e;
  else list.push(e);
  return () => void (list.includes(e) && list.splice(list.indexOf(e), 1));
}

export function exporters(): Exporter[] {
  return list;
}

/** Where `count` files go when the user chose `path`: itself, or `<stem>-<n>.<ext>` beside it. */
export function pageFileNames(path: string, count: number): string[] {
  if (count === 1) return [path];
  const m = /^(.*[\/])?([^\/]*?)(\.[^.\/]*)?$/.exec(path)!;
  return Array.from({ length: count }, (_, i) => `${m[1] ?? ""}${m[2]}-${i + 1}${m[3] ?? ""}`);
}
