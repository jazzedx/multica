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

import { TaskStatsTrendChart } from "./task-stats-trend-chart";

afterEach(() => {
  cleanup();
  locale.current = "en";
});

const buckets = Array.from({ length: 30 }, (_, day) => ({
  date: `2026-11-${String(day + 1).padStart(2, "0")}`,
  completed: day === 0 ? 3 : 0,
  failed: day === 0 ? 1 : 0,
}));

describe("TaskStatsTrendChart", () => {
  it("says that the all-time period draws only the last 30 days", () => {
    render(<TaskStatsTrendChart buckets={buckets} allTime />);
    expect(screen.getByText(/last 30 days/)).toBeInTheDocument();
    expect(screen.queryByText(/selected period/)).toBeNull();
  });

  it("keeps the period caption for a bounded period", () => {
    render(<TaskStatsTrendChart buckets={buckets} allTime={false} />);
    expect(screen.getByText(/selected period/)).toBeInTheDocument();
  });

  it("names the unit in the tooltip", () => {
    render(<TaskStatsTrendChart buckets={buckets} allTime={false} />);
    expect(screen.getByTitle("Runs: 3 completed · 1 failed")).toBeInTheDocument();
    cleanup();
    locale.current = "zh-Hans";
    render(<TaskStatsTrendChart buckets={buckets} allTime />);
    expect(screen.getByTitle("完成 3 次运行 · 失败 1 次运行")).toBeInTheDocument();
    expect(screen.getByText(/最近 30 天/)).toBeInTheDocument();
  });
});
