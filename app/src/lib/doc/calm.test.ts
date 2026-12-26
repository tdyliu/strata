import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { calm } from "./tabs.svelte";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("a save's heavy steps wait for the pen to lift, but not forever", async () => {
  let down = true;
  let done = false;
  void calm(() => down).then(() => (done = true));
  await vi.advanceTimersByTimeAsync(1000);
  expect(done).toBe(false);
  down = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(done).toBe(true);

  done = false;
  down = true;
  void calm(() => down).then(() => (done = true));
  await vi.advanceTimersByTimeAsync(5200);
  expect(done).toBe(true);
});
