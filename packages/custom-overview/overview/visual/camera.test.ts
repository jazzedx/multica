// @vitest-environment node
import { expect, it } from "vitest";
import { fitCamera, constrain, zoomCamera, visit, cameraBounds } from "./camera";

const scene = { width: 2000, height: 1200 };
const box = { width: 640, height: 480 };
it("keeps the pointer anchored while zooming", () => {
  const old = { x: -250, y: -230, scale: 1 };
  const point = { x: 410, y: 130 };
  const next = zoomCamera(old, 2, point, scene, box);
  expect((point.x - next.x) / next.scale).toEqual((point.x - old.x) / old.scale);
  expect((point.y - next.y) / next.scale).toEqual((point.y - old.y) / old.scale);
});
it("centers small scenes and never loses large scenes off a corner", () => {
  const small = fitCamera({ width: 480, height: 300 }, box);
  expect(small.x * 2 + 480 * small.scale).toBeCloseTo(640);
  const p = constrain({ x: 2000, y: -3000, scale: 1 }, scene, box);
  expect(p.x).toBe(24);
  expect(p.y).toBe(-744);
  const center = visit(p, { x: 1500, y: 450 }, scene, box);
  expect(cameraBounds(center, box)).toEqual({ left: 1180, top: 210, right: 1820, bottom: 690 });
});
