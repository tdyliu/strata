/**
 * PDF form fields. Widgets come from pdf.js annotations; values live on the note page
 * (`page.fields`: name -> string | boolean), so clean copies of a worksheet fill separately.
 */
import * as Y from "yjs";
import type { NoteDoc } from "../doc/note";
import { PT, type PDFPageProxy } from "./pdfjs";

export interface Field {
  name: string;
  type: "text" | "checkbox" | "radio" | "choice";
  /** Page-local world units: x, y, w, h. */
  rect: [number, number, number, number];
  options?: string[];
  /** A checkbox's or radio button's "on" value. */
  exportValue?: string;
  multiline?: boolean;
  readOnly?: boolean;
  /** The value saved in the PDF itself, shown until the user changes it. */
  value?: string | boolean;
}

interface Widget {
  subtype: string;
  fieldName?: string;
  fieldType?: string;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  options?: { exportValue: string; displayValue: string }[];
  exportValue?: string;
  buttonValue?: string;
  multiLine?: boolean;
  readOnly?: boolean;
  fieldValue?: unknown;
  rect: number[];
}

/** The fillable widgets of one PDF page, placed for the page shown at `rotate` degrees. */
export async function pageFields(page: PDFPageProxy, rotate: number): Promise<Field[]> {
  const vp = page.getViewport({ scale: PT, rotation: rotate });
  const out: Field[] = [];
  for (const a of (await page.getAnnotations({ intent: "display" })) as Widget[]) {
    if (a.subtype !== "Widget" || !a.fieldName || a.pushButton) continue;
    const type = a.fieldType === "Tx" ? "text" : a.fieldType === "Ch" ? "choice" : a.checkBox ? "checkbox" : a.radioButton ? "radio" : null;
    if (!type) continue;
    const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
    const f: Field = { name: a.fieldName, type, rect: [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)] };
    if (a.readOnly) f.readOnly = true;
    if (type === "text") {
      if (a.multiLine) f.multiline = true;
      if (typeof a.fieldValue === "string" && a.fieldValue) f.value = a.fieldValue;
    } else if (type === "choice") {
      f.options = (a.options ?? []).map((o) => o.exportValue);
      const v = Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue;
      if (typeof v === "string" && v) f.value = v;
    } else if (type === "checkbox") {
      f.exportValue = a.exportValue ?? "Yes";
      if (a.fieldValue && a.fieldValue !== "Off") f.value = true;
    } else {
      f.exportValue = a.buttonValue;
      if (a.fieldValue && a.fieldValue === a.buttonValue) f.value = a.buttonValue;
    }
    out.push(f);
  }
  return out;
}

function fieldsOf(doc: NoteDoc, page: number, create: boolean): Y.Map<unknown> | null {
  const p = doc.pages.get(page);
  if (!p) return null;
  let m = p.get("fields") as Y.Map<unknown> | undefined;
  if (!m && create) p.set("fields", (m = new Y.Map()));
  return m ?? null;
}

export function fieldValue(doc: NoteDoc, page: number, name: string): string | boolean | undefined {
  return fieldsOf(doc, page, false)?.get(name) as string | boolean | undefined;
}

/** One undo step per call; text inputs call it on change (commit), not per key. */
export function setField(doc: NoteDoc, page: number, name: string, value: string | boolean) {
  if (fieldValue(doc, page, name) === value) return;
  doc.group(() => fieldsOf(doc, page, true)!.set(name, value));
}
