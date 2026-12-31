/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";
import { calendarInZone } from "@multica/core/calendar";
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

vi.mock("../use-board-day", () => ({
  useBoardDay: () => ({ calendar: calendarInZone("UTC"), today: "2026-12-15", refresh: () => {} }),
}));

vi.mock("../../i18n/use-locale", () => ({ useLocale: () => "en-US" }));

import { buildTaskRows, indexCollaboration } from "../boards-model";
import { buildDeliveryChart, buildStageTones } from "./task-delivery-chart-model";
import { TaskDeliveryGantt } from "./task-delivery-gantt";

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

const stage = (
  statusKey: string,
  start: string,
  end: string,
  over: Partial<Stage> = {},
): Stage => ({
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
  ...over,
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
  const rows = buildTaskRows(index);
  const data = buildDeliveryChart(rows, index, order, now);
  const stageTones = buildStageTones(order, data.summary.stages);
  const onOpenIssue = vi.fn();
  const view = render(
    <TooltipProvider delay={0}>
      <TaskDeliveryGantt
        data={data}
        nowIso={now}
        order={order}
        stageTones={stageTones}
        stageLabel={stageLabel}
        onOpenIssue={onOpenIssue}
      />
    </TooltipProvider>,
  );
  return { ...view, onOpenIssue };
}

function rowButtons() {
  return screen
    .getAllByRole("button")
    .filter((button) => (button.getAttribute("aria-label") ?? "").includes("total"));
}

describe("TaskDeliveryGantt", () => {
  it("defaults to the stage matrix with aligned stages and total duration", () => {
    const { container } = setup();
    expect(screen.getByText("Task duration distribution")).toBeInTheDocument();
    expect(screen.queryByText(/Main bottleneck/)).toBeNull();
    expect(screen.getByRole("list", { name: "Task stage duration matrix" })).toBeInTheDocument();
    expect(container.querySelector('[data-task="a"][data-stage="review"]')).toHaveTextContent("83%");
    expect(screen.getAllByRole("button", { name: "Review 34%" })).toHaveLength(2);
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getByText("1d")).toBeInTheDocument();
    expect(rowButtons().map((button) => button.getAttribute("aria-label")?.split(" ")[0])).toEqual(["B", "A", "C"]);
  });

  it("highlights each task's bottleneck stage when bottleneck analysis is on", async () => {
    const { container } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Timeline" }));
    const toggle = screen.getByRole("button", { name: "Bottleneck analysis" });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector('[data-gantt-segment="a:review:0"]')).not.toHaveClass("opacity-15");
    expect(container.querySelector('[data-gantt-segment="a:review:0"]')).toHaveClass("ring-1");
    expect(container.querySelector('[data-gantt-segment="a:dev:0"]')).toHaveClass("opacity-15", "grayscale");
    expect(container.querySelector('[data-gantt-segment="b:dev:0"]')).not.toHaveClass("opacity-15");
    expect(container.querySelector('[data-gantt-segment="b:review:0"]')).toHaveClass("opacity-15");
    expect(container.querySelector('[data-stage="review"]')).toHaveClass("opacity-15");
    expect(container.querySelector('[data-stage="dev"]')).not.toHaveClass("opacity-15");
  });

  it("opens the detail drawer for the task a row names", async () => {
    const { onOpenIssue } = setup();
    await userEvent.click(screen.getByRole("button", { name: /Task b, total/ }));
    expect(onOpenIssue).toHaveBeenCalledWith("b");
  });

  it("focuses a stage, sorts tasks by its time and dims the rest", async () => {
    const { container } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Timeline" }));
    const review = screen.getByRole("button", { name: "Review 34%" });
    await userEvent.click(review);
    expect(review).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Focused on Review/)).toBeInTheDocument();
    expect(rowButtons().map((button) => button.getAttribute("aria-label")?.split(" ")[0])).toEqual(["A", "B", "C"]);
    expect(container.querySelector('[data-gantt-segment="b:dev:0"]')).toHaveClass("opacity-15", "grayscale");
    expect(container.querySelector('[data-gantt-segment="a:review:0"]')).not.toHaveClass("opacity-15");
  });

  it("switches between the stage matrix and the timeline", async () => {
    setup();
    expect(screen.getByRole("list", { name: "Task stage duration matrix" })).toBeInTheDocument();
    expect(screen.queryByText("0%")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Timeline" }));
    expect(screen.getByText("0%")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stage matrix" }));
    expect(screen.getByRole("list", { name: "Task stage duration matrix" })).toBeInTheDocument();
    expect(screen.queryByText("0%")).toBeNull();
  });

  it("normalizes every task to the 0–100% timeline", async () => {
    const { container } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Timeline" }));
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();
    const aReview = container.querySelector('[data-gantt-segment="a:review:0"]') as HTMLElement;
    const aDev = container.querySelector('[data-gantt-segment="a:dev:0"]') as HTMLElement;
    expect(Number.parseFloat(aReview.style.width)).toBeGreaterThan(Number.parseFloat(aDev.style.width));
    expect(Number.parseFloat(aDev.style.width)).toBeGreaterThan(0);
    const cTodo = container.querySelector('[data-gantt-segment="c:todo:0"]') as HTMLElement;
    expect(Number.parseFloat(cTodo.style.width)).toBeGreaterThan(90);
  });

  it("highlights the hovered stage across rows and dims the rest", async () => {
    const { container } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Timeline" }));
    const review = container.querySelector('[data-gantt-segment="a:review:0"]') as HTMLElement;
    await act(async () => {
      fireEvent.mouseEnter(review);
    });
    expect(container.querySelector('[data-gantt-segment="a:review:0"]')).not.toHaveClass("opacity-15");
    expect(container.querySelector('[data-gantt-segment="a:dev:0"]')).toHaveClass("opacity-15");
    expect(container.querySelector('[data-gantt-segment="b:review:0"]')).not.toHaveClass("opacity-15");
    expect(container.querySelector('[data-gantt-segment="b:dev:0"]')).toHaveClass("opacity-15");
    expect(container.querySelector('[data-stage="review"]')).not.toHaveClass("opacity-15");
    expect(container.querySelector('[data-stage="dev"]')).toHaveClass("opacity-15");
    await act(async () => {
      fireEvent.mouseLeave(review);
    });
    expect(container.querySelector('[data-gantt-segment="a:dev:0"]')).not.toHaveClass("opacity-15");
  });

  it("shows a stage's duration and dates on hover", async () => {
    const { container } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Timeline" }));
    const segment = container.querySelector('[data-gantt-segment="a:review:0"]') as HTMLElement;
    await act(async () => {
      fireEvent.pointerEnter(segment, { pointerType: "mouse" });
      fireEvent.mouseEnter(segment);
      fireEvent.pointerMove(segment, { pointerType: "mouse" });
      fireEvent.mouseMove(segment);
    });
    const popup = document.querySelector("[data-slot='tooltip-content']");
    expect(popup).toHaveTextContent("Review 10h · 83%");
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
      <TooltipProvider delay={0}>
        <TaskDeliveryGantt
          data={data}
          nowIso={now}
          order={order}
          stageTones={buildStageTones(order, data.summary.stages)}
          stageLabel={stageLabel}
          onOpenIssue={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("No tasks match the current filters.")).toBeInTheDocument();
  });
});
