/** A small BSON reader (the types note apps write), plus a writer used by tests. */

export type BsonValue = number | string | boolean | null | Uint8Array | BsonValue[] | { [k: string]: BsonValue };

/** Reads a BSON document; throws on anything malformed. */
export function readBson(bytes: Uint8Array): Record<string, BsonValue> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder("utf-8", { fatal: true });
  const need = (at: number, n: number) => {
    if (at + n > bytes.length) throw new Error("BSON ends early");
  };
  const cstring = (at: number): [string, number] => {
    const end = bytes.indexOf(0, at);
    if (end < 0) throw new Error("BSON name runs off the end");
    return [dec.decode(bytes.subarray(at, end)), end + 1];
  };
  const doc = (at: number, array: boolean): [Record<string, BsonValue> | BsonValue[], number] => {
    need(at, 5);
    const len = v.getInt32(at, true);
    if (len < 5 || at + len > bytes.length || bytes[at + len - 1] !== 0) throw new Error("bad BSON length");
    const stop = at + len - 1;
    const out: Record<string, BsonValue> = Object.create(null);
    let p = at + 4;
    while (p < stop) {
      const type = bytes[p++];
      const [name, q] = cstring(p);
      p = q;
      let val: BsonValue;
      switch (type) {
        case 0x01: need(p, 8); val = v.getFloat64(p, true); p += 8; break;
        case 0x02: {
          need(p, 4);
          const n = v.getInt32(p, true);
          if (n < 1) throw new Error("bad BSON string length");
          need(p + 4, n);
          val = dec.decode(bytes.subarray(p + 4, p + 4 + n - 1));
          p += 4 + n;
          break;
        }
        case 0x03:
        case 0x04: { const [d, e] = doc(p, type === 0x04); if (e > stop) throw new Error("BSON child runs past its parent"); val = d; p = e; break; }
        case 0x05: {
          need(p, 5);
          const n = v.getInt32(p, true);
          if (n < 0) throw new Error("bad BSON binary length");
          need(p + 5, n);
          val = bytes.slice(p + 5, p + 5 + n);
          p += 5 + n;
          break;
        }
        case 0x08: need(p, 1); val = bytes[p++] !== 0; break;
        case 0x0a: val = null; break;
        case 0x10: need(p, 4); val = v.getInt32(p, true); p += 4; break;
        case 0x09:
        case 0x12: need(p, 8); val = Number(v.getBigInt64(p, true)); p += 8; break;
        default: throw new Error(`unknown BSON type ${type}`);
      }
      if (name !== "__proto__") out[name] = val;
    }
    return [array ? Object.keys(out).map((k) => out[k]) : out, at + len];
  };
  const [d, end] = doc(0, false);
  if (end !== bytes.length) throw new Error("extra bytes after BSON");
  return d as Record<string, BsonValue>;
}

type In = number | string | boolean | null | bigint | { $binary: Uint8Array } | { $int64: bigint } | In[] | { [k: string]: In };

/** Writes BSON (tests build Saber files with it). Numbers are doubles unless whole and 32-bit. */
export function writeBsonForTest(o: Record<string, In>): Uint8Array {
  const enc = new TextEncoder();
  const parts: number[] = [];
  const u8 = (...b: number[]) => parts.push(...b);
  const i32 = (n: number) => u8(...new Uint8Array(new Int32Array([n]).buffer));
  const docAt = (fn: () => void) => {
    const start = parts.length;
    i32(0);
    fn();
    u8(0);
    const len = parts.length - start;
    new Uint8Array(new Int32Array([len]).buffer).forEach((b, k) => (parts[start + k] = b));
  };
  const write = (obj: Record<string, In> | In[]) =>
    docAt(() => {
      for (const [k, val] of Object.entries(obj)) {
        const name = () => u8(...enc.encode(k), 0);
        if (val === null) (u8(0x0a), name());
        else if (typeof val === "boolean") (u8(0x08), name(), u8(val ? 1 : 0));
        else if (typeof val === "number") {
          if (Number.isInteger(val) && val >= -(2 ** 31) && val < 2 ** 31) (u8(0x10), name(), i32(val));
          else if (Number.isInteger(val)) (u8(0x12), name(), u8(...new Uint8Array(new BigInt64Array([BigInt(val)]).buffer)));
          else (u8(0x01), name(), u8(...new Uint8Array(new Float64Array([val]).buffer)));
        } else if (typeof val === "string") {
          const s = enc.encode(val);
          (u8(0x02), name(), i32(s.length + 1), u8(...s, 0));
        } else if (Array.isArray(val)) (u8(0x04), name(), write(val));
        else if (typeof val === "object" && "$binary" in val) {
          const b = (val as { $binary: Uint8Array }).$binary;
          (u8(0x05), name(), i32(b.length), u8(0), u8(...b));
        }
        else if (typeof val === "object" && "$int64" in val) (u8(0x12), name(), u8(...new Uint8Array(new BigInt64Array([val.$int64 as bigint]).buffer)));
        else (u8(0x03), name(), write(val as Record<string, In>));
      }
    });
  write(o);
  return new Uint8Array(parts);
}
