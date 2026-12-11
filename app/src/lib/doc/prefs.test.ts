import { describe, expect, it } from "vitest";
import { migratePrefs } from "./prefs";

describe("migratePrefs", () => {
  it("marks people upgrading as welcomed, so onboarding is for new installs only", () => {
    expect(migratePrefs({ sort: "name" }).welcomed).toBe(true);
  });
  it("leaves a fresh install unwelcomed", () => {
    expect(migratePrefs({}).welcomed).toBeUndefined();
  });
  it("keeps an explicit choice", () => {
    expect(migratePrefs({ sort: "name", welcomed: false }).welcomed).toBe(false);
  });
});
