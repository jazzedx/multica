// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AnalysisPackage } from "./analysis-model";
import { AnalysisSessionPanel } from "./analysis-session";
import type { WorkbenchRequirement } from "../workbench-model";

vi.mock("@multica/core/issues", () => ({
  useCreateComment: () => ({ mutateAsync: vi.fn(async () => ({ id: "c-1" })) }),
}));
vi.mock("@multica/core/paths", () => ({
  paths: { workspace: () => ({ docDetail: (id: string) => `/docs/${id}` }) },
  useWorkspaceSlug: () => "ws",
}));

const PKG: AnalysisPackage = {
  requirementId: "REQ-1",
  requirementTitle: "订单导出",
  issueId: "issue-1",
  trace: {
    present: true,
    source: "客户",
    materials: [],
    knowledge: [],
    stageDocs: [],
    feedback: null,
    directInputBy: null,
    note: null,
  },
  materials: [],
  knowledge: [],
  openQuestions: [],
  stageDocs: [],
  scope: { scope: [], exclusions: [], scopeRecorded: false, exclusionsRecorded: false, dispositions: {} },
  gaps: [],
};

const REQUIREMENT = {
  id: "REQ-1",
  issueId: "issue-1",
  title: "订单导出",
} as unknown as WorkbenchRequirement;

afterEach(() => cleanup());

describe("AnalysisSessionPanel degraded states", () => {
  it("shows a readable timeout notice with a retry entry instead of a bare 504", () => {
    const onRetry = vi.fn();
    const onRefresh = vi.fn();
    render(
      <AnalysisSessionPanel
        requirement={REQUIREMENT}
        comments={[]}
        timelineReady
        timelineRefetch={async () => ({})}
        pkg={PKG}
        turns={[
          { role: "user", text: "请拆分需求", turn: "t1" },
          { role: "assistant", text: "已完成拆分", turn: "t1", agentId: "agent-12345678" },
        ]}
        busy={false}
        unavailable={null}
        error={null}
        notice="仍在分析 / 助手已排队，可稍后回看。你的提问已保存，重试不会重复提交评论。"
        canRetry
        onRetry={onRetry}
        onRefresh={onRefresh}
        resolveAgentName={(id) => (id === "agent-12345678" ? "Architect" : null)}
        onSend={async () => {}}
      />,
    );

    expect(screen.getByText(/仍在分析 \/ 助手已排队，可稍后回看/)).toBeTruthy();
    expect(screen.getByText("Architect")).toBeTruthy();
    expect(screen.queryByText(/504/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "刷新会话" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows the queued/analyzing state while a request is in flight", () => {
    render(
      <AnalysisSessionPanel
        requirement={REQUIREMENT}
        comments={[]}
        timelineReady
        timelineRefetch={async () => ({})}
        pkg={PKG}
        turns={[]}
        busy
        unavailable={null}
        error={null}
        onSend={async () => {}}
      />,
    );
    expect(screen.getByText(/助手已排队，正在分析/)).toBeTruthy();
  });
});
