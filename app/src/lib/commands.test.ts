import { beforeEach, describe, expect, it } from "vitest";
import { bind, chordOf, clearCommands, conflicts, dispatch, keysOf, normChord, registerCommand, resetBindings } from "./commands";
import { migratePrefs } from "./doc/prefs";

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});

type Ev = Partial<KeyboardEvent> & { prevented?: boolean };
function key(k: string, mods: Partial<Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey">> = {}, target: unknown = null): KeyboardEvent {
  const e: Ev = { key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods, target: target as EventTarget, preventDefault() { e.prevented = true; } };
  return e as KeyboardEvent;
}

beforeEach(() => {
  store.clear();
  clearCommands();
});

describe("chords", () => {
  it("normalises modifier order and letter case", () => {
    expect(chordOf(key("z", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+Z");
    expect(chordOf(key("Z", { shiftKey: true, ctrlKey: true }))).toBe("Ctrl+Shift+Z");
    expect(normChord("Shift+Ctrl+z")).toBe("Ctrl+Shift+Z");
    expect(chordOf(key("["))).toBe("[");
    expect(chordOf(key(" "))).toBe("Space");
    expect(chordOf(key("Tab"))).toBe("Tab");
  });
  it("ignores lone modifiers", () => {
    expect(chordOf(key("Control", { ctrlKey: true }))).toBe("");
    expect(chordOf(key("Shift", { shiftKey: true }))).toBe("");
  });
});

describe("dispatch", () => {
  it("runs a command, and a rebind persists and takes over", () => {
    let n = 0;
    registerCommand({ id: "undo", label: "Undo", keys: ["Ctrl+Z"], run: () => n++ });
    const e = key("z", { ctrlKey: true });
    expect(dispatch(e)).toBe(true);
    expect(n).toBe(1);
    expect((e as Ev).prevented).toBe(true);

    bind("undo", ["Alt+U"]);
    expect(JSON.parse(store.get("strata.keys")!)).toEqual({ undo: ["Alt+U"] });
    expect(dispatch(key("z", { ctrlKey: true }))).toBe(false);
    expect(dispatch(key("u", { altKey: true }))).toBe(true);
    expect(n).toBe(2);

    // A fresh registration reads the saved override.
    clearCommands();
    registerCommand({ id: "undo", label: "Undo", keys: ["Ctrl+Z"], run: () => n++ });
    expect(keysOf("undo")).toEqual(["Alt+U"]);
    resetBindings();
    expect(keysOf("undo")).toEqual(["Ctrl+Z"]);
    expect(store.has("strata.keys")).toBe(false);
  });

  it("skips a command whose when() is false", () => {
    let n = 0;
    registerCommand({ id: "del", label: "Delete selection", keys: ["Delete"], run: () => n++, when: () => false });
    expect(dispatch(key("Delete"))).toBe(false);
    expect(n).toBe(0);
  });

  it("reports conflicts", () => {
    registerCommand({ id: "undo", label: "Undo", keys: ["Ctrl+Z"], run: () => {} });
    registerCommand({ id: "lasso", label: "Lasso", keys: ["L"], run: () => {} });
    expect(conflicts("Ctrl+Z")).toEqual(["undo"]);
    expect(conflicts("Ctrl+Z", "undo")).toEqual([]);
    expect(conflicts("Q")).toEqual([]);
  });

  it("never intercepts typing in a text field", () => {
    let n = 0;
    registerCommand({ id: "lasso", label: "Lasso", keys: ["L"], run: () => n++ });
    const field = { tagName: "INPUT", type: "text", isContentEditable: false };
    expect(dispatch(key("l", {}, field))).toBe(false);
    expect(dispatch(key("l", {}, { tagName: "TEXTAREA", isContentEditable: false }))).toBe(false);
    expect(dispatch(key("l", {}, { tagName: "DIV", isContentEditable: true }))).toBe(false);
    expect(dispatch(key("l", {}, { tagName: "INPUT", type: "range", isContentEditable: false }))).toBe(true);
    expect(n).toBe(1);
  });

  it("stays out of open modal dialogs", () => {
    let n = 0;
    registerCommand({ id: "lasso", label: "Lasso", keys: ["L"], run: () => n++ });
    const inDialog = { tagName: "BUTTON", isContentEditable: false, closest: (sel: string) => (sel === "dialog[open]" ? {} : null) };
    expect(dispatch(key("l", {}, inDialog))).toBe(false);
    expect(n).toBe(0);
  });
});

describe("pen button pref", () => {
  it("migrates penEraser", () => {
    expect(migratePrefs({ penEraser: "partial" })).toEqual({ penButton: "erase-cut", welcomed: true });
    expect(migratePrefs({ penEraser: "stroke" })).toEqual({ penButton: "erase-whole", welcomed: true });
    expect(migratePrefs({ penButton: "lasso", penEraser: "stroke" })).toEqual({ penButton: "lasso", welcomed: true });
    expect(migratePrefs({ sort: "name" })).toEqual({ sort: "name", welcomed: true });
  });
});
