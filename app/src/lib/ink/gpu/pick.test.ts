import { beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../../../../package.json";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });

const device = { lost: new Promise(() => {}) };
function gpu(o: { adapter?: boolean; fallback?: boolean; device?: boolean } = {}) {
  const adapter = {
    info: { vendor: "acme", architecture: "x1", description: "", isFallbackAdapter: !!o.fallback },
    requestDevice: async () => {
      if (o.device === false) throw new Error("no");
      return device;
    },
  };
  return { requestAdapter: async () => (o.adapter === false ? null : adapter), getPreferredCanvasFormat: () => "bgra8unorm" };
}

async function pick(nav: object) {
  vi.stubGlobal("navigator", nav);
  vi.resetModules();
  return import("./pick");
}

beforeEach(() => store.clear());

describe("prepareGpu", () => {
  it("uses WebGL2 without WebGPU", async () => {
    const p = await pick({});
    expect(await p.prepareGpu("auto")).toMatchObject({ using: "webgl2", reason: "this system has no WebGPU" });
  });

  it("refuses a software adapter and a device that won't open", async () => {
    expect((await (await pick({ gpu: gpu({ fallback: true }) })).prepareGpu("webgpu")).reason).toMatch(/software adapter/);
    expect((await (await pick({ gpu: gpu({ device: false }) })).prepareGpu("webgpu")).reason).toMatch(/could not open/);
    expect((await (await pick({ gpu: gpu({ adapter: false }) })).prepareGpu("auto")).reason).toMatch(/no WebGPU graphics adapter/);
  });

  it("honours an explicit WebGL2 or WebGPU choice", async () => {
    const p = await pick({ gpu: gpu() });
    expect((await p.prepareGpu("webgl2")).using).toBe("webgl2");
    expect((await p.prepareGpu("webgpu")).using).toBe("webgpu"); // no self-test for an explicit choice
  });

  it("auto: a failed self-test keeps WebGL2 and is remembered", async () => {
    const p = await pick({ gpu: gpu() });
    const st = await p.prepareGpu("auto"); // no DOM here: the self-test can't draw, so it fails
    expect(st.using).toBe("webgl2");
    expect(JSON.parse(store.get("strata.gpu")!)).toEqual({ key: `acme x1|${version}`, ok: false });
  });

  it("auto: a saved pass for this GPU and version skips the test", async () => {
    store.set("strata.gpu", JSON.stringify({ key: `acme x1|${version}`, ok: true }));
    expect((await (await pick({ gpu: gpu() })).prepareGpu("auto")).using).toBe("webgpu");
  });

  it("auto: a pass saved by another version tests again", async () => {
    store.set("strata.gpu", JSON.stringify({ key: "acme x1|0.0.1", ok: true }));
    expect((await (await pick({ gpu: gpu() })).prepareGpu("auto")).using).toBe("webgl2");
  });

  it("auto keeps WebGL2 where it has a low-latency canvas", async () => {
    const gl = { getContextAttributes: () => ({ desynchronized: true }), getExtension: () => null };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => gl }) });
    try {
      store.set("strata.gpu", JSON.stringify({ key: `acme x1|${version}`, ok: true }));
      const p = await pick({ gpu: gpu() });
      expect((await p.prepareGpu("auto")).reason).toMatch(/a frame sooner/);
      expect((await p.prepareGpu("webgpu")).using).toBe("webgpu"); // an explicit choice still gets it
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    }
  });

  it("dropWebGpu falls back for the rest of the session", async () => {
    const p = await pick({ gpu: gpu() });
    await p.prepareGpu("webgpu");
    p.dropWebGpu("lost");
    expect(p.gpuStatus()).toMatchObject({ using: "webgl2", reason: "lost" });
  });
});
