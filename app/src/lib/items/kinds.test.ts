import { describe, expect, it } from "vitest";
import { fallbackKind, itemKind, registerItemKind, type ItemKind } from "./kinds";
import "./builtins";

const k = (label: string): ItemKind => ({ kind: "x-test", label, onLayer: true, editable: false, paint() {} });

describe("item kinds", () => {
  it("registers the built-ins", () => {
    expect(itemKind("text")?.editable).toBe(true);
    expect(itemKind("sticky")?.onLayer).toBe(false);
    expect(itemKind("image")?.editable).toBe(false);
  });
  it("registerItemKind replaces by kind", () => {
    registerItemKind(k("one"));
    registerItemKind(k("two"));
    expect(itemKind("x-test")?.label).toBe("two");
  });
  it('itemKind("x-rich") is undefined and fallbackKind is not editable', () => {
    expect(itemKind("x-rich")).toBeUndefined();
    expect(fallbackKind.editable).toBe(false);
    expect(fallbackKind.onLayer).toBe(true);
  });
});
