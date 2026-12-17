// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TimelineEntry } from "@multica/core/types";
import {
  requirementSnapshot,
  type ContractRecord,
  type OmacRequirementContext,
} from "@multica/custom-omac/model";
import type { Requirement } from "../delivery-control/model";
import { RequirementDetail } from "./requirement-detail";

const mocks = vi.hoisted(() => ({
  timeline: [] as TimelineEntry[],
  issue: { description: "原描述" } as { description: string | null },
  doc: { content: "# PRD", revision: 7 } as { content: string; revision: number },
  getIssue: vi.fn(),
  getDoc: vi.fn(),
  createComment: {
    mutateAsync: vi.fn(),
    isPending: false,
  },
  updateIssue: {
    mutateAsync: vi.fn(),
  },
  updateDoc: {
    mutateAsync: vi.fn(),
  },
}));

vi.mock("@multica/core/api", () => ({
  api: {
    getIssue: (...args: unknown[]) => mocks.getIssue(...args),
    getDoc: (...args: unknown[]) => mocks.getDoc(...args),
  },
}));

vi.mock("@multica/core/issues", () => ({
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["test-timeline", issueId],
    queryFn: () => Promise.resolve(mocks.timeline),
  }),
  useCreateComment: () => mocks.createComment,
  useUpdateIssue: () => mocks.updateIssue,
}));

vi.mock("@multica/core/docs", () => ({
  useUpdateDoc: () => mocks.updateDoc,
}));

const requirement: Requirement = {
  id: "REQ-0241",
  issueId: "issue-uuid-1",
  title: "跨端消息已读同步",
  group: "human",
  statusKey: "station_1",
  status: "需求调研",
  priority: "必达",
  specStatus: "clarifying",
  openQuestions: 2,
  slices: { done: 1, total: 3 },
  todos: [
    { kind: "gate", text: "G1 材料确认" },
    { kind: "question", text: "支付方式？", blocking: true },
    { kind: "question", text: "文案语气？", blocking: false },
  ],
  href: "/acme/requirements/collab/issue-uuid-1",
};

const contract: ContractRecord = {
  id: "contract-1",
  version: 2,
  wish: "实现需求",
  parentIssueId: "REQ-0241",
  attachments: [],
  openQuestions: [
    { id: "Q-1", question: "是否支持导出？", blocking: true, assumption: "", owner: "" },
  ],
  conflicts: [
    { id: "C-1", term: "订单", conflict: "与术语表不一致", blocking: false, resolution: "采用新定义" },
  ],
  createdAt: 20,
  contractPath: "/tmp/contract-1.json",
  execution: "not_configured",
  sync: "synced",
  tasks: [
    {
      id: "TASK-1",
      title: "实现同步",
      role: "Worker",
      deps: [],
      stage: "merge",
      acceptance: [],
      logs: [],
    },
    {
      id: "TASK-2",
      title: "验证同步",
      role: "Reviewer",
      deps: ["TASK-1"],
      stage: "exec",
      acceptance: [],
      logs: [],
    },
  ],
};

function timelineComment(overrides: Partial<TimelineEntry>): TimelineEntry {
  return {
    type: "comment",
    id: "comment-1",
    actor_type: "member",
    actor_id: "member-1",
    actor_name: "张三",
    created_at: "2026-12-16T08:00:00Z",
    content: "<!-- marker -->\n/note 请确认导出格式",
    ...overrides,
  };
}

function renderDetail(overrides: Partial<Parameters<typeof RequirementDetail>[0]> = {}) {
  const onChanged = vi.fn();
  const onSwitchWorkbench = vi.fn();
  const onOpenWorkbench = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <RequirementDetail
        requirement={requirement}
        contracts={[contract]}
        prd={{ id: "doc-1", title: "已读同步 PRD", content: "# PRD" }}
        workbench="docs"
        onChanged={onChanged}
        onSwitchWorkbench={onSwitchWorkbench}
        onOpenWorkbench={onOpenWorkbench}
        {...overrides}
      />
    </QueryClientProvider>,
  );
  return { onChanged, onSwitchWorkbench, onOpenWorkbench };
}

beforeEach(() => {
  mocks.timeline = [
    timelineComment({}),
    timelineComment({
      id: "comment-2",
      actor_type: "agent",
      actor_name: undefined,
      content: "Agent 已核对",
    }),
  ];
  mocks.issue = { description: "原描述" };
  mocks.doc = { content: "# PRD", revision: 7 };
  mocks.getIssue.mockReset().mockImplementation(() => Promise.resolve(mocks.issue));
  mocks.getDoc.mockReset().mockImplementation(() => Promise.resolve(mocks.doc));
  mocks.createComment = { mutateAsync: vi.fn().mockResolvedValue({}), isPending: false };
  mocks.updateIssue = { mutateAsync: vi.fn().mockResolvedValue({}) };
  mocks.updateDoc = { mutateAsync: vi.fn().mockResolvedValue({}) };
});

afterEach(() => {
  cleanup();
});

describe("RequirementDetail", () => {
  it("shows aggregated progress, requirement and blueprint signals, comments and workbench handoff", async () => {
    const { onOpenWorkbench } = renderDetail();

    expect(screen.getByRole("progressbar", { name: "进度" }).getAttribute("aria-valuenow")).toBe("40");
    expect(screen.getByText("40%")).toBeTruthy();
    expect(screen.getByText("子 Issue 1/3 · 合同任务 1/2")).toBeTruthy();
    expect(screen.getByText("支付方式？")).toBeTruthy();
    expect(screen.getByText("文案语气？")).toBeTruthy();
    expect(screen.getByText("v2 Q-1：是否支持导出？")).toBeTruthy();
    expect(screen.getByText("v2 C-1 订单：与术语表不一致")).toBeTruthy();

    expect(await screen.findByText("请确认导出格式")).toBeTruthy();
    expect(screen.getByText("张三")).toBeTruthy();
    expect(screen.getByText("Agent 已核对")).toBeTruthy();
    expect(screen.getByText("Agent")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "写回 Issue" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "写回 PRD" })).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "打开需求分析门禁" }));
    expect(onOpenWorkbench).toHaveBeenCalledWith("/acme/requirements/collab/issue-uuid-1");
  });

  it("changes detail actions with the workbench context", () => {
    const research = renderDetail({ workbench: "research" });
    expect(screen.getByRole("button", { name: "前往文档工作台分析" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开需求分析门禁" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "前往文档工作台分析" }));
    expect(research.onSwitchWorkbench).toHaveBeenCalledWith("docs");
    cleanup();

    const dev = renderDetail({ workbench: "dev" });
    expect(screen.getByRole("button", { name: "打开协同工作台完成交付" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "前往协同工作台完成业务验收" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "前往文档工作台分析" })).toBeNull();
    expect(dev.onSwitchWorkbench).not.toHaveBeenCalled();
  });

  it("validates, submits and reports comment failures", async () => {
    renderDetail();
    await screen.findByText("请确认导出格式");

    fireEvent.click(screen.getByRole("button", { name: "发表批注" }));
    expect(await screen.findByText("请输入批注内容。")).toBeTruthy();
    expect(mocks.createComment.mutateAsync).not.toHaveBeenCalled();

    const textarea = screen.getByLabelText("批注内容");
    fireEvent.change(textarea, { target: { value: " 已确认支付方式 " } });
    fireEvent.click(screen.getByRole("button", { name: "发表批注" }));
    await waitFor(() =>
      expect(mocks.createComment.mutateAsync).toHaveBeenCalledWith({ content: "已确认支付方式" }),
    );
    await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe(""));

    mocks.createComment.mutateAsync.mockRejectedValueOnce(new Error("offline"));
    fireEvent.change(textarea, { target: { value: "再次发送" } });
    fireEvent.click(screen.getByRole("button", { name: "发表批注" }));
    expect(await screen.findByText("批注发送失败：offline")).toBeTruthy();
  });

  it("writes a comment back to the requirement issue description", async () => {
    const { onChanged } = renderDetail();
    await screen.findByText("请确认导出格式");

    fireEvent.click(within(screen.getAllByRole("listitem").find((item) =>
      item.textContent?.includes("请确认导出格式"))!).getByRole("button", { name: "写回 Issue" }));

    await waitFor(() => expect(mocks.getIssue).toHaveBeenCalledWith("issue-uuid-1"));
    expect(mocks.updateIssue.mutateAsync).toHaveBeenCalledWith({
      id: "issue-uuid-1",
      description: "原描述\n\n## 采纳的批注\n\n- 请确认导出格式",
      description_base: "原描述",
    });
    expect(await screen.findByText("已写回需求 Issue")).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("writes a comment back to the linked PRD document", async () => {
    const { onChanged } = renderDetail();
    await screen.findByText("请确认导出格式");

    fireEvent.click(within(screen.getAllByRole("listitem").find((item) =>
      item.textContent?.includes("请确认导出格式"))!).getByRole("button", { name: "写回 PRD" }));

    await waitFor(() => expect(mocks.getDoc).toHaveBeenCalledWith("doc-1"));
    expect(mocks.updateDoc.mutateAsync).toHaveBeenCalledWith({
      id: "doc-1",
      baseRevision: 7,
      content: "# PRD\n\n## 采纳的批注\n\n- 请确认导出格式",
      message: "采纳需求批注",
    });
    expect(await screen.findByText("已写回 PRD")).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("reports unchanged content and write-back failures", async () => {
    mocks.doc = {
      content: "# PRD\n\n## 采纳的批注\n\n- 请确认导出格式",
      revision: 8,
    };
    renderDetail();
    await screen.findByText("请确认导出格式");
    const commentItem = () => within(screen.getAllByRole("listitem").find((item) =>
      item.textContent?.includes("请确认导出格式"))!);

    fireEvent.click(commentItem().getByRole("button", { name: "写回 PRD" }));
    expect(await screen.findByText("内容已存在于目标文档")).toBeTruthy();
    expect(mocks.updateDoc.mutateAsync).not.toHaveBeenCalled();

    mocks.updateIssue.mutateAsync.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(commentItem().getByRole("button", { name: "写回 Issue" }));
    expect(await screen.findByText("写回失败：denied")).toBeTruthy();
  });

  it("shows empty states and hides PRD write-back without a linked document", async () => {
    mocks.timeline = [];
    renderDetail({
      requirement: {
        ...requirement,
        slices: { done: 0, total: 0 },
        todos: [],
      },
      contracts: [],
      prd: null,
    });

    expect(screen.getByText("暂无子 Issue 或合同任务")).toBeTruthy();
    expect(screen.getByText("需求正文没有未决开放问题")).toBeTruthy();
    expect(screen.getByText("关联蓝图没有待确认问题")).toBeTruthy();
    expect(screen.getByText("尚未关联交付蓝图，暂无交付证据。")).toBeTruthy();
    expect(screen.getByText("未关联 PRD 文档")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "写回 PRD" })).toBeNull();
    expect(await screen.findByText("暂无批注，可在下方发表第一条澄清或回复。")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows delivery evidence cards and hands business acceptance to the workbench", () => {
    const evidenceContract: ContractRecord = {
      ...contract,
      tasks: [
        {
          ...contract.tasks[0]!,
          acceptance: [
            {
              text: "录屏与沙箱已提供",
              status: "passed",
              evidence:
                "录屏 https://demo.example.com/run.mp4 沙箱 https://sandbox.example.com/preview/app",
            },
          ],
        },
      ],
    };
    const { onOpenWorkbench } = renderDetail({
      requirement: { ...requirement, href: "/acme/requirements/collab/issue-uuid-1" },
      contracts: [evidenceContract],
      workbench: "dev",
    });

    expect(screen.getByText("交付证据与业务验收")).toBeTruthy();
    expect(screen.getByText("视频")).toBeTruthy();
    expect(screen.getByText("沙箱")).toBeTruthy();
    expect(screen.getAllByText("TASK-1 实现同步")).toHaveLength(2);
    expect(
      screen
        .getByRole("link", { name: "打开交付证据 https://demo.example.com/run.mp4" })
        .getAttribute("href"),
    ).toBe("https://demo.example.com/run.mp4");

    fireEvent.click(screen.getByRole("button", { name: "前往协同工作台完成业务验收" }));
    expect(onOpenWorkbench).toHaveBeenCalledWith("/acme/requirements/collab/issue-uuid-1");
  });

  it("shows the spec-changed banner when a linked snapshot differs from live context", () => {
    const sourceContext: OmacRequirementContext = {
      id: requirement.id,
      issueId: requirement.issueId,
      title: requirement.title,
      issueContent: "旧正文",
      prdContent: "# PRD",
      openQuestions: [],
    };
    const liveContext: OmacRequirementContext = {
      ...sourceContext,
      issueContent: "新正文",
    };
    const changedContract: ContractRecord = {
      ...contract,
      sourceRequirement: requirementSnapshot(sourceContext),
    };
    const { onSwitchWorkbench } = renderDetail({
      contracts: [changedContract],
      requirementContext: liveContext,
    });

    expect(screen.getByText("Spec 已变更，关联蓝图待研发确认")).toBeTruthy();
    expect(screen.getByText("变更范围：需求 Issue 正文")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "前往研发工作台确认变更" }));
    expect(onSwitchWorkbench).toHaveBeenCalledWith("dev");
  });

  it("shows the in-dev hint instead of the handoff button in the dev workbench", () => {
    const sourceContext: OmacRequirementContext = {
      id: requirement.id,
      issueId: requirement.issueId,
      title: requirement.title,
      issueContent: "旧正文",
      prdContent: "# PRD",
      openQuestions: [],
    };
    renderDetail({
      workbench: "dev",
      contracts: [{ ...contract, sourceRequirement: requirementSnapshot(sourceContext) }],
      requirementContext: { ...sourceContext, issueContent: "新正文" },
    });
    expect(screen.getByText("请在下方蓝图与任务中确认变更")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "前往研发工作台确认变更" })).toBeNull();
  });
});
