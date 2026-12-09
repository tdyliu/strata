import { describe, expect, it } from "vitest";
import { covers } from "./fonts";

// Node's fs, reached without @types/node (the app's tsconfig is browser-only).
const nodeFs = (): Promise<{ readFileSync(p: string): Uint8Array }> => import(/* @vite-ignore */ "node:" + "fs");
const load = async (font: string) => new Uint8Array((await nodeFs()).readFileSync(`static/fonts/IBMPlex${font[0].toUpperCase()}${font.slice(1)}-Regular.woff2`));

describe("covers", () => {
  it("is true for Latin, Greek and Cyrillic in the sans", async () => {
    expect(await covers("sans", "Hello Ωμέγα Жук", load)).toBe(true);
  });
  it("is false for CJK", async () => {
    expect(await covers("serif", "漢字", load)).toBe(false);
  });
});
