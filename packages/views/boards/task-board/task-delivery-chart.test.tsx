/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";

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
    format: (at: string) => String(at).slice(5, 10),
    long: (at: string) => String(at),
  }),
}));

import { buildTaskRows, indexCollaboration } from "../boards-model";
import { buildDeliveryChart, buildStageTones } from "./task-delivery-chart-model";
import { TaskDeliveryChart } from "./task-delivery-chart";

afterEach(cleanup);

const now = "2026-12-15T12:00:00Z";
const HOUR = 3_600_000;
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
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
});

const stage = (statusKey: string, hours: number): Stage => ({
  status_key: statusKey,
  entered_at: "2026-12-10T00:00:00Z",
  left_at: "2026-12-10T02:00:00Z",
  duration_ms: hours * HOUR,
  agent_ms: 0,
  human_ms: 0,
  runtime_ms: 0,
  queue_ms: 0,
  visits: 1,
  in_progress: false,
});

function setup() {
  const index = indexCollaboration({
    window_hours: 168,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues: [issue("a", "review"), issue("b", "dev"), issue("c", "todo")],
    runs: [],
    issue_stages: {
      a: [stage("review", 10), stage("dev", 2)],
      b: [stage("dev", 20), stage("review", 4)],
      c: [stage("todo", 5)],
    },
  });
  const rows = buildTaskRows(index);
  const data = buildDeliveryChart(rows, index, order, now);
  const stageTones = buildStageTones(order, data.summary.stages);
  const onOpenIssue = vi.fn();
  const view = render(
    <TaskDeliveryChart
      data={data}
      nowIso={now}
      order={order}
      stageTones={stageTones}
      stageLabel={stageLabel}
      onOpenIssue={onOpenIssue}
    />,
  );
  return { ...view, onOpenIssue };
}

function rowButtons() {
  return screen
    .getAllByRole("button")
    .filter((button) => (button.getAttribute("aria-label") ?? "").includes("total"));
}

describe("TaskDeliveryChart", () => {
  it("draws the aggregate bottleneck and every task's stage split", () => {
    setup();
    expect(screen.getByText(/Main bottleneck: Dev — longest stage in 1 of 3 tasks/)).toBeInTheDocument();
    expect(rowButtons().map((button) => button.getAttribute("aria-label")?.split(" ")[0])).toEqual(["B", "A", "C"]);
    expect(screen.getByRole("button", { name: "Review 34%" })).toBeInTheDocument();
    expect(screen.getAllByText("longest 1")).toHaveLength(3);
  });

  it("opens the detail drawer for the task a row names", async () => {
    const { onOpenIssue } = setup();
    await userEvent.click(screen.getByRole("button", { name: /Task b, total/ }));
    expect(onOpenIssue).toHaveBeenCalledWith("b");
  });

  it("focuses a stage, sorts tasks by its duration and dims the rest", async () => {
    const { container } = setup();
    const review = screen.getByRole("button", { name: "Review 34%" });
    await userEvent.click(review);
    expect(review).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Focused on Review/)).toBeInTheDocument();
    expect(rowButtons().map((button) => button.getAttribute("aria-label")?.split(" ")[0])).toEqual(["A", "B", "C"]);
    expect(container.querySelector('[data-task="b"][data-stage="dev"]')).toHaveClass("opacity-20");
    expect(container.querySelector('[data-task="a"][data-stage="review"]')).not.toHaveClass("opacity-20");
    await userEvent.click(review);
    expect(review).toHaveAttribute("aria-pressed", "false");
  });

  it("shows a stage's duration and dates on hover", () => {
    const { container } = setup();
    const segment = container.querySelector('[data-task="a"][data-stage="review"]')!;
    fireEvent.mouseEnter(segment);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip).toHaveTextContent("Review 10h · 83%");
    expect(tooltip).toHaveTextContent("Entered 12-10");
    fireEvent.mouseLeave(segment);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows the empty state when no tasks match", () => {
    const index = indexCollaboration({
      window_hours: 168,
      generated_at: now,
      truncated: false,
      unattached: [],
      issue_durations: {},
      issues: [],
      runs: [],
      issue_stages: {},
    });
    const data = buildDeliveryChart([], index, order, now);
    render(
      <TaskDeliveryChart
        data={data}
        nowIso={now}
        order={order}
        stageTones={buildStageTones(order, data.summary.stages)}
        stageLabel={stageLabel}
        onOpenIssue={vi.fn()}
      />,
    );
    expect(screen.getByText("No tasks match the current filters.")).toBeInTheDocument();
  });
});
