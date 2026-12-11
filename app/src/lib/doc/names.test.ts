import { describe, expect, it } from "vitest";
import { canReplace, isDefaultTitle } from "./names";

describe("canReplace", () => {
  it("replaces when no open note has the name", () => {
    expect(canReplace("Trip", ["C:\\notes\\Other.strata"])).toBe(true);
  });
  it("never replaces a note that is open in another tab", () => {
    expect(canReplace("Trip", ["C:\\notes\\Trip.strata"])).toBe(false);
    expect(canReplace(" trip ", ["/home/a/notes/TRIP.strata"])).toBe(false);
    // Titles are made file-safe the way the app names files ("a/b: c?" -> "a-b- c-").
    expect(canReplace("a/b: c?", ["/n/a-b- c-.strata"])).toBe(false);
  });
});

describe("default titles", () => {
  it("never replaces for a default Untitled title", () => {
    expect(isDefaultTitle("Untitled")).toBe(true);
    expect(isDefaultTitle("Untitled 3")).toBe(true);
    expect(isDefaultTitle("Lecture")).toBe(false);
  });
});
