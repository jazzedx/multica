/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string, values: Record<string, unknown> = {}) =>
        selector(en).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name])),
    }),
  };
});

vi.mock("../use-board-clock", () => ({
  useBoardClock: () => ({
    timeZone: "UTC",
    format: (at: number | string) => String(at).slice(5, 10),
    long: (at: number | string) => String(at),
  }),
}));

import { buildTaskRows, indexCollaboration } from "../boards-model";
import { buildDeliveryChart, buildStageTones } from "./task-delivery-chart-model";
import { TaskDeliveryStageTable } from "./task-delivery-stage-table";

afterEach(cleanup);

const now = "2026-12-15T12:00:00Z";
const order = ["todo", "dev", "review"];
const labels: Record<string, string> = { todo: "Todo", dev: "Dev", review: "Review" };
const stageLabel = (key: string) => labels[key] ?? key;

type Issue = Collaboration["issues"][number];
type Stage = NonNullable<Collaboration["issue_stages"]>[string][number];

const issue = (id: string, status: string): Issue => ({
  id,
  identifier: id.toUpperCase(),
  title: `Task ${id}`,
  status,
  status_category: "started",
  assignee_type: "agent",
  assignee_id: "bot",
  parent_issue_id: null,
  project_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "u1",
  requester_id: "u1",
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
});

const stage = (statusKey: string, start: string, end: string): Stage => ({
  status_key: statusKey,
  entered_at: start,
  left_at: end,
  duration_ms: Date.parse(end) - Date.parse(start),
  agent_ms: 0,
  human_ms: 0,
  runtime_ms: 0,
  queue_ms: 0,
  visits: 1,
  in_progress: false,
  spans: [
    {
      started_at: start,
      ended_at: end,
      duration_ms: Date.parse(end) - Date.parse(start),
      in_progress: false,
    },
  ],
});

function setup(over: { bottleneckMode?: boolean } = {}) {
  const index = indexCollaboration({
    window_hours: 168,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues: [issue("a", "review"), issue("b", "dev"), issue("c", "todo")],
    runs: [],
    issue_stages: {
      a: [
        stage("review", "2026-12-14T00:00:00Z", "2026-12-14T10:00:00Z"),
        stage("dev", "2026-12-14T10:00:00Z", "2026-12-14T12:00:00Z"),
      ],
      b: [
        stage("dev", "2026-12-14T00:00:00Z", "2026-12-14T20:00:00Z"),
        stage("review", "2026-12-14T20:00:00Z", "2026-12-15T00:00:00Z"),
      ],
      c: [stage("todo", "2026-12-15T00:00:00Z", "2026-12-15T05:00:00Z")],
    },
  });
  const data = buildDeliveryChart(buildTaskRows(index), index, order, now);
  const stages = [...data.summary.stages].sort((a, b) => b.durationMs - a.durationMs);
  const onOpenIssue = vi.fn();
  const onHoverStage = vi.fn();
  const onToggleStage = vi.fn();
  const view = render(
    <TooltipProvider delay={0}>
      <TaskDeliveryStageTable
        data={data}
        nowIso={now}
        order={order}
        stages={stages}
        stageTones={buildStageTones(order, data.summary.stages)}
        stageLabel={stageLabel}
        focusStage={null}
        hoverStage={null}
        bottleneckMode={over.bottleneckMode ?? false}
        onHoverStage={onHoverStage}
        onToggleStage={onToggleStage}
        onOpenIssue={onOpenIssue}
      />
    </TooltipProvider>,
  );
  return { ...view, data, onOpenIssue, onHoverStage, onToggleStage };
}

describe("TaskDeliveryStageTable", () => {
  it("aligns stages in columns with each task's share and total duration", () => {
    const { container } = setup();
    expect(screen.getByRole("button", { name: "Review 34%" })).toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
    const aReview = container.querySelector('[data-task="a"][data-stage="review"]');
    expect(aReview).toHaveTextContent("83%");
    expect(container.querySelector('[data-task="a"][data-stage="todo"]')).toBeNull();
    expect(screen.getByText("1d")).toBeInTheDocument();
  });

  it("opens the task drawer and reports header/cell hover and focus", async () => {
    const { container, onOpenIssue, onHoverStage, onToggleStage } = setup();
    await userEvent.click(screen.getByRole("button", { name: /Task b, total/ }));
    expect(onOpenIssue).toHaveBeenCalledWith("b");
    await userEvent.click(screen.getByRole("button", { name: "Review 34%" }));
    expect(onToggleStage).toHaveBeenCalledWith("review");
    fireEvent.mouseEnter(container.querySelector('[data-task="a"][data-stage="review"]')!);
    expect(onHoverStage).toHaveBeenCalledWith("review");
  });

  it("dims non-bottleneck cells when bottleneck analysis is on", () => {
    const { container } = setup({ bottleneckMode: true });
    expect(container.querySelector('[data-task="a"][data-stage="review"]')?.parentElement).not.toHaveClass("opacity-20");
    expect(container.querySelector('[data-task="a"][data-stage="dev"]')?.parentElement).toHaveClass("opacity-20");
  });

  it("explains the total bar relative to the longest task", async () => {
    setup();
    await userEvent.hover(screen.getByText("1d"));
    expect(
      await screen.findByText("1d total; bar length is 100% of the longest task's total"),
    ).toBeInTheDocument();
  });
});
