import { expect, it } from "vitest";
import { settleWithLimit } from "./settle-with-limit";

it("caps the calls in flight and keeps results in input order", async () => {
  let inFlight = 0;
  let peak = 0;
  const settled = await settleWithLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    // Later items finish first, so order must come from the index.
    await new Promise((resolve) => setTimeout(resolve, 8 - n));
    inFlight -= 1;
    if (n === 4) throw new Error("four");
    return n * 10;
  });
  expect(peak).toBe(3);
  expect(settled.map((r) => (r.status === "fulfilled" ? r.value : "x"))).toEqual([
    10, 20, 30, "x", 50, 60, 70,
  ]);
});

it("settles an empty batch", async () => {
  expect(await settleWithLimit([], 4, async () => 1)).toEqual([]);
});
