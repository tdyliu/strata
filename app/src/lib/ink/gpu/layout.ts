/**
 * Uniform layouts, one per pipeline, as the single source of field order. GLSL std140 blocks and
 * WGSL uniform structs place these types identically (f32, vec2/3/4, mat3 as three 16-byte columns),
 * so one packed Float32Array feeds either backend.
 */
import type { PipelineId } from "./types";

type Kind = "f" | "v2" | "v3" | "v4" | "m3";
const ALIGN: Record<Kind, number> = { f: 1, v2: 2, v3: 4, v4: 4, m3: 4 };
const SIZE: Record<Kind, number> = { f: 1, v2: 2, v3: 3, v4: 4, m3: 12 };
const GLSL: Record<Kind, string> = { f: "float", v2: "vec2", v3: "vec3", v4: "vec4", m3: "mat3" };
const WGSL: Record<Kind, string> = { f: "f32", v2: "vec2f", v3: "vec3f", v4: "vec4f", m3: "mat3x3f" };

export class Layout {
  /** Offsets in floats. */
  readonly at: Record<string, number> = {};
  readonly kinds: Record<string, Kind> = {};
  /** Size in floats, a multiple of 4. */
  readonly size: number;

  constructor(
    readonly fields: [string, Kind][],
    /** Sampler names, in binding order. */
    readonly samplers: string[] = [],
  ) {
    let off = 0;
    for (const [name, k] of fields) {
      off = Math.ceil(off / ALIGN[k]) * ALIGN[k];
      this.at[name] = off;
      this.kinds[name] = k;
      off += SIZE[k];
    }
    this.size = Math.max(4, Math.ceil(off / 4) * 4);
  }

  /** Writes one field. A mat3 is given column-major as 9 numbers. */
  set(buf: Float32Array, name: string, v: number | ArrayLike<number>) {
    const o = this.at[name];
    if (o === undefined) throw new Error(`no uniform ${name}`);
    if (typeof v === "number") {
      buf[o] = v;
      return;
    }
    if (this.kinds[name] === "m3") {
      for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) buf[o + c * 4 + r] = v[c * 3 + r];
      return;
    }
    for (let i = 0; i < v.length; i++) buf[o + i] = v[i];
  }

  /** GLSL std140 block with the fields as globals. */
  glsl(): string {
    return `layout(std140) uniform U {\n${this.fields.map(([n, k]) => `  ${GLSL[k]} ${n};`).join("\n")}\n};\n`;
  }

  /** WGSL struct `U` and its binding at group 0, binding 0. */
  wgsl(): string {
    return `struct U {\n${this.fields.map(([n, k]) => `  ${n}: ${WGSL[k]},`).join("\n")}\n};\n@group(0) @binding(0) var<uniform> u: U;\n`;
  }
}

const INK: [string, Kind][] = [
  ["uView", "m3"], ["uInv", "m3"], ["uXf", "m3"],
  ["uClip", "v4"], ["uGrain", "v4"],
  ["uColor", "v3"], ["uScale", "f"],
  ["uTip", "v3"], ["uXs", "f"],
  ["uSize", "v2"], ["uOff", "v2"],
  // WebGPU reads instances from a storage buffer: floats between instances, and to a capsule's next node.
  ["uStep", "f"], ["uNext", "f"],
];

export const LAYOUTS: Record<PipelineId, Layout> = {
  stamp: new Layout(INK, ["uGrainTex", "uTipTex"]),
  capsule: new Layout(INK, ["uGrainTex"]),
  composite: new Layout([["uOpacity", "f"]], ["uCov"]),
  // A scissored clear (WebGPU clears whole targets only).
  fill: new Layout([["uColor", "v4"]]),
  blit: new Layout([["uM", "m3"], ["uOutside", "v4"], ["uSize", "v2"], ["uH", "f"]], ["uTex"]),
  page: new Layout([
    ["uView", "m3"], ["uInv", "m3"],
    ["uRect", "v4"],
    ["uPaper", "v3"], ["uScale", "f"],
    ["uInk", "v3"], ["uPx", "f"],
    ["uStaff", "v3"], ["uGrid", "f"],
    ["uRule", "v2"], ["uSize", "v2"],
    ["uDots", "f"], ["uMargin", "f"], ["uFooter", "f"], ["uHasBg", "f"],
    ["uHasTex", "f"],
  ], ["uBg", "uTex"]),
  mark: new Layout([["uView", "m3"], ["uQ01", "v4"], ["uQ23", "v4"], ["uColor", "v4"], ["uSize", "v2"]]),
  quad: new Layout([
    ["uView", "m3"], ["uQ01", "v4"], ["uQ23", "v4"], ["uUv01", "v4"], ["uUv23", "v4"], ["uClip", "v4"],
    ["uSize", "v2"], ["uOpacity", "f"],
  ], ["uTex"]),
};
