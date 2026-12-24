// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses";
import type { IssueWorkflow, IssueWorkflowStep, TimelineEntry } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import { buildWorkflowBarModel, IssueWorkflowBar } from "./issue-workflow-bar";

const NOW = "2026-12-24T10:10:00Z";

const state = vi.hoisted(() => ({ workflow: null as IssueWorkflow | null }));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog([]),
}));
vi.mock("@multica/core/issue-workflows", () => ({
  useProjectWithWorkflow: () => ({ project: { id: "p-1" }, workflow: state.workflow }),
}));

function step(statusKey: string): IssueWorkflowStep {
  return { status_key: statusKey, handler: { type: "none" }, instructions: "" };
}

function workflow(steps: string[]): IssueWorkflow {
  return {
    id: "wf-1",
    workspace_id: "ws-1",
    name: "Delivery",
    description: "",
    is_default: false,
    owner_id: null,
    steps: steps.map(step),
    project_ids: ["p-1"],
    created_at: "",
    updated_at: "",
  };
}

function statusChange(to: string, createdAt: string): TimelineEntry {
  return {
    type: "activity",
    id: `act-${to}-${createdAt}`,
    actor_type: "member",
    actor_id: "user-1",
    action: "status_changed",
    details: { from: "todo", to },
    created_at: createdAt,
  };
}

const timeline = [
  statusChange("in_progress", "2026-12-24T10:00:00Z"),
  statusChange("in_review", "2026-12-24T10:05:00Z"),
];

function renderBar(props: Partial<React.ComponentProps<typeof IssueWorkflowBar>> = {}) {
  return renderWithI18n(
    <IssueWorkflowBar
      projectId="p-1"
      currentStatus="in_review"
      timeline={timeline}
      {...props}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.workflow = null;
});

describe("buildWorkflowBarModel", () => {
  it("counts completed steps before the current one and drops off-path statuses", () => {
    const model = buildWorkflowBarModel(
      ["backlog", "todo", "in_progress", "blocked", "in_review", "done", "cancelled"].map(step),
      "in_review",
      timeline,
      buildIssueStatusCatalog([]).categoryOf,
      Date.parse(NOW),
    );
    expect(model).not.toBeNull();
    expect(model!.steps.map((s) => s.statusKey)).toEqual(["backlog", "todo", "in_progress", "in_review", "done"]);
    expect(model!.steps.map((s) => s.state)).toEqual(["done", "done", "done", "current", "pending"]);
    expect(model!.done).toBe(3);
    expect(model!.total).toBe(5);
    expect(model!.percent).toBe(60);
  });

  it("marks a done status as complete and hides a current status outside the path", () => {
    const categoryOf = buildIssueStatusCatalog([]).categoryOf;
    const done = buildWorkflowBarModel(["todo", "in_progress", "done"].map(step), "done", [], categoryOf, Date.parse(NOW));
    expect(done!.done).toBe(3);
    expect(done!.percent).toBe(100);
    expect(done!.steps.filter((s) => s.isCurrent).map((s) => s.statusKey)).toEqual(["done"]);
    expect(buildWorkflowBarModel(["todo", "in_progress", "done"].map(step), "blocked", [], categoryOf, Date.parse(NOW))).toBeNull();
  });

  it("sums the time a status lasted from the status-change history", () => {
    const model = buildWorkflowBarModel(
      ["todo", "in_progress", "in_review"].map(step),
      "in_review",
      timeline,
      buildIssueStatusCatalog([]).categoryOf,
      Date.parse(NOW),
    );
    expect(model!.steps[1]!.durationMs).toBe(5 * 60_000);
    expect(model!.steps[2]!.durationMs).toBe(5 * 60_000);
  });
});

describe("IssueWorkflowBar", () => {
  it("starts as one collapsed line with progress and percentage", () => {
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    const { container } = renderBar();

    expect(screen.getByTestId("issue-workflow-bar-summary").textContent).toBe("2 / 4 steps · In Review");
    expect(screen.getByTestId("issue-workflow-bar-toggle").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("issue-workflow-bar-steps")).toBeNull();
    expect(container.textContent).toContain("50%");
  });

  it("opens the step strip with per-step states and durations", () => {
    vi.useFakeTimers({ now: new Date(NOW) });
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar();

    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));

    expect(screen.getByTestId("issue-workflow-bar-toggle").getAttribute("aria-expanded")).toBe("true");
    const steps = screen.getByTestId("issue-workflow-bar-steps");
    expect(steps.textContent).toContain("In Progress");
    expect(steps.textContent).toContain("Done · 5 min");
    expect(steps.textContent).toContain("Current step · 5 min");
    expect(steps.textContent).toContain("Not started");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");

    const current = steps.querySelector('[aria-current="step"]');
    expect(current?.getAttribute("data-state")).toBe("current");
    expect(current?.className).toContain("bg-brand/7");
    expect(current?.textContent).toContain("In Review");
  });

  it("shows a ticking running clock while an agent is working", () => {
    vi.useFakeTimers({ now: new Date(NOW) });
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar({ runningSince: "2026-12-24T10:09:55Z" });

    expect(screen.getByTestId("issue-workflow-bar").textContent).toContain("Running 0:05");
  });

  it("renders nothing when no workflow or the current status is off the path", () => {
    state.workflow = null;
    const none = renderBar();
    expect(none.container.textContent).toBe("");
    cleanup();

    state.workflow = workflow(["todo", "in_progress", "done"]);
    const blocked = renderBar({ currentStatus: "blocked" });
    expect(blocked.container.textContent).toBe("");
  });
});
