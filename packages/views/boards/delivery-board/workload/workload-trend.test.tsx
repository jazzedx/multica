/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../common/plot-frame", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../common/plot-frame")>();
  return {
    ...actual,
    usePlotSize: () => ({ ref: { current: null }, width: 640, height: 220 }),
  };
});

vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => true }));

vi.mock("../../../i18n", async () => {
  const zh = (await import("../../../locales/zh-Hans/overview.json")).default;
  const translate = (selector: (dict: Record<string, string>) => string, vars?: Record<string, string>) => {
    let out = selector(zh as Record<string, string>) ?? "";
    for (const [key, value] of Object.entries(vars ?? {})) out = out.replaceAll(`{{${key}}}`, value);
    return out;
  };
  return { useT: () => ({ t: translate }), useLocale: () => "zh-Hans" };
});

import { WorkloadTrendPanel } from "./workload-trend";

afterEach(cleanup);

const days = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"];

function totalFor(values: number[]) {
  return days.map((date, index) => ({ date, remaining: values[index]! }));
}

describe("WorkloadTrendPanel", () => {
  it("shows every date and round y ticks for a seven-day range", () => {
    const { container } = render(
      <WorkloadTrendPanel
        total={totalFor([40, 46, 53, 60, 52, 50, 55])}
        projects={[
          {
            project_id: "p1",
            name: "Alpha",
            remaining_trend: days.map((date, index) => ({ date, remaining: [10, 12, 15, 18, 16, 14, 17][index]! })),
          },
        ]}
      />,
    );
    const labels = [...container.querySelectorAll("svg text")].map((node) => node.textContent);
    // All seven dates are labelled, not just the first and the last.
    for (const date of days) expect(labels).toContain(date.slice(5));
    // The y axis fits the 60 peak instead of rounding to 100.
    expect(labels).toEqual(expect.arrayContaining(["0", "20", "40", "60"]));
    expect(labels).not.toContain("100");
  });

  it("labels hourly buckets by the hour for the daily range", () => {
    const hours = ["2026-12-21T00:00", "2026-12-21T01:00", "2026-12-21T02:00", "2026-12-21T03:00"];
    const { container } = render(
      <WorkloadTrendPanel
        granularity="hour"
        total={hours.map((date, index) => ({ date, remaining: index + 1 }))}
        projects={[{
          project_id: "p1",
          name: "Alpha",
          remaining_trend: hours.map((date, index) => ({ date, remaining: index })),
        }]}
      />,
    );
    const labels = [...container.querySelectorAll("svg text")].map((node) => node.textContent);
    expect(labels).toEqual(expect.arrayContaining(["00:00", "01:00", "02:00", "03:00"]));
    expect(labels).not.toContain("12-21");
  });

  it("toggles a series from the legend and rescales the axis to the visible lines", () => {
    const { container } = render(
      <WorkloadTrendPanel
        total={totalFor([40, 46, 53, 60, 52, 50, 55])}
        projects={[{
          project_id: "p1",
          name: "Alpha",
          remaining_trend: days.map((date, index) => ({ date, remaining: [10, 12, 15, 18, 16, 14, 17][index]! })),
        }]}
      />,
    );
    const totalButton = screen.getByRole("button", { name: /总计/ });
    expect(totalButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(totalButton);
    expect(totalButton).toHaveAttribute("aria-pressed", "false");
    const labels = [...container.querySelectorAll("svg text")].map((node) => node.textContent);
    // With the total hidden, the remaining peak is 18 → a 20 ceiling.
    expect(labels).toEqual(expect.arrayContaining(["0", "5", "10", "15", "20"]));
    expect(labels).not.toContain("60");
  });
});
