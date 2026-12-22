// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTask } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import { RunStageTimingStrip, RunWaitSuffix } from "./run-stage-timing-strip";

const task: AgentTask = {
  id: "run", agent_id: "agent", runtime_id: "runtime", issue_id: "issue", status: "completed", priority: 0,
  created_at: "2026-01-01T00:00:00Z", dispatched_at: "2026-01-01T00:00:05Z",
  started_at: "2026-01-01T00:00:25Z", completed_at: "2026-01-01T00:02:40Z", result: null, error: null,
};
const items = [{ created_at: "2026-01-01T00:00:40Z" }];
const stage = (id: string) => document.querySelector(`[data-stage="${id}"]`);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RunStageTimingStrip", () => {
  it("lists every stage and the total", () => {
    renderWithI18n(<RunStageTimingStrip task={task} items={items} isLive={false} />);
    expect(screen.getByRole("region", { name: "Time per stage" })).toBeInTheDocument();
    expect(stage("queued")).toHaveTextContent("Queued5s");
    expect(stage("preparing")).toHaveTextContent("Preparing20s");
    expect(stage("first_reply")).toHaveTextContent("Waiting for first reply15s");
    expect(stage("working")).toHaveTextContent("Working2m 0s");
    expect(stage("total")).toHaveTextContent("Total2m 40s");
  });

  it("says a gap was not recorded, in Chinese too", () => {
    renderWithI18n(<RunStageTimingStrip task={task} items={[]} isLive={false} />, { locale: "zh-Hans" });
    expect(stage("queued")).toHaveTextContent("排队5 秒");
    expect(stage("first_reply")).toHaveTextContent("等待首次回复未记录");
    expect(stage("working")).toHaveTextContent("执行未记录");
    expect(stage("total")).toHaveTextContent("总计2 分 40 秒");
  });

  it("does not call a stage unrecorded while the run log is loading", () => {
    renderWithI18n(<RunStageTimingStrip task={task} items={[]} isLive={false} transcriptPending />);
    expect(stage("first_reply")).toHaveTextContent("—");
    expect(screen.queryByText("not recorded")).not.toBeInTheDocument();
  });

  it("labels a creation run's total as submit to created only once an issue exists", () => {
    const quick: AgentTask = { ...task, kind: "quick_create" };
    const { rerender } = renderWithI18n(<RunStageTimingStrip task={quick} items={items} isLive={false} />);
    expect(stage("total")).toHaveTextContent("Submit to created2m 40s");
    rerender(<RunStageTimingStrip task={{ ...quick, status: "failed", issue_id: "" }} items={items} isLive={false} />);
    expect(stage("total")).toHaveTextContent("Total2m 40s");
  });

  it("counts up while the run is live", () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-01-01T00:00:30Z");
    renderWithI18n(<RunStageTimingStrip task={{ ...task, status: "running", completed_at: null }} items={[]} isLive />);
    expect(stage("first_reply")).toHaveTextContent("5s");
    expect(stage("working")).toBeNull();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(stage("first_reply")).toHaveTextContent("7s");
  });
});

describe("RunWaitSuffix", () => {
  it("shows a long wait and stays silent about a short one", () => {
    const { rerender } = renderWithI18n(<RunWaitSuffix task={task} />);
    expect(screen.getByText("waited 25s")).toBeInTheDocument();
    rerender(<RunWaitSuffix task={{ ...task, started_at: "2026-01-01T00:00:08Z" }} />);
    expect(document.querySelector("[data-run-waited]")).toBeNull();
  });

  it("reads naturally in Chinese", () => {
    renderWithI18n(<RunWaitSuffix task={task} />, { locale: "zh-Hans" });
    expect(screen.getByText("等待 25 秒")).toBeInTheDocument();
  });
});
