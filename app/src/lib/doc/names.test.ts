import { describe, expect, it } from "vitest";
import { canReplace } from "./names";

describe("canReplace", () => {
  it("replaces when no open note has the name", () => {
    expect(canReplace("Trip", ["C:\\notes\\Other.strata"])).toBe(true);
  });
  it("never replaces a note that is open in another tab", () => {
    expect(canReplace("Trip", ["C:\\notes\\Trip.strata"])).toBe(false);
    expect(canReplace(" trip ", ["/home/a/notes/TRIP.strata"])).toBe(false);
  });
});
