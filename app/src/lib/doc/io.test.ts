import { describe, expect, it } from "vitest";
import { frame, openFrame, remapPath, titleFromPath, unframe, type FileData } from "./io";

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

describe("openFrame", () => {
  const pack = (h: object, body: Uint8Array[]) => {
    const head = new TextEncoder().encode(JSON.stringify(h));
    const out = new Uint8Array(4 + head.length + body.reduce((n, b) => n + b.length, 0));
    new DataView(out.buffer).setUint32(0, head.length, true);
    out.set(head, 4);
    let at = 4 + head.length;
    for (const b of body) out.set(b, (at += b.length) - b.length);
    return out;
  };
  const doc = new TextEncoder().encode("stroke ".repeat(400));
  const file = new Uint8Array([1, 2, 3]);

  it("inflates a doc the native side sent still compressed", async () => {
    const z = new Uint8Array(await new Response(new Blob([doc]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const f = await openFrame(pack({ manifest: { title: "t" }, doc: z.length, deflated: true, files: [["a.png", 3]] }, [z, file]));
    expect(f.doc).toEqual(doc);
    expect(f.files.get("a.png")).toEqual(file);
    expect(f.manifest).toEqual({ title: "t" });
  });

  it("passes an uncompressed doc through", async () => {
    const f = await openFrame(pack({ manifest: {}, doc: doc.length, files: [] }, [doc]));
    expect(f.doc).toEqual(doc);
  });
});
