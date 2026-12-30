/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string, values: Record<string, unknown> = {}) =>
        selector(en).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name])),
    }),
  };
});

import type { IssueStageEntry } from "../boards-model";
import { TaskStageDurationList } from "./task-stage-duration-list";

afterEach(cleanup);

const HOUR = 3_600_000;
const entry = (statusKey: string, hours: number, over: Partial<IssueStageEntry> = {}): IssueStageEntry => ({
  statusKey,
  enteredAt: "2026-12-10T00:00:00Z",
  leftAt: "2026-12-10T02:00:00Z",
  durationMs: hours * HOUR,
  agentMs: 0,
  humanMs: 0,
  runtimeMs: 0,
  queueMs: 0,
  visits: 1,
  inProgress: false,
  spans: [],
  ...over,
});

describe("TaskStageDurationList", () => {
  it("lists the task's stages in workflow order with durations and shares", () => {
    render(
      <TaskStageDurationList
        entries={[entry("review", 10, { inProgress: true, leftAt: null }), entry("dev", 4), entry("todo", 0)]}
        order={["todo", "dev", "review"]}
        stageLabel={(key) => ({ todo: "Todo", dev: "Dev", review: "Review" })[key] ?? key}
      />,
    );
    const rows = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(rows).toEqual(["Dev4h29%", "ReviewIn progress10h71%"]);
    expect(screen.getByRole("img")).toHaveAttribute("aria-label", "Dev 4h · 29% · Review 10h · 71%");
  });

  it("says so when the task has no recorded stage time", () => {
    render(<TaskStageDurationList entries={[]} order={["todo"]} stageLabel={(key) => key} />);
    expect(screen.getByText("No stage duration recorded.")).toBeInTheDocument();
  });
});
