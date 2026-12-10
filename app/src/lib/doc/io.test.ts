import { describe, expect, it } from "vitest";
import { frame, remapPath, titleFromPath, unframe, type FileData } from "./io";

describe("frame", () => {
  it("round-trips doc and files", () => {
    const d: FileData = {
      manifest: { formatVersion: 1, appVersion: "0.2.0", title: "Ünï", pages: ["p"], thumbnails: {}, modified: 5 },
      doc: new Uint8Array([1, 2, 3]),
      files: new Map([
        ["snapshots/1.ysnap", new Uint8Array([7, 8])],
        ["thumbs/p.png", new Uint8Array()],
      ]),
    };
    const back = unframe(frame(d, "C:\\x.strata"));
    expect(back.manifest).toEqual(d.manifest);
    expect([...back.doc]).toEqual([1, 2, 3]);
    expect([...back.files].map(([k, v]) => [k, [...v]])).toEqual([
      ["snapshots/1.ysnap", [7, 8]],
      ["thumbs/p.png", []],
    ]);
  });
});

describe("remapPath", () => {
  const pairs: [string, string][] = [["C:\\Users\\a\\Documents\\Strata", "C:\\Users\\a\\Strata"]];
  it("moves the folder itself and anything under it", () => {
    expect(remapPath("C:\\Users\\a\\Documents\\Strata", pairs)).toBe("C:\\Users\\a\\Strata");
    expect(remapPath("C:\\Users\\a\\Documents\\Strata\\Work\\x.strata", pairs)).toBe("C:\\Users\\a\\Strata\\Work\\x.strata");
  });
  it("leaves lookalike siblings and other paths alone", () => {
    expect(remapPath("C:\\Users\\a\\Documents\\Strata2\\x.strata", pairs)).toBe("C:\\Users\\a\\Documents\\Strata2\\x.strata");
    expect(remapPath("D:\\x.pdf", pairs)).toBe("D:\\x.pdf");
  });
});

describe("titleFromPath", () => {
  it("handles Windows, POSIX and content URIs", () => {
    expect(titleFromPath("C:\\notes\\Trip.strata")).toBe("Trip");
    expect(titleFromPath("/home/a/Field notes.STRATA")).toBe("Field notes");
    expect(titleFromPath("content://media/doc/My%20sketch.strata")).toBe("My sketch");
  });
});
