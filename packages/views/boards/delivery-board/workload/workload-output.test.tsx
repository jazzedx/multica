/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DashboardWorkloadDailyPoint } from "@multica/core/types";
import { WorkloadOutputPanel } from "./workload-output";

vi.mock("../../../i18n", () => ({ useLocale: () => "en" }));
vi.mock("../../i18n", async () => {
  const boards = (await import("../../locales/en.json")).default;
  return { useBoardsT: () => ({ t: (selector: (dict: typeof boards) => string) => selector(boards) }) };
});

afterEach(cleanup);

function point(date: string, created: number, completed: number): DashboardWorkloadDailyPoint {
  return { date, created, completed, reopened: 0, blocked: 0, remaining: 5, priority_score_created: 0, priority_score_completed: 0 };
}

function table() {
  return screen.getAllByRole("row").map((row) =>
    [...within(row).queryAllByRole("columnheader"), ...within(row).queryAllByRole("rowheader"), ...within(row).queryAllByRole("cell")]
      .map((cell) => cell.textContent));
}

it("lists created tasks and completions per day, newest first", () => {
  render(<WorkloadOutputPanel granularity="day" daily={[point("2026-12-20", 3, 0), point("2026-12-21", 0, 2)]} />);
  expect(screen.getByText("Created and completed by day")).toBeInTheDocument();
  expect(table()).toEqual([
    ["Time", "Tasks created", "Completions"],
    ["12-21", "0", "2"],
    ["12-20", "3", "0"],
  ]);
  // Completions are events; the panel must not pass them off as tasks.
  expect(screen.getByText(/reopened and completed again counts twice/)).toBeInTheDocument();
});

it("lists hours for the single-day range", () => {
  render(<WorkloadOutputPanel granularity="hour" daily={[point("2026-12-21T09:00", 1, 0), point("2026-12-21T10:00", 0, 1)]} />);
  expect(screen.getByText("Created and completed by hour")).toBeInTheDocument();
  expect(table().slice(1)).toEqual([["10:00", "0", "1"], ["09:00", "1", "0"]]);
});

it("says so when nothing was created or completed", () => {
  const { rerender } = render(<WorkloadOutputPanel granularity="day" daily={[point("2026-12-21", 0, 0)]} />);
  expect(screen.getByText("No task was created or completed in this period.")).toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  rerender(<WorkloadOutputPanel granularity="day" daily={[]} />);
  expect(screen.getByText("No task was created or completed in this period.")).toBeInTheDocument();
});
