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
  return matchBackends(dev, 168, 124) >= SHARE;
}

/** Share of pixels (0..1) on which the two backends agree within `TOL`, drawing the test scene at w x h; 0 on error. */
function matchBackends(dev: GPUDevice, w: number, h: number): number {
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
    return matchShare(a, b, TOL);
  } catch (e) {
    console.warn("WebGPU self-test failed:", e);
    return 0;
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
  // Latency gate (phase 10c ruling): WebGPU canvases have no low-latency mode, so live ink shows
  // a frame later (measured 7.6 vs 0.8 ms event to submit at 120 Hz). Where WebGL2 has one, Automatic keeps it.
  if (pref === "auto" && lowLatencyGl()) {
    status = { using: "webgl2", reason: "WebGL2 shows pen ink a frame sooner on this device", adapter: status.adapter };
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

/** Whether WebGL2 gets a desynchronized (low-latency) canvas here. */
function lowLatencyGl(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { desynchronized: true });
    const on = gl?.getContextAttributes()?.desynchronized ?? false;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return on;
  } catch {
    return false;
  }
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

/** For check scripts: how closely WebGPU matches WebGL2 at a given size (null without a device). */
export function compareBackends(w = 840, h = 620): number | null {
  return device ? matchBackends(device, w, h) : null;
}
