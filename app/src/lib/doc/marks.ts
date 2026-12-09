/**
 * Text highlights on PDF pages: quads (page-local, 8 numbers each in PDF QuadPoints order:
 * top-left, top-right, bottom-left, bottom-right) with a colour and the text they cover.
 * Stored per page as `marks: Y.Array<Y.Map>`; every change is one undo step.
 */
import * as Y from "yjs";
import type { NoteDoc } from "./note";

export interface Mark {
  id: string;
  quads: number[];
  color: string;
  text: string;
}

function arr(doc: NoteDoc, page: number, create: boolean): Y.Array<Y.Map<unknown>> | null {
  const p = doc.pages.get(page);
  if (!p) return null;
  let a = p.get("marks") as Y.Array<Y.Map<unknown>> | undefined;
  if (!a && create) p.set("marks", (a = new Y.Array()));
  return a ?? null;
}

export function marks(doc: NoteDoc, page: number): Mark[] {
  const p = doc.pages.get(page);
  return p ? readMarks(p) : [];
}

/** A page's marks, from its Y.Map. */
export function readMarks(page: Y.Map<unknown>): Mark[] {
  return ((page.get("marks") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? []).map((m) => ({
    id: String(m.get("id")),
    quads: (m.get("quads") as number[]).slice(),
    color: String(m.get("color")),
    text: String(m.get("text") ?? ""),
  }));
}

export function addMark(doc: NoteDoc, page: number, m: Omit<Mark, "id">): string {
  const id = crypto.randomUUID();
  doc.group(() => {
    const y = new Y.Map<unknown>();
    y.set("id", id);
    y.set("quads", m.quads.slice());
    y.set("color", m.color);
    y.set("text", m.text);
    arr(doc, page, true)!.push([y]);
  });
  return id;
}

export function deleteMark(doc: NoteDoc, page: number, id: string) {
  const a = arr(doc, page, false);
  const i = a?.toArray().findIndex((m) => m.get("id") === id) ?? -1;
  if (a && i >= 0) doc.group(() => a.delete(i, 1));
}
