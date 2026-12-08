import { afterEach, describe, expect, it } from "vitest";
import { imageMax, setImageQuality, type ImageQuality } from "./quality";

describe("image quality", () => {
  afterEach(() => setImageQuality("standard"));
  it("standard keeps images small; high keeps more detail", () => {
    expect([imageMax("tip"), imageMax("grain"), imageMax("gpu")]).toEqual([256, 512, 512]);
    setImageQuality("high");
    expect(imageMax("tip")).toBeGreaterThan(256);
    expect(imageMax("gpu")).toBeGreaterThan(512);
  });
  it("unknown values fall back to standard", () => {
    setImageQuality("ultra" as ImageQuality);
    expect(imageMax("tip")).toBe(256);
  });
});
