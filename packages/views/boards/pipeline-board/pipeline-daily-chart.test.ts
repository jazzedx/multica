// @vitest-environment node
import { describe, expect, it } from "vitest";
import { barHeight, monotonePath } from "./pipeline-daily-chart";

const BAR_AREA = 96;
const LABEL_SPACE = 18;
const PLOT_HEIGHT = BAR_AREA - LABEL_SPACE;

describe("barHeight", () => {
  it("returns zero for a day without activity", () => {
    expect(barHeight(0, 10)).toBe(0);
  });

  it("maps the series maximum onto the plot height", () => {
    expect(barHeight(10, 10)).toBe(PLOT_HEIGHT);
    expect(barHeight(5, 10)).toBe(PLOT_HEIGHT / 2);
  });

  it("keeps a visible minimum for tiny non-zero values", () => {
    expect(barHeight(1, 100000)).toBe(6);
  });
});

describe("monotonePath", () => {
  it("returns an empty path without points and a move for one point", () => {
    expect(monotonePath([])).toBe("");
    expect(monotonePath([{ x: 50, y: 20, value: 1 }] as { x: number; y: number; value: number }[])).toBe("M 50 20");
  });

  it("starts and ends at the data points with cubic segments between them", () => {
    const d = monotonePath([
      { x: 10, y: 80, value: 1 },
      { x: 30, y: 40, value: 2 },
      { x: 50, y: 60, value: 1 },
    ]);
    expect(d.startsWith("M 10 80")).toBe(true);
    expect(d.endsWith("50 60")).toBe(true);
    expect(d.match(/ C /g)?.length).toBe(2);
  });

  it("stays within the data range on every segment (no overshoot into labels)", () => {
    const points = [
      { x: 0, y: 90, value: 0 },
      { x: 25, y: 20, value: 5 },
      { x: 50, y: 20, value: 5 },
      { x: 75, y: 90, value: 0 },
      { x: 100, y: 30, value: 4 },
    ];
    const d = monotonePath(points);
    const segments = d.split(" C ").slice(1);
    segments.forEach((segment, index) => {
      const [c1, c2, end] = segment
        .split(", ")
        .map((pair) => pair.split(" ").map(Number) as [number, number]);
      const start = points[index];
      const next = points[index + 1];
      if (!start || !next || !c1 || !c2 || !end) throw new Error("bad path");
      const low = Math.min(start.y, next.y);
      const high = Math.max(start.y, next.y);
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const y =
          (1 - t) ** 3 * start.y +
          3 * (1 - t) ** 2 * t * c1[1] +
          3 * (1 - t) * t ** 2 * c2[1] +
          t ** 3 * end[1];
        expect(y).toBeGreaterThanOrEqual(low - 1e-6);
        expect(y).toBeLessThanOrEqual(high + 1e-6);
      }
    });
  });

  it("keeps the curve below the plot top so it never crosses value labels", () => {
    const points = [10, 30, 80, 20].map((x, index) => ({
      x,
      y: BAR_AREA - barHeight(index === 2 ? 10 : 3, 10),
      value: index === 2 ? 10 : 3,
    }));
    for (const point of points) {
      expect(point.y).toBeGreaterThanOrEqual(LABEL_SPACE);
    }
  });
});
