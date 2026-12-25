/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string) => selector(en),
    }),
  };
});

import type { StageAggregateRow } from "./task-stage-data";
import { TaskStageMatrix } from "./task-stage-matrix";

afterEach(cleanup);

const HOUR = 3_600_000;

it("shows reasons as shares of the stage's duration, with idle time in its own column", async () => {
  const row: StageAggregateRow = {
    statusKey: "in_progress",
    durationMs: 10 * HOUR,
    sharePct: 100,
    avgMs: 10 * HOUR,
    taskCount: 1,
    taskIds: ["a"],
    reasons: { agentMs: 2 * HOUR, humanMs: 0, runtimeMs: HOUR, queueMs: 0 },
    bottleneck: false,
  };
  render(<TaskStageMatrix aggregates={[row]} stageLabel={(key) => key} />);
  await userEvent.click(screen.getByRole("button", { name: /Stage × reason/ }));

  const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
  expect(headers).toEqual([
    "Stage",
    "Agent work",
    "Waiting for review",
    "Waiting for runtime",
    "Queued",
    "Other / idle",
    "Total time",
  ]);
  const cells = [...screen.getByText("in_progress").closest("tr")!.querySelectorAll("td")].map(
    (cell) => cell.textContent,
  );
  expect(cells.slice(1, 6)).toEqual(["20%", "—", "10%", "—", "70%"]);
});
