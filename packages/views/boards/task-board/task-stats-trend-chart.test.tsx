/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const locale = vi.hoisted(() => ({ current: "en" as "en" | "zh-Hans" }));

vi.mock("../../i18n/use-locale", () => ({ useLocale: () => locale.current }));
vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  const zhHans = (await import("../locales/zh-Hans.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string, values: Record<string, unknown> = {}) =>
        selector(locale.current === "en" ? en : (zhHans as unknown as typeof en)).replace(
          /\{\{(\w+)\}\}/g,
          (_, name: string) => String(values[name]),
        ),
    }),
  };
});

import { barHeight } from "../pipeline-board/pipeline-daily-chart";
import { TaskStatsTrendChart, trendLinePoints } from "./task-stats-trend-chart";
import type { TaskDayBucket } from "./task-stats-data";

afterEach(() => {
  cleanup();
  locale.current = "en";
});

const month = Array.from({ length: 30 }, (_, day) => ({
  date: `2026-11-${String(day + 1).padStart(2, "0")}`,
  created: day === 0 ? 1 : 0,
  completed: day === 0 ? 3 : 0,
}));

const twoDays: TaskDayBucket[] = [
  { date: "2026-12-09", created: 1, completed: 0 },
  { date: "2026-12-10", created: 2, completed: 3 },
];

describe("TaskStatsTrendChart", () => {
  it("says that the all-time period draws only the last 30 days", () => {
    render(<TaskStatsTrendChart buckets={month} allTime />);
    expect(screen.getByText(/last 30 days/)).toBeInTheDocument();
    expect(screen.queryByText(/selected period/)).toBeNull();
  });

  it("keeps the period caption for a bounded period", () => {
    render(<TaskStatsTrendChart buckets={month} allTime={false} />);
    expect(screen.getByText(/selected period/)).toBeInTheDocument();
  });

  it("names the unit in the tooltip", () => {
    render(<TaskStatsTrendChart buckets={month} allTime={false} />);
    expect(screen.getByTitle("Tasks: 3 completed · 1 created")).toBeInTheDocument();
    cleanup();
    locale.current = "zh-Hans";
    render(<TaskStatsTrendChart buckets={month} allTime />);
    expect(screen.getByTitle("任务：完成 3 · 新建 1")).toBeInTheDocument();
    expect(screen.getByText(/最近 30 天/)).toBeInTheDocument();
  });

  it("draws completed tasks as bars and created tasks as the comparison line", () => {
    const { container } = render(<TaskStatsTrendChart buckets={twoDays} allTime={false} />);
    expect(screen.getByText("Task trend")).toBeTruthy();
    expect(
      screen.getByText("Tasks completed / created per day in the selected period · by completion and creation time"),
    ).toBeTruthy();

    // Each day reads back both series, completed first.
    const days = screen.getAllByRole("img").map((node) => node.getAttribute("aria-label"));
    expect(days).toEqual(["Tasks: 0 completed · 1 created", "Tasks: 3 completed · 2 created"]);
    // Bars carry the completed count: none on the first day, 3 on the second.
    const bars = container.querySelectorAll('[role="img"] .bg-brand');
    expect(bars).toHaveLength(1);
    expect((bars[0] as HTMLElement).style.height).toBe(`${barHeight(3, 3)}px`);
    // The comparison line plots the created counts.
    expect(trendLinePoints(twoDays, 3).map((point) => point.value)).toEqual([1, 2]);
    expect(container.querySelectorAll("svg path")).toHaveLength(1);

    // Legend names both series.
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.getByText("Created")).toBeTruthy();
  });

  it("shows an empty state when no task was completed or created", () => {
    render(
      <TaskStatsTrendChart
        buckets={[
          { date: "2026-12-09", created: 0, completed: 0 },
          { date: "2026-12-10", created: 0, completed: 0 },
        ]}
        allTime={false}
      />,
    );
    expect(screen.getByText("No tasks completed or created in the selected period")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Completed")).toBeNull();
  });

  it("shows the empty state when there are no days at all", () => {
    render(<TaskStatsTrendChart buckets={[]} allTime={false} />);
    expect(screen.getByText("No tasks completed or created in the selected period")).toBeTruthy();
  });
});
