import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { LEGACY } from "../brush/defaults";
import { NoteDoc } from "../doc/note";
import type { TextStyle } from "../doc/items";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke, type Stroke } from "../ink/stroke";
import { checkUpdate } from "./filter";
import type { Access } from "./grants";
import { PERMS, type Perm } from "./keys";

function stroke(id: string, n = 20): Stroke {
  const points: number[] = [];
  for (let i = 0; i < n; i++) points.push(i * 3, Math.sin(i) * 10, 0.5, 10, -5, i * 4);
  return buildStroke({ id, brush: "pen", def: LEGACY.pen, color: "#2450A8", size: 4, pressure: DEFAULT_PRESSURE, points });
}

const style: TextStyle = { font: "sans", size: 16, color: "#112233", align: "left", bold: false, italic: false };
const box = { x: 50, y: 60, w: 40, h: 30, rot: 0, opacity: 1 };
const edit = (...perms: Perm[]): Access => ({ role: "edit", perms: new Set(perms), until: null });
const ALL = edit(...PERMS);

/** A member doc with one member stroke and a guest doc synced from it. */
function setup() {
  const member = NoteDoc.create();
  member.addStrokes(0, [stroke("m1")]);
  const guest = NoteDoc.load(member.encode());
  const authors = new Map([[guest.ydoc.clientID, "g"]]);
  const diff = () => Y.encodeStateAsUpdate(guest.ydoc, Y.encodeStateVector(member.ydoc));
  return { member, guest, authors, diff };
}

describe("checkUpdate", () => {
  it("member passes anything", () => {
    const { member, guest, diff } = setup();
    guest.deletePages([0]);
    expect(checkUpdate(member.ydoc, diff(), { role: "member", perms: new Set(PERMS), until: null }, "g", new Map()).ok).toBe(true);
  });

  it('view guest fails with "view"', () => {
    const { member, guest, authors, diff } = setup();
    guest.addStrokes(0, [stroke("g1")]);
    expect(checkUpdate(member.ydoc, diff(), { role: "view", perms: new Set(), until: null }, "g", authors)).toEqual({ ok: false, need: "view" });
  });

  it("a view guest's empty catch-up (nothing new) passes, so it isn't sent back to reload", () => {
    const { member, authors, diff } = setup();
    const view: Access = { role: "view", perms: new Set(), until: null };
    const r = checkUpdate(member.ydoc, diff(), view, "g", authors);
    expect(r.ok).toBe(true);
    expect(checkUpdate(member.ydoc, Y.encodeStateAsUpdate(new Y.Doc()), view, "g", authors).ok).toBe(true);
  });

  it("stroke with ink perm passes; without ink fails ink", () => {
    const { member, guest, authors, diff } = setup();
    guest.addStrokes(0, [stroke("g1")]);
    expect(checkUpdate(member.ydoc, diff(), edit("ink"), "g", authors).ok).toBe(true);
    expect(checkUpdate(member.ydoc, diff(), edit("text"), "g", authors)).toEqual({ ok: false, need: "ink" });
  });

  it("image item without images fails images", () => {
    const { member, guest, authors, diff } = setup();
    guest.addItem(0, { ...box, kind: "image", asset: "a".repeat(64), ext: "png" });
    expect(checkUpdate(member.ydoc, diff(), edit("ink", "text"), "g", authors)).toEqual({ ok: false, need: "images" });
    expect(checkUpdate(member.ydoc, diff(), edit("images"), "g", authors).ok).toBe(true);
  });

  it("sticky without text fails text", () => {
    const { member, guest, authors, diff } = setup();
    guest.addItem(0, { ...box, kind: "sticky", text: "hi", color: "#FFE58A", open: false, style });
    expect(checkUpdate(member.ydoc, diff(), edit("ink", "images"), "g", authors)).toEqual({ ok: false, need: "text" });
  });

  it("adding a page needs pages", () => {
    const { member, guest, authors, diff } = setup();
    guest.addPage(1);
    expect(checkUpdate(member.ydoc, diff(), edit("ink", "text", "images", "others"), "g", authors)).toEqual({ ok: false, need: "pages" });
    expect(checkUpdate(member.ydoc, diff(), edit("pages"), "g", authors).ok).toBe(true);
  });

  it("erasing a member's stroke without others fails others; erasing own stroke passes", () => {
    const { member, guest, authors, diff } = setup();
    const memberId = String(guest.strokes(0).get(0).get("id"));
    guest.deleteStrokes(0, [memberId]);
    expect(checkUpdate(member.ydoc, diff(), edit("ink"), "g", authors)).toEqual({ ok: false, need: "others" });
    expect(checkUpdate(member.ydoc, diff(), edit("ink", "others"), "g", authors).ok).toBe(true);

    const s2 = setup();
    const [g1] = s2.guest.addStrokes(0, [stroke("g1")]);
    Y.applyUpdate(s2.member.ydoc, s2.diff());
    s2.guest.deleteStrokes(0, [g1]);
    const u = s2.diff();
    expect(Y.decodeUpdate(u).ds.clients.size).toBe(1);
    expect(checkUpdate(s2.member.ydoc, u, edit("ink"), "g", s2.authors).ok).toBe(true);
  });

  it("restyling a member's stroke without others fails others", () => {
    const { member, guest, authors, diff } = setup();
    guest.restyle(0, [String(guest.strokes(0).get(0).get("id"))], { color: "#FF0000" });
    expect(checkUpdate(member.ydoc, diff(), edit("ink"), "g", authors)).toEqual({ ok: false, need: "others" });
  });

  it("write under collab fails collab even for edit guest with all perms", () => {
    const { member, guest, authors, diff } = setup();
    guest.ydoc.getMap("collab").set("links", "x");
    expect(checkUpdate(member.ydoc, diff(), ALL, "g", authors)).toEqual({ ok: false, need: "collab" });
    const s2 = setup();
    s2.guest.ydoc.getArray("collab:grants").push([{ forged: true }]);
    expect(checkUpdate(s2.member.ydoc, s2.diff(), ALL, "g", s2.authors)).toEqual({ ok: false, need: "collab" });
  });

  it("mixed update (stroke + page delete) with ink only fails pages", () => {
    const { member, guest, authors, diff } = setup();
    guest.addPage(1);
    Y.applyUpdate(member.ydoc, diff());
    guest.addStrokes(0, [stroke("g1")]);
    guest.deletePages([1]);
    expect(checkUpdate(member.ydoc, diff(), edit("ink", "others"), "g", authors)).toEqual({ ok: false, need: "pages" });
  });

  it("returns only the guest's own structs, dropping relayed ones from other clients", () => {
    const { member, guest, authors } = setup();
    const other = NoteDoc.load(member.encode());
    other.addStrokes(0, [stroke("o1")]);
    Y.applyUpdate(guest.ydoc, Y.encodeStateAsUpdate(other.ydoc));
    guest.addItem(0, { ...box, kind: "text", text: "hi", style });
    const r = checkUpdate(member.ydoc, Y.encodeStateAsUpdate(guest.ydoc, Y.encodeStateVector(member.ydoc)), edit("text"), "g", authors);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    Y.applyUpdate(member.ydoc, r.update);
    expect(member.strokes(0).length).toBe(1);
    expect(member.items(0).length).toBe(1);
  });

  it("a stroke anchored to an edit the member hasn't seen comes back unknown", () => {
    const { member, guest, authors } = setup();
    const other = NoteDoc.load(member.encode());
    other.addStrokes(0, [stroke("o1")]);
    Y.applyUpdate(guest.ydoc, Y.encodeStateAsUpdate(other.ydoc));
    guest.addStrokes(0, [stroke("g1")]);
    const u = Y.encodeStateAsUpdate(guest.ydoc, Y.encodeStateVector(member.ydoc));
    expect(checkUpdate(member.ydoc, u, edit("ink"), "g", authors)).toEqual({ ok: false, need: "unknown" });
  });

  it.skipIf(!!import.meta.env.CI)("checks a 200-point stroke quickly", () => {
    const { member, guest, authors, diff } = setup();
    guest.addStrokes(0, [stroke("g1", 200)]);
    const u = diff();
    checkUpdate(member.ydoc, u, edit("ink"), "g", authors);
    const t = performance.now();
    for (let i = 0; i < 20; i++) checkUpdate(member.ydoc, u, edit("ink"), "g", authors);
    expect((performance.now() - t) / 20).toBeLessThan(2);
  });
});
