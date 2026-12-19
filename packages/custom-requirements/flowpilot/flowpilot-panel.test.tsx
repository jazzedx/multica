// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FlowpilotPanel } from "./flowpilot-panel";
import { FLOWPILOT_SNAPSHOT_PATH, FLOWPILOT_SYNC_PATH, flowpilotQueryKey } from "./model";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: (...args: unknown[]) => mocks.request(...args) },
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

const ACTIVE_SNAPSHOT = {
  active: true,
  issue_id: "issue-1",
  status: "biz_audit",
  labels: {
    needs_ui: true,
    needs_db_migration: false,
    biz_approved: false,
    need_human_help: false,
    milestone: "sprint-1",
  },
  breaker: { returns: 3, limit: 3, remaining: 0, tripped: true },
  acceptance_pack: {
    found: true,
    complete: true,
    comment_id: "c1",
    requirement: "REQ-014",
    branch: "feat/issue-14",
    preview_url: "https://preview.example.com",
    summary: "阈值校验",
    evidence: [{ text: "单测通过", checked: true }],
    guide: "确认后加 biz-approved",
  },
  batch: {
    milestone: "sprint-1",
    total: 2,
    ready: 1,
    released: 0,
    state: "waiting",
    waiting: [{ id: "issue-2", identifier: "#2", title: "第二条", status: "in_progress" }],
  },
  wakeups: [
    { key: "qa-review", agent: "QA", purpose: "输出验收包", status: "missing" },
    { key: "ued-design", agent: "UED", purpose: "补充规范", status: "active" },
  ],
};

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <FlowpilotPanel issueId="issue-1" />
    </QueryClientProvider>,
  );
}

describe("FlowpilotPanel", () => {
  beforeEach(() => {
    mocks.request.mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it("renders nothing outside the v1.1 workflow", async () => {
    mocks.request.mockResolvedValue({ active: false, issue_id: "issue-1", status: "todo" });
    renderPanel();
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(FLOWPILOT_SNAPSHOT_PATH("issue-1")));
    expect(screen.queryByText("流水线护栏")).toBeNull();
  });

  it("shows labels, breaker, acceptance pack, batch and wakeups", async () => {
    mocks.request.mockResolvedValue(ACTIVE_SNAPSHOT);
    renderPanel();
    expect(await screen.findAllByText("流水线护栏")).not.toHaveLength(0);
    expect(screen.getByText("需要 UED（needs-ui）")).toBeTruthy();
    expect(screen.getByText("Milestone：sprint-1")).toBeTruthy();
    expect(screen.getByText("Code Review 退回 3 / 3")).toBeTruthy();
    expect(screen.getByText("已达上限，Issue 已挂 need-human-help，等待人工介入")).toBeTruthy();
    expect(screen.getByText("验收包齐备")).toBeTruthy();
    expect(screen.getByText("关联需求：REQ-014")).toBeTruthy();
    expect(screen.getByText("已核验")).toBeTruthy();
    expect(screen.getByText("等待批次内其余任务就绪")).toBeTruthy();
    expect(screen.getByText("#2 第二条（in_progress）")).toBeTruthy();
    expect(screen.getByText("待补齐")).toBeTruthy();
    expect(screen.getByText("QA：输出验收包")).toBeTruthy();
  });

  it("syncs missing guardrails through the POST endpoint", async () => {
    mocks.request.mockImplementation((path: string) => {
      if (path === FLOWPILOT_SYNC_PATH("issue-1")) {
        return Promise.resolve({
          snapshot: {
            ...ACTIVE_SNAPSHOT,
            labels: { ...ACTIVE_SNAPSHOT.labels, need_human_help: true },
            wakeups: ACTIVE_SNAPSHOT.wakeups.map((wakeup) => ({ ...wakeup, status: "active" })),
          },
          created: ["qa-review"],
          attached_label: true,
          errors: [],
        });
      }
      return Promise.resolve(ACTIVE_SNAPSHOT);
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <FlowpilotPanel issueId="issue-1" />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", { name: "补齐护栏" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByText("护栏已更新：新建 1 条唤醒规则，已挂 need-human-help")).toBeTruthy(),
    );
    expect(mocks.request).toHaveBeenCalledWith(FLOWPILOT_SYNC_PATH("issue-1"), { method: "POST" });
    expect(client.getQueryData(flowpilotQueryKey("ws-1", "issue-1"))).toMatchObject({
      labels: { need_human_help: true },
    });
    expect(screen.getByText("需要人工介入（need-human-help）")).toBeTruthy();
  });
});
