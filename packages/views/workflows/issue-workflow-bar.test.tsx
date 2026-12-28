// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses";
import type { IssueWorkflow, IssueWorkflowStep, TimelineEntry } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import { buildWorkflowBarModel, IssueWorkflowBar } from "./issue-workflow-bar";

const NOW = "2026-12-24T10:10:00Z";

const state = vi.hoisted(() => ({ workflow: null as IssueWorkflow | null }));
const updateIssue = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/issues/mutations", () => ({
  useUpdateIssue: () => updateIssue,
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog([]),
}));
vi.mock("@multica/core/issue-workflows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/issue-workflows")>();
  return {
    ...actual,
    useProjectWithWorkflow: () => ({ project: { id: "p-1" }, workflow: state.workflow }),
  };
});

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

function renderBar(
  props: Partial<React.ComponentProps<typeof IssueWorkflowBar>> = {},
  locale: "en" | "zh-Hans" = "en",
) {
  return renderWithI18n(
    <IssueWorkflowBar
      issueId="issue-1"
      projectId="p-1"
      currentStatus="in_review"
      timeline={timeline}
      {...props}
    />,
    { locale },
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.workflow = null;
  updateIssue.mutateAsync.mockReset();
  updateIssue.mutateAsync.mockResolvedValue({});
  updateIssue.isPending = false;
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
  it("starts as a collapsed card header with the stage and progress, without a visible workflow title", () => {
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    const { container } = renderBar();

    const card = screen.getByTestId("issue-workflow-bar");
    expect(card.getAttribute("data-size")).toBe("sm");
    // The workflow name is only the card's accessible name, not a visible title.
    expect(card.getAttribute("aria-label")).toBe("Delivery");
    expect(screen.queryByText("Delivery")).toBeNull();
    expect(screen.getByTestId("issue-workflow-bar-current").textContent).toBe("Current stage: In Review");
    expect(screen.getByTestId("issue-workflow-bar-summary").textContent).toBe("2 / 4 steps · In Review");
    expect(screen.getByTestId("issue-workflow-bar-toggle").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("issue-workflow-bar-body")).toBeNull();
    expect(screen.queryByTestId("issue-workflow-bar-steps")).toBeNull();
    expect(container.textContent).toContain("50%");
  });

  it("pins the card to the top of the reading column, matching the content-box width", () => {
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar();

    const sticky = screen.getByTestId("issue-workflow-bar-sticky");
    expect(sticky.className).toContain("sticky");
    expect(sticky.className).toContain("top-0");
    expect(sticky.className).toContain("z-30");
    expect(sticky.className).toContain("bg-background");
    // Bleeds across the gutters with the background, then pads the same gutter
    // back so the card stays the width of the content box.
    expect(sticky.className).toContain("-mx-[var(--space-sm,0.75rem)]");
    expect(sticky.className).toContain("px-[var(--space-sm,0.75rem)]");
    expect(sticky.contains(screen.getByTestId("issue-workflow-bar"))).toBe(true);
    expect(sticky.getAttribute("data-stuck")).toBeNull();

    // The card shares the content box's surface colour.
    expect(screen.getByTestId("issue-workflow-bar").className).toContain("bg-card");

    // The whole header row is the toggle, with the stage badge and summary inside it.
    const toggle = screen.getByTestId("issue-workflow-bar-toggle");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.className).toContain("w-full");
    expect(toggle.contains(screen.getByTestId("issue-workflow-bar-summary"))).toBe(true);
    expect(toggle.contains(screen.getByTestId("issue-workflow-bar-current"))).toBe(true);
    // Narrow screens keep only the badge, progress bar, clock and toggle.
    expect(screen.getByTestId("issue-workflow-bar-summary").className).toContain("hidden");
    expect(screen.getByTestId("issue-workflow-bar-summary").className).toContain("sm:inline");
  });

  it("toggles from anywhere on the header row, but not from inside the expanded panel", () => {
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar();

    const toggle = screen.getByTestId("issue-workflow-bar-toggle");
    // Clicking the badge, the progress bar or the row itself toggles.
    fireEvent.click(screen.getByTestId("issue-workflow-bar-current"));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("progressbar"));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    // Clicking inside the panel (a step row) does not collapse it.
    const step = screen.getByTestId("issue-workflow-bar-steps").querySelector("li")!;
    fireEvent.click(step);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("highlights the current-stage badge in brand colours, keeping the waiting style solid", () => {
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar();

    const badge = screen.getByTestId("issue-workflow-bar-current");
    expect(badge.className).toContain("border-brand/30");
    expect(badge.className).toContain("bg-brand/10");
    expect(badge.className).toContain("text-brand");

    cleanup();
    // A stage waiting for the reader's confirmation keeps the solid badge.
    state.workflow = {
      ...workflow(["todo", "in_progress", "in_review", "done"]),
      steps: [
        { status_key: "todo", handler: { type: "none" }, instructions: "", next_status_key: "in_progress" },
        { status_key: "in_progress", handler: { type: "none" }, instructions: "", confirm_before_advance: true, next_status_key: "in_review" },
        { status_key: "in_review", handler: { type: "none" }, instructions: "", next_status_key: "done" },
        { status_key: "done", handler: { type: "none" }, instructions: "" },
      ],
    };
    renderBar({ currentStatus: "in_progress" });
    const waiting = screen.getByTestId("issue-workflow-bar-current");
    expect(waiting.className).toContain("bg-primary");
    expect(waiting.className).not.toContain("bg-brand/10");
  });

  it("caps the expanded panel's height so the pinned card never covers the whole canvas", () => {
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar();

    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));
    const body = screen.getByTestId("issue-workflow-bar-body");
    expect(body.className).toContain("max-h-[min(60vh,24rem)]");
    expect(body.className).toContain("overflow-y-auto");
  });

  it("expands to the step preview with per-step states and clock-format durations, and collapses again", () => {
    vi.useFakeTimers({ now: new Date(NOW) });
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar();

    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));

    expect(screen.getByTestId("issue-workflow-bar-toggle").getAttribute("aria-expanded")).toBe("true");
    const body = screen.getByTestId("issue-workflow-bar-body");
    // The flow label above the steps is gone.
    expect(body.textContent).not.toContain("Full flow");
    const steps = screen.getByTestId("issue-workflow-bar-steps");
    expect(steps.getAttribute("aria-label")).toBe("Full flow");
    expect(steps.textContent).toContain("In Progress");
    expect(steps.textContent).toContain("Done · 5:00");
    expect(steps.textContent).toContain("Current step · 5:00");
    expect(steps.textContent).toContain("Not started");
    // Durations use the running clock's format, never the word "min".
    expect(steps.textContent).not.toContain("min");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");

    const current = steps.querySelector('[aria-current="step"]');
    expect(current?.getAttribute("data-state")).toBe("current");
    expect(current?.className).toContain("bg-brand/7");
    expect(current?.textContent).toContain("In Review");

    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));
    expect(screen.queryByTestId("issue-workflow-bar-body")).toBeNull();
    expect(screen.getByTestId("issue-workflow-bar-toggle").getAttribute("aria-expanded")).toBe("false");
  });

  it("shows hour-long step durations as h:mm:ss and omits duration when none is recorded", () => {
    vi.useFakeTimers({ now: new Date(NOW) });
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar({
      timeline: [
        statusChange("in_progress", "2026-12-24T08:55:00Z"),
        statusChange("in_review", "2026-12-24T10:05:00Z"),
      ],
    });

    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));
    const steps = screen.getByTestId("issue-workflow-bar-steps");
    expect(steps.textContent).toContain("Done · 1:10:00");
    expect(steps.textContent).toContain("Current step · 5:00");
    // A step with no recorded time shows only its state.
    const todo = steps.querySelector('[data-state="done"]');
    expect(todo?.textContent).toContain("Done");
    expect(todo?.textContent).not.toContain("·");
  });

  it("renders completed steps with a check and pending steps as 未开始, leaving the current step as it was", () => {
    vi.useFakeTimers({ now: new Date(NOW) });
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar({}, "zh-Hans");

    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));
    const steps = screen.getByTestId("issue-workflow-bar-steps");

    const doneSteps = steps.querySelectorAll('[data-state="done"]');
    expect(doneSteps).toHaveLength(2);
    doneSteps.forEach((step) => {
      const icon = step.querySelector('[data-icon="check"] svg');
      expect(icon).toBeTruthy();
      expect(icon?.getAttribute("class")).toContain("text-status-done");
      expect(step.textContent).toContain("已完成");
    });

    const current = steps.querySelector('[aria-current="step"]');
    expect(current?.getAttribute("data-state")).toBe("current");
    expect(current?.querySelector('[data-icon="check"]')).toBeNull();
    expect(current?.textContent).toContain("当前步骤");

    const pending = steps.querySelector('[data-state="pending"]');
    expect(pending?.querySelector('[data-icon="check"]')).toBeNull();
    expect(pending?.textContent).toContain("未开始");
    expect(pending?.textContent).not.toContain("待开始");
  });

  it("leaves the current step its own icon when the issue is already done", () => {
    state.workflow = workflow(["todo", "in_progress", "done"]);
    renderBar({ currentStatus: "done" });
    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));
    const steps = screen.getByTestId("issue-workflow-bar-steps");

    const current = steps.querySelector('[aria-current="step"]');
    expect(current?.getAttribute("data-state")).toBe("done");
    expect(current?.querySelector('[data-icon="check"]')).toBeNull();
    expect(steps.querySelectorAll('[data-icon="check"]')).toHaveLength(2);
  });

  it("shows a ticking running clock while an agent is working", () => {
    vi.useFakeTimers({ now: new Date(NOW) });
    state.workflow = workflow(["todo", "in_progress", "in_review", "done"]);
    renderBar({ runningSince: "2026-12-24T10:09:55Z" });

    expect(screen.getByTestId("issue-workflow-bar").textContent).toContain("Running 0:05");
  });

  it("offers the stage move the workflow waits for and moves the issue on click", async () => {
    state.workflow = {
      ...workflow(["todo", "in_progress", "in_review", "done"]),
      steps: [
        { status_key: "todo", handler: { type: "none" }, instructions: "", next_status_key: "in_progress" },
        { status_key: "in_progress", handler: { type: "agent", id: "agent-1" }, instructions: "", confirm_before_advance: true, skippable: true, next_status_key: "in_review" },
        { status_key: "in_review", handler: { type: "none" }, instructions: "", next_status_key: "done" },
        { status_key: "done", handler: { type: "none" }, instructions: "" },
      ],
    };
    renderBar({ currentStatus: "todo" });

    expect(screen.queryByTestId("issue-workflow-bar-action")).toBeNull();
    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));

    const action = screen.getByTestId("issue-workflow-bar-action");
    expect(action.textContent).toBe("Start In Progress");
    const skip = screen.getByTestId("issue-workflow-bar-skip");
    expect(skip.textContent).toBe("Skip In Progress, go to In Review");
    expect(screen.getByTestId("issue-workflow-bar-body").textContent).toContain("Currently at Todo");
    expect(screen.getByTestId("issue-workflow-bar-body").textContent).toContain("In Progress is marked skippable.");

    fireEvent.click(action);
    await vi.waitFor(() => expect(updateIssue.mutateAsync).toHaveBeenCalledWith({ id: "issue-1", status: "in_progress" }));
  });

  it("offers skipping a skippable next stage from a stage that advances on its own", async () => {
    state.workflow = {
      ...workflow(["todo", "in_progress", "qa", "in_review", "done"]),
      steps: [
        { status_key: "todo", handler: { type: "none" }, instructions: "", next_status_key: "in_progress" },
        {
          status_key: "in_progress",
          handler: { type: "agent", id: "agent-1" },
          instructions: "",
          next_status_key: "qa",
        },
        {
          status_key: "qa",
          handler: { type: "agent", id: "agent-qa" },
          instructions: "",
          skippable: true,
          next_status_key: "in_review",
        },
        { status_key: "in_review", handler: { type: "none" }, instructions: "", next_status_key: "done" },
        { status_key: "done", handler: { type: "none" }, instructions: "" },
      ],
    };
    renderBar({ currentStatus: "in_progress" });
    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));

    expect(screen.queryByTestId("issue-workflow-bar-action")).toBeNull();
    const skip = screen.getByTestId("issue-workflow-bar-skip");
    expect(skip.textContent).toBe("Skip qa, go to In Review");
    expect(screen.getByTestId("issue-workflow-bar-body").textContent).toContain("qa is marked skippable.");

    fireEvent.click(skip);
    await vi.waitFor(() => expect(updateIssue.mutateAsync).toHaveBeenCalledWith({ id: "issue-1", status: "in_review" }));
  });

  it("offers no stage action on a workflow that advances on its own", () => {
    state.workflow = {
      ...workflow(["todo", "in_progress", "done"]),
      steps: [
        { status_key: "todo", handler: { type: "agent", id: "agent-1" }, instructions: "" },
        { status_key: "in_progress", handler: { type: "agent", id: "agent-2" }, instructions: "" },
        { status_key: "done", handler: { type: "none" }, instructions: "" },
      ],
    };
    renderBar({ currentStatus: "in_progress" });
    fireEvent.click(screen.getByTestId("issue-workflow-bar-toggle"));
    expect(screen.queryByTestId("issue-workflow-bar-action")).toBeNull();
    expect(screen.queryByTestId("issue-workflow-bar-skip")).toBeNull();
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
