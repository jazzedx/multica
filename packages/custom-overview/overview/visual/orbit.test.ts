// @vitest-environment node
import { expect, it } from "vitest";
import { arrangeOrbit, arcBetween, MAX_ORBIT, orbitScene, pocket, orbitPage } from "./orbit";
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
