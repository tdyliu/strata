/**
 * Chooses the drawing backend for the "Renderer" setting. `prepareGpu` runs once before the first
 * canvas (it is async: WebGPU hands out its device by promise); `gpuFor` then makes a backend for
 * each canvas. Auto uses WebGPU only on a real (not software) adapter whose drawing matches WebGL2
 * in a self-test; the verdict is kept per GPU and app version, so the test runs once.
 */
import { version as APP_VERSION } from "../../../../package.json";
import { Renderer } from "../renderer";
import { buildScene, drawScene, matchShare, readCanvas } from "./scene";
import type { Gpu } from "./types";
import { WebGl2Gpu } from "./webgl2";
import { WebGpuGpu } from "./webgpu";

export type RendererPref = "auto" | "webgpu" | "webgl2";

export interface GpuStatus {
  using: "webgpu" | "webgl2";
  /** Why WebGPU isn't used (empty when it is). */
  reason: string;
  adapter: string;
}

const KEY = "strata.gpu";
/** Self-test: share of pixels within `TOL` of WebGL2's. */
const TOL = 3;
const SHARE = 0.98; // procedural grain hashes round a little differently in WGSL

let device: GPUDevice | null = null;
let status: GpuStatus = { using: "webgl2", reason: "not checked yet", adapter: "" };

export function gpuStatus(): GpuStatus {
  return status;
}

async function requestDevice(): Promise<{ device: GPUDevice; adapter: string } | string> {
  const g = typeof navigator !== "undefined" ? navigator.gpu : undefined;
  if (!g) return "this system has no WebGPU";
  const adapter = await g.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
  if (!adapter) return "no WebGPU graphics adapter";
  const info = adapter.info;
  const name = [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(" ") || "unknown GPU";
  if ((info as { isFallbackAdapter?: boolean } | undefined)?.isFallbackAdapter) return `software adapter only (${name})`;
  const dev = await adapter.requestDevice().catch(() => null);
  if (!dev) return `could not open ${name}`;
  return { device: dev, adapter: name };
}

/** A new device after a loss (the same adapter rules). */
async function again(): Promise<GPUDevice | null> {
  const r = await requestDevice();
  device = typeof r === "string" ? null : r.device;
  return device;
}

/** Draws the test scene with both backends and compares. */
function selfTest(dev: GPUDevice): boolean {
  const w = 168, h = 124;
  const draw = (gpu: Gpu, canvas: HTMLCanvasElement) => {
    const r = new Renderer(gpu);
    try {
      drawScene(r, buildScene(r), w, h);
      return readCanvas(canvas);
    } finally {
      r.release();
    }
  };
  let gl: WebGl2Gpu | null = null;
  let wg: WebGpuGpu | null = null;
  try {
    const glCanvas = document.createElement("canvas");
    const wgCanvas = document.createElement("canvas");
    gl = new WebGl2Gpu(glCanvas, { desynchronized: false });
    const a = draw(gl, glCanvas);
    wg = new WebGpuGpu(wgCanvas, dev);
    const b = draw(wg, wgCanvas);
    return matchShare(a, b, TOL) >= SHARE;
  } catch (e) {
    console.warn("WebGPU self-test failed:", e);
    return false;
  } finally {
    gl?.destroy();
    wg?.destroy(); // unconfigures the canvas only: the device is shared
  }
}

/** Decides the backend for `pref`. Safe to call again when the setting changes. */
export async function prepareGpu(pref: RendererPref): Promise<GpuStatus> {
  if (pref === "webgl2") {
    status = { using: "webgl2", reason: "WebGL2 chosen in Settings", adapter: status.adapter };
    return status;
  }
  if (!device) {
    const r = await requestDevice();
    if (typeof r === "string") {
      status = { using: "webgl2", reason: r, adapter: "" };
      return status;
    }
    device = r.device;
    status.adapter = r.adapter;
    device.lost.then(() => (device = null));
  }
  if (pref === "auto") {
    const key = `${status.adapter}|${APP_VERSION}`;
    let ok: boolean;
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { key: string; ok: boolean } | null;
      ok = saved?.key === key ? saved.ok : selfTest(device);
      localStorage.setItem(KEY, JSON.stringify({ key, ok }));
    } catch {
      ok = false;
    }
    if (!ok) {
      status = { using: "webgl2", reason: `WebGPU drawing didn't match WebGL2 on ${status.adapter}`, adapter: status.adapter };
      return status;
    }
  }
  status = { using: "webgpu", reason: "", adapter: status.adapter };
  return status;
}

/** WebGPU failed for good this session (a lost device that didn't come back). */
export function dropWebGpu(why: string) {
  device = null;
  status = { using: "webgl2", reason: why, adapter: status.adapter };
}

/** A backend for `canvas`, as `prepareGpu` decided. */
export function gpuFor(canvas: HTMLCanvasElement): Gpu {
  if (status.using === "webgpu" && device) {
    try {
      return new WebGpuGpu(canvas, device, again);
    } catch (e) {
      dropWebGpu(`WebGPU canvas failed: ${(e as Error).message}`);
    }
  }
  return new WebGl2Gpu(canvas);
}
