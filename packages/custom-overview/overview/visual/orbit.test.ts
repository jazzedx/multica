// @vitest-environment node
import { expect, it } from "vitest";
import {
  arrangeOrbit,
  arcBetween,
  MAX_ORBIT,
  orbitScene,
  pocket,
  orbitPage,
  wireBetween,
  wireOpacity,
  wireTone,
  wireWidth,
} from "./orbit";
it("keeps labels and hit areas apart for every occupancy", () => {
  for (let count = 1; count <= MAX_ORBIT; count++) {
    const data = Array.from({ length: count }, (_, i) => ({
      kind: "agent" as const,
      id: String(i),
      name: "Agent",
      archived: false,
    }));
    const locations = arrangeOrbit(data);
    for (const [i, a] of locations.entries()) {
      expect(a.x).toBeGreaterThan(56);
      expect(a.x).toBeLessThan(orbitScene.width - 56);
      expect(a.y).toBeGreaterThan(32);
      expect(a.y).toBeLessThan(orbitScene.height - 60);
      for (const b of locations.slice(i + 1)) {
        expect(Math.abs(a.x - b.x) > 112 || Math.abs(a.y - b.y) > 85).toBe(true);
        expect(arcBetween(a, b)).not.toEqual(arcBetween(b, a));
      }
    }
  }
});

it("fits the smaller dial without overlapping labels or losing participants between pages", () => {
  const actors = Array.from({ length: 31 }, (_, i) => ({
    kind: "agent" as const,
    id: String(i),
    name: "Agent",
    archived: false,
  }));
  const index = new Map(actors.map((a) => [a.id, a]));
  const seen = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const batch = orbitPage(actors, true, i, [], index);
    expect(batch.pages).toBe(4);
    expect(batch.list[0]).toBe(actors[0]);
    for (const a of batch.list) seen.add(a.id);
  }
  expect(seen.size).toBe(31);
  for (let count = 1; count <= 9; count++) {
    const locations = arrangeOrbit(actors.slice(0, count), true);
    for (const [i, a] of locations.entries()) {
      expect(Math.min(a.x, pocket.width - a.x)).toBeGreaterThan(50);
      expect(a.y).toBeGreaterThan(36);
      expect(a.y).toBeLessThan(pocket.height - 60);
      for (const b of locations.slice(i + 1)) {
        expect(Math.abs(a.x - b.x) > 96 || Math.abs(a.y - b.y) > 85).toBe(true);
      }
    }
  }
  const transfer = orbitPage(actors, true, 0, ["22", "5"], index);
  expect(transfer.page).toBe(2);
  expect(transfer.list).toHaveLength(9);
  expect(transfer.list).toEqual(expect.arrayContaining([actors[0], actors[22], actors[5]]));
  expect(orbitPage(actors, false, 3, [], index).page).toBe(1);
});

it("scales wire widths by the square root of the pair count, from 1px to 5px", () => {
  expect(wireWidth(1, 1)).toBe(5);
  expect(wireWidth(16, 16)).toBe(5);
  expect(wireWidth(4, 16)).toBe(3);
  expect(wireWidth(1, 16)).toBe(2);
  expect(wireWidth(0, 16)).toBe(1);
  expect(wireWidth(3, 0)).toBe(1);
  // A count above the scale's maximum never draws wider than 5px.
  expect(wireWidth(40, 16)).toBe(5);
  for (let n = 1; n < 16; n++) expect(wireWidth(n + 1, 16)).toBeGreaterThan(wireWidth(n, 16));
});

it("opens on the hub's wires and fades the rest until an actor is active", () => {
  const hubPair = { source: "hub", target: "b" };
  const inbound = { source: "c", target: "hub" };
  const other = { source: "b", target: "c" };
  expect(wireTone(hubPair, null, "hub")).toBe("normal");
  expect(wireTone(inbound, undefined, "hub")).toBe("normal");
  expect(wireTone(other, null, "hub")).toBe("faint");
  expect(wireOpacity.faint).toBeLessThan(wireOpacity.normal);
  expect(wireOpacity.faint).toBeCloseTo(0.14);
  // With an active actor, its own wires are traced and everything else dims, the hub's included.
  expect(wireTone(other, "c", "hub")).toBe("trace");
  expect(wireTone(hubPair, "c", "hub")).toBe("dim");
  expect(wireTone(other, null, undefined)).toBe("faint");
});

it("cuts wires back to the node rims and keeps their direction", () => {
  const a = { x: 100, y: 100 },
    b = { x: 400, y: 100 };
  const nums = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
  const [x0, y0, cx, cy, x1, y1] = nums(wireBetween(a, b, 24, 43));
  const [, , fx, fy] = nums(arcBetween(a, b));
  // Same control point as the full arc, so the bow does not flip.
  expect([cx, cy]).toEqual([fx, fy]);
  expect(Math.hypot(x0! - a.x, y0! - a.y)).toBeCloseTo(24, 1);
  expect(Math.hypot(x1! - b.x, y1! - b.y)).toBeCloseTo(43, 1);
  expect(wireBetween(a, b, 24, 43)).not.toEqual(wireBetween(b, a, 24, 43));
  // Too short to cut: the full arc is kept.
  expect(wireBetween(a, { x: 150, y: 100 }, 24, 43)).toBe(arcBetween(a, { x: 150, y: 100 }));
});
