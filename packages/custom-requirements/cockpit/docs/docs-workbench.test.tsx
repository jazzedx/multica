// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { Project } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { DRAFT_NEW_SESSION } from "@multica/core/chat";
import { DocsWorkbench, type DocsWorkbenchProps } from "./docs-workbench";
import { artifactSavedAtValue } from "./docs-artifact-panel-model";
import { TOUR_STORAGE_KEY } from "./guidance-model";
import { writeSessionDocsScenario } from "./scenario-model";

interface DocRecord {
  id: string;
  title: string;
  content: string;
  revision: number;
  folder_id?: string | null;
  updatedAt?: string;
}

interface DocVersionRecord {
  number: number;
  message: string;
  action: "create" | "edit" | "restore";
  createdAt: string;
  actionRef?: number;
  authorType?: string;
  authorId?: string;
  updatedAt?: string;
  contributors?: { type: string; id: string }[];
  docThreadId?: string | null;
  docThreadQuote?: string | null;
  taskId?: string | null;
  issueId?: string | null;
}

const mocks = vi.hoisted(() => ({
  catalogRaw: null as unknown,
  docs: {} as Record<string, DocRecord>,
  docSeq: 0,
  timelineComments: [] as {
    type: string;
    content: string;
    created_at: string;
    actor_name?: string;
    actor_type?: string;
    actor_id?: string;
  }[],
  issueDescription: "" as string,
  gateError: null as unknown,
  gateRequest: null as { issueId: string; gateId: string; note?: string; architectureChanged?: boolean } | null,
  precheckReport: null as unknown,
  precheckError: null as unknown,
  precheckRequests: [] as { issueId: string; gateId: string }[],
  decisionRequest: null as {
    issueId: string;
    gateId: string;
    itemId: string;
    optionId: string;
  } | null,
  decisionError: null as unknown,
  onDecision: null as ((body: Record<string, unknown>) => void) | null,
  createdIssueInput: null as unknown,
  onSelectRequirement: vi.fn(),
  onChanged: vi.fn(),
  onOpenWorkbench: vi.fn(),
  onOpenResearchWorkbench: vi.fn(),
  chatController: {
    activeSessionId: null as string | null,
    activeAgent: null as { id: string; name: string } | null,
    availableAgents: [] as { id: string; name: string }[],
    currentSession: null as { id?: string; title?: string } | null,
    messages: [] as {
      id?: string;
      role: "user" | "assistant";
      content: string;
      failure_reason?: string | null;
      message_kind?: string | null;
    }[],
    pendingTaskId: null as string | null,
    hasMessages: false as boolean,
    handleNewChat: vi.fn(),
    handleStartNewChat: vi.fn(),
    setSelectedAgentId: vi.fn(),
    insertIntoDraft: vi.fn(),
  },
  chatStore: {
    activeSessionId: null as string | null,
    drafts: {} as Record<string, string>,
    clearInputDraft: vi.fn((sessionId: string) => {
      delete mocks.chatStore.drafts[sessionId];
    }),
    setActiveSession: vi.fn((id: string | null) => {
      mocks.chatStore.activeSessionId = id;
      mocks.chatController.activeSessionId = id;
    }),
  },
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
  createDoc: vi.fn(),
  createComment: vi.fn(),
  createIssue: vi.fn(),
  updateIssue: vi.fn(),
  request: vi.fn(),
  labels: [] as unknown[],
  properties: [] as unknown[],
  workflows: [] as unknown[],
  projectDetail: null as unknown,
  changesEntries: {} as Record<string, unknown>,
  assistantReply: { available: true, reply: "" } as unknown,
  assistantReplies: [] as unknown[],
  assistantRequests: [] as unknown[],
  assistantError: null as unknown,
  docVersion: null as { content: string; revision?: number } | null,
  docVersionByNumber: {} as Record<number, { content: string; revision?: number } | null>,
  docVersionErrors: {} as Record<number, unknown>,
  docVersions: {} as Record<string, DocVersionRecord[]>,
  docVersionsErrors: [] as string[],
  docVersionsErrorValues: {} as Record<string, unknown>,
  persistGateComment: false,
  timelineError: null as unknown,
  issueDetailError: null as unknown,
  childrenByParents: {} as Record<string, unknown[]>,
  childrenByParentsError: null as unknown,
  childProgress: {} as Record<string, { done: number; total: number }>,
}));

vi.mock("@multica/views/chat/components/use-chat-controller", () => ({
  useChatController: () => mocks.chatController,
}));

vi.mock("@multica/core/chat", () => ({
  DRAFT_NEW_SESSION: "__new__",
  useChatStore: {
    getState: () => mocks.chatStore,
  },
}));

vi.mock("../../pipeline-console/chat-surface", () => ({
  ChatSessionsRail: () => (
    <div data-chat-sessions-rail>
      <div data-new-conversation />
    </div>
  ),
  ChatSurface: ({
    collapsed,
    collapsedLabel,
    collapsedExpandLabel,
    onExpandCollapsed,
    beforeInput,
    emptyState,
    placeholder,
  }: {
    collapsed?: boolean;
    collapsedLabel?: (count: number) => string;
    collapsedExpandLabel?: string;
    onExpandCollapsed?: () => void;
    beforeInput?: React.ReactNode;
    emptyState?: React.ReactNode;
    placeholder?: string;
  }) => (
    <div
      data-chat-surface
      data-chat-collapsed={collapsed ? "true" : "false"}
      data-chat-placeholder={placeholder}
    >
      {beforeInput}
      {collapsed ? (
        <div data-chat-collapsed-notice>
          {collapsedLabel ? collapsedLabel(2) : "已折叠"}
          {onExpandCollapsed ? (
            <button type="button" data-expand-chat onClick={onExpandCollapsed}>
              {collapsedExpandLabel ?? "展开"}
            </button>
          ) : null}
        </div>
      ) : (
        (emptyState ?? <div data-chat-empty-state />)
      )}
    </div>
  ),
}));

vi.mock("@multica/core/docs", () => ({
  useCreateDoc: () => ({ mutateAsync: mocks.createDoc }),
  useUpdateDoc: () => ({ mutateAsync: mocks.updateDoc }),
  docDetailOptions: (wsId: string, id: string) => ({
    queryKey: ["test-doc-detail", wsId, id],
    queryFn: () => mocks.getDoc(id),
  }),
  docCommentsOptions: (wsId: string, id: string) => ({
    queryKey: ["test-doc-comments", wsId, id],
    queryFn: async () => [],
  }),
  docVersionsOptions: (wsId: string, id: string) => ({
    queryKey: ["test-doc-versions", wsId, id],
    queryFn: async () => {
      if (Object.prototype.hasOwnProperty.call(mocks.docVersionsErrorValues, id)) {
        throw mocks.docVersionsErrorValues[id];
      }
      if (mocks.docVersionsErrors.includes(id)) throw new Error("版本历史读取失败");
      return mocks.docVersions[id] ?? [];
    },
  }),
  docVersionOptions: (wsId: string, id: string, number: number) => ({
    queryKey: ["test-doc-version", wsId, id, number],
    queryFn: async () => {
      if (Object.prototype.hasOwnProperty.call(mocks.docVersionErrors, number)) {
        throw mocks.docVersionErrors[number];
      }
      return Object.prototype.hasOwnProperty.call(mocks.docVersionByNumber, number)
        ? mocks.docVersionByNumber[number]
        : mocks.docVersion;
    },
  }),
  isDocNotFound: (error: unknown) =>
    (error as { status?: number } | null)?.status === 404,
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (path: string, init?: { method?: string; body?: string }) =>
      mocks.request(path, init),
    getDoc: (id: string) => mocks.getDoc(id),
  },
}));

vi.mock("@multica/core/issues", () => ({
  useCreateIssue: () => ({ mutateAsync: mocks.createIssue }),
  useCreateComment: () => ({ mutateAsync: mocks.createComment }),
  useUpdateIssue: () => ({ mutateAsync: mocks.updateIssue }),
  issueDetailOptions: (wsId: string, issueId: string) => ({
    queryKey: ["test-issue-detail", wsId, issueId],
    queryFn: async () => {
      if (mocks.issueDetailError) throw mocks.issueDetailError;
      return { id: issueId, description: mocks.issueDescription };
    },
  }),
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["test-timeline", issueId],
    queryFn: async () => {
      if (mocks.timelineError) throw mocks.timelineError;
      return mocks.timelineComments;
    },
  }),
  childrenByParentsOptions: (
    _wsId: string,
    parentIds: readonly string[],
    qc: { setQueryData: (key: readonly unknown[], data: unknown) => void },
  ) => ({
    queryKey: ["test-children-by-parents", [...parentIds].sort()],
    queryFn: async () => {
      if (mocks.childrenByParentsError) throw mocks.childrenByParentsError;
      const grouped = new Map<string, unknown[]>();
      for (const [parentId, children] of Object.entries(mocks.childrenByParents)) {
        if (parentIds.includes(parentId)) {
          grouped.set(parentId, children);
          qc.setQueryData(["test-children", parentId], children);
        }
      }
      return grouped;
    },
    enabled: parentIds.length > 0,
  }),
  childIssueProgressOptions: () => ({
    queryKey: ["test-child-progress"],
    queryFn: async () => new Map(Object.entries(mocks.childProgress)),
    initialData: new Map(Object.entries(mocks.childProgress)),
  }),
}));

vi.mock("@multica/core/issue-workflows", () => ({
  issueWorkflowListOptions: () => ({
    queryKey: ["test-workflows"],
    queryFn: async () => mocks.workflows,
    initialData: mocks.workflows,
  }),
  workflowMiddleKeys: () => ["station_1", "station_2", "station_3", "station_4", "station_5", "station_6"],
}));

vi.mock("@multica/core/labels/queries", () => ({
  labelListOptions: () => ({
    queryKey: ["test-labels"],
    queryFn: async () => mocks.labels,
    initialData: mocks.labels,
  }),
}));

vi.mock("@multica/core/properties/queries", () => ({
  propertyListOptions: () => ({
    queryKey: ["test-properties"],
    queryFn: async () => mocks.properties,
    initialData: mocks.properties,
  }),
}));

vi.mock("@multica/core/projects/queries", () => ({
  projectDetailOptions: () => ({
    queryKey: ["test-project-detail"],
    queryFn: async () => mocks.projectDetail,
    initialData: mocks.projectDetail,
  }),
}));

const PROJECT: Project = {
  id: "p1",
  workspace_id: "ws-1",
  title: "项目一",
  visibility: "workspace",
  description: null,
  icon: null,
  status: "planned",
  priority: "none",
  lead_type: null,
  lead_id: null,
  start_date: null,
  due_date: null,
  created_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z",
  issue_count: 0,
  done_count: 0,
  resource_count: 0,
};

function requirementRow(overrides: Partial<WorkbenchRequirement> & { id: string }): WorkbenchRequirement {
  return {
    title: "需求",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "draft",
    approvedGates: [],
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${overrides.id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: `/acme/requirements/collab/issue-${overrides.id}`,
    ...overrides,
  };
}

const ROWS: readonly WorkbenchRequirement[] = [
  requirementRow({
    id: "REQ-0241",
    title: "跨端消息已读同步",
    statusKey: "station_1",
    status: "需求调研",
  }),
  requirementRow({
    id: "REQ-0239",
    title: "PRD 规则矩阵",
    statusKey: "station_3",
    status: "PRD 定稿",
    priority: "期望",
  }),
];

function baseCatalogRaw() {
  return {
    project_id: "p1",
    project_name: "项目一",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: { id: "folder-root", title: "项目知识库", exists: true },
      project_folder: { id: "folder-project", title: "项目一" },
      folders: {
        materials: { id: "folder-materials", title: "01 原始素材" },
        knowledge: { id: "folder-knowledge", title: "02 业务知识" },
        stages: { id: "folder-stages", title: "03 阶段文档" },
        archive: { id: "folder-archive", title: "04 复盘归档" },
      },
      index_doc: { id: "doc-index", title: "索引", revision: 1 },
    },
    materials: [{ doc_id: "doc-mat", doc_title: "M-001 访谈", material_id: "M-001", name: "访谈纪要" }],
    knowledge: [
      {
        key: "biz",
        title: "业务流程",
        prefix: "BIZ",
        documents: [{ id: "doc-biz", title: "业务流程知识", revision: 3 }],
        entries: [
          {
            id: "BIZ-001",
            title: "门店补货流程",
            content: "店长提交补货单",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [{ id: "doc-oq", title: "待确认问题", revision: 2 }],
        entries: [
          {
            id: "OQ-001",
            title: "支付方式？",
            content: "待业务确认",
            source: "需求：REQ-0241",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
    ],
    stage_docs: [
      {
        doc_id: "doc-prd",
        doc_title: "REQ-0241 PRD",
        revision: 2,
        category: "PRD",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v2",
        source_knowledge_ids: ["BIZ-001"],
      },
      {
        doc_id: "doc-ued",
        doc_title: "REQ-0241 UED",
        revision: 1,
        category: "UED",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v1",
        source_knowledge_ids: [],
      },
    ],
    archive_docs: [],
    validation_issues: [],
  };
}

function studioCatalogRaw() {
  const base = baseCatalogRaw();
  return {
    ...base,
    knowledge: [
      {
        key: "business_process",
        title: "业务流程",
        prefix: "BP",
        documents: [{ id: "doc-bp", title: "业务流程", revision: 1 }],
        entries: [
          {
            id: "BP-001",
            title: "超期退货特批流程",
            content: "提交特批申请后进入区域总经理审批",
            flow_steps: "提交申请 → 区域总经理审批 → 财务复核",
            flow_exception: "金额超限退回",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
        ],
      },
      {
        key: "business_rule",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
        entries: [
          {
            id: "BR-004",
            title: "超期退货特批限额",
            content: "超期 VIP 客户金额 ≤ 5000 元可特批",
            condition: "超期",
            action: "金额 ≤ 5000 可特批",
            exception: "超过 5000 拒绝",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
          {
            id: "BR-005",
            title: "超期 30 天禁用",
            content: "超期超过 30 天禁止申请",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
    ],
  };
}

function studioDocs(): Record<string, DocRecord> {
  const docs = baseDocs();
  docs["doc-prd"] = {
    id: "doc-prd",
    title: "SPEC-01 逆向退货业务规格书",
    revision: 2,
    content: [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：PRD",
      "- 状态/版本说明：v1.2",
      "- 来源知识条目：BR-004",
      "",
      "## 正文",
      "",
      "### REQ-001 超期退货特批申请",
      "- 优先级：P0",
      "- 关联规则：BR-004、BP-001",
      "- 说明：超期 VIP 客户可申请特批",
      "- 字段：",
      "  - 申请金额 | 数值输入 | 必填，>0 | BR-004",
      "- 交互规则：",
      "  - IF 申请金额 > 5000 -> 禁用提交按钮；提示：超期金额超限",
      "- 验收标准：",
      "  - 输入 6000 元时按钮置灰并提示超期金额超限",
      "",
    ].join("\n"),
  };
  docs["doc-ued"] = {
    id: "doc-ued",
    title: "UED-01 超期退货特批交互原型",
    revision: 1,
    content:
      "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：UED\n- 状态/版本说明：v1\n- 来源知识条目：BR-004\n\n## 正文\n\n## REQ-001 超期退货特批申请\n- 字段：申请金额\n",
  };
  return docs;
}

function baseDocs(): Record<string, DocRecord> {
  return {
    "doc-prd": {
      id: "doc-prd",
      title: "REQ-0241 PRD",
      revision: 2,
      content:
        "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：PRD\n- 状态/版本说明：v2\n- 来源知识条目：BIZ-001\n\n## 正文\n\n### REQ-001 登录\n- 优先级：P0\n- 业务规则：验证码登录\n- 验收标准：输入正确验证码可登录\n",
    },
    "doc-ued": {
      id: "doc-ued",
      title: "REQ-0241 UED",
      revision: 1,
      content:
        "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：UED\n- 状态/版本说明：v1\n- 来源知识条目：无\n\n## 正文\n\n## 列表页\n- 筛选\n",
    },
    "doc-biz": {
      id: "doc-biz",
      title: "业务流程知识",
      revision: 3,
      content:
        "# 业务流程知识\n\n### BIZ-001 门店补货流程\n- 标题：门店补货流程\n- 内容：店长提交补货单\n- 来源：素材：M-001\n- 关联需求：REQ-0241\n- 状态：待确认\n",
    },
    "doc-oq": {
      id: "doc-oq",
      title: "待确认问题",
      revision: 2,
      content:
        "# 待确认问题\n\n### OQ-001 支付方式？\n- 标题：支付方式？\n- 内容：待业务确认\n- 来源：需求：REQ-0241\n- 关联需求：REQ-0241\n- 状态：待确认\n",
    },
  };
}

let lastRenderedSelectedId: string | null = null;

function stage6CatalogRaw() {
  const base = baseCatalogRaw();
  return {
    ...base,
    knowledge: [
      ...base.knowledge,
      {
        key: "metrics",
        title: "业务指标",
        prefix: "M",
        documents: [],
        entries: [
          {
            id: "M-04",
            title: "超期判定口径",
            content: "订单超期按自然日计算",
            source: "素材：M-001",
            related_requirements: [],
            status: "待确认",
          },
        ],
      },
    ],
  };
}

function stage6Docs() {
  const docs = baseDocs();
  docs["doc-prd"] = {
    id: "doc-prd",
    title: "REQ-0241 PRD",
    revision: 2,
    updatedAt: "2026-12-19T08:00:00Z",
    content: [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：PRD",
      "- 状态/版本说明：v2",
      "",
      "## 正文",
      "",
      "### 超期退货特批申请",
      "- 规则：R-08 超期金额超过 5000 时禁用提交",
      "- 验收标准：FR-02 输入 6000 元时按钮置灰",
    ].join("\n"),
  };
  return docs;
}

function renderWorkbench(
  overrides: Partial<DocsWorkbenchProps> = {},
  options: { openContext?: boolean } = {},
) {
  lastRenderedSelectedId = overrides.selected?.id ?? null;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const props: DocsWorkbenchProps = {
    wsId: "ws-1",
    project: PROJECT,
    requirements: ROWS,
    selected: null,
    prd: null,
    onSelectRequirement: mocks.onSelectRequirement,
    onChanged: mocks.onChanged,
    onOpenWorkbench: mocks.onOpenWorkbench,
    onOpenResearchWorkbench: mocks.onOpenResearchWorkbench,
    ...overrides,
  };
  const build = () => (
    <QueryClientProvider client={client}>
      <DocsWorkbench {...props} />
    </QueryClientProvider>
  );
  const result = render(build());
  const rerenderWith = (next: Partial<DocsWorkbenchProps>) => {
    Object.assign(props, next);
    result.rerender(build());
  };
  if (options.openContext !== false) openContext();
  return { ...result, rerenderWith };
}

function openSecondary(id: "history" | "knowledge" | "pending" | "workshop") {
  const entry = document.querySelector(`[data-secondary-entry="${id}"]`) as HTMLElement | null;
  if (entry) fireEvent.click(entry);
}

function openCategory(id: string) {
  if (id === "pending" || id === "knowledge" || id === "workshop") {
    openSecondary(id);
    return;
  }
  openSecondary("history");
  const filter = document.querySelector(`[data-index-filter="${id}"]`) as HTMLElement | null;
  if (filter) fireEvent.click(filter);
}

function categoryButton(id: string) {
  if (id === "pending" || id === "knowledge" || id === "workshop") {
    return document.querySelector(`[data-secondary-entry="${id}"]`) as HTMLElement | null;
  }
  openSecondary("history");
  const filter = document.querySelector(`[data-index-filter="${id}"]`) as HTMLElement | null;
  if (filter) fireEvent.click(filter);
  return document.querySelector(`[data-index-filter="${id}"]`) as HTMLElement | null;
}

function openHome() {
  const back = document.querySelector("[data-return-to-chat]") as HTMLElement | null;
  if (back) {
    fireEvent.click(back);
    return;
  }
  const button = document.querySelector("[data-new-conversation]") as HTMLElement | null;
  if (button) fireEvent.click(button);
}

function openPending() {
  openCategory("pending");
}

function openContext() {
  if (document.querySelector("[data-context-panel]")) return;
  const toggle = document.querySelector("[data-context-toggle]") as HTMLElement | null;
  if (toggle) fireEvent.click(toggle);
}

function openWorkshop() {
  if (document.querySelector('[data-work-workspace="workshop"]')) return;
  openHome();
  const quick = document.querySelector('[data-quick-action="workshop"]') as HTMLElement | null;
  if (quick) fireEvent.click(quick);
  openContext();
}

function openStudio() {
  if (document.querySelector('[data-work-workspace="studio"]')) return;
  openHome();
  const focusEntry = () =>
    document.querySelector("[data-focus-review-enter]") as HTMLElement | null;
  if (!focusEntry()) {
    const currentEpic = document.querySelector("[data-current-epic]") as HTMLElement | null;
    if (currentEpic) fireEvent.click(currentEpic);
    const preferred = lastRenderedSelectedId
      ? (document.querySelector(
          `[data-epic-picker-row="${lastRenderedSelectedId}"]`,
        ) as HTMLElement | null)
      : null;
    const row =
      preferred ?? (document.querySelector("[data-epic-picker-row]") as HTMLElement | null);
    if (row) fireEvent.click(row);
  }
  const entry = focusEntry();
  if (entry) fireEvent.click(entry);
  openContext();
}

function openStageLibrary() {
  openCategory("stage-docs");
  const enter = document.querySelector('[data-index-open-library="stage-docs"]') as HTMLElement | null;
  if (enter) fireEvent.click(enter);
}

function openKnowledgeLibrary() {
  openCategory("knowledge");
  const enter = document.querySelector('[data-index-open-library="knowledge"]') as HTMLElement | null;
  if (enter) fireEvent.click(enter);
}

function openManualStudio() {
  if (!document.querySelector('[data-work-workspace="studio"]')) openStudio();
  fireEvent.click(document.querySelector('[data-studio-mode="manual"]') as HTMLElement);
}

beforeEach(() => {
  mocks.catalogRaw = baseCatalogRaw();
  mocks.docs = baseDocs();
  mocks.docSeq = 0;
  mocks.timelineComments = [
    { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
  ];
  mocks.issueDescription =
    "支持列表导出。\n\n## 来源追溯\n\n- 来源：客户\n- 素材：M-001\n- 知识条目：BIZ-001、OQ-001";
  mocks.gateError = null;
  mocks.gateRequest = null;
  mocks.precheckReport = null;
  mocks.precheckError = null;
  mocks.precheckRequests = [];
  mocks.decisionRequest = null;
  mocks.decisionError = null;
  mocks.onDecision = null;
  mocks.createdIssueInput = null;
  mocks.changesEntries = {};
  mocks.assistantReply = { available: true, reply: "建议补充超期 >30 天禁用逻辑" };
  mocks.assistantReplies = [];
  mocks.assistantRequests = [];
  mocks.assistantError = null;
  mocks.docVersion = null;
  mocks.docVersionByNumber = {};
  mocks.docVersionErrors = {};
  mocks.docVersions = {};
  mocks.docVersionsErrors = [];
  mocks.docVersionsErrorValues = {};
  mocks.persistGateComment = false;
  mocks.timelineError = null;
  mocks.issueDetailError = null;
  mocks.onSelectRequirement.mockReset();
  mocks.onChanged.mockReset();
  mocks.onOpenWorkbench.mockReset();
  mocks.onOpenResearchWorkbench.mockReset();
  mocks.getDoc.mockReset();
  mocks.getDoc.mockImplementation(async (id: string) => {
    const doc = mocks.docs[id];
    if (!doc) throw new Error(`doc not found: ${id}`);
    return doc;
  });
  mocks.updateDoc.mockReset();
  mocks.updateDoc.mockImplementation(
    async ({
      id,
      content,
      baseRevision,
      action,
      actionRef,
      message,
    }: {
      id: string;
      content?: string;
      baseRevision: number;
      action?: "edit" | "restore";
      actionRef?: number;
      message?: string;
    }) => {
      const current = mocks.docs[id] ?? {
        id,
        title: id,
        content: content ?? "",
        revision: baseRevision,
      };
      let nextContent =
        typeof content === "string"
          ? content
          : action === "restore" && typeof actionRef === "number"
            ? (mocks.docVersionByNumber[actionRef]?.content ?? current.content)
            : current.content;
      if (action === "restore" && typeof actionRef === "number") {
        const source = mocks.docVersionByNumber[actionRef];
        if (source && typeof source.content === "string") nextContent = source.content;
      }
      const nextRevision = baseRevision + 1;
      const next: DocRecord = { ...current, content: nextContent, revision: nextRevision };
      mocks.docs[id] = next;
      const existing = mocks.docVersions[id] ?? [];
      mocks.docVersions[id] = [
        {
          number: nextRevision,
          message: message ?? "",
          action: action === "restore" ? "restore" : "edit",
          createdAt: new Date().toISOString(),
          authorType: "member",
          authorId: "current-user",
          ...(action === "restore" && typeof actionRef === "number" ? { actionRef } : {}),
        },
        ...existing,
      ];
      return next;
    },
  );
  mocks.createDoc.mockReset();
  mocks.createDoc.mockImplementation(
    async ({ title, content, folderId }: { title: string; content: string; folderId: string }) => {
      mocks.docSeq += 1;
      const doc: DocRecord = {
        id: `doc-created-${mocks.docSeq}`,
        title,
        content,
        revision: 1,
        folder_id: folderId,
      };
      mocks.docs[doc.id] = doc;
      return doc;
    },
  );
  mocks.createComment.mockReset();
  mocks.createComment.mockImplementation(async ({ content }: { content: string }) => {
    mocks.timelineComments = [
      ...mocks.timelineComments,
      { type: "comment", content, created_at: "2026-12-17T00:00:00Z" },
    ];
    return { id: `comment-${mocks.timelineComments.length}`, content };
  });
  mocks.createIssue.mockReset();
  mocks.createIssue.mockImplementation(async (input: unknown) => {
    mocks.createdIssueInput = input;
    return { id: "issue-new", identifier: "REQ-0242" };
  });
  mocks.updateIssue.mockReset();
  mocks.updateIssue.mockImplementation(async () => ({}));
  mocks.request.mockReset();
  mocks.request.mockImplementation(
    async (path: string, init?: { method?: string; body?: string }) => {
      if (path.endsWith("/knowledge-base/changes")) {
        return { project_id: "p1", entries: mocks.changesEntries };
      }
      if (path.endsWith("/knowledge-base")) return mocks.catalogRaw;
      if (path === "/api/workbench/assistant") {
        if (mocks.assistantError) throw mocks.assistantError;
        mocks.assistantRequests.push(init?.body ? JSON.parse(init.body) : {});
        if (mocks.assistantReplies.length > 0) return mocks.assistantReplies.shift();
        return mocks.assistantReply;
      }
      if (path === "/api/requirements/gate-precheck") {
        const body = init?.body ? JSON.parse(init.body) : {};
        mocks.precheckRequests.push(body);
        if (mocks.precheckError) throw mocks.precheckError;
        if (mocks.precheckReport) {
          return {
            available: true,
            degraded: false,
            reason: "",
            retryable: false,
            report: {
              ...(mocks.precheckReport as Record<string, unknown>),
              available: true,
              degraded: false,
              gateId: body.gateId,
            },
            clarificationProblems: [],
            description: "",
          };
        }
        return {
          available: false,
          degraded: true,
          reason: "AI 预检暂不可用",
          retryable: true,
          report: null,
          clarificationProblems: [],
          description: "",
        };
      }
      if (path === "/api/requirements/gate-decision") {
        if (mocks.decisionError) throw mocks.decisionError;
        const body = init?.body ? JSON.parse(init.body) : {};
        mocks.decisionRequest = body;
        mocks.onDecision?.(body);
        return {
          issueId: body.issueId,
          gateId: body.gateId,
          itemId: body.itemId,
          optionId: body.optionId,
          optionLabel: "",
          question: "",
          commentId: "comment-decision",
          comment: "",
        };
      }
      if (path === "/api/requirements/gate") {
        if (mocks.gateError) throw mocks.gateError;
        const body = init?.body ? JSON.parse(init.body) : {};
        mocks.gateRequest = body;
        if (mocks.persistGateComment) {
          const note =
            typeof body.note === "string" && body.note.trim() ? `\n\n${body.note.trim()}` : "";
          mocks.timelineComments = [
            ...mocks.timelineComments,
            {
              type: "comment",
              content: `/note\n<!-- pipeline:gate gate=${body.gateId} -->\n\n人工门禁已通过。${note}`,
              created_at: "2026-12-18T03:00:00Z",
            },
          ];
        }
        if (body.gateId === "gate_5") {
          const contractDoc = Object.values(mocks.docs).find((doc) =>
            doc.title.startsWith("契约与决策 - "),
          );
          const archDoc = Object.values(mocks.docs).find((doc) =>
            doc.title.startsWith("4A 架构基线"),
          );
          mocks.timelineComments = [
            ...mocks.timelineComments,
            {
              type: "comment",
              content: "/note\n<!-- pipeline:gate gate=gate_5 -->",
              created_at: "2026-12-18T02:00:00Z",
            },
          ];
          return {
            issueId: body.issueId,
            gateId: "gate_5",
            gateTitle: "契约确认",
            approvedGates: ["gate_2", "gate_3", "gate_4", "gate_5"],
            recordedDocuments: [
              { kind: "PRD", docId: "doc-prd", title: "PRD - REQ-0241 跨端消息已读同步", revision: 2 },
              { kind: "UED", docId: "doc-ued", title: "UED - REQ-0241 跨端消息已读同步", revision: 2 },
              ...(contractDoc
                ? [
                    {
                      kind: "契约",
                      docId: contractDoc.id,
                      title: contractDoc.title,
                      revision: contractDoc.revision,
                    },
                  ]
                : []),
              ...(archDoc
                ? [
                    {
                      kind: "4A 架构",
                      docId: archDoc.id,
                      title: archDoc.title,
                      revision: archDoc.revision,
                    },
                  ]
                : []),
            ],
            comment: "/note\n<!-- pipeline:gate gate=gate_5 -->",
          };
        }
        return {
          issueId: body.issueId,
          gateId: body.gateId,
          gateTitle: body.gateId === "gate_4" ? "设计确认" : "PRD 确认",
          approvedGates: ["gate_2", body.gateId],
          recordedDocuments: [
            { kind: "prd", docId: "doc-prd", title: "REQ-0241 PRD", revision: 2 },
          ],
          comment: "/note\n<!-- pipeline:gate gate=gate_3 -->",
        };
      }
      throw new Error(`unexpected request ${path}`);
    },
  );
  mocks.labels = [
    { id: "label-req", name: "需求" },
    { id: "label-src-customer", name: "来源:客户" },
  ];
  mocks.properties = [
    {
      id: "prop-req-type",
      name: "需求类型",
      config: { options: [{ id: "opt-standard", name: "标准" }, { id: "opt-light", name: "轻量" }] },
    },
    {
      id: "prop-start",
      name: "起始阶段",
      config: { options: [{ id: "opt-research", name: "调研" }, { id: "opt-analysis", name: "分析" }] },
    },
  ];
  mocks.workflows = [{ id: "wf-1", is_default: true, steps: [] }];
  mocks.projectDetail = { id: "p1", workflow_id: "wf-1" };
  mocks.chatController.activeSessionId = null;
  mocks.chatController.activeAgent = null;
  mocks.chatController.availableAgents = [];
  mocks.chatController.currentSession = null;
  mocks.chatController.messages = [];
  mocks.chatController.pendingTaskId = null;
  mocks.chatController.hasMessages = false;
  mocks.chatStore.activeSessionId = null;
  mocks.chatStore.drafts = {};
  mocks.chatStore.clearInputDraft.mockClear();
  mocks.chatStore.setActiveSession.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("MULT-262 docs view deep-link", () => {
  it("lands in the selected requirement analysis session when initialView is review", async () => {
    mocks.timelineComments = [];
    const { container } = renderWorkbench({ selected: ROWS[0]!, initialView: "review" });

    await screen.findByRole("region", { name: "分析会话" });
    expect(container.querySelector('[data-focus-review="true"]')).toBeTruthy();
    expect(await screen.findByRole("region", { name: "范围确认卡" })).toBeTruthy();
  });

  it("keeps the docs home view when initialView is absent", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });

    expect(container.querySelector("[data-docs-workbench]")).toBeTruthy();
    expect(container.querySelector('[data-focus-review="true"]')).toBeNull();
    expect(screen.queryByRole("region", { name: "分析会话" })).toBeNull();
  });

  it("enters focus review when the selected row arrives late", async () => {
    const { container, rerenderWith } = renderWorkbench({
      requirements: ROWS,
      selected: null,
      initialView: "review",
    });
    expect(container.querySelector('[data-focus-review="true"]')).toBeNull();
    expect(container.querySelector("[data-docs-workbench]")).toBeTruthy();

    rerenderWith({ selected: ROWS[0]! });
    await screen.findByRole("region", { name: "分析会话" });
    expect(container.querySelector('[data-focus-review="true"]')).toBeTruthy();
  });

  it("does not force focus review again after the user exits and switches requirement", async () => {
    const { container, rerenderWith } = renderWorkbench({
      selected: ROWS[0]!,
      initialView: "review",
    });
    await screen.findByRole("region", { name: "分析会话" });

    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-focus-review="true"]')).toBeNull());

    rerenderWith({ selected: ROWS[1]! });
    await waitFor(() => expect(container.querySelector("[data-docs-workbench]")).toBeTruthy());
    expect(container.querySelector('[data-focus-review="true"]')).toBeNull();
    expect(screen.queryByRole("region", { name: "分析会话" })).toBeNull();
  });
});

describe("MULT-291 docs workbench entry session reset", () => {
  it("lands on a new empty conversation when entering and resets again on refresh", async () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
    mocks.chatController.activeSessionId = "s-history";
    mocks.chatStore.activeSessionId = "s-history";
    mocks.chatStore.drafts[DRAFT_NEW_SESSION] = "未发送草稿";

    const first = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() => expect(first.container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    expect(mocks.chatStore.activeSessionId).toBeNull();
    expect(mocks.chatController.activeSessionId).toBeNull();
    expect(mocks.chatStore.setActiveSession).toHaveBeenCalledWith(null);
    expect(mocks.chatStore.clearInputDraft).toHaveBeenCalledWith(DRAFT_NEW_SESSION);
    expect(mocks.chatStore.drafts[DRAFT_NEW_SESSION]).toBeUndefined();
    expect(first.container.querySelector("[data-docs-empty-state]")).toBeTruthy();
    expect(
      Array.from(first.container.querySelectorAll("[data-scenario-starter]")).map((node) =>
        node.getAttribute("data-scenario-starter"),
      ),
    ).toEqual(["prd", "spec", "research", "meeting", "split"]);
    expect(first.container.querySelector("[data-scenario-label]")?.textContent).toBe("写需求文档");
    first.unmount();

    // Refresh / remount behaves like a fresh entry.
    mocks.chatController.activeSessionId = "s-history";
    mocks.chatStore.activeSessionId = "s-history";
    mocks.chatStore.drafts[DRAFT_NEW_SESSION] = "再次未发送";
    mocks.chatStore.setActiveSession.mockClear();
    mocks.chatStore.clearInputDraft.mockClear();

    const second = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() =>
      expect(second.container.querySelector("[data-docs-chat-shell]")).toBeTruthy(),
    );
    expect(mocks.chatController.activeSessionId).toBeNull();
    expect(mocks.chatStore.drafts[DRAFT_NEW_SESSION]).toBeUndefined();
    expect(second.container.querySelector("[data-docs-empty-state]")).toBeTruthy();
  });

  it("does not reset the session when entering directly with initialView review", async () => {
    mocks.chatController.activeSessionId = "s-review";
    mocks.chatStore.activeSessionId = "s-review";
    mocks.chatStore.drafts[DRAFT_NEW_SESSION] = "保留草稿";
    const { container } = renderWorkbench(
      { selected: ROWS[0]!, initialView: "review" },
      { openContext: false },
    );
    await waitFor(() => expect(container.querySelector('[data-focus-review="true"]')).toBeTruthy());
    expect(mocks.chatController.activeSessionId).toBe("s-review");
    expect(mocks.chatStore.activeSessionId).toBe("s-review");
    expect(mocks.chatStore.drafts[DRAFT_NEW_SESSION]).toBe("保留草稿");
    expect(mocks.chatStore.clearInputDraft).not.toHaveBeenCalled();
    expect(mocks.chatStore.setActiveSession).not.toHaveBeenCalled();
  });

  it("keeps the open session across internal secondary-view round trips", async () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    mocks.chatController.activeSessionId = "s-keep";
    mocks.chatStore.activeSessionId = "s-keep";

    fireEvent.click(container.querySelector('[data-secondary-entry="history"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeNull());
    mocks.chatStore.clearInputDraft.mockClear();
    mocks.chatStore.setActiveSession.mockClear();

    fireEvent.click(container.querySelector("[data-return-to-chat]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    expect(mocks.chatController.activeSessionId).toBe("s-keep");
    expect(mocks.chatStore.setActiveSession).not.toHaveBeenCalled();
    expect(mocks.chatStore.clearInputDraft).not.toHaveBeenCalled();
  });

  it("keeps explicit scenario and requirement entry parameters while starting a new conversation", async () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
    mocks.chatController.activeSessionId = "s-old";
    mocks.chatStore.activeSessionId = "s-old";
    const { container } = renderWorkbench(
      {
        selected: ROWS[0]!,
        initialScenario: "research",
        deliverableRequirementIds: ["REQ-0241"],
      },
      { openContext: false },
    );
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    await waitFor(() =>
      expect(container.querySelector("[data-scenario-label]")?.textContent).toBe("调研整理"),
    );
    expect(mocks.chatController.activeSessionId).toBeNull();
    expect(container.querySelector("[data-deliverable-context]")?.textContent).toContain("REQ-0241");
    expect(container.querySelector("[data-docs-empty-state]")).toBeTruthy();
  });
});

describe("DocsWorkbench four zones", () => {
  it("shows PRD matrix and UED slots, and advances gates in G2→G5 order recording revisions", async () => {
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    await screen.findByRole("region", { name: "逐需求分析" });
    expect(await screen.findByText("REQ-001")).toBeTruthy();
    expect(await screen.findByText("登录")).toBeTruthy();
    expect(await screen.findByText("列表页")).toBeTruthy();
    expect(screen.getByText("筛选")).toBeTruthy();

    const approve = await screen.findByRole("button", { name: "通过 PRD 确认，记录 2 项风险" });
    fireEvent.click(approve);

    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    const gateCall = mocks.request.mock.calls.find(
      (call) => call[0] === "/api/requirements/gate",
    );
    expect(gateCall?.[1]).toMatchObject({ method: "POST" });
    const gateBody = JSON.parse(String((gateCall?.[1] as { body?: string }).body ?? "{}")) as {
      issueId: string;
      gateId: string;
      note?: string;
    };
    expect(gateBody.issueId).toBe("issue-REQ-0241");
    expect(gateBody.gateId).toBe("gate_3");
    expect(gateBody.note).toContain("PRD 确认风险签认（2 项）");
    expect(gateBody.note).toContain("BIZ-001");
    expect(gateBody.note).toContain("OQ-001");
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({
        id: "issue-REQ-0241",
        status: "gate_3",
        suppress_run: true,
      }),
    );
    expect(await screen.findByText(/revision=2/)).toBeTruthy();
    expect(mocks.onChanged).toHaveBeenCalled();
  });

  it("shows problems returned by a blocked gate", async () => {
    mocks.gateError = Object.assign(new Error("blocked"), {
      body: { code: "requirement_gate_blocked", problems: ["PRD 还没有 REQ 规则条目"] },
    });
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const approve = await screen.findByRole("button", { name: "通过 PRD 确认，记录 2 项风险" });
    fireEvent.click(approve);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("门禁记录失败");
    expect(alert.textContent).toContain("PRD 还没有 REQ 规则条目");
    expect(mocks.updateIssue).not.toHaveBeenCalled();
  });

  it("registers an analysis artifact on the requirement timeline", async () => {
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const prdCard = await screen.findByRole("article", { name: "PRD" });
    expect(within(prdCard).getByText("未登记")).toBeTruthy();
    fireEvent.click(within(prdCard).getByRole("button", { name: "登记到需求" }));

    await waitFor(() => expect(mocks.createComment).toHaveBeenCalled());
    const artifactCall = mocks.createComment.mock.calls.find((call) =>
      String((call[0] as { content?: string }).content ?? "").includes(
        "<!-- pipeline:artifact stage=station_3 kind=prd -->",
      ),
    );
    expect(artifactCall).toBeTruthy();
    const arg = artifactCall?.[0] as { content: string };
    expect(arg.content).toContain("<!-- pipeline:artifact stage=station_3 kind=prd -->");
    expect(arg.content).toContain("[REQ-0241 PRD](mention://doc/doc-prd)");
    await waitFor(() => expect(within(prdCard).getAllByText("已登记").length).toBeGreaterThan(0));
    expect(within(prdCard).getByText("已登记到需求")).toBeTruthy();
    expect(mocks.onChanged).toHaveBeenCalled();
  });

  it("creates and edits stage docs in 03 阶段文档 and appends knowledge references", async () => {
    const { container } = renderWorkbench();
    openStageLibrary();

    fireEvent.click(await screen.findByRole("button", { name: "新建阶段文档" }));
    const form = screen.getByRole("form", { name: "新建阶段文档表单" });
    fireEvent.change(within(form).getByLabelText("文档标题"), {
      target: { value: "新 PRD 文档" },
    });
    fireEvent.change(within(form).getByLabelText("文档类型"), { target: { value: "UED" } });
    fireEvent.change(within(form).getByLabelText("关联需求"), {
      target: { value: "REQ-0241、REQ-0239" },
    });
    fireEvent.change(within(form).getByLabelText("正文"), { target: { value: "新正文内容" } });
    fireEvent.click(within(form).getByRole("button", { name: "创建阶段文档" }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
    };
    expect(created.title).toBe("新 PRD 文档");
    expect(created.folderId).toBe("folder-stages");
    expect(created.content).toContain("- 项目：项目一");
    expect(created.content).toContain("- 关联需求：REQ-0241、REQ-0239");
    expect(created.content).toContain("- 文档类型：UED");
    expect(created.content).toContain("新正文内容");

    await waitFor(() =>
      expect(container.querySelector('[data-doc="doc-prd"]')?.getAttribute("aria-pressed")).toBe("true"),
    );
    const editor = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: `${editor.value}\n新增一行` } });
    fireEvent.click(screen.getByRole("button", { name: "保存文档" }));

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const edit = mocks.updateDoc.mock.calls[0]?.[0] as {
      id: string;
      baseRevision: number;
      content: string;
      message: string;
    };
    expect(edit.id).toBe("doc-prd");
    expect(edit.baseRevision).toBe(2);
    expect(edit.content).toContain("新增一行");
    expect(edit.message).toBe("docs workbench edit");
    expect(await screen.findByText("文档已保存")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("选择要引用的知识条目"), {
      target: { value: "OQ-001" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加引用" }));

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const ref = mocks.updateDoc.mock.calls[1]?.[0] as { id: string; content: string; baseRevision: number };
    expect(ref.id).toBe("doc-prd");
    expect(ref.baseRevision).toBe(3);
    expect(ref.content).toContain("- 来源知识条目：BIZ-001、OQ-001");
    expect(await screen.findByText("已追加知识条目引用")).toBeTruthy();
  });

  it("shows library knowledge entries read-only and jumps to the research workbench", async () => {
    const { container } = renderWorkbench();
    openKnowledgeLibrary();

    expect(await screen.findByRole("button", { name: "去调研工作台处理" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新增知识条目" })).toBeNull();
    fireEvent.click(container.querySelector('[data-knowledge-category="oq"]')!);
    await waitFor(() => expect(container.querySelector('[data-entry="OQ-001"]')).toBeTruthy());
    const oq = container.querySelector('[data-entry="OQ-001"]') as HTMLElement;
    expect(oq.textContent).toContain("来源：需求：REQ-0241");
    expect(oq.textContent).toContain("待确认");
    expect(screen.queryByRole("button", { name: /编辑条目/ })).toBeNull();
    expect(screen.queryByRole("form", { name: "知识条目表单" })).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();

    fireEvent.click(oq.querySelector('[data-knowledge-research="OQ-001"]') as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "OQ-001",
      categoryKey: "oq",
    });
    fireEvent.click(container.querySelector("[data-knowledge-open-research]") as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenLastCalledWith({
      entryId: null,
      categoryKey: "oq",
    });
  });

  it("shows analysis knowledge references read-only and jumps to the research workbench", async () => {
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const section = await screen.findByRole("region", { name: "分析知识引用" });
    expect(within(section).queryByRole("form")).toBeNull();
    expect(within(section).queryByLabelText("条目内容")).toBeNull();
    expect(section.textContent).toContain("BIZ-001");
    const jump = section.querySelector('[data-knowledge-research="BIZ-001"]') as HTMLElement;
    expect(jump).toBeTruthy();
    fireEvent.click(jump);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BIZ-001",
      categoryKey: "biz",
    });
    fireEvent.click(section.querySelector("[data-knowledge-research-category]") as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenLastCalledWith({ categoryKey: null });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it("offers a new-candidate jump in the requirement selection area when no requirement is selected", async () => {
    const { container } = renderWorkbench({ requirements: [], selected: null });
    openStageLibrary();
    fireEvent.click(container.querySelector('[data-focus-review-work="studio"]') as HTMLElement);
    const hint = await waitFor(() => {
      const node = container.querySelector("[data-studio-choose-requirement]") as HTMLElement | null;
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(hint.textContent).toContain("新建候选需求");
    fireEvent.click(hint.querySelector("[data-studio-new-candidate]") as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ zone: "output" });
    expect(mocks.createIssue).not.toHaveBeenCalled();
  });

  it("auto-creates the analysis session, renders the package and completes G2 through the confirmation card", async () => {
    mocks.timelineComments = [];
    mocks.issueDescription = [
      "支持列表导出。",
      "",
      "## 来源追溯",
      "",
      "- 来源：客户",
      "- 素材：M-001",
      "- 知识条目：BIZ-001、OQ-001",
      "",
      "## 范围",
      "",
      "- 列表导出",
      "",
      "## 排除项",
      "",
      "- 导入",
    ].join("\n");
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/knowledge-base/changes")) {
          return { project_id: "p1", entries: {} };
        }
        if (path.endsWith("/knowledge-base")) return mocks.catalogRaw;
        if (path === "/api/workbench/assistant") {
          return {
            available: true,
            reply: "建议将 OQ-001 关闭。",
            scopeDraft: ["列表导出"],
            exclusionDraft: ["导入"],
            oqSuggestions: [{ id: "OQ-001", decision: "关闭", owner: "张三" }],
          };
        }
        if (path === "/api/requirements/gate") {
          const body = init?.body ? JSON.parse(init.body) : {};
          mocks.gateRequest = body;
          return {
            issueId: body.issueId,
            gateId: body.gateId,
            gateTitle: "范围确认",
            approvedGates: ["gate_2"],
            recordedDocuments: [],
            comment: "/note\n<!-- pipeline:gate gate=gate_2 -->",
          };
        }
        throw new Error(`unexpected request ${path}`);
      },
    );

    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    await screen.findByRole("region", { name: "分析会话" });
    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- analysis:session requirement=REQ-0241 -->",
          ),
        ),
      ).toBe(true),
    );
    expect(container.querySelector('[data-analysis-material="M-001"]')).toBeTruthy();
    expect(container.querySelector('[data-analysis-knowledge="BIZ-001"]')).toBeTruthy();
    expect(container.querySelector('[data-analysis-oq="OQ-001"]')).toBeTruthy();
    expect(container.querySelector('[data-analysis-stage-doc="doc-prd"]')).toBeTruthy();
    expect(container.querySelector('[data-analysis-gap="unconfirmed_knowledge"]')).toBeTruthy();
    expect(container.querySelector('[data-analysis-gap="unresolved_oq"]')).toBeTruthy();

    const input = screen.getByLabelText("向分析助手提问") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "范围是否包含导出？" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("建议将 OQ-001 关闭。")).toBeTruthy();
    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes("role=assistant"),
        ),
      ).toBe(true),
    );

    const card = await screen.findByRole("region", { name: "范围确认卡" });
    await waitFor(() =>
      expect(within(card).getByLabelText("OQ-001 处理方式")).toBeTruthy(),
    );
    fireEvent.change(within(card).getByLabelText("OQ-001 处理方式"), {
      target: { value: "关闭" },
    });
    fireEvent.change(within(card).getByLabelText("OQ-001 责任人"), {
      target: { value: "张三" },
    });
    fireEvent.change(within(card).getByLabelText("BIZ-001 处理方式"), {
      target: { value: "豁免" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "通过范围确认" }));

    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest?.gateId).toBe("gate_2");
    expect(mocks.gateRequest?.note).toContain("范围确认：");
    expect(mocks.gateRequest?.note).toContain("OQ-001 关闭（张三）");
    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- analysis:decision requirement=REQ-0241 -->",
          ),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({
        id: "issue-REQ-0241",
        status: "gate_2",
        suppress_run: true,
      }),
    );
  });

  it("shows structured G2 precheck problems from a blocked gate and the assistant unavailable state", async () => {
    mocks.timelineComments = [];
    mocks.issueDescription = "没有来源追溯";
    mocks.assistantReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    mocks.gateError = Object.assign(new Error("blocked"), {
      body: {
        code: "requirement_gate_blocked",
        problems: [
          "范围确认预检：需求正文缺少「## 来源追溯」",
          "范围确认预检：缺少范围说明",
        ],
      },
    });

    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const input = await screen.findByLabelText("向分析助手提问");
    fireEvent.change(input, { target: { value: "怎么补充范围？" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByText(/助手不可用：服务端未配置模型，助手不可用/)).toBeTruthy();
    const assistantComments = mocks.createComment.mock.calls.filter((call) =>
      String((call[0] as { content?: string }).content ?? "").includes("role=assistant"),
    );
    expect(assistantComments).toHaveLength(0);

    const card = await screen.findByRole("region", { name: "范围确认卡" });
    expect(within(card).getByText("范围确认预检：缺少范围说明")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "通过范围确认" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("门禁记录失败");
    expect(alert.textContent).toContain("范围确认预检：需求正文缺少「## 来源追溯」");
    expect(mocks.updateIssue).not.toHaveBeenCalled();
  });
});

function g3CatalogRaw(stageDocs: unknown[] = []) {
  const base = baseCatalogRaw();
  return {
    ...base,
    knowledge: [
      ...base.knowledge,
      {
        key: "br",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
        entries: [
          {
            id: "BR-001",
            title: "超期退货特批限额",
            content: "超期 VIP 客户金额不超过 5000 元可特批",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
        ],
      },
    ],
    stage_docs: stageDocs,
  };
}

const G3_DESCRIPTION = [
  "支持列表导出。",
  "",
  "## 来源追溯",
  "",
  "- 来源：客户",
  "- 素材：M-001",
  "- 知识条目：BIZ-001、BR-001、OQ-001",
  "",
  "## 范围",
  "",
  "- 列表导出",
  "",
  "## 排除项",
  "",
  "- 导入",
].join("\n");

const G3_BROKEN_PRD = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：v1",
  "- 来源知识条目：BR-001",
  "",
  "## 正文",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P0",
  "- 关联规则：XX-999",
  "- 业务规则：导出仅限已审批订单",
  "",
].join("\n");

const G3_VALID_PRD = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：v1",
  "- 来源知识条目：BR-001",
  "",
  "## 正文",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P1",
  "- 关联规则：BR-001",
  "- 验收标准：",
  "  - 导出列表仅包含已审批订单",
  "",
].join("\n");

function g3StageDocDoc(revision = 2, content = G3_BROKEN_PRD): DocRecord {
  return {
    id: "doc-prd",
    title: "PRD - REQ-0241 跨端消息已读同步",
    revision,
    content,
  };
}

const G3_STAGE_DOCS = [
  {
    doc_id: "doc-prd",
    doc_title: "PRD - REQ-0241 跨端消息已读同步",
    revision: 2,
    category: "PRD",
    project: "项目一",
    related_requirements: ["REQ-0241"],
    version_note: "v1",
    source_knowledge_ids: ["BR-001"],
  },
];

describe("G3 PRD generation and confirmation card", () => {
  it("auto-generates a PRD draft, auto-registers the artifact and approves G3 from the card", async () => {
    mocks.catalogRaw = g3CatalogRaw();
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
      message: string;
    };
    expect(created.title).toBe("PRD - REQ-0241 跨端消息已读同步");
    expect(created.folderId).toBe("folder-stages");
    expect(created.message).toBe("AI 生成 PRD 草稿");
    expect(created.content).toContain("- 项目：项目一");
    expect(created.content).toContain("- 关联需求：REQ-0241");
    expect(created.content).toContain("- 文档类型：PRD");
    expect(created.content).toContain("- 生成方式：AI 草稿");
    expect(created.content).toContain("- 来源知识条目：");
    expect(created.content).toContain("BR-001");
    expect(created.content).toContain("### REQ-001 列表导出");
    expect(created.content).toContain("- 验收标准：");

    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- pipeline:artifact stage=station_3 kind=prd -->",
          ),
        ),
      ).toBe(true),
    );
    const artifactCall = mocks.createComment.mock.calls.find((call) =>
      String((call[0] as { content?: string }).content ?? "").includes(
        "<!-- pipeline:artifact stage=station_3 kind=prd -->",
      ),
    );
    expect((artifactCall?.[0] as { content: string }).content).toContain(
      "[PRD - REQ-0241 跨端消息已读同步](mention://doc/doc-created-1)",
    );

    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    await waitFor(() =>
      expect(within(card).getByText("PRD - REQ-0241 跨端消息已读同步")).toBeTruthy(),
    );
    expect(card.querySelector('[data-prd-revision="1"]')).toBeTruthy();
    await waitFor(() =>
      expect(card.querySelector('[data-prd-metric="reqCount"]')?.textContent).toContain("1"),
    );
    expect(card.querySelector('[data-prd-metric="acceptance"]')?.textContent).toContain("1/1");
    expect(card.querySelector('[data-prd-metric="rules"]')?.textContent).toContain("1/1（100%）");
    expect(card.textContent).toContain("OQ-001");
    expect(card.querySelector('[data-prd-diff-summary]')?.textContent).toContain(
      "首个版本，无上一版差异",
    );
    expect(within(card).getByText("PRD 确认预检通过，可提交人工确认。")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "通过 PRD 确认，记录 2 项风险" }));
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest).toMatchObject({
      issueId: "issue-REQ-0241",
      gateId: "gate_3",
    });
    expect(mocks.gateRequest?.note).toContain("PRD 确认风险签认（2 项）");
    expect(mocks.gateRequest?.note).toContain("BIZ-001");
    expect(mocks.gateRequest?.note).toContain("OQ-001");
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({
        id: "issue-REQ-0241",
        status: "gate_3",
        suppress_run: true,
      }),
    );
  });

  it("shows precheck problems, blocks G3 and refreshes the card after direct PRD edits", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_BROKEN_PRD) };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    await waitFor(() =>
      expect(card.querySelector('[data-prd-problems]')?.textContent).toContain(
        "REQ-001 缺少可验证验收标准",
      ),
    );
    const problems = card.querySelector('[data-prd-problems]')?.textContent ?? "";
    expect(problems).toContain("PRD 确认预检：REQ-001 引用了不存在的资产 XX-999");
    expect(problems).toContain("PRD 确认预检：已确认规则 BR-001 未被 PRD 覆盖");
    expect(card.querySelector('[data-prd-metric="acceptance"]')?.textContent).toContain("0/1");
    expect(card.querySelector('[data-prd-metric="rules"]')?.textContent).toContain("0/1（0%）");
    const approve = within(card).getByRole("button", {
      name: "通过 PRD 确认，记录 2 项风险",
    }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);

    const prdCard = await screen.findByRole("article", { name: "PRD" });
    const editor = within(prdCard).getByLabelText("文档正文") as HTMLTextAreaElement;
    const fixed = [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：PRD",
      "- 状态/版本说明：v1",
      "- 来源知识条目：BR-001",
      "",
      "## 正文",
      "",
      "### REQ-001 列表导出",
      "- 优先级：P1",
      "- 关联规则：BR-001",
      "- 验收标准：",
      "  - 导出列表仅包含已审批订单及特批记录",
      "",
    ].join("\n");
    fireEvent.change(editor, { target: { value: fixed } });
    fireEvent.click(within(prdCard).getByRole("button", { name: "保存文档" }));

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    expect((mocks.updateDoc.mock.calls[0]?.[0] as { baseRevision: number }).baseRevision).toBe(2);
    await waitFor(() => expect(card.querySelector('[data-prd-revision="3"]')).toBeTruthy());
    await waitFor(() =>
      expect(within(card).getByText("PRD 确认预检通过，可提交人工确认。")).toBeTruthy(),
    );
    expect(
      (
        within(card).getByRole("button", {
          name: "通过 PRD 确认，记录 2 项风险",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("auto-repairs one round of missing acceptance and uncovered rules", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_BROKEN_PRD) };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    const repairButton = await within(card).findByRole("button", { name: "自动修订" });
    fireEvent.click(repairButton);

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const repaired = mocks.updateDoc.mock.calls[0]?.[0] as {
      baseRevision: number;
      content: string;
      message: string;
    };
    expect(repaired.baseRevision).toBe(2);
    expect(repaired.message).toBe("PRD 自动修订");
    expect(repaired.content).toContain("- 关联规则：XX-999、BR-001");
    expect(repaired.content).toContain("- 验收标准：");

    await waitFor(() => expect(card.querySelector('[data-prd-revision="3"]')).toBeTruthy());
    await waitFor(() =>
      expect(card.querySelector('[data-prd-problems]')?.textContent).toContain(
        "PRD 确认预检：REQ-001 引用了不存在的资产 XX-999",
      ),
    );
    const problems = card.querySelector('[data-prd-problems]')?.textContent ?? "";
    expect(problems).not.toContain("缺少可验证验收标准");
    expect(problems).not.toContain("BR-001 未被 PRD 覆盖");
    expect(
      (within(card).getByRole("button", { name: "已自动修订（1 轮）" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("continues modifying through a reviewable diff and never overwrites a concurrent human edit", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_VALID_PRD) };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    await within(card).findByText("PRD 确认预检通过，可提交人工确认。");
    fireEvent.change(within(card).getByLabelText("修改意见"), {
      target: { value: "补充超期禁用规则 BR-001" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "继续修改" }));

    await waitFor(() =>
      expect(card.querySelector('[data-prd-diff-summary]')?.textContent).toContain(
        "新增 REQ-002",
      ),
    );
    expect(card.textContent).toContain("待应用修订差异（基于 revision 2）");
    expect(mocks.request).toHaveBeenCalledWith(
      "/api/workbench/assistant",
      expect.objectContaining({ method: "POST" }),
    );

    // A human edited the PRD while the revision draft was pending.
    mocks.docs["doc-prd"] = g3StageDocDoc(
      3,
      `${G3_VALID_PRD.trimEnd()}\n- 说明：人工补充要求\n`,
    );
    mocks.updateDoc.mockImplementationOnce(async () => {
      throw Object.assign(new Error("revision conflict"), {
        status: 409,
        body: { code: "revision_conflict" },
      });
    });
    fireEvent.click(within(card).getByRole("button", { name: "应用修订并重新预检" }));

    await waitFor(() =>
      expect(card.querySelector("[data-prd-diff]")?.textContent).toContain(
        "检测到 PRD 已被人工编辑（最新 revision 3）",
      ),
    );
    expect(card.textContent).toContain("待应用修订差异（基于 revision 3）");
    await waitFor(() => expect(card.querySelector('[data-prd-revision="3"]')).toBeTruthy());

    fireEvent.click(within(card).getByRole("button", { name: "应用修订并重新预检" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const second = mocks.updateDoc.mock.calls[1]?.[0] as {
      baseRevision: number;
      content: string;
    };
    expect(second.baseRevision).toBe(3);
    expect(second.content).toContain("人工补充要求");
    expect(second.content).toContain("修订：补充超期禁用规则 BR-001");
    await waitFor(() => expect(card.querySelector('[data-prd-revision="4"]')).toBeTruthy());
    expect(await within(card).findByText("PRD 修订已应用并生成新 revision。")).toBeTruthy();
  });
});

const G4_DESCRIPTION = G3_DESCRIPTION;

const G4_PRD_CONTENT = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：PRD",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "",
  "## 正文",
  "",
  "### REQ-001 列表导出",
  "- 优先级：P1",
  "- 关联规则：BR-001",
  "- 字段：",
  "  - 导出范围 | 下拉选择 | 必填；选项：全部、已审批 | BR-001",
  "- 交互规则：",
  "  - IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
  "- 验收标准：",
  "  - 导出列表仅包含已审批订单",
  "",
].join("\n");

const G4_UED_HEADER = [
  "- 项目：项目一",
  "- 关联需求：REQ-0241",
  "- 文档类型：UED",
  "- 状态/版本说明：AI 草稿",
  "- 来源知识条目：BR-001",
  "- 来源 REQ：REQ-001",
];

function g4UedContent(options: {
  upstreamRevision?: number;
  loading?: string;
  includeBoundary?: boolean;
} = {}): string {
  const lines = [
    ...G4_UED_HEADER,
    `- 上游 revision：PRD doc-prd@${options.upstreamRevision ?? 2}`,
    "- 生成方式：AI 草稿",
    "",
    "## 正文",
    "",
    "## REQ-001 列表导出",
    "- 字段：导出范围（下拉选择，必填；选项：全部、已审批） 关联 BR-001",
    "- 交互：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
    "- 验收：导出列表仅包含已审批订单",
    "- 状态覆盖：",
    "  - 正常：导出列表仅包含已审批订单",
    "  - 空状态：必填项为空时阻止提交并提示必填：导出范围",
    `  - 加载中：${options.loading ?? "提交处理中禁用提交按钮并展示加载态，防止重复提交"}`,
    "  - 异常：触发拦截时按交互规则提示：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
  ];
  if (options.includeBoundary !== false) {
    lines.push("  - 边界：按字段校验约束拦截：导出范围（必填；选项：全部、已审批）");
  }
  lines.push("");
  return lines.join("\n");
}

function g4PrdDoc(revision = 2): DocRecord {
  return {
    id: "doc-prd",
    title: "PRD - REQ-0241 跨端消息已读同步",
    revision,
    content: G4_PRD_CONTENT,
  };
}

function g4UedDoc(
  revision = 2,
  content = g4UedContent(),
): DocRecord {
  return {
    id: "doc-ued",
    title: "UED - REQ-0241 跨端消息已读同步",
    revision,
    content,
  };
}

function g4StageDocs(includeUed: boolean, prdRevision = 2): unknown[] {
  const docs: unknown[] = [
    {
      doc_id: "doc-prd",
      doc_title: "PRD - REQ-0241 跨端消息已读同步",
      revision: prdRevision,
      category: "PRD",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿",
      source_knowledge_ids: ["BR-001"],
    },
  ];
  if (includeUed) {
    docs.push({
      doc_id: "doc-ued",
      doc_title: "UED - REQ-0241 跨端消息已读同步",
      revision: 2,
      category: "UED",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿",
      source_knowledge_ids: ["BR-001"],
    });
  }
  return docs;
}

const G4_GATE_COMMENTS = [
  { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
  { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_3 -->", created_at: "2026-12-17T00:00:00Z" },
];

describe("G4 UED generation and confirmation card", () => {
  it("auto-generates a UED draft after G3, auto-registers the artifact and approves G4", async () => {
    mocks.catalogRaw = g3CatalogRaw(g4StageDocs(false));
    mocks.docs = { ...baseDocs(), "doc-prd": g4PrdDoc(2) };
    mocks.timelineComments = [...G4_GATE_COMMENTS];
    mocks.issueDescription = G4_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
      message: string;
    };
    expect(created.title).toBe("UED - REQ-0241 跨端消息已读同步");
    expect(created.folderId).toBe("folder-stages");
    expect(created.message).toBe("AI 生成 UED 草稿");
    expect(created.content).toContain("- 项目：项目一");
    expect(created.content).toContain("- 关联需求：REQ-0241");
    expect(created.content).toContain("- 文档类型：UED");
    expect(created.content).toContain("- 来源 REQ：REQ-001");
    expect(created.content).toContain("- 上游 revision：PRD doc-prd@2");
    expect(created.content).toContain("- 生成方式：AI 草稿");
    expect(created.content).toContain("## REQ-001 列表导出");
    expect(created.content).toContain("- 字段：导出范围（下拉选择，必填；选项：全部、已审批） 关联 BR-001");
    expect(created.content).toContain(
      "- 交互：IF 导出范围 == 0 -> 禁用提交按钮；提示：请选择导出范围",
    );
    expect(created.content).toContain("- 状态覆盖：");
    expect(created.content).toContain("  - 加载中：");

    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- pipeline:artifact stage=station_4 kind=ued -->",
          ),
        ),
      ).toBe(true),
    );
    const artifactCall = mocks.createComment.mock.calls.find((call) =>
      String((call[0] as { content?: string }).content ?? "").includes(
        "<!-- pipeline:artifact stage=station_4 kind=ued -->",
      ),
    );
    expect((artifactCall?.[0] as { content: string }).content).toContain(
      "[UED - REQ-0241 跨端消息已读同步](mention://doc/doc-created-1)",
    );

    const card = await screen.findByRole("region", { name: "设计确认卡" });
    await waitFor(() =>
      expect(within(card).getByText("UED - REQ-0241 跨端消息已读同步")).toBeTruthy(),
    );
    expect(card.querySelector('[data-ued-revision="1"]')).toBeTruthy();
    await waitFor(() =>
      expect(card.querySelector('[data-ued-metric="req"]')?.textContent).toContain("1/1"),
    );
    expect(card.querySelector('[data-ued-metric="states"]')?.textContent).toContain("5/5");
    expect(card.querySelector('[data-ued-metric="pending"]')?.textContent).toContain("0");
    expect(card.querySelector('[data-ued-upstream]')?.getAttribute("data-ued-upstream-revision")).toBe(
      "2",
    );
    expect(card.textContent).toContain("UED 依据 PRD revision 2");
    expect(card.querySelector('[data-ued-diff-summary]')?.textContent).toContain(
      "首个版本，无上一版差异",
    );
    expect(within(card).getByText("设计确认预检通过，可提交人工确认。")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "通过设计确认" }));
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest).toEqual({ issueId: "issue-REQ-0241", gateId: "gate_4" });
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({
        id: "issue-REQ-0241",
        status: "gate_4",
        suppress_run: true,
      }),
    );
  });

  it("shows G4 precheck problems, blocks G4 and refreshes the card after direct UED edits", async () => {
    mocks.catalogRaw = g3CatalogRaw(g4StageDocs(true));
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": g4PrdDoc(2),
      "doc-ued": g4UedDoc(
        2,
        g4UedContent({ loading: "待补充", includeBoundary: false }),
      ),
    };
    mocks.timelineComments = [...G4_GATE_COMMENTS];
    mocks.issueDescription = G4_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const card = await screen.findByRole("region", { name: "设计确认卡" });
    await waitFor(() =>
      expect(card.querySelector('[data-ued-problems]')?.textContent).toContain(
        "设计确认预检：REQ-001 状态「加载中」待补充",
      ),
    );
    const problems = card.querySelector('[data-ued-problems]')?.textContent ?? "";
    expect(problems).toContain("设计确认预检：REQ-001 缺少状态「边界」");
    expect(card.querySelector('[data-ued-metric="pending"]')?.textContent).toContain("1");
    expect(card.querySelector('[data-ued-pending]')?.textContent).toContain("REQ-001 加载中");
    const approve = within(card).getByRole("button", { name: "通过设计确认" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);

    const uedCard = await screen.findByRole("article", { name: "UED" });
    const editor = await within(uedCard).findByLabelText("文档正文");
    fireEvent.change(editor, { target: { value: g4UedContent() } });
    fireEvent.click(within(uedCard).getByRole("button", { name: "保存文档" }));

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    expect((mocks.updateDoc.mock.calls[0]?.[0] as { baseRevision: number }).baseRevision).toBe(2);
    await waitFor(() => expect(card.querySelector('[data-ued-revision="3"]')).toBeTruthy());
    await waitFor(() =>
      expect(within(card).getByText("设计确认预检通过，可提交人工确认。")).toBeTruthy(),
    );
    expect(
      (within(card).getByRole("button", { name: "通过设计确认" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("continues modifying UED through a reviewable diff and never overwrites a concurrent human edit", async () => {
    mocks.catalogRaw = g3CatalogRaw(g4StageDocs(true));
    mocks.docs = { ...baseDocs(), "doc-prd": g4PrdDoc(2), "doc-ued": g4UedDoc(2) };
    mocks.timelineComments = [...G4_GATE_COMMENTS];
    mocks.issueDescription = G4_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const card = await screen.findByRole("region", { name: "设计确认卡" });
    await within(card).findByText("设计确认预检通过，可提交人工确认。");
    fireEvent.change(within(card).getByLabelText("修改意见"), {
      target: { value: "REQ-001 加载中状态：提交时展示加载提示并禁用按钮" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "继续修改" }));

    await waitFor(() =>
      expect(card.querySelector('[data-ued-diff-summary]')?.textContent).toContain(
        "修改 REQ-001",
      ),
    );
    expect(card.textContent).toContain("待应用修订差异（基于 revision 2）");
    expect(mocks.request).toHaveBeenCalledWith(
      "/api/workbench/assistant",
      expect.objectContaining({ method: "POST" }),
    );

    mocks.docs["doc-ued"] = g4UedDoc(
      3,
      `${g4UedContent().trimEnd()}\n- 说明：人工补充要求\n`,
    );
    mocks.updateDoc.mockImplementationOnce(async () => {
      throw Object.assign(new Error("revision conflict"), {
        status: 409,
        body: { code: "revision_conflict" },
      });
    });
    fireEvent.click(within(card).getByRole("button", { name: "应用修订并重新预检" }));

    await waitFor(() =>
      expect(card.querySelector("[data-ued-diff]")?.textContent).toContain(
        "检测到 UED 已被人工编辑（最新 revision 3）",
      ),
    );
    expect(card.textContent).toContain("待应用修订差异（基于 revision 3）");
    await waitFor(() => expect(card.querySelector('[data-ued-revision="3"]')).toBeTruthy());

    fireEvent.click(within(card).getByRole("button", { name: "应用修订并重新预检" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const second = mocks.updateDoc.mock.calls[1]?.[0] as {
      baseRevision: number;
      content: string;
    };
    expect(second.baseRevision).toBe(3);
    expect(second.content).toContain("人工补充要求");
    expect(second.content).toContain("提交时展示加载提示并禁用按钮");
    await waitFor(() => expect(card.querySelector('[data-ued-revision="4"]')).toBeTruthy());
    expect(await within(card).findByText("UED 修订已应用并生成新 revision。")).toBeTruthy();
  });

  it("marks a stale upstream PRD revision and regenerates a reviewable revision", async () => {
    mocks.catalogRaw = g3CatalogRaw(g4StageDocs(true, 3));
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": g4PrdDoc(3),
      "doc-ued": g4UedDoc(2, g4UedContent({ upstreamRevision: 2 })),
    };
    mocks.timelineComments = [...G4_GATE_COMMENTS];
    mocks.issueDescription = G4_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const card = await screen.findByRole("region", { name: "设计确认卡" });
    await waitFor(() =>
      expect(card.querySelector("[data-ued-stale]")?.textContent).toContain("上游已变更"),
    );
    expect(card.textContent).toContain(
      "设计确认预检：上游 PRD 已变更（UED 依据 revision 2，PRD 当前 revision 3），请重新生成或对比差异",
    );
    expect(
      (within(card).getByRole("button", { name: "通过设计确认" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(within(card).getByRole("button", { name: "按最新 PRD 重新生成" }));
    await waitFor(() =>
      expect(card.textContent).toContain("待应用修订差异（基于 revision 2）"),
    );
    expect(card.querySelector('[data-ued-diff-summary]')?.textContent).toContain(
      "上游 PRD revision 2→3",
    );

    fireEvent.click(within(card).getByRole("button", { name: "应用修订并重新预检" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const applied = mocks.updateDoc.mock.calls[0]?.[0] as {
      baseRevision: number;
      content: string;
    };
    expect(applied.baseRevision).toBe(2);
    expect(applied.content).toContain("- 上游 revision：PRD doc-prd@3");
    await waitFor(() => expect(card.querySelector('[data-ued-revision="3"]')).toBeTruthy());
    await waitFor(() => expect(card.querySelector("[data-ued-stale]")).toBeNull());
    await waitFor(() =>
      expect(within(card).getByText("设计确认预检通过，可提交人工确认。")).toBeTruthy(),
    );
  });
});

const G5_DECISION_COMMENT = [
  "/note",
  "<!-- analysis:decision requirement=REQ-0241 -->",
  "",
  "范围确认与 OQ 处理记录：",
  "",
  "- 范围：列表导出",
  "- 排除项：导入",
  "- BIZ-001：延后｜责任人：张三｜说明：下期处理",
  "- OQ-001：转需求｜责任人：李四",
].join("\n");

const G5_GATE_COMMENTS = [
  { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
  { type: "comment", content: "/note\n<!-- pipeline:artifact stage=station_3 kind=prd -->\n\nPRD：[PRD - REQ-0241 跨端消息已读同步](mention://doc/doc-prd)", created_at: "2026-12-16T01:00:00Z" },
  { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_3 -->", created_at: "2026-12-17T00:00:00Z" },
  { type: "comment", content: "/note\n<!-- pipeline:artifact stage=station_4 kind=ued -->\n\nUED：[UED - REQ-0241 跨端消息已读同步](mention://doc/doc-ued)", created_at: "2026-12-17T01:00:00Z" },
  { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_4 -->", created_at: "2026-12-17T06:00:00Z" },
  { type: "comment", content: G5_DECISION_COMMENT, created_at: "2026-12-17T07:00:00Z" },
];

describe("G5 architecture impact, contract generation and handoff manifest", () => {
  it("auto-generates contract and 4A architecture drafts after G4, approves G5 and writes the handoff manifest", async () => {
    mocks.catalogRaw = g3CatalogRaw(g4StageDocs(true));
    mocks.docs = { ...baseDocs(), "doc-prd": g4PrdDoc(2), "doc-ued": g4UedDoc(2) };
    mocks.timelineComments = [...G5_GATE_COMMENTS];
    mocks.issueDescription = G4_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    await waitFor(() =>
      expect(
        mocks.createDoc.mock.calls.some(
          (call) => (call[0] as { message?: string }).message === "AI 生成契约与决策草稿",
        ),
      ).toBe(true),
    );
    const contractCall = mocks.createDoc.mock.calls.find(
      (call) => (call[0] as { message?: string }).message === "AI 生成契约与决策草稿",
    );
    const contractInput = contractCall?.[0] as {
      title: string;
      content: string;
      folderId: string;
      message: string;
    };
    expect(contractInput.title).toBe("契约与决策 - REQ-0241 跨端消息已读同步");
    expect(contractInput.folderId).toBe("folder-stages");
    expect(contractInput.content).toContain("- 文档类型：契约与决策");
    expect(contractInput.content).toContain("- 来源 REQ：REQ-001");
    expect(contractInput.content).toContain("- 上游 revision：PRD doc-prd@2；UED doc-ued@2");
    expect(contractInput.content).toContain("## REQ-001 列表导出");
    expect(contractInput.content).toContain("- 覆盖 UED 字段：导出范围");
    expect(contractInput.content).toContain("- 数据模型：");
    expect(contractInput.content).toContain("关键决策与替代方案（ADR）");
    expect(contractInput.content).toContain("- 待确认项：无");

    await waitFor(() =>
      expect(
        mocks.createDoc.mock.calls.some(
          (call) => (call[0] as { message?: string }).message === "AI 生成 4A 架构草稿",
        ),
      ).toBe(true),
    );
    const archCall = mocks.createDoc.mock.calls.find(
      (call) => (call[0] as { message?: string }).message === "AI 生成 4A 架构草稿",
    );
    const archInput = archCall?.[0] as { title: string; content: string; folderId: string };
    expect(archInput.title).toBe("4A 架构基线 - 项目一");
    expect(archInput.content).toContain("- 文档类型：4A 架构");
    expect(archInput.content).toContain("- 上游 revision：PRD doc-prd@2；UED doc-ued@2；需求 REQ-0241");
    expect(archInput.content).toContain("## 业务架构");
    expect(archInput.content).toContain("## 应用架构");
    expect(archInput.content).toContain("## 数据架构");
    expect(archInput.content).toContain("## 技术架构");
    expect(archInput.content).toContain("<!-- 4a:req REQ-0241 dimension=business -->");

    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- pipeline:artifact stage=station_5 kind=contract -->",
          ),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- pipeline:artifact stage=station_5 kind=architecture -->",
          ),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- analysis:impact requirement=REQ-0241 changed=yes prd=doc-prd@2 ued=doc-ued@2 -->",
          ),
        ),
      ).toBe(true),
    );

    const card = await screen.findByRole("region", { name: "契约确认卡" });
    await waitFor(() =>
      expect(within(card).getByText("契约确认预检通过，可提交人工确认。")).toBeTruthy(),
    );
    expect(card.querySelector('[data-g5-doc="prd"]')?.textContent).toContain("revision 2");
    expect(card.querySelector('[data-g5-doc="ued"]')?.textContent).toContain("revision 2");
    expect(card.querySelector('[data-g5-doc="contract"]')?.textContent).toContain(
      "契约与决策 - REQ-0241 跨端消息已读同步",
    );
    expect(card.querySelector('[data-g5-doc="architecture"]')?.textContent).toContain(
      "4A 架构基线 - 项目一",
    );
    expect(card.querySelector('[data-g5-metric="req"]')?.textContent).toContain("1/1");
    expect(card.querySelector('[data-g5-metric="data"]')?.textContent).toContain("1/1");
    expect(card.querySelector('[data-g5-impact]')?.textContent).toContain("涉及架构变更");
    expect(card.querySelector("[data-g5-impact-conclusion]")?.textContent).toContain("4A 架构");
    expect(card.querySelector("[data-g5-impact-dimensions]")?.textContent).toContain("数据架构");
    expect((card.querySelector("[data-g5-arch-toggle]") as HTMLInputElement).checked).toBe(true);
    expect(card.querySelector("[data-g5-pending]")?.textContent ?? "").toContain("BIZ-001");

    fireEvent.click(within(card).getByRole("button", { name: "通过契约确认" }));
    await waitFor(() =>
      expect(mocks.gateRequest).toEqual({
        issueId: "issue-REQ-0241",
        gateId: "gate_5",
        architectureChanged: true,
      }),
    );
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({
        id: "issue-REQ-0241",
        status: "gate_5",
        suppress_run: true,
      }),
    );

    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- analysis:handoff requirement=REQ-0241",
          ),
        ),
      ).toBe(true),
    );
    const handoffCall = mocks.createComment.mock.calls.find((call) =>
      String((call[0] as { content?: string }).content ?? "").includes(
        "<!-- analysis:handoff requirement=REQ-0241",
      ),
    );
    const handoffContent = String((handoffCall?.[0] as { content?: string }).content ?? "");
    expect(handoffContent).toContain("prd=doc-prd@2");
    expect(handoffContent).toContain("ued=doc-ued@2");
    expect(handoffContent).toMatch(/contract=doc-created-\d+@1/);
    expect(handoffContent).toMatch(/arch=doc-created-\d+@1/);
    expect(handoffContent).toContain("REQ → AC 矩阵");
    expect(handoffContent).toContain("REQ-001「列表导出」：导出列表仅包含已审批订单");
    expect(handoffContent).toContain("UED 状态覆盖");
    expect(handoffContent).toContain("正常=已覆盖");
    expect(handoffContent).toContain("契约 / 数据模型 / ADR 覆盖");
    expect(handoffContent).toContain("4A 架构：");
    expect(handoffContent).toContain("排除项：导入");
    expect(await screen.findByText("已生成契约确认交接清单并写入需求 Issue。")).toBeTruthy();
  });

  it("shows a pending 4A update for an existing baseline and preserves human content when applied", async () => {
    const archDoc: DocRecord = {
      id: "doc-arch",
      title: "4A 架构基线 - 项目一",
      revision: 1,
      content: [
        "- 项目：项目一",
        "- 文档类型：4A 架构",
        "- 上游 revision：无",
        "",
        "## 业务架构",
        "人工维护的业务架构约定。",
        "",
        "## 数据架构",
        "人工维护的数据架构约定。",
        "",
      ].join("\n"),
    };
    mocks.catalogRaw = g3CatalogRaw([
      ...g4StageDocs(true),
      {
        doc_id: "doc-arch",
        doc_title: "4A 架构基线 - 项目一",
        revision: 1,
        category: "4A 架构",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v1",
        source_knowledge_ids: [],
      },
    ]);
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": g4PrdDoc(2),
      "doc-ued": g4UedDoc(2),
      "doc-arch": archDoc,
    };
    mocks.timelineComments = [...G5_GATE_COMMENTS];
    mocks.issueDescription = G4_DESCRIPTION;
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    await waitFor(() =>
      expect(
        mocks.createDoc.mock.calls.some(
          (call) => (call[0] as { message?: string }).message === "AI 生成契约与决策草稿",
        ),
      ).toBe(true),
    );
    expect(
      mocks.createDoc.mock.calls.some(
        (call) => (call[0] as { message?: string }).message === "AI 生成 4A 架构草稿",
      ),
    ).toBe(false);

    const card = await screen.findByRole("region", { name: "契约确认卡" });
    await waitFor(() =>
      expect(card.querySelector("[data-g5-arch-update]")?.textContent).toContain("更新章节："),
    );
    expect(card.querySelector("[data-g5-arch-update]")?.textContent).toContain("应用 4A 架构更新");
    expect(
      (within(card).getByRole("button", { name: "通过契约确认" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(card.querySelector("[data-g5-problems]")?.textContent).toContain(
      "契约确认预检：4A 架构尚未登记产物",
    );

    fireEvent.click(within(card).getByRole("button", { name: "应用 4A 架构更新" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const archUpdate = mocks.updateDoc.mock.calls.find(
      (call) => (call[0] as { id?: string }).id === "doc-arch",
    )?.[0] as { id: string; baseRevision: number; content: string; message: string };
    expect(archUpdate.baseRevision).toBe(1);
    expect(archUpdate.message).toBe("更新 4A 架构章节（AI 草稿）");
    expect(archUpdate.content).toContain("人工维护的业务架构约定。");
    expect(archUpdate.content).toContain("人工维护的数据架构约定。");
    expect(archUpdate.content).toContain("<!-- 4a:req REQ-0241 dimension=business -->");
    expect(archUpdate.content).toContain(
      "- 上游 revision：PRD doc-prd@2；UED doc-ued@2；需求 REQ-0241",
    );

    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- pipeline:artifact stage=station_5 kind=architecture -->",
          ),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(card.querySelector('[data-g5-doc="architecture"]')?.textContent).toContain(
        "revision 2",
      ),
    );
    await waitFor(() =>
      expect(within(card).getByText("契约确认预检通过，可提交人工确认。")).toBeTruthy(),
    );
  });
});

describe("Spec & UED Studio", () => {
  it("references upstream assets, validates the UED threshold live and reports rule coverage", async () => {
    mocks.catalogRaw = studioCatalogRaw();
    mocks.docs = studioDocs();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    openManualStudio();

    await waitFor(() =>
      expect(container.querySelector('[data-req="REQ-001"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-req="REQ-001"]')?.textContent).toContain(
      "超期退货特批申请",
    );
    expect(container.querySelector('[data-asset="BR-004"]')).toBeTruthy();
    expect(container.querySelector('[data-asset="BP-001"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "覆盖率体检" }));
    expect(await screen.findByText("规则覆盖率 50%（1/2）")).toBeTruthy();
    expect(
      container.querySelector('[data-coverage-rule="BR-004"]')?.getAttribute("data-covered"),
    ).toBe("true");
    expect(
      container.querySelector('[data-coverage-rule="BR-005"]')?.getAttribute("data-covered"),
    ).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "双屏联动" }));
    fireEvent.click(screen.getByRole("button", { name: "引用 BR-004" }));
    expect(container.querySelector('[data-context-ref="BR-004"]')).toBeTruthy();

    const amount = (await screen.findByLabelText("申请金额")) as HTMLInputElement;
    fireEvent.change(amount, { target: { value: "6000" } });
    expect((screen.getByRole("button", { name: "提交" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    const notices = container.querySelector("[data-ued-notices]") as HTMLElement;
    expect(notices.textContent).toContain("超期金额超限");

    fireEvent.change(amount, { target: { value: "3000" } });
    expect((screen.getByRole("button", { name: "提交" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(await screen.findByText(/已提交「超期退货特批申请」/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "移动端" }));
    expect(container.querySelector('[data-ued-viewport="mobile"]')).toBeTruthy();
  });

  it("uses a two-column container-query layout, main tabs and a narrow-container queue drawer", async () => {
    mocks.catalogRaw = studioCatalogRaw();
    mocks.docs = studioDocs();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    openManualStudio();

    await waitFor(() =>
      expect(container.querySelector("[data-spec-studio]")).toBeTruthy(),
    );
    const root = container.querySelector("[data-spec-studio]") as HTMLElement;
    expect(root.className).toContain("@container/wb");
    const grid = root.querySelector(".grid") as HTMLElement;
    expect(grid.className).toContain("@min-[812px]/wb:grid-cols-[240px_minmax(0,1fr)]");
    expect(grid.className).not.toContain("xl:grid-cols-[260px_minmax(0,1fr)_340px]");
    expect(
      root.querySelector('aside[aria-label="AI 生成与归档 Copilot 对话流"]'),
    ).toBeNull();

    const canvasTab = container.querySelector('[data-studio-tab="canvas"]') as HTMLElement;
    const copilotTab = container.querySelector('[data-studio-tab="copilot"]') as HTMLElement;
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");
    expect(copilotTab.getAttribute("aria-selected")).toBe("false");
    const canvasPanel = document.getElementById(canvasTab.getAttribute("aria-controls")!)!;
    const copilotPanel = document.getElementById(copilotTab.getAttribute("aria-controls")!)!;
    expect(canvasPanel.hidden).toBe(false);
    expect(copilotPanel.hidden).toBe(true);

    fireEvent.click(copilotTab);
    expect(copilotTab.getAttribute("aria-selected")).toBe("true");
    expect(copilotPanel.hidden).toBe(false);
    expect(canvasPanel.hidden).toBe(true);
    expect(copilotPanel.querySelector("[data-copilot-context]")).not.toBeNull();

    fireEvent.keyDown(copilotTab, { key: "ArrowLeft" });
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");
    expect(canvasPanel.hidden).toBe(false);

    fireEvent.click(container.querySelector("[data-queue-toggle]") as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: "调研知识底座与交付物归档" });
    expect(within(dialog).getByText("调研知识底座")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "调研知识底座与交付物归档" }),
      ).toBeNull(),
    );
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");
  });

  it("edits thresholds, generates drafts, derives acceptance, sends Copilot commands and syncs docs", async () => {
    mocks.catalogRaw = studioCatalogRaw();
    mocks.docs = studioDocs();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    openManualStudio();

    await waitFor(() =>
      expect(container.querySelector('[data-req="REQ-001"]')).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑规格" }));
    const form = await screen.findByRole("form", { name: "编辑规格" });
    const interactions = within(form).getByLabelText(/交互规则/) as HTMLTextAreaElement;
    fireEvent.change(interactions, {
      target: { value: "IF 申请金额 > 4000 -> 禁用提交按钮；提示：超期金额超限" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "应用修改" }));

    const amount = (await screen.findByLabelText("申请金额")) as HTMLInputElement;
    fireEvent.change(amount, { target: { value: "4500" } });
    expect((screen.getByRole("button", { name: "提交" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "保存 PRD" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const savedPrd = mocks.updateDoc.mock.calls[0]?.[0] as { content: string; message: string };
    expect(savedPrd.content).toContain("IF 申请金额 > 4000");
    expect(savedPrd.message).toBe("Spec Studio PRD edit");
    expect(await screen.findByText("PRD 已保存")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "引用 BR-004" }));
    fireEvent.click(container.querySelector('[data-studio-tab="copilot"]') as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "生成 PRD 规格" }));
    await waitFor(() =>
      expect(container.querySelector('[data-archive-card="prd"]')).toBeTruthy(),
    );
    const card = container.querySelector('[data-archive-card="prd"]') as HTMLElement;
    expect(card.textContent).toContain("REQ-002");
    expect(card.textContent).toContain("金额");
    fireEvent.click(within(card).getByRole("button", { name: "应用并覆盖中栏画布" }));
    await waitFor(() =>
      expect(container.querySelector('[data-req="REQ-002"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-req="REQ-002"]')?.textContent).toContain("金额");
    expect(await screen.findByText("已应用到 PRD 画布")).toBeTruthy();
    expect(
      container.querySelector('[data-studio-tab="canvas"]')?.getAttribute("aria-selected"),
    ).toBe("true");

    fireEvent.click(container.querySelector('[data-studio-tab="copilot"]') as HTMLElement);
    const input = screen.getByLabelText("Copilot 指令输入") as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: "在 UED 补充超期 >30 天彻底禁用的逻辑" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("建议补充超期 >30 天禁用逻辑")).toBeTruthy();
    expect(mocks.request).toHaveBeenCalledWith(
      "/api/workbench/assistant",
      expect.objectContaining({ method: "POST" }),
    );

    fireEvent.click(container.querySelector('[data-studio-tab="canvas"]') as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "一键同步至 Multica 知识库" }));
    await waitFor(() =>
      expect(
        mocks.updateDoc.mock.calls.some(
          (call) => (call[0] as { message: string }).message === "Spec Studio UED sync",
        ),
      ).toBe(true),
    );
    expect(await screen.findByText("已同步 PRD 与 UED 至 03 阶段文档")).toBeTruthy();
  });

  it("shows the upstream rule ripple bar and syncs the clause into the canvas", async () => {
    mocks.catalogRaw = studioCatalogRaw();
    mocks.docs = studioDocs();
    mocks.changesEntries = {
      "BR-004": {
        change: "revised",
        doc_id: "doc-br",
        revision: 3,
        version_number: 3,
        previous_version: 2,
        changed_fields: ["content"],
      },
    };
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    openManualStudio();

    await waitFor(() =>
      expect(container.querySelector('[data-req="REQ-001"]')).toBeTruthy(),
    );
    expect(await screen.findByText(/上游规则已修订：BR-004/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "同步更新规格" }));
    expect(await screen.findByText(/已同步 \d+ 条规格更新/)).toBeTruthy();
    await waitFor(() =>
      expect(container.textContent).toContain("IF 金额 > 5000 -> 禁用提交按钮"),
    );
  });
});

describe("MULT-103 consolidated review, stale sync and knowledge write-back", () => {
  const REVIEW_DECISION = [
    "/note <!-- analysis:decision requirement=REQ-0241 -->",
    "",
    "- 范围：列表导出",
    "- 排除项：导入",
    "- BIZ-001：豁免｜责任人：张三",
    "- OQ-001：关闭｜责任人：张三",
  ].join("\n");

  const CONTRACT_CONTENT = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：契约与决策",
    "- 状态/版本说明：AI 草稿",
    "- 来源知识条目：BR-001",
    "- 上游 revision：PRD doc-prd@2；UED doc-ued@2",
    "",
    "## 正文",
    "",
    "人工契约与决策内容。",
    "",
  ].join("\n");

  const ARCH_CONTENT = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：4A 架构",
    "- 状态/版本说明：AI 草稿",
    "- 来源知识条目：BR-001",
    "- 上游 revision：PRD doc-prd@2；UED doc-ued@2；需求 REQ-0241",
    "",
    "## 正文",
    "",
    "## 业务架构",
    "- 现状：人工架构基线",
    "",
  ].join("\n");

  const CONTRACT_STAGE_DOC = {
    doc_id: "doc-contract",
    doc_title: "契约与决策 - REQ-0241 跨端消息已读同步",
    revision: 1,
    category: "契约与决策",
    project: "项目一",
    related_requirements: ["REQ-0241"],
    version_note: "AI 草稿",
    source_knowledge_ids: ["BR-001"],
  };

  const ARCH_STAGE_DOC = {
    doc_id: "doc-arch",
    doc_title: "4A 架构 - REQ-0241 跨端消息已读同步",
    revision: 1,
    category: "4A 架构",
    project: "项目一",
    related_requirements: ["REQ-0241"],
    version_note: "AI 草稿",
    source_knowledge_ids: ["BR-001"],
  };

  it("shows G2–G5 evidence in one review sheet and approves overall in G2→G5 order", async () => {
    mocks.catalogRaw = g3CatalogRaw([
      ...(g4StageDocs(true, 2) as unknown[]),
      CONTRACT_STAGE_DOC,
      ARCH_STAGE_DOC,
    ]);
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": g4PrdDoc(2),
      "doc-ued": g4UedDoc(2),
      "doc-contract": {
        id: "doc-contract",
        title: "契约与决策 - REQ-0241 跨端消息已读同步",
        revision: 1,
        content: CONTRACT_CONTENT,
      },
      "doc-arch": {
        id: "doc-arch",
        title: "4A 架构 - REQ-0241 跨端消息已读同步",
        revision: 1,
        content: ARCH_CONTENT,
      },
    };
    mocks.timelineComments = [
      { type: "comment", content: REVIEW_DECISION, created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    const gates: string[] = [];
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/knowledge-base/changes")) {
          return { project_id: "p1", entries: {} };
        }
        if (path.endsWith("/knowledge-base")) return mocks.catalogRaw;
        if (path === "/api/requirements/gate") {
          const body = init?.body ? JSON.parse(init.body) : {};
          gates.push(body.gateId);
          return {
            issueId: body.issueId,
            gateId: body.gateId,
            gateTitle: "人工门禁",
            approvedGates: [...gates],
            recordedDocuments: [],
            comment: "",
          };
        }
        throw new Error(`unexpected request ${path}`);
      },
    );

    renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    const panel = await screen.findByRole("region", { name: "分析评审单" });
    await waitFor(() => expect(panel.querySelectorAll("[data-review-gate]")).toHaveLength(4));
    expect(panel.querySelector('[data-review-gate="gate_2"]')).toBeTruthy();
    expect(panel.querySelector('[data-review-gate="gate_5"]')).toBeTruthy();

    const overall = within(panel).getByRole("button", { name: "整体通过分析确认" });
    await waitFor(() => expect((overall as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(overall);
    await waitFor(() => expect(gates).toEqual(["gate_2", "gate_3", "gate_4", "gate_5"]));
    await waitFor(() =>
      expect(
        mocks.updateIssue.mock.calls.map((call) => (call[0] as { status: string }).status),
      ).toEqual(["gate_2", "gate_3", "gate_4", "gate_5"]),
    );
    expect(await within(panel).findByText(/整体通过完成/)).toBeTruthy();
  });

  it("blocks later approval when a stage precheck is unmet and shows its problems", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_BROKEN_PRD) };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    const gates: string[] = [];
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/knowledge-base/changes")) return { project_id: "p1", entries: {} };
        if (path.endsWith("/knowledge-base")) return mocks.catalogRaw;
        if (path === "/api/requirements/gate") {
          const body = init?.body ? JSON.parse(init.body) : {};
          gates.push(body.gateId);
          return {
            issueId: body.issueId,
            gateId: body.gateId,
            gateTitle: "人工门禁",
            approvedGates: ["gate_2", body.gateId],
            recordedDocuments: [],
            comment: "",
          };
        }
        throw new Error(`unexpected request ${path}`);
      },
    );

    renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    const panel = await screen.findByRole("region", { name: "分析评审单" });
    const overall = within(panel).getByRole("button", { name: "整体通过分析确认" });
    await waitFor(() => expect((overall as HTMLButtonElement).disabled).toBe(true));
    expect(panel.querySelector('[data-review-gate="gate_3"]')?.textContent).toContain("REQ-001 缺少可验证验收标准");
    const single = within(panel).getByRole("button", { name: "单阶段通过 PRD 确认" }) as HTMLButtonElement;
    expect(single.disabled).toBe(true);
    fireEvent.click(single);
    await waitFor(() => expect(panel.textContent).toContain("REQ-001 缺少可验证验收标准"));
    expect(gates).toEqual([]);
  });

  it("flags stale knowledge evidence, generates a reviewable revision draft and clears stale after apply", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_VALID_PRD) };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    mocks.changesEntries = {
      "BR-001": {
        change: "revised",
        doc_id: "doc-br",
        revision: 3,
        version_number: 3,
        previous_version: 2,
        changed_fields: ["content"],
      },
    };

    renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    const panel = await screen.findByRole("region", { name: "分析评审单" });
    await waitFor(() => expect(panel.querySelector('[data-review-stale="prd"]')).toBeTruthy());
    expect(panel.textContent).toContain("需复核（依据已变更）");
    expect((within(panel).getByRole("button", { name: "单阶段通过 PRD 确认" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(panel).getByRole("button", { name: "查看差异 / 重新生成（prd）" }));
    await waitFor(() => expect(panel.querySelector('[data-review-draft="prd"]')).toBeTruthy());
    expect(panel.querySelector("[data-review-diff-summary]")?.textContent).toContain("差异摘要");
    fireEvent.click(
      within(panel).getByRole("button", { name: "应用修订并更新依据 revision" }),
    );
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const saved = mocks.updateDoc.mock.calls[0]?.[0] as {
      id: string;
      baseRevision: number;
      content: string;
      message: string;
    };
    expect(saved.id).toBe("doc-prd");
    expect(saved.baseRevision).toBe(2);
    expect(saved.message).toBe("上游变更复核修订");
    expect(saved.content).toContain("- 上游 revision：知识 doc-br@2");
    await waitFor(() => expect(panel.querySelector('[data-review-stale="prd"]')).toBeNull());
  });

  it("lists analysis knowledge suggestions read-only without writing back from the docs workbench", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": g3StageDocDoc(2, G3_VALID_PRD),
      "doc-br": {
        id: "doc-br",
        title: "业务规则",
        revision: 2,
        content:
          "# 业务规则\n\n### BR-001 超期退货特批限额\n- 标题：超期退货特批限额\n- 内容：原规则\n- 来源：素材：M-001\n- 关联需求：REQ-0241\n- 状态：已确认\n",
      },
    };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
    ];
    mocks.issueDescription = G3_DESCRIPTION;
    mocks.assistantReply = {
      available: true,
      reply: "发现一条新规则与一条冲突。",
      knowledgeSuggestions: [
        {
          id: "BR-002",
          categoryKey: "business_rule",
          title: "超期 30 天禁用",
          content: "超期超过 30 天禁止申请",
          source: "素材：M-001",
          relatedRequirements: ["REQ-0241"],
          kind: "new",
        },
        {
          id: "BR-001",
          categoryKey: "business_rule",
          title: "超期退货特批限额",
          content: "改为超过 8000 拒绝",
          source: "素材：M-001",
          relatedRequirements: ["REQ-0241"],
          kind: "update",
        },
      ],
    };

    renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    const input = await screen.findByLabelText("向分析助手提问");
    fireEvent.change(input, { target: { value: "检查知识冲突" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await screen.findByText(/发现一条新规则与一条冲突/);
    const panel = await screen.findByRole("region", { name: "分析评审单" });
    expect(panel.querySelector("[data-review-writeback-section]")).toBeNull();
    expect(panel.querySelector("[data-writeback-suggestion]")).toBeNull();
    expect(screen.queryByRole("button", { name: /确认写回/ })).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    const refSection = screen.getByRole("region", { name: "分析知识引用" });
    fireEvent.click(refSection.querySelector("[data-knowledge-research-category]") as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ categoryKey: null });
  });
});

describe("MULT-104 docs workshop", () => {
  it("creates a P0 template document through params → outline → body → review → finalize without gates", async () => {
    mocks.assistantReplies = [
      { available: true, reply: "# 需求确认单大纲\n1. 一、确认范围\n2. 二、排除项" },
      {
        available: true,
        reply:
          "## 一、确认范围\n- 范围：跨端消息已读同步（来源：REQ-0241）\n- 规则：门店补货流程（来源：BIZ-001，待确认）\n- 见 MULT-123 内部风险",
      },
    ];
    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });

    const workshopWorkspace = container.querySelector(
      '[data-work-workspace="workshop"]',
    ) as HTMLElement;
    expect(within(workshopWorkspace).queryByText(/调研成稿|会议纪要|会议总结/)).toBeNull();
    expect(container.querySelectorAll("[data-workshop-template]")).toHaveLength(9);
    fireEvent.click(
      container.querySelector('[data-workshop-template="requirement_confirmation"]') as HTMLElement,
    );
    expect((screen.getByLabelText("受众") as HTMLInputElement).value).toBe("业务方 / 客户");
    fireEvent.click(screen.getByLabelText(/REQ-0241/));
    expect(
      container.querySelector('[data-workshop-source="BIZ-001"]')?.getAttribute("data-pending"),
    ).toBe("true");
    expect(container.querySelector('[data-workshop-source="doc-prd"]')?.textContent).toContain(
      "doc-prd@2",
    );

    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));
    const outline = (await screen.findByLabelText("文档大纲")) as HTMLTextAreaElement;
    await waitFor(() => expect(outline.value).toContain("需求确认单大纲"));
    const firstRequest = mocks.assistantRequests[0] as {
      projectId: string;
      stageId: string;
      message: string;
    };
    expect(firstRequest.projectId).toBe("p1");
    expect(firstRequest.stageId).toBe("docs.workshop");
    expect(firstRequest.message).toContain("REQ-0241");
    expect(firstRequest.message).toContain("BIZ-001");

    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    const body = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("范围：跨端消息已读同步"));
    fireEvent.change(screen.getByLabelText("文档标题"), {
      target: { value: "需求确认单 - 项目一" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建文档" }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const createdInput = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
      message: string;
    };
    expect(createdInput.title).toBe("需求确认单 - 项目一");
    expect(createdInput.folderId).toBe("folder-stages");
    expect(createdInput.content).toContain("- 文档类型：业务沟通材料");
    expect(createdInput.content).toContain("- 文档模板：需求确认单 / 范围与排除确认");
    expect(createdInput.content).toContain("- 受众：业务方 / 客户");
    expect(createdInput.content).toContain("- 可见范围：对外");
    expect(createdInput.content).toContain("- 关联需求：REQ-0241");
    expect(createdInput.content).toContain("- 来源知识条目：BIZ-001、OQ-001");
    expect(createdInput.content).toContain("- 依据阶段文档：doc-prd@2、doc-ued@1");
    expect(createdInput.content).toContain("- 依据素材：M-001");
    expect(createdInput.content).toContain("- 文档状态：AI 草稿");
    expect(createdInput.content).toContain("- 生成方式：AI 对话生成");
    expect(mocks.createComment).not.toHaveBeenCalled();

    const review = await screen.findByRole("region", { name: "审阅与定稿" });
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("AI 草稿"));
    expect(review.querySelector('[data-check-kind="sensitive_info"]')).toBeTruthy();
    expect(within(review).getByText("需求确认单 / 范围与排除确认")).toBeTruthy();
    const desensitize = within(review).getByRole("region", { name: "对外脱敏检查" });
    expect(desensitize.getAttribute("data-desensitize-ack")).toBe("false");
    expect(desensitize.querySelector('[data-redaction-kind="internal_id"]')).toBeTruthy();
    expect(within(desensitize).getByText(/内部风险\/未决信息/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "提交待审" }));
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("待审"));
    const blockedFinalize = screen.getByRole("button", { name: "定稿" }) as HTMLButtonElement;
    expect(blockedFinalize.disabled).toBe(true);
    expect(review.querySelector("[data-finalize-blocked]")).toBeTruthy();

    fireEvent.click(within(review).getByRole("button", { name: "应用脱敏处理" }));
    await waitFor(() =>
      expect(review.querySelector('[data-redaction-kind="internal_id"]')).toBeNull(),
    );
    expect(Object.values(mocks.docs).find((doc) => doc.title === "需求确认单 - 项目一")?.content).not.toContain("MULT-123");

    const confirmRedaction = within(review).getByRole("button", { name: "确认脱敏检查结果" }) as HTMLButtonElement;
    await waitFor(() => expect(confirmRedaction.disabled).toBe(false));
    fireEvent.click(confirmRedaction);
    await waitFor(() => expect(within(review).getByRole("region", { name: "对外脱敏检查" }).getAttribute("data-desensitize-ack")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: "定稿" }));
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("已定稿"));
    const saved = Object.values(mocks.docs).find((doc) => doc.title === "需求确认单 - 项目一");
    expect(saved?.content).toContain("- 文档状态：已定稿");
    expect(saved?.content).toContain("- 状态/版本说明：已定稿 · v1");
    expect(saved?.content).not.toContain("MULT-123");
  });

  it("shows an explicit unavailable state and allows manual outline/body creation", async () => {
    mocks.assistantReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));

    const outline = (await screen.findByLabelText("文档大纲")) as HTMLTextAreaElement;
    await waitFor(() =>
      expect(screen.getByText(/助手不可用：服务端未配置模型，助手不可用/)).toBeTruthy(),
    );
    expect(outline.value).toContain("一、阶段概览");
    fireEvent.change(outline, {
      target: { value: "1. 一、阶段概览\n2. 四、风险与待确认事项" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));

    const body = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("待补充"));
    expect(screen.getAllByText(/助手不可用：服务端未配置模型，助手不可用/).length).toBeGreaterThan(0);
    expect(body.value).toContain("待确认");
    fireEvent.change(screen.getByLabelText("文档标题"), {
      target: { value: "阶段进展周报 - 项目一" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建文档" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as { content: string; title: string };
    expect(created.title).toBe("阶段进展周报 - 项目一");
    expect(created.content).toContain("- 文档类型：阶段交流材料");
    expect(created.content).toContain("待确认");
  });

  it("recovers an existing workshop doc, applies a revision diff and never overwrites on conflict", async () => {
    const existingContent = [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：阶段交流材料",
      "- 状态/版本说明：AI 草稿 · v1",
      "- 来源知识条目：BIZ-001、OQ-001",
      "- 文档模板：阶段进展周报 / 里程碑汇报",
      "- 受众：内部项目组 / 管理层",
      "- 用途：同步阶段进展与里程碑状态",
      "- 可见范围：内部",
      "- 文档状态：AI 草稿",
      "- 依据素材：M-001",
      "- 依据阶段文档：doc-prd@2",
      "- 生成方式：AI 对话生成",
      "",
      "## 正文",
      "",
      "## 一、阶段概览",
      "- 原始内容（来源：BIZ-001，待确认）",
    ].join("\n");
    mocks.docs["doc-ws"] = {
      id: "doc-ws",
      title: "阶段进展周报 - 项目一",
      revision: 1,
      content: existingContent,
    };
    (mocks.catalogRaw as { stage_docs: unknown[] }).stage_docs.push({
      doc_id: "doc-ws",
      doc_title: "阶段进展周报 - 项目一",
      revision: 1,
      category: "阶段交流材料",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿 · v1",
      source_knowledge_ids: ["BIZ-001"],
    });

    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-doc-item="doc-ws"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-workshop-doc-item="doc-ws"]') as HTMLElement);
    const review = await screen.findByRole("region", { name: "审阅与定稿" });
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("AI 草稿"));

    mocks.assistantReply = {
      available: true,
      reply: "## 一、阶段概览\n- 修订后内容（来源：BIZ-001，待确认）",
    };
    fireEvent.change(screen.getByLabelText("修改意见"), {
      target: { value: "补充修订内容" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成修订" }));
    const diff = await screen.findByRole("group", { name: "待应用修订差异" });
    expect(diff.querySelector('[data-diff-kind="add"]')?.textContent).toContain("修订后内容");
    expect(diff.querySelector('[data-diff-kind="remove"]')?.textContent).toContain("原始内容");

    fireEvent.click(screen.getByRole("button", { name: "应用修订" }));
    await waitFor(() => expect(mocks.docs["doc-ws"]?.content).toContain("修订后内容"));
    expect(mocks.docs["doc-ws"]?.content).toContain("- 文档状态：AI 草稿");
    expect(mocks.docs["doc-ws"]?.content).not.toContain("原始内容");
    expect(screen.getByText("修订已应用并生成新 revision。")).toBeTruthy();

    mocks.assistantReply = {
      available: true,
      reply: "## 一、阶段概览\n- 冲突修订内容（来源：BIZ-001，待确认）",
    };
    fireEvent.change(screen.getByLabelText("修改意见"), {
      target: { value: "再改一版" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成修订" }));
    await screen.findByRole("group", { name: "待应用修订差异" });
    mocks.updateDoc.mockImplementationOnce(async () => {
      throw new Error("revision conflict");
    });
    fireEvent.click(screen.getByRole("button", { name: "应用修订" }));
    await waitFor(() => expect(screen.getByText(/未覆盖人工修改/)).toBeTruthy());
    expect(mocks.docs["doc-ws"]?.content).toContain("修订后内容");
    expect(mocks.docs["doc-ws"]?.content).not.toContain("冲突修订内容");
  });
});

describe("MULT-106 P1 delivery and communication templates", () => {
  it("selects P1 templates, confirms scope/exclusions and creates a 交付与培训 document", async () => {
    mocks.assistantReplies = [
      { available: true, reply: "# 用户手册大纲\n1. 一、适用角色与权限\n2. 二、操作步骤" },
      {
        available: true,
        reply:
          "## 一、适用角色与权限\n- 门店店长负责提交补货（来源：BIZ-001，待确认）\n## 二、操作步骤\n- 步骤：提交补货单（需求：REQ-001；来源：doc-prd@2）",
      },
    ];
    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    expect(container.querySelectorAll("[data-workshop-template]")).toHaveLength(9);
    expect(container.querySelector('[data-workshop-template="acceptance_checklist"]')).toBeTruthy();

    fireEvent.click(
      container.querySelector('[data-workshop-template="change_notice"]') as HTMLElement,
    );
    expect(screen.getByLabelText("变更范围（每行一条，可选）")).toBeTruthy();
    expect(screen.getByLabelText("排除项（每行一条，可选）")).toBeTruthy();

    fireEvent.click(
      container.querySelector('[data-workshop-template="user_manual"]') as HTMLElement,
    );
    fireEvent.click(screen.getByLabelText(/REQ-0241/));
    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));
    const outline = (await screen.findByLabelText("文档大纲")) as HTMLTextAreaElement;
    await waitFor(() => expect(outline.value).toContain("用户手册大纲"));
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-req="REQ-001"]')).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    const body = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("步骤：提交补货单"));
    fireEvent.change(screen.getByLabelText("文档标题"), {
      target: { value: "用户操作手册 - 项目一" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建文档" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as { content: string; folderId: string };
    expect(created.folderId).toBe("folder-stages");
    expect(created.content).toContain("- 文档类型：交付与培训");
    expect(created.content).toContain("- 文档模板：用户操作手册 / 培训材料 / FAQ");
    expect(created.content).toContain("- 来源知识条目：OQ-001");
    expect(created.content).toContain("- 依据阶段文档：doc-prd@2、doc-ued@1");
    const review = await screen.findByRole("region", { name: "审阅与定稿" });
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("AI 草稿"));
  });

  it("supports the 交付与培训 stage doc category in filtering and creation", async () => {
    const { container } = renderWorkbench();
    openStageLibrary();
    await waitFor(() =>
      expect(container.querySelector('[data-stage-filter="交付与培训"]')).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "新建阶段文档" }));
    const form = screen.getByRole("form", { name: "新建阶段文档表单" });
    fireEvent.change(within(form).getByLabelText("文档标题"), {
      target: { value: "培训 FAQ - 项目一" },
    });
    fireEvent.change(within(form).getByLabelText("文档类型"), {
      target: { value: "交付与培训" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "创建阶段文档" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as { content: string; folderId: string };
    expect(created.folderId).toBe("folder-stages");
    expect(created.content).toContain("- 文档类型：交付与培训");
  });
});

function existingArchitectureContent(): string {
  return [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：4A 架构",
    "- 状态/版本说明：AI 草稿 · v1",
    "- 来源知识条目：BIZ-001、OQ-001",
    "- 上游 revision：PRD doc-prd@2；UED doc-ued@1；知识 doc-biz@3、doc-oq@2；需求 REQ-0241",
    "- 生成方式：AI 对话生成 · 4A 架构基线",
    "- 文档状态：AI 草稿",
    "",
    "## 正文",
    "",
    "## 业务架构",
    "人工确认的业务现状：店长发起补货。",
    "### 现状",
    "- 人工编辑的现状（来源：BIZ-001，待确认）",
    "### 约束",
    "- 人工编辑的约束",
    "### 关键决策",
    "- 人工确认：沿用现有审批链",
    "### 待确认缺口",
    "- 待确认：区域经理审批阈值",
    "",
    "## 应用架构",
    "### 现状",
    "- 人工确认的应用现状（依据：doc-prd@2）",
    "### 约束",
    "- 待确认",
    "### 关键决策",
    "- 待确认",
    "### 待确认缺口",
    "- 待确认",
    "",
    "## 数据架构",
    "### 现状",
    "- 人工确认的数据现状（依据：doc-prd@2）",
    "### 约束",
    "- 待确认",
    "### 关键决策",
    "- 待确认",
    "### 待确认缺口",
    "- 待确认",
    "",
    "## 技术架构",
    "### 现状",
    "- 人工确认的技术现状（依据：doc-ued@1）",
    "### 约束",
    "- 待确认",
    "### 关键决策",
    "- 待确认",
    "### 待确认缺口",
    "- 待确认",
    "",
  ].join("\n");
}

describe("MULT-105 4A architecture baseline", () => {
  it("generates a four-chapter baseline through scope → outline → body → review → finalize", async () => {
    const assistantBody = [
      "## 业务架构",
      "### 现状",
      "- 门店补货由店长发起（来源：BIZ-001，待确认）",
      "### 约束",
      "- 补货需审批（来源：BIZ-001，待确认）",
      "### 关键决策",
      "- 待确认：审批链决策",
      "### 待确认缺口",
      "- 待确认：审批阈值（来源：OQ-001，待确认）",
      "",
      "## 应用架构",
      "### 现状",
      "- 依据 PRD 功能范围（依据：doc-prd@2）",
      "### 约束",
      "- 待确认",
      "### 关键决策",
      "- 待确认",
      "### 待确认缺口",
      "- 待确认",
      "",
      "## 数据架构",
      "### 现状",
      "- 依据 PRD 数据字段（依据：doc-prd@2）",
      "### 约束",
      "- 待确认",
      "### 关键决策",
      "- 待确认",
      "### 待确认缺口",
      "- 待确认",
      "",
      "## 技术架构",
      "### 现状",
      "- 依据 UED 交互约束（依据：doc-ued@1）",
      "### 约束",
      "- 待确认",
      "### 关键决策",
      "- 待确认",
      "### 待确认缺口",
      "- 待确认",
    ].join("\n");
    mocks.assistantReplies = [
      { available: true, reply: "# 4A 大纲\n1. ## 业务架构\n2. ## 应用架构" },
      { available: true, reply: assistantBody },
    ];

    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-panel="architecture"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-workshop-panel="architecture"]') as HTMLElement,
    );
    await screen.findByRole("heading", { name: "4A 架构基线" });
    expect(
      container.querySelector('[data-architecture-source="BIZ-001"]')?.getAttribute("data-pending"),
    ).toBe("true");
    expect(
      container.querySelector('[data-architecture-source="doc-prd"]')?.textContent,
    ).toContain("doc-prd@2");
    fireEvent.click(screen.getByLabelText(/REQ-0241/));
    fireEvent.click(screen.getByRole("button", { name: "确认范围，生成大纲" }));

    const outline = (await screen.findByLabelText("基线大纲")) as HTMLTextAreaElement;
    await waitFor(() => expect(outline.value).toContain("4A 大纲"));
    const firstRequest = mocks.assistantRequests[0] as {
      projectId: string;
      stageId: string;
      message: string;
    };
    expect(firstRequest.projectId).toBe("p1");
    expect(firstRequest.stageId).toBe("docs.architecture");
    expect(firstRequest.message).toContain("业务架构、应用架构、数据架构、技术架构");

    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    const body = (await screen.findByLabelText("基线正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("门店补货由店长发起"));
    fireEvent.change(screen.getByLabelText("文档标题"), {
      target: { value: "4A 架构基线 - 项目一" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建基线文档" }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const createdInput = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
    };
    expect(createdInput.title).toBe("4A 架构基线 - 项目一");
    expect(createdInput.folderId).toBe("folder-stages");
    expect(createdInput.content).toContain("- 文档类型：4A 架构");
    expect(createdInput.content).toContain("- 状态/版本说明：AI 草稿 · v1");
    expect(createdInput.content).toContain("- 来源知识条目：BIZ-001、OQ-001");
    expect(createdInput.content).toContain("PRD doc-prd@2");
    expect(createdInput.content).toContain("UED doc-ued@1");
    expect(createdInput.content).toContain("- 生成方式：AI 对话生成 · 4A 架构基线");
    expect(createdInput.content).toContain("- 文档状态：AI 草稿");
    expect(createdInput.content).toContain("- 关联需求：REQ-0241");

    const review = await screen.findByRole("region", { name: "基线审阅与定稿" });
    await waitFor(() =>
      expect(review.getAttribute("data-architecture-status")).toBe("AI 草稿"),
    );
    expect(review.querySelectorAll("[data-architecture-chapter]")).toHaveLength(4);
    expect(review.querySelectorAll('[data-chapter-present="true"]')).toHaveLength(4);
    expect(
      review.querySelector('[data-architecture-check-kind="missing_chapters"]'),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "提交待审" }));
    await waitFor(() =>
      expect(review.getAttribute("data-architecture-status")).toBe("待审"),
    );
    fireEvent.click(screen.getByRole("button", { name: "定稿" }));
    await waitFor(() =>
      expect(review.getAttribute("data-architecture-status")).toBe("已定稿"),
    );
    const saved = Object.values(mocks.docs).find((doc) => doc.title === "4A 架构基线 - 项目一");
    expect(saved?.content).toContain("- 文档状态：已定稿");
  });

  it("falls back to the deterministic local baseline when the assistant is unavailable", async () => {
    mocks.assistantReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-panel="architecture"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-workshop-panel="architecture"]') as HTMLElement,
    );
    await screen.findByRole("heading", { name: "4A 架构基线" });
    fireEvent.click(screen.getByRole("button", { name: "确认范围，生成大纲" }));
    const outline = (await screen.findByLabelText("基线大纲")) as HTMLTextAreaElement;
    await waitFor(() =>
      expect(screen.getAllByText(/助手不可用：服务端未配置模型，助手不可用/).length).toBeGreaterThan(0),
    );
    for (const chapter of ["业务架构", "应用架构", "数据架构", "技术架构"]) {
      expect(outline.value).toContain(`## ${chapter}`);
    }
    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    const body = (await screen.findByLabelText("基线正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("## 业务架构"));
    expect(body.value).toContain("### 待确认缺口");
    expect(body.value).toContain("待确认");
    expect(body.value).toContain("（来源：BIZ-001，待确认）");
    fireEvent.click(screen.getByRole("button", { name: "创建基线文档" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as { content: string };
    expect(created.content).toContain("- 文档类型：4A 架构");
    expect(created.content).toContain("## 技术架构");
    expect(created.content).toContain("### 关键决策");
  });

  it("detects upstream changes, previews a diff, applies without overwriting human edits, and keeps knowledge suggestions read-only", async () => {
    const raw = mocks.catalogRaw as {
      stage_docs: {
        doc_id: string;
        doc_title: string;
        revision: number;
        category: string;
        project: string;
        related_requirements: string[];
        version_note: string;
        source_knowledge_ids: string[];
      }[];
      knowledge: { documents: { id: string; revision: number }[]; entries: unknown[] }[];
    };
    raw.stage_docs.find((doc) => doc.doc_id === "doc-prd")!.revision = 3;
    raw.stage_docs.push({
      doc_id: "doc-arch",
      doc_title: "4A 架构基线 - 项目一",
      revision: 1,
      category: "4A 架构",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿 · v1",
      source_knowledge_ids: ["BIZ-001"],
    });
    const bizCategory = raw.knowledge.find((category) =>
      category.documents.some((doc) => doc.id === "doc-biz"),
    );
    bizCategory!.documents.find((doc) => doc.id === "doc-biz")!.revision = 4;
    mocks.changesEntries = {
      "BIZ-001": {
        change: "revised",
        doc_id: "doc-biz",
        revision: 4,
        version_number: 4,
        previous_version: 3,
        changed_fields: ["content"],
      },
    };
    mocks.docs["doc-arch"] = {
      id: "doc-arch",
      title: "4A 架构基线 - 项目一",
      revision: 1,
      content: existingArchitectureContent(),
    };
    mocks.timelineComments = [
      {
        type: "comment",
        content:
          "/note\n<!-- analysis:impact requirement=REQ-0241 changed=yes prd=doc-prd@3 ued=doc-ued@1 -->\n\n4A 架构影响分析：补货审批引入新接口\n- 应用架构：需更新\n- 依据：PRD REQ-001",
        created_at: "2026-12-18T02:00:00Z",
      },
    ];
    mocks.assistantReplies = [
      {
        available: true,
        reply: "## 应用架构\n### 现状\n- AI 建议：补货审批接入新接口（依据：doc-prd@3）",
      },
    ];

    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-panel="architecture"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-workshop-panel="architecture"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-architecture-doc-item="doc-arch"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-architecture-doc-item="doc-arch"]') as HTMLElement,
    );
    const review = await screen.findByRole("region", { name: "基线审阅与定稿" });
    await waitFor(() =>
      expect(review.querySelector("[data-architecture-change-summary]")?.textContent).toContain(
        "检测到",
      ),
    );
    expect(
      review.querySelector('[data-architecture-change="doc-prd"]')?.getAttribute(
        "data-change-operation",
      ),
    ).toBe("modify");
    expect(review.querySelector('[data-architecture-change="REQ-0241"]')).toBeTruthy();
    expect(
      review.querySelector('[data-architecture-change="doc-prd"]')?.textContent,
    ).toContain("doc-prd@3");

    fireEvent.change(screen.getByLabelText("修订意见（可选）"), {
      target: { value: "仅更新受影响章节" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成修订草稿" }));
    const diff = await screen.findByRole("group", { name: "待应用修订差异" });
    expect(
      [...diff.querySelectorAll('[data-diff-kind="add"]')].some((node) =>
        node.textContent?.includes("变更记录（AI 草稿）"),
      ),
    ).toBe(true);
    expect(
      review.querySelector("[data-architecture-affected-chapters]")?.textContent,
    ).toContain("影响章节：");
    const updateRequest = mocks.assistantRequests[mocks.assistantRequests.length - 1] as {
      stageId: string;
      message: string;
    };
    expect(updateRequest.stageId).toBe("docs.architecture");
    expect(updateRequest.message).toContain("仅更新受影响章节");
    expect(updateRequest.message).toContain("保留人工");

    fireEvent.click(screen.getByRole("button", { name: "应用修订" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const applied = mocks.updateDoc.mock.calls[0]?.[0] as {
      id: string;
      baseRevision: number;
      content: string;
    };
    expect(applied.id).toBe("doc-arch");
    expect(applied.baseRevision).toBe(1);
    expect(applied.content).toContain("人工确认的业务现状：店长发起补货。");
    expect(applied.content).toContain("- 人工编辑的约束");
    expect(applied.content).toContain("- 人工确认：沿用现有审批链");
    expect(applied.content).toContain("### 变更记录（AI 草稿）");
    expect(applied.content).toContain("修改：REQ-0241 PRD revision 2 → 3（依据：doc-prd@3");
    expect(applied.content).toContain("AI 建议：补货审批接入新接口（依据：doc-prd@3）");
    expect(applied.content).toContain("- 上游 revision：PRD doc-prd@3");
    expect(screen.getByText("4A 架构基线已更新并生成新 revision。")).toBeTruthy();

    // Conflicting human edit: the generated update is rejected and nothing is overwritten.
    await waitFor(() =>
      expect(review.querySelector("[data-architecture-change-summary]")?.textContent).toContain(
        "检测到",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "生成修订草稿" }));
    await screen.findByRole("group", { name: "待应用修订差异" });
    const beforeConflict = mocks.docs["doc-arch"]?.content ?? "";
    mocks.updateDoc.mockImplementationOnce(async () => {
      throw new Error("revision conflict");
    });
    fireEvent.click(screen.getByRole("button", { name: "应用修订" }));
    await waitFor(() => expect(screen.getByText(/未覆盖人工修改/)).toBeTruthy());
    expect(mocks.docs["doc-arch"]?.content).toBe(beforeConflict);

    // Knowledge suggestions are read-only in the docs workbench; handling moves to the research workbench.
    const writebackBoxes = review.querySelectorAll(
      "[data-architecture-writeback] [data-writeback-suggestion]",
    );
    expect(writebackBoxes.length).toBeGreaterThan(0);
    expect(review.querySelector("[data-architecture-writeback] input[type=checkbox]")).toBeNull();
    expect(screen.queryByRole("button", { name: /确认写回/ })).toBeNull();
    fireEvent.click(
      review.querySelector("[data-architecture-writeback] [data-architecture-research]") as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith(
      expect.objectContaining({ entryId: expect.any(String) }),
    );
    expect(
      mocks.updateDoc.mock.calls.some((call) =>
        String((call[0] as { message?: string }).message ?? "").includes("知识回写"),
      ),
    ).toBe(false);
  });
});

describe("MULT-107 multi-version, external summary and rhythmic drafts", () => {
  it("generates the external retro summary template by citing 04 archive docs without copying them", async () => {
    const raw = mocks.catalogRaw as { archive_docs: unknown[] };
    raw.archive_docs.push(
      { id: "doc-archive-biz", title: "业务知识归档 - 项目一", revision: 2, folder_id: "folder-archive" },
      { id: "doc-archive-eng", title: "工程实践归档 - 项目一", revision: 1, folder_id: "folder-archive" },
    );
    mocks.assistantReplies = [
      { available: true, reply: "# 对外项目总结大纲\n1. 一、目标达成\n2. 二、范围与交付\n3. 三、关键变更\n4. 四、遗留问题与建议" },
      {
        available: true,
        reply:
          "## 一、目标达成\n- 交付达成（依据：doc-archive-biz@2）\n## 二、范围与交付\n- 已交付需求（来源：REQ-0241；依据：doc-archive-eng@1）\n## 三、关键变更\n- 关键变更说明（依据：doc-archive-biz@2）\n## 四、遗留问题与建议\n- 建议（依据：doc-archive-eng@1）",
      },
    ];
    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    const templateButton = container.querySelector(
      '[data-workshop-template="retro_summary"]',
    ) as HTMLElement;
    expect(templateButton).toBeTruthy();
    fireEvent.click(templateButton);
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-source="doc-archive-biz"]')?.textContent).toContain(
        "doc-archive-biz@2",
      ),
    );
    expect(screen.getByText(/只引用 04 复盘归档 与交付事实/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/REQ-0241/));
    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));
    const outline = (await screen.findByLabelText("文档大纲")) as HTMLTextAreaElement;
    await waitFor(() => expect(outline.value).toContain("对外项目总结大纲"));
    const request = mocks.assistantRequests[0] as { stageId: string; message: string };
    expect(request.stageId).toBe("docs.workshop");
    expect(request.message).toContain("04 复盘归档（只读引用，不复制归档正文）");
    expect(request.message).toContain("doc-archive-biz@2");
    expect(request.message).toContain("不得复制归档正文");
    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    const body = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("doc-archive-biz@2"));
    fireEvent.click(screen.getByRole("button", { name: "创建文档" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as { content: string; folderId: string; title: string };
    expect(created.folderId).toBe("folder-stages");
    expect(created.content).toContain("- 文档类型：业务沟通材料");
    expect(created.content).toContain("- 文档模板：对外项目总结 / 复盘摘要");
    expect(created.content).toContain("- 依据归档：doc-archive-biz@2、doc-archive-eng@1");
    expect(created.content).toContain("- 依据阶段文档：doc-prd@2、doc-ued@1");
  });

  it("derives audience variants, shows 依据已变更 after master update and applies a reviewed diff", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[] };
    raw.stage_docs.push(
      {
        doc_id: "doc-master",
        doc_title: "阶段进展周报 - 项目一",
        revision: 2,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "待审 · v1",
        source_knowledge_ids: ["BIZ-001"],
      },
      {
        doc_id: "doc-variant",
        doc_title: "阶段进展周报 - 项目一（客户版）",
        revision: 1,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "AI 草稿 · v1",
        source_knowledge_ids: ["BIZ-001"],
      },
    );
    const masterContent = [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：阶段交流材料",
      "- 状态/版本说明：待审 · v1",
      "- 来源知识条目：BIZ-001",
      "- 文档模板：阶段进展周报 / 里程碑汇报",
      "- 受众：内部项目组 / 管理层",
      "- 用途：同步阶段进展与里程碑状态",
      "- 可见范围：内部",
      "- 文档状态：待审",
      "- 依据素材：M-001",
      "- 依据阶段文档：doc-prd@2",
      "- 生成方式：AI 对话生成",
      "",
      "## 正文",
      "",
      "## 一、阶段概览",
      "- 新增里程碑（来源：REQ-0241）",
      "- 见 MULT-999 内部风险",
    ].join("\n");
    const variantContent = [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：阶段交流材料",
      "- 状态/版本说明：AI 草稿 · v1",
      "- 来源知识条目：BIZ-001",
      "- 文档模板：阶段进展周报 / 里程碑汇报",
      "- 受众：客户 / 对外受众",
      "- 用途：同步阶段进展与里程碑状态",
      "- 可见范围：对外",
      "- 文档状态：AI 草稿",
      "- 依据素材：M-001",
      "- 依据阶段文档：doc-prd@2",
      "- 变体类型：客户版",
      "- 来源母版：doc-master@1",
      "- 脱敏确认：已确认",
      "- 生成方式：基于母版生成（客户版）",
      "",
      "## 正文",
      "",
      "- 旧里程碑",
    ].join("\n");
    mocks.docs["doc-master"] = {
      id: "doc-master",
      title: "阶段进展周报 - 项目一",
      revision: 2,
      content: masterContent,
    };
    mocks.docs["doc-variant"] = {
      id: "doc-variant",
      title: "阶段进展周报 - 项目一（客户版）",
      revision: 1,
      content: variantContent,
    };

    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    fireEvent.click(container.querySelector('[data-workshop-panel="variants"]') as HTMLElement);

    await waitFor(() =>
      expect(container.querySelector('[data-variant-item="doc-variant"]')).toBeTruthy(),
    );
    const staleItem = container.querySelector('[data-variant-item="doc-variant"]') as HTMLElement;
    expect(staleItem.getAttribute("data-variant-stale")).toBe("true");
    expect(staleItem.textContent).toContain("依据已变更");
    expect(staleItem.textContent).toContain("来源母版已更新：doc-master@1 → @2");
    expect(staleItem.textContent).toContain("客户版 · 对外 · AI 草稿");

    fireEvent.click(screen.getByRole("button", { name: "生成客户版" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.createDoc.mock.calls[0]?.[0] as { title: string; content: string; folderId: string };
    expect(created.title).toBe("阶段进展周报 - 项目一（客户版）");
    expect(created.folderId).toBe("folder-stages");
    expect(created.content).toContain("- 变体类型：客户版");
    expect(created.content).toContain("- 来源母版：doc-master@2");
    expect(created.content).toContain("- 可见范围：对外");
    expect(created.content).toContain("- 脱敏确认：未确认");
    expect(created.content).toContain("新增里程碑");
    expect(created.content).not.toContain("MULT-999");
    expect(created.content).not.toContain("内部风险");
    expect(created.content).toContain("对外版已脱敏处理");

    fireEvent.click(within(staleItem).getByRole("button", { name: /查看母版\/版本差异/ }));
    await waitFor(() => {
      const group = staleItem.querySelector('[role="group"]');
      expect(group?.textContent).toContain("新增里程碑");
      expect(group?.textContent).toContain("旧里程碑");
    });

    fireEvent.click(within(staleItem).getByRole("button", { name: /按最新母版重新生成/ }));
    const pending = await screen.findByRole("region", { name: "待应用母版更新差异" });
    expect(pending.textContent).toContain("新增里程碑");
    fireEvent.click(within(pending).getByRole("button", { name: "应用更新" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const updateCall = mocks.updateDoc.mock.calls[0]?.[0] as { id: string; baseRevision: number; content: string };
    expect(updateCall.id).toBe("doc-variant");
    expect(updateCall.baseRevision).toBe(1);
    expect(updateCall.content).toContain("来源母版：doc-master@2");
    expect(updateCall.content).toContain("新增里程碑");
    expect(updateCall.content).not.toContain("旧里程碑");
    expect(updateCall.content).not.toContain("MULT-999");
    expect(mocks.docs["doc-variant"]?.content).toContain("新增里程碑");
    await waitFor(() =>
      expect(container.querySelector('[data-variant-item="doc-variant"]')?.getAttribute("data-variant-stale")).toBeNull(),
    );
  });

  it("creates rhythmic drafts as AI 草稿 in the draft box and updates stale drafts through a diff", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[] };
    raw.stage_docs.push({
      doc_id: "doc-draft",
      doc_title: "阶段进展周报 - 项目一 - 第 11 周",
      revision: 1,
      category: "阶段交流材料",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿 · v1",
      source_knowledge_ids: [],
    });
    const draftContent = [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：阶段交流材料",
      "- 状态/版本说明：AI 草稿 · v1",
      "- 来源知识条目：无",
      "- 文档模板：阶段进展周报 / 里程碑汇报",
      "- 受众：内部项目组 / 管理层",
      "- 用途：同步本周阶段进展与里程碑状态（第 11 周）",
      "- 可见范围：内部",
      "- 文档状态：AI 草稿",
      "- 依据素材：无",
      "- 依据阶段文档：doc-prd@2",
      "- 需求状态快照：REQ-0241=PRD 定稿",
      "- 起草节奏：每周 · 第 11 周",
      "- 生成方式：按节奏起草（人工点击触发，不自动发送/定稿）",
      "",
      "## 正文",
      "",
      "- 旧草稿内容",
    ].join("\n");
    mocks.docs["doc-draft"] = {
      id: "doc-draft",
      title: "阶段进展周报 - 项目一 - 第 11 周",
      revision: 1,
      content: draftContent,
    };

    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    fireEvent.click(container.querySelector('[data-workshop-panel="variants"]') as HTMLElement);

    await waitFor(() =>
      expect(container.querySelector('[data-draft-item="doc-draft"]')).toBeTruthy(),
    );
    const draftItem = container.querySelector('[data-draft-item="doc-draft"]') as HTMLElement;
    expect(draftItem.getAttribute("data-draft-stale")).toBe("true");
    expect(draftItem.textContent).toContain("依据已变更");
    expect(draftItem.textContent).toContain("关联需求状态已变化：REQ-0241 PRD 定稿 → 需求调研");
    expect(draftItem.textContent).toContain("AI 草稿 · revision 1");

    mocks.assistantReply = {
      available: true,
      reply: "## 一、阶段概览\n- 新草稿进展（来源：BIZ-001，待确认）",
    };
    fireEvent.click(within(draftItem).getByRole("button", { name: /一键更新/ }));
    const pending = await screen.findByRole("region", { name: "待应用草稿更新差异" });
    expect(pending.textContent).toContain("新草稿进展");
    fireEvent.click(within(pending).getByRole("button", { name: "应用更新" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const updateCall = mocks.updateDoc.mock.calls[0]?.[0] as {
      id: string;
      baseRevision: number;
      content: string;
    };
    expect(updateCall.id).toBe("doc-draft");
    expect(updateCall.baseRevision).toBe(1);
    expect(updateCall.content).toContain("新草稿进展");
    expect(updateCall.content).not.toContain("旧草稿内容");
    expect(updateCall.content).toContain("- 文档状态：AI 草稿");
    expect(updateCall.content).toContain("- 需求状态快照：REQ-0241=需求调研");
    expect(updateCall.content).toContain("- 起草节奏：每周 · 第 11 周");
    expect(updateCall.content).toContain("- 生成方式：按节奏起草（人工点击触发，不自动发送/定稿）");

    const periodInput = container.querySelector("#draft-period") as HTMLInputElement;
    fireEvent.change(periodInput, { target: { value: "第 12 周" } });
    mocks.assistantReply = {
      available: true,
      reply: "## 一、阶段概览\n- 本周进展（来源：BIZ-001，待确认）",
    };
    const weeklyButton = container.querySelector('[data-draft-trigger="weekly"]') as HTMLElement;
    fireEvent.click(weeklyButton);
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
      message: string;
    };
    expect(created.title).toBe("阶段进展周报 - 项目一 - 第 12 周");
    expect(created.folderId).toBe("folder-stages");
    expect(created.content).toContain("- 文档状态：AI 草稿");
    expect(created.content).toContain("- 生成方式：按节奏起草（人工点击触发，不自动发送/定稿）");
    expect(created.content).toContain("- 起草节奏：每周 · 第 12 周");
    expect(created.content).not.toContain("- 文档状态：已定稿");
    expect(created.message).toContain("仅 AI 草稿");
    expect(container.querySelector('[data-draft-item="doc-created-1"]')).toBeTruthy();
  });
});

describe("MULT-108 research deliverables cited by the docs workbench", () => {
  it("shows 调研成稿/会议纪要 only as citation sources, opens them with revision, and offers no generation template", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[] };
    raw.stage_docs.push({
      doc_id: "doc-research-report",
      doc_title: "调研成稿 - 项目一",
      revision: 3,
      category: "调研成稿",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "待审 · v1",
      source_knowledge_ids: ["BIZ-001"],
    });
    mocks.docs["doc-research-report"] = {
      id: "doc-research-report",
      title: "调研成稿 - 项目一",
      revision: 3,
      content: [
        "- 项目：项目一",
        "- 关联需求：REQ-0241",
        "- 文档类型：调研成稿",
        "- 状态/版本说明：待审 · v1",
        "- 来源知识条目：BIZ-001",
        "- 关联素材：M-001",
        "",
        "## 正文",
        "",
        "## 三、关键发现",
        "- 门店补货流程待确认（来源：BIZ-001，待确认）",
      ].join("\n"),
    };
    renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });

    // No research deliverable template or generation entry exists in docs workshop.
    const templateButtons = Array.from(document.querySelectorAll("[data-workshop-template]"));
    expect(templateButtons).toHaveLength(9);
    for (const button of templateButtons) {
      expect(button.textContent ?? "").not.toMatch(/调研成稿|会议纪要|会议总结/);
    }

    fireEvent.click(
      document.querySelector('[data-workshop-template="solution_report"]') as HTMLElement,
    );
    const source = document.querySelector('[data-workshop-source="doc-research-report"]') as HTMLElement;
    expect(source).toBeTruthy();
    expect(source.textContent).toContain("doc-research-report@3");
    expect(source.querySelector('[data-workshop-source-open="doc-research-report"]')).toBeTruthy();

    fireEvent.click(
      source.querySelector('[data-workshop-source-open="doc-research-report"]') as HTMLElement,
    );
    await waitFor(() => expect(document.querySelector('[data-doc="doc-research-report"]')).toBeTruthy());
    expect(screen.getAllByText("revision 3").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "调研成稿 - 项目一" })).toBeTruthy();
  });
});

describe("MULT-130 three-column shell, work queues and document library", () => {
  function workshopDocContent(status: "AI 草稿" | "已定稿") {
    return [
      "- 项目：项目一",
      "- 关联需求：REQ-0241",
      "- 文档类型：阶段交流材料",
      `- 状态/版本说明：${status} · v1`,
      "- 文档模板：阶段进展周报 / 里程碑汇报",
      `- 文档状态：${status}`,
      "",
      "## 正文",
      "",
      "## 一、阶段概览",
      "- 原始内容（来源：BIZ-001，待确认）",
    ].join("\n");
  }

  it("lands on the selected requirement's studio and switches between Agent session and the legacy manual studio", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();

    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
    expect(
      container.querySelector('[data-studio-mode="analysis"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    await screen.findByRole("region", { name: "逐需求分析" });
    expect(container.querySelector('[data-context-work="studio"]')?.textContent).toContain(
      "REQ-0241 跨端消息已读同步",
    );
    expect(container.querySelector('[data-context-work="studio"]')?.textContent).toContain(
      "下一个待确认门禁：范围确认",
    );

    openManualStudio();
    await waitFor(() => expect(container.querySelector("[data-spec-studio]")).toBeTruthy());
    expect(
      container.querySelector('[data-studio-mode="manual"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(container.querySelector('[data-studio-mode="analysis"]') as HTMLElement);
    await screen.findByRole("region", { name: "逐需求分析" });
    expect(container.querySelector("[data-spec-studio]")).toBeNull();
  });

  it("opens 文档工坊 from the unified sidebar and lists unfinalized workshop docs", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[] };
    raw.stage_docs.push(
      {
        doc_id: "doc-ws-draft",
        doc_title: "阶段进展周报 - 项目一",
        revision: 1,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "AI 草稿 · v1",
        source_knowledge_ids: ["BIZ-001"],
      },
      {
        doc_id: "doc-ws-done",
        doc_title: "评审结论 - 项目一",
        revision: 2,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "已定稿 · v2",
        source_knowledge_ids: [],
      },
    );
    mocks.docs["doc-ws-draft"] = {
      id: "doc-ws-draft",
      title: "阶段进展周报 - 项目一",
      revision: 1,
      content: workshopDocContent("AI 草稿"),
    };
    mocks.docs["doc-ws-done"] = {
      id: "doc-ws-done",
      title: "评审结论 - 项目一",
      revision: 2,
      content: workshopDocContent("已定稿"),
    };

    const { container } = renderWorkbench({}, { openContext: false });
    const workshopEntry = await waitFor(() => {
      const node = container.querySelector(
        '[data-secondary-entry="workshop"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("workshop entry missing");
      return node;
    });
    expect(workshopEntry.textContent).toContain("旧文档工坊");
    expect(
      workshopEntry.querySelector("[data-workshop-entry-hint]")?.textContent,
    ).toContain("调研 / 会议纪要走上方场景");
    expect(container.querySelector("[data-current-epic-empty]")?.textContent).toBe(
      "暂无进行中的需求",
    );

    fireEvent.click(workshopEntry);
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();
    openContext();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    await waitFor(() =>
      expect(container.querySelector('[data-context-work="workshop"]')?.textContent).toContain(
        "工坊文档 2 篇，其中未定稿 1 篇",
      ),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-doc-item="doc-ws-draft"]')).toBeTruthy(),
    );
  });

  it("switches library sub-libraries, returns to the previous work and enters 文档工坊 from 让 AI 生成一份", async () => {
    const { container } = renderWorkbench();

    openStageLibrary();
    await waitFor(() =>
      expect(container.querySelector('[data-stage-filter="全部"]')).toBeTruthy(),
    );
    expect(
      container.querySelector('[data-library-tab="stageDocs"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(container.querySelector('[data-stage-filter="UED"]') as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector('[data-stage-filter="UED"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(container.querySelector('[data-doc="doc-ued"]')).toBeTruthy();
    expect(container.querySelector('[data-doc="doc-prd"]')).toBeNull();

    fireEvent.click(container.querySelector('[data-library-tab="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-entry="BIZ-001"]')).toBeTruthy(),
    );
    expect(
      container.querySelector('[data-knowledge-category="biz"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(container.querySelector('[data-doc="doc-prd"]')).toBeNull();
    expect(container.querySelector('[data-secondary-count="history"]')?.textContent).toBe("4");
    expect(container.querySelector('[data-secondary-count="knowledge"]')?.textContent).toBe("2");

    fireEvent.click(container.querySelector('[data-library-tab="stageDocs"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-stage-filter="全部"]')).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "让 AI 生成一份" }));
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-workshop-template]")).toHaveLength(9),
    );

    openStageLibrary();
    const backButton = await screen.findByRole("button", { name: "返回文档工坊" });
    fireEvent.click(backButton);
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();
  });

  it("shows a retryable catalog failure state and recovers after retry", async () => {
    const requestImpl = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => Promise<unknown>;
    let knowledgeAttempts = 0;
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/knowledge-base")) {
          knowledgeAttempts += 1;
          if (knowledgeAttempts === 1) throw new Error("知识库服务异常");
        }
        return requestImpl(path, init);
      },
    );

    const { container } = renderWorkbench();
    fireEvent.click(categoryButton("pending") as HTMLElement);
    const pending = await waitFor(() => {
      const found = container.querySelector("[data-pending-view]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });

    await waitFor(() =>
      expect(within(pending).getByRole("alert").textContent).toContain("知识库服务异常"),
    );
    expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeNull();
    fireEvent.click(within(pending).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeTruthy(),
    );
    expect(knowledgeAttempts).toBeGreaterThanOrEqual(2);
  });
});

function evidenceCatalogRaw() {
  const base = studioCatalogRaw();
  return {
    ...base,
    knowledge: [
      ...base.knowledge,
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [{ id: "doc-oq", title: "待确认问题", revision: 2 }],
        entries: [
          {
            id: "OQ-001",
            title: "支付方式？",
            content: "待业务确认",
            source: "需求：REQ-0241",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
    ],
  };
}

function evidenceDocs(): Record<string, DocRecord> {
  const docs = studioDocs();
  docs["doc-br"] = {
    id: "doc-br",
    title: "业务规则",
    revision: 2,
    content: [
      "# 业务规则",
      "",
      "### BR-004 超期退货特批限额",
      "- 标题：超期退货特批限额",
      "- 内容：超期 VIP 客户金额 ≤ 5000 元可特批",
      "- 来源：素材：M-001",
      "- 关联需求：REQ-0241",
      "- 状态：已确认",
      "",
      "### BR-005 超期 30 天禁用",
      "- 标题：超期 30 天禁用",
      "- 内容：超期超过 30 天禁止申请",
      "- 来源：素材：M-001",
      "- 关联需求：REQ-0241",
      "- 状态：待确认",
      "",
    ].join("\n"),
  };
  docs["doc-oq"] = {
    id: "doc-oq",
    title: "待确认问题",
    revision: 2,
    content: [
      "# 待确认问题",
      "",
      "### OQ-001 支付方式？",
      "- 标题：支付方式？",
      "- 内容：待业务确认",
      "- 来源：需求：REQ-0241",
      "- 关联需求：REQ-0241",
      "- 状态：待确认",
      "",
    ].join("\n"),
  };
  return docs;
}

function parseEntryBlocks(content: string) {
  const blocks: { id: string; fields: Record<string, string> }[] = [];
  let current: { id: string; fields: Record<string, string> } | null = null;
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    const heading = /^###\s+(\S+)\s+(.*)$/.exec(line);
    if (heading) {
      current = { id: heading[1]!, fields: { title: (heading[2] ?? "").trim() } };
      blocks.push(current);
      continue;
    }
    if (!current) continue;
    const field = /^-\s+(标题|内容|来源|状态)[：:]\s*(.*)$/.exec(line);
    if (!field) continue;
    const value = (field[2] ?? "").trim();
    if (field[1] === "内容") current.fields.content = value;
    else if (field[1] === "来源") current.fields.source = value;
    else if (field[1] === "状态") current.fields.status = value;
    else if (field[1] === "标题") current.fields.title = value;
  }
  return blocks;
}

function syncCatalogFromDocs() {
  const raw = mocks.catalogRaw as {
    knowledge?: {
      documents?: { id: string; revision?: number }[];
      entries?: Record<string, unknown>[];
    }[];
  };
  for (const category of raw.knowledge ?? []) {
    for (const docRef of category.documents ?? []) {
      const doc = mocks.docs[docRef.id];
      if (!doc) continue;
      docRef.revision = doc.revision;
      for (const block of parseEntryBlocks(doc.content)) {
        const entry = (category.entries ?? []).find(
          (item) => (item as { id?: string }).id === block.id,
        );
        if (entry) Object.assign(entry, block.fields);
      }
    }
  }
}

function setupEvidence() {
  mocks.catalogRaw = evidenceCatalogRaw();
  mocks.docs = evidenceDocs();
  mocks.issueDescription =
    "支持超期退货特批。\n\n## 来源追溯\n\n- 来源：客户\n- 素材：M-001\n- 知识条目：BR-004、BR-005、BR-999、OQ-001";
  const original = mocks.updateDoc.getMockImplementation() as (input: {
    id: string;
    content: string;
    baseRevision: number;
  }) => Promise<unknown>;
  mocks.updateDoc.mockImplementation(async (input) => {
    const updated = await original(input);
    syncCatalogFromDocs();
    return updated;
  });
}

describe("MULT-132 evidence panel and left queue linkage", () => {
  it("groups real catalog evidence without auto-confirming or mixing pending into confirmed", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();

    await waitFor(() =>
      expect(container.querySelector('[data-evidence-panel]')).toBeTruthy(),
    );
    const confirmedGroup = container.querySelector('[data-evidence-group="confirmed"]') as HTMLElement;
    const pendingGroup = container.querySelector('[data-evidence-group="pending"]') as HTMLElement;
    const oqGroup = container.querySelector('[data-evidence-group="openQuestions"]') as HTMLElement;

    expect(confirmedGroup.querySelector('[data-evidence-confirmed="BR-004"]')).toBeTruthy();
    expect(confirmedGroup.querySelector('[data-evidence-confirmed="BR-005"]')).toBeNull();
    expect(confirmedGroup.querySelector('[data-evidence-pending="BR-005"]')).toBeNull();

    expect(pendingGroup.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy();
    expect(pendingGroup.querySelector('[data-evidence-confirmed="BR-005"]')).toBeNull();
    expect(pendingGroup.textContent).toContain("超期 30 天禁用");
    expect(pendingGroup.textContent).toContain("来源：素材：M-001");

    expect(oqGroup.querySelector('[data-evidence-oq="OQ-001"]')).toBeTruthy();
    expect(oqGroup.textContent).toContain("支付方式？");
    expect(oqGroup.textContent).toContain("处置：未记录");

    expect(container.querySelector("[data-evidence-panel]")?.textContent).not.toContain("BR-999");
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(container.querySelector('[data-context-view="evidence"]')?.getAttribute("aria-pressed")).toBe(
      "true",
    );

    fireEvent.click(
      confirmedGroup.querySelector(
        '[data-evidence-confirmed="BR-004"] [data-evidence-action="open"]',
      ) as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-knowledge-category="business_rule"]')?.getAttribute(
          "aria-pressed",
        ),
      ).toBe("true"),
    );
  });

  it("shows pending knowledge read-only in the evidence panel and jumps to the research workbench", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );
    openPending();
    expect(container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy();
    openStudio();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-evidence-action="confirm"]')).toBeNull();
    expect(container.querySelector('[data-evidence-action="revise"]')).toBeNull();
    fireEvent.click(
      container.querySelector(
        '[data-evidence-action="open-research"][data-evidence-id="BR-005"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy();
    openPending();
    expect(container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy();
  });

  it("keeps pending knowledge read-only after refresh without offering an inline revise form", async () => {
    setupEvidence();
    const first = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(first.container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );
    const pending = first.container.querySelector('[data-evidence-pending="BR-005"]') as HTMLElement;
    expect(pending.textContent).toContain("超期 30 天禁用");
    expect(first.container.querySelector('[data-evidence-action="revise"]')).toBeNull();
    expect(first.container.querySelector("[data-evidence-revise-form]")).toBeNull();
    fireEvent.click(
      first.container.querySelector(
        '[data-evidence-action="open-research"][data-evidence-id="BR-005"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    first.unmount();
    const second = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(second.container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );
    expect(second.container.querySelector('[data-evidence-confirmed="BR-005"]')).toBeNull();
  });

  it("never overwrites a normalized same-title confirmed entry and keeps the pending card read-only", async () => {
    setupEvidence();
    const raw = mocks.catalogRaw as {
      knowledge: { key: string; entries: Record<string, unknown>[] }[];
    };
    const rules = raw.knowledge.find((category) => category.key === "business_rule");
    rules?.entries.push({
      id: "BR-006",
      title: "超期30天禁用！",
      content: "已确认口径：超过 30 天一律禁用",
      source: "需求：REQ-0241",
      related_requirements: ["REQ-0241"],
      status: "已确认",
    });
    const before = mocks.docs["doc-br"]!.content;
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );

    expect(container.querySelector('[data-evidence-action="confirm"]')).toBeNull();
    expect(container.querySelector('[data-evidence-action="revise"]')).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.docs["doc-br"]!.content).toBe(before);
    fireEvent.click(
      container.querySelector(
        '[data-evidence-action="open-research"][data-evidence-id="BR-005"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    openPending();
    expect(container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy();
  });

  it("keeps unresolved OQ read-only in the evidence panel and jumps to the research workbench", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-oq="OQ-001"]')).toBeTruthy(),
    );
    const oq = container.querySelector('[data-evidence-oq="OQ-001"]') as HTMLElement;
    expect(oq.textContent).toContain("支付方式？");
    expect(oq.textContent).toContain("处置：未记录");
    expect(oq.querySelector('[data-evidence-action="answer"]')).toBeNull();
    expect(oq.querySelector('[data-evidence-action="defer"]')).toBeNull();
    expect(container.querySelector("[data-evidence-answer-form]")).toBeNull();
    fireEvent.click(
      oq.querySelector('[data-evidence-action="open-research"]') as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "OQ-001",
      categoryKey: "oq",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.createComment).not.toHaveBeenCalled();
    openPending();
    expect(container.querySelector('[data-unresolved-oq="OQ-001"]')).toBeTruthy();
  });

  it("keeps unresolved OQ disposition read-only after refresh and offers no defer action", async () => {
    setupEvidence();
    const first = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(first.container.querySelector('[data-evidence-oq="OQ-001"]')).toBeTruthy(),
    );
    const oq = first.container.querySelector('[data-evidence-oq="OQ-001"]') as HTMLElement;
    expect(oq.textContent).toContain("处置：未记录");
    expect(oq.querySelector('[data-evidence-action="defer"]')).toBeNull();
    expect(mocks.createComment).not.toHaveBeenCalled();
    first.unmount();
    const second = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(second.container.querySelector('[data-evidence-oq="OQ-001"]')?.textContent).toContain(
        "处置：未记录",
      ),
    );
    fireEvent.click(
      second.container.querySelector(
        '[data-evidence-action="open-research"][data-evidence-id="OQ-001"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "OQ-001",
      categoryKey: "oq",
    });
    openPending();
    expect(second.container.querySelector('[data-unresolved-oq="OQ-001"]')).toBeTruthy();
  });

  it("prefills and focuses the analysis session input for 问 Agent without sending or fabricating a reply", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );

    fireEvent.click(
      container.querySelector(
        '[data-evidence-action="ask-agent"][data-evidence-id="BR-005"]',
      ) as HTMLElement,
    );

    const input = (await screen.findByLabelText("向分析助手提问")) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(input.value).toContain("BR-005");
      expect(input.value).toContain("超期 30 天禁用");
      expect(document.activeElement).toBe(input);
    });
    expect(mocks.assistantRequests).toHaveLength(0);
    expect(container.querySelectorAll("[data-analysis-turn]")).toHaveLength(0);
  });

  it("shows no writeback controls or requests when the evidence panel renders pending knowledge", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );

    expect(container.querySelector('[data-evidence-action="confirm"]')).toBeNull();
    expect(container.querySelector('[data-evidence-action="revise"]')).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    fireEvent.click(
      container.querySelector(
        '[data-evidence-action="open-research"][data-evidence-id="BR-005"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy();
    openPending();
    expect(container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy();
  });

  it("jumps from 待你拍板 items to the studio evidence view and locates the entry", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );

    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy(),
    );
    const brCard = container.querySelector('[data-pending-knowledge="BR-005"]') as HTMLElement;
    fireEvent.click(brCard.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(brCard.querySelector('[data-pending-open="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy(),
    );
    await waitFor(() => {
      const located = container.querySelector(
        '[data-evidence-pending="BR-005"][data-evidence-located="true"]',
      );
      expect(located).toBeTruthy();
    });

    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-unresolved-oq="OQ-001"]')).toBeTruthy(),
    );
    const oqPendingCard = container.querySelector('[data-unresolved-oq="OQ-001"]') as HTMLElement;
    fireEvent.click(oqPendingCard.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(oqPendingCard.querySelector('[data-pending-open="oq"]') as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector('[data-evidence-oq="OQ-001"][data-evidence-located="true"]'),
      ).toBeTruthy(),
    );
    expect(
      container.querySelector('[data-context-view="evidence"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("offers a library fallback when a 待你拍板 item is not part of the selected requirement evidence", async () => {
    setupEvidence();
    const raw = mocks.catalogRaw as {
      knowledge: { key: string; entries: Record<string, unknown>[] }[];
    };
    const rules = raw.knowledge.find((category) => category.key === "business_rule");
    rules?.entries.push({
      id: "BR-007",
      title: "未关联规则的待确认条目",
      content: "尚未关联到当前需求",
      source: "素材：M-001",
      related_requirements: [],
      status: "待确认",
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BR-007"]')).toBeTruthy(),
    );

    const missingCard = container.querySelector(
      '[data-pending-knowledge="BR-007"]',
    ) as HTMLElement;
    fireEvent.click(missingCard.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(missingCard.querySelector('[data-pending-open="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-locate-missing="BR-007"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
    fireEvent.click(
      container.querySelector('[data-evidence-action="open-library"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-knowledge-category="business_rule"]')?.getAttribute(
          "aria-pressed",
        ),
      ).toBe("true"),
    );
  });

  it("shows stale upstream hints with an open-document action and empty evidence states", async () => {
    setupEvidence();
    mocks.docs["doc-ued"] = {
      ...mocks.docs["doc-ued"]!,
      content: [
        "- 项目：项目一",
        "- 关联需求：REQ-0241",
        "- 文档类型：UED",
        "- 状态/版本说明：v1",
        "- 来源知识条目：BR-004",
        "- 上游 revision：PRD doc-prd@1",
        "",
        "## 正文",
        "",
        "## REQ-001 超期退货特批申请",
        "- 字段：申请金额",
        "",
      ].join("\n"),
    };
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-stale-kind="ued"]')).toBeTruthy(),
    );
    const staleItem = container.querySelector(
      '[data-evidence-stale-kind="ued"]',
    ) as HTMLElement;
    expect(staleItem.textContent).toContain("revision 1→2");
    const openDoc = staleItem.querySelector(
      '[data-evidence-action="open-doc"]',
    ) as HTMLElement;
    expect(openDoc).toBeTruthy();
    fireEvent.click(openDoc);
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
  });

  it("renders empty evidence groups without dead actions when the requirement has no evidence", async () => {
    mocks.catalogRaw = {
      ...baseCatalogRaw(),
      materials: [],
      knowledge: [],
      stage_docs: [],
    };
    mocks.docs = baseDocs();
    mocks.issueDescription = "无来源追溯的需求";
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-panel]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-evidence-group="confirmed"]')?.textContent).toContain(
      "当前需求暂无已确认知识",
    );
    expect(container.querySelector('[data-evidence-group="pending"]')?.textContent).toContain(
      "当前需求暂无待确认知识",
    );
    expect(container.querySelector('[data-evidence-group="openQuestions"]')?.textContent).toContain(
      "当前需求暂无未决 OQ",
    );
    expect(container.querySelector('[data-evidence-group="stale"]')?.textContent).toContain(
      "暂无过期或冲突提示",
    );
    expect(container.querySelectorAll("[data-evidence-action]")).toHaveLength(0);
  });
});

describe("MULT-131 studio workspace, G3 risk signing and right-rail artifacts/versions", () => {
  it("shows the studio work head, real G2–G5 steps, context capsules and switches capsules to evidence", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();

    await waitFor(() =>
      expect(container.querySelector("[data-studio-head]")).toBeTruthy(),
    );
    const head = container.querySelector("[data-studio-head]") as HTMLElement;
    expect(head.textContent).toContain("标准需求 · 需求对话");
    expect(head.textContent).toContain("跨端消息已读同步");
    expect(head.textContent).toContain("REQ-0241 · 需求调研");

    await waitFor(() =>
      expect(container.querySelectorAll("[data-epic-gate-step]")).toHaveLength(4),
    );
    const steps = container.querySelectorAll("[data-epic-gate-step]");
    expect(steps).toHaveLength(4);
    expect(
      container.querySelector('[data-epic-gate-step="gate_2"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("done");
    expect(
      container.querySelector('[data-epic-gate-step="gate_3"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("now");
    expect(container.querySelector('[data-epic-gate-step="gate_3"]')?.textContent).toContain("PRD");
    expect(container.querySelector('[data-epic-gate-step="gate_3"]')?.textContent).toContain("待确认");
    expect(
      container.querySelector('[data-epic-gate-step="gate_4"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("todo");
    expect(
      container.querySelector('[data-epic-gate-step="gate_5"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("todo");
    expect(container.querySelector('[data-epic-gate-step="gate_5"]')?.textContent).toContain(
      "契约确认",
    );

    await waitFor(() =>
      expect(container.querySelector('[data-context-capsule="materials"]')?.textContent).toBe(
        "本需求素材 1",
      ),
    );
    expect(container.querySelector('[data-context-capsule="assembled"]')?.textContent).toContain(
      "分析包已装配",
    );
    expect(container.querySelector('[data-context-capsule="knowledge"]')?.textContent).toBe(
      "本需求知识 1",
    );
    await waitFor(() =>
      expect(container.querySelector('[data-context-capsule="pending"]')?.textContent).toBe(
        "待确认知识 1",
      ),
    );
    expect(container.querySelector('[data-context-capsule="openQuestions"]')?.textContent).toBe(
      "未决 OQ 1",
    );
    expect(container.querySelector('[data-context-capsule="stageDocs"]')?.textContent).toBe(
      "阶段文档 2",
    );

    fireEvent.click(container.querySelector('[data-context-view="artifacts"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-studio-artifacts]")).toBeTruthy());
    expect(container.querySelector("[data-evidence-panel]")).toBeNull();

    fireEvent.click(
      container.querySelector('[data-context-capsule="materials"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-context-view="evidence"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await waitFor(() => expect(container.querySelector("[data-evidence-panel]")).toBeTruthy());
  });

  it("renders the Epic workspace chrome with gate strip, next action, switch Epic and Feature/Story output", async () => {
    const { container } = renderWorkbench({ selected: ROWS[1]! });
    openStudio();

    await waitFor(() => expect(container.querySelector("[data-epic-gates]")).toBeTruthy());
    expect(container.querySelectorAll("[data-epic-gate-step]")).toHaveLength(4);
    expect(
      container.querySelector('[data-epic-gate-step="gate_3"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("now");

    const next = container.querySelector("[data-epic-next-strip]") as HTMLElement;
    expect(next.textContent).toContain("G3 PRD 确认");
    await waitFor(() =>
      expect(container.querySelector('[data-gate-card="gate_3"]')).toBeTruthy(),
    );
    const card = container.querySelector('[data-gate-card="gate_3"]') as HTMLElement;
    const scrollIntoView = vi.fn();
    card.scrollIntoView = scrollIntoView;
    fireEvent.click(
      container.querySelector("[data-epic-next-strip] [data-epic-next-action]") as HTMLElement,
    );
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });

    const output = container.querySelector("[data-epic-output]") as HTMLElement;
    expect(output).toBeTruthy();
    expect(output.querySelector("[data-epic-output-count]")?.textContent).toBe("已产出 0 条");

    fireEvent.click(container.querySelector("[data-epic-switch]") as HTMLElement);
    expect(await screen.findByRole("dialog", { name: "全部 Epic" })).toBeTruthy();
  });

  it("keeps the session and confirmation card first, and keeps secondary artifact/review panels reachable", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    const session = await screen.findByRole("region", { name: "分析会话" });
    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    expect(
      (session.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    ).toBe(true);
    expect(container.querySelectorAll("[data-analysis-turn]")).toHaveLength(0);
    expect(screen.getByRole("region", { name: "分析产物与阶段文档" })).toBeTruthy();
    expect(screen.getByRole("article", { name: "PRD" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "分析评审单" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "分析知识引用" })).toBeTruthy();
    expect(document.querySelector('[data-studio-mode="manual"]')).toBeTruthy();
  });

  it("collapses the analysis package into a compact summary and keeps the collaboration entry in the single studio head", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const head = container.querySelector("[data-studio-head]") as HTMLElement;
    const collab = head.querySelector("[data-open-collab]") as HTMLElement;
    expect(collab).toBeTruthy();
    fireEvent.click(collab);
    expect(mocks.onOpenWorkbench).toHaveBeenCalled();

    const session = await screen.findByRole("region", { name: "分析会话" });
    const pkg = session.querySelector("[data-analysis-package]") as HTMLDetailsElement;
    expect(pkg).toBeTruthy();
    expect(pkg.open).toBe(false);
    const summary = pkg.querySelector("summary") as HTMLElement;
    expect(summary.textContent).toContain("需求分析包");
    expect(summary.textContent).toContain("来源追溯已记录");
    expect(summary.textContent).toContain("素材 1");
    expect(container.querySelectorAll("[data-analysis-package]")).toHaveLength(1);

    const panel = container.querySelector('[data-work-workspace="studio"]') as HTMLElement;
    expect(within(panel).getAllByRole("heading", { name: ROWS[0]!.title })).toHaveLength(1);
  });

  it("labels a missing trace as a compact package warning without reopening the full package", async () => {
    mocks.issueDescription = "没有来源追溯";
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();

    const session = await screen.findByRole("region", { name: "分析会话" });
    const pkg = session.querySelector("[data-analysis-package]") as HTMLDetailsElement;
    expect(pkg.open).toBe(false);
    expect(pkg.querySelector("summary")?.textContent).toContain("来源追溯缺失");
    expect(container.querySelector('[data-analysis-package] [data-analysis-gap]')).toBeTruthy();
  });

  it("labels G3 with the real soft-risk count, records the summary in the gate note and keeps it after refresh", async () => {
    mocks.persistGateComment = true;
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_VALID_PRD) };
    mocks.issueDescription = G3_DESCRIPTION;
    const first = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();

    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    const approve = await within(card).findByRole("button", {
      name: "通过 PRD 确认，记录 2 项风险",
    });
    expect(card.textContent).toContain("BIZ-001");
    expect(card.textContent).toContain("OQ-001");
    fireEvent.click(approve);

    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest?.note).toContain("PRD 确认风险签认（2 项）");
    expect(mocks.gateRequest?.note).toContain("BIZ-001");
    expect(mocks.gateRequest?.note).toContain("OQ-001");

    await waitFor(() =>
      expect(
        first.container.querySelector('[data-epic-gate-step="gate_3"]')?.getAttribute("data-epic-gate-state"),
      ).toBe("done"),
    );
    expect(
      first.container.querySelector('[data-epic-gate-step="gate_4"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("now");
    const record = await waitFor(() => {
      const found = first.container.querySelector("[data-g3-risk-record]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(record.getAttribute("data-g3-risk-record")).toBe("2");
    expect(record.textContent).toContain("PRD 确认已记录风险（2 项）");
    expect(record.textContent).toContain("BIZ-001");
    expect(record.textContent).toContain("OQ-001");

    first.unmount();
    const second = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    const refreshed = await waitFor(() => {
      const found = second.container.querySelector("[data-g3-risk-record]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(refreshed.textContent).toContain("PRD 确认已记录风险（2 项）");
    expect(
      second.container.querySelector('[data-epic-gate-step="gate_3"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("done");
  });

  it("keeps the plain G3 label when there are no soft risks and omits a risk note", async () => {
    const noRiskCatalog = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.catalogRaw = {
      ...noRiskCatalog,
      knowledge: noRiskCatalog.knowledge.filter(
        (category) => category.key !== "biz" && category.key !== "oq",
      ),
    };
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_VALID_PRD) };
    mocks.issueDescription = [
      "支持列表导出。",
      "",
      "## 来源追溯",
      "",
      "- 来源：客户",
      "- 素材：M-001",
      "- 知识条目：BR-001",
      "",
      "## 范围",
      "",
      "- 列表导出",
      "",
      "## 排除项",
      "",
      "- 导入",
    ].join("\n");
    renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    const approve = await within(card).findByRole("button", { name: "通过 PRD 确认" });
    expect(within(card).queryByRole("button", { name: /记录 .* 项风险/ })).toBeNull();
    fireEvent.click(approve);
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest?.note).toBeUndefined();
  });

  it("does not record risks or mark G3 passed when the gate endpoint returns 409", async () => {
    mocks.catalogRaw = g3CatalogRaw(G3_STAGE_DOCS);
    mocks.docs = { ...baseDocs(), "doc-prd": g3StageDocDoc(2, G3_VALID_PRD) };
    mocks.issueDescription = G3_DESCRIPTION;
    mocks.gateError = Object.assign(new Error("blocked"), {
      body: {
        code: "requirement_gate_blocked",
        problems: ["PRD 确认预检：已确认规则 BR-001 未被 PRD 覆盖"],
      },
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    fireEvent.click(
      await within(card).findByRole("button", { name: "通过 PRD 确认，记录 2 项风险" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("门禁记录失败");
    expect(alert.textContent).toContain("PRD 确认预检：已确认规则 BR-001 未被 PRD 覆盖");
    expect(container.querySelector("[data-g3-risk-record]")).toBeNull();
    expect(
      container.querySelector('[data-epic-gate-step="gate_3"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("now");
    expect(mocks.updateIssue).not.toHaveBeenCalled();
  });

  it("lists requirement artifacts with real revisions/status, opens the library and shows version history or fallback", async () => {
    mocks.docVersions = {
      "doc-prd": [
        {
          number: 2,
          message: "AI 生成 PRD 草稿",
          action: "create",
          createdAt: "2026-12-17T00:00:00Z",
        },
        {
          number: 1,
          message: "docs workbench edit",
          action: "edit",
          createdAt: "2026-12-16T00:00:00Z",
        },
      ],
    };
    mocks.docs["doc-ued"] = {
      ...mocks.docs["doc-ued"]!,
      updatedAt: "2026-12-16T09:00:00Z",
    };
    const first = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();

    fireEvent.click(first.container.querySelector('[data-context-view="artifacts"]') as HTMLElement);
    await waitFor(() =>
      expect(first.container.querySelector('[data-studio-artifact="doc-prd"]')).toBeTruthy(),
    );
    const prdItem = first.container.querySelector('[data-studio-artifact="doc-prd"]') as HTMLElement;
    expect(prdItem.textContent).toContain("REQ-0241 PRD");
    expect(prdItem.textContent).toContain("revision 2");
    expect(prdItem.textContent).toContain("PRD");
    expect(prdItem.textContent).toContain("状态/版本：v2");
    expect(prdItem.textContent).toContain("未登记");
    expect(first.container.querySelector('[data-studio-artifact="doc-ued"]')).toBeTruthy();

    fireEvent.click(
      first.container.querySelector('[data-artifact-open-library="doc-prd"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(first.container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    expect(first.container.querySelector("[data-studio-artifact]")).toBeNull();

    first.unmount();
    const second = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    fireEvent.click(second.container.querySelector('[data-context-view="versions"]') as HTMLElement);
    await waitFor(() =>
      expect(second.container.querySelector('[data-studio-version-item="doc-prd:2"]')).toBeTruthy(),
    );
    const prdVersion = second.container.querySelector(
      '[data-studio-version-item="doc-prd:2"]',
    ) as HTMLElement;
    expect(prdVersion.textContent).toContain("v2");
    expect(prdVersion.textContent).toContain("AI 生成 PRD 草稿");
    expect(prdVersion.textContent).toContain("2026-12-17");
    await waitFor(() =>
      expect(second.container.querySelector('[data-studio-version-fallback="doc-ued"]')).toBeTruthy(),
    );
    const uedFallback = second.container.querySelector(
      '[data-studio-version-fallback="doc-ued"]',
    ) as HTMLElement;
    expect(uedFallback.textContent).toContain("暂无版本历史");
    expect(uedFallback.textContent).toContain("当前 revision 1");
    expect(uedFallback.textContent).toContain("更新于 2026-12-16");
  });

  it("shows explicit empty states for artifact and version tabs with no requirement documents", async () => {
    mocks.catalogRaw = { ...baseCatalogRaw(), stage_docs: [] };
    mocks.docs = baseDocs();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    fireEvent.click(container.querySelector('[data-context-view="artifacts"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-studio-artifacts-empty]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-studio-artifacts-empty]")?.textContent).toContain(
      "当前需求暂无产物或已登记文档",
    );
    fireEvent.click(container.querySelector('[data-context-view="versions"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-studio-versions-empty]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-studio-versions-empty]")?.textContent).toContain(
      "当前需求暂无产物版本记录",
    );
  });
});

describe("MULT-133 conversational workshop workspace and right rail", () => {
  it("drives the four-step header, capsules and preview from real workshop state without gates", async () => {
    mocks.assistantReplies = [
      { available: true, reply: "1. 一、确认范围\n2. 二、排除项" },
      {
        available: true,
        reply:
          "## 一、确认范围\n- 范围：跨端消息已读同步（来源：REQ-0241）\n## 二、排除项\n- 排除：报表",
      },
    ];
    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    const workspace = container.querySelector('[data-work-workspace="workshop"]') as HTMLElement;
    expect(workspace).toBeTruthy();
    expect(container.querySelector("[data-workshop-header]")?.textContent).toContain(
      "非需求文档 · 文档工坊",
    );
    expect(container.querySelector("[data-workshop-title]")?.textContent).toBe(
      "阶段进展周报 - 项目一",
    );
    expect(
      container.querySelector('[data-workshop-step="params"]')?.getAttribute("data-step-state"),
    ).toBe("now");
    expect(
      container.querySelector('[data-workshop-step="outline"]')?.getAttribute("data-step-state"),
    ).toBe("pending");
    expect(container.querySelector('[data-workshop-capsule="audience"]')?.textContent).toContain(
      "受众：内部项目组 / 管理层",
    );
    expect(container.querySelector('[data-workshop-capsule="purpose"]')?.textContent).toContain(
      "用途：同步阶段进展与里程碑状态",
    );
    expect(container.querySelector('[data-workshop-capsule="scope"]')?.textContent).toContain(
      "内部版",
    );
    expect(container.querySelector('[data-workshop-capsule="related"]')?.textContent).toContain(
      "关联需求 0",
    );
    expect(container.querySelector('[data-workshop-capsule="basis-docs"]')?.textContent).toContain(
      "依据阶段文档 2 篇",
    );
    expect(container.querySelector("[data-workshop-preview-empty]")).toBeTruthy();
    expect(
      container.querySelector('[data-workshop-right-tab="preview"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(
      container.querySelector('[data-workshop-template="requirement_confirmation"]') as HTMLElement,
    );
    expect(container.querySelector("[data-workshop-title]")?.textContent).toBe(
      "需求确认单 - 项目一",
    );
    expect(container.querySelector('[data-workshop-capsule="audience"]')?.textContent).toContain(
      "受众：业务方 / 客户",
    );
    expect(container.querySelector('[data-workshop-capsule="scope"]')?.textContent).toContain(
      "对外版 · 待脱敏确认",
    );
    fireEvent.click(screen.getByLabelText(/REQ-0241/));
    expect(container.querySelector('[data-workshop-capsule="related"]')?.textContent).toContain(
      "关联需求 1",
    );

    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));
    await waitFor(() =>
      expect(
        container.querySelector('[data-workshop-step="outline"]')?.getAttribute("data-step-state"),
      ).toBe("now"),
    );
    expect(
      container.querySelector('[data-workshop-step="params"]')?.getAttribute("data-step-state"),
    ).toBe("done");
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-preview]")?.textContent).toContain(
        "一、确认范围",
      ),
    );
    expect(container.querySelector('[data-workshop-preview-source="outline"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    await waitFor(() =>
      expect(
        container.querySelector('[data-workshop-step="body"]')?.getAttribute("data-step-state"),
      ).toBe("now"),
    );
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-preview]")?.textContent).toContain(
        "范围：跨端消息已读同步",
      ),
    );
    expect(container.querySelector('[data-workshop-preview-source="body"]')).toBeTruthy();
    expect(workspace.textContent).not.toMatch(/G[2-5]/);
    expect(workspace.textContent).not.toContain("pipeline:artifact");
  });

  it("shows right-rail preview, citations and versions for an existing document and restores it across works", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[]; archive_docs: { id: string; title: string; revision: number; folder_id: string }[] };
    raw.stage_docs.push({
      doc_id: "doc-ws",
      doc_title: "阶段进展周报 - 项目一",
      revision: 1,
      category: "阶段交流材料",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿 · v1",
      source_knowledge_ids: ["BIZ-001"],
    });
    raw.archive_docs = [
      { id: "doc-archive-biz", title: "业务知识归档 - 项目一", revision: 2, folder_id: "folder-archive" },
    ];
    mocks.docs["doc-ws"] = {
      id: "doc-ws",
      title: "阶段进展周报 - 项目一",
      revision: 1,
      content: [
        "- 项目：项目一",
        "- 关联需求：REQ-0241",
        "- 文档类型：阶段交流材料",
        "- 状态/版本说明：AI 草稿 · v1",
        "- 来源知识条目：BIZ-001、OQ-001",
        "- 文档模板：阶段进展周报 / 里程碑汇报",
        "- 受众：内部项目组 / 管理层",
        "- 用途：同步阶段进展与里程碑状态",
        "- 可见范围：内部",
        "- 文档状态：AI 草稿",
        "- 依据素材：M-001",
        "- 依据阶段文档：doc-prd@2",
        "- 依据归档：doc-archive-biz@2",
        "- 生成方式：AI 对话生成",
        "",
        "## 正文",
        "",
        "## 一、阶段概览",
        "- 原始内容（来源：BIZ-001，待确认）",
      ].join("\n"),
    };
    mocks.docVersions["doc-ws"] = [
      {
        number: 1,
        message: "文档工坊创建 阶段交流材料",
        action: "create",
        createdAt: "2026-12-17T00:00:00Z",
      },
    ];

    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-doc-item="doc-ws"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-workshop-doc-item="doc-ws"]') as HTMLElement);
    const review = await screen.findByRole("region", { name: "审阅与定稿" });
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("AI 草稿"));

    expect(container.querySelector("[data-workshop-title]")?.textContent).toBe(
      "阶段进展周报 - 项目一",
    );
    expect(
      container.querySelector('[data-workshop-step="params"]')?.getAttribute("data-step-state"),
    ).toBe("done");
    expect(
      container.querySelector('[data-workshop-step="review"]')?.getAttribute("data-step-state"),
    ).toBe("now");
    expect(container.querySelector('[data-workshop-capsule="audience"]')?.textContent).toContain(
      "受众：内部项目组 / 管理层",
    );
    expect(container.querySelector('[data-workshop-capsule="related"]')?.textContent).toContain(
      "关联需求 1",
    );
    expect(container.querySelector('[data-workshop-capsule="basis-docs"]')?.textContent).toContain(
      "依据阶段文档 1 篇 · 依据归档 1 篇",
    );
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-preview]")?.textContent).toContain(
        "一、阶段概览",
      ),
    );
    expect(container.querySelector("[data-workshop-preview]")?.textContent).toContain(
      "原始内容（来源：BIZ-001，待确认）",
    );
    expect(container.querySelector("[data-workshop-preview]")?.textContent).not.toContain(
      "文档模板",
    );

    fireEvent.click(container.querySelector('[data-workshop-right-tab="citations"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-citations]")).toBeTruthy(),
    );
    const citations = container.querySelector("[data-workshop-citations]") as HTMLElement;
    expect(citations.querySelector('[data-workshop-citation-stage-doc="doc-prd"]')?.textContent).toContain(
      "REQ-0241 PRD",
    );
    expect(citations.querySelector('[data-workshop-citation-stage-doc="doc-prd"]')?.textContent).toContain(
      "doc-prd@2",
    );
    expect(
      citations.querySelector('[data-workshop-citation-archive-doc="doc-archive-biz"]')?.textContent,
    ).toContain("doc-archive-biz@2");
    expect(
      citations.querySelector('[data-workshop-citation-unconfirmed="BIZ-001"]')?.textContent,
    ).toContain("待确认");
    expect(
      citations.querySelector('[data-workshop-citation-unconfirmed="OQ-001"]')?.textContent,
    ).toContain("待确认");
    expect(citations.querySelector('[data-workshop-citation-material="M-001"]')?.textContent).toContain(
      "不直接引用",
    );
    expect(citations.querySelector('[data-workshop-citation-confirmed-knowledge]')).toBeNull();

    fireEvent.click(
      citations.querySelector('[data-workshop-citation-open="doc-prd"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    openWorkshop();
    await screen.findByRole("region", { name: "审阅与定稿" });
    openContext();
    fireEvent.click(container.querySelector('[data-workshop-right-tab="versions"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-version-item="doc-ws:1"]')).toBeTruthy(),
    );
    const versionItem = container.querySelector(
      '[data-workshop-version-item="doc-ws:1"]',
    ) as HTMLElement;
    expect(versionItem.textContent).toContain("v1");
    expect(versionItem.textContent).toContain("文档工坊创建 阶段交流材料");
  });

  it("shows a current-revision versions fallback when an existing document has no version history", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[] };
    raw.stage_docs.push({
      doc_id: "doc-ws",
      doc_title: "阶段进展周报 - 项目一",
      revision: 2,
      category: "阶段交流材料",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "待审 · v2",
      source_knowledge_ids: [],
    });
    mocks.docs["doc-ws"] = {
      id: "doc-ws",
      title: "阶段进展周报 - 项目一",
      revision: 2,
      content: [
        "- 项目：项目一",
        "- 文档类型：阶段交流材料",
        "- 状态/版本说明：待审 · v2",
        "- 文档模板：阶段进展周报 / 里程碑汇报",
        "- 受众：内部项目组 / 管理层",
        "- 用途：同步阶段进展与里程碑状态",
        "- 可见范围：内部",
        "- 文档状态：待审",
        "- 生成方式：AI 对话生成",
        "",
        "## 正文",
        "",
        "## 一、阶段概览",
        "- 内容（来源：BIZ-001，待确认）",
      ].join("\n"),
    };
    mocks.docVersions["doc-ws"] = [];

    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-doc-item="doc-ws"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-workshop-doc-item="doc-ws"]') as HTMLElement);
    await screen.findByRole("region", { name: "审阅与定稿" });
    fireEvent.click(container.querySelector('[data-workshop-right-tab="versions"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-version-fallback="doc-ws"]')).toBeTruthy(),
    );
    const fallback = container.querySelector(
      '[data-workshop-version-fallback="doc-ws"]',
    ) as HTMLElement;
    expect(fallback.textContent).toContain("暂无历史版本记录");
    expect(fallback.textContent).toContain("当前状态：待审 · revision 2");
  });

  it("enters from the library with category and optional requirement context and restores the session across work switches", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    fireEvent.click(categoryButton("ued") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-index-open-library="ued"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-index-open-library="ued"]') as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector('[data-stage-filter="UED"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    fireEvent.click(container.querySelector("[data-library-generate]") as HTMLElement);
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    openContext();
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();
    expect(container.querySelector("[data-workshop-seed-category]")?.textContent).toContain(
      "文档库入口分类：UED",
    );
    expect(container.querySelector('[data-workshop-capsule="related"]')?.textContent).toContain(
      "关联需求 1",
    );
    expect((screen.getByLabelText(/REQ-0241/) as HTMLInputElement).checked).toBe(true);
    expect(container.querySelector("[data-workshop-preview-empty]")).toBeTruthy();

    fireEvent.click(container.querySelector('[data-workshop-right-tab="versions"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-versions-empty]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-workshop-versions-empty]")?.textContent).toContain(
      "创建文档后可查看版本记录",
    );

    fireEvent.click(
      container.querySelector('[data-workshop-template="requirement_confirmation"]') as HTMLElement,
    );
    openStudio();
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    expect(container.querySelector("[data-workshop-title]")?.textContent).toBe(
      "需求确认单 - 项目一",
    );
    expect(
      container.querySelector('[data-workshop-template="requirement_confirmation"]')?.getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(container.querySelector("[data-workshop-seed-category]")?.textContent).toContain(
      "文档库入口分类：UED",
    );
    expect((screen.getByLabelText(/REQ-0241/) as HTMLInputElement).checked).toBe(true);
  });
});

describe("MULT-134 closed-loop walkthrough, polish and cleanup", () => {
  it("walks the standard requirement path from G3 risk record through G4 and G5 with refreshed steps and right rail", async () => {
    mocks.catalogRaw = g3CatalogRaw(g4StageDocs(true));
    mocks.docs = { ...baseDocs(), "doc-prd": g4PrdDoc(2), "doc-ued": g4UedDoc(2) };
    mocks.timelineComments = [
      { type: "comment", content: "/note\n<!-- pipeline:gate gate=gate_2 -->", created_at: "2026-12-16T00:00:00Z" },
      {
        type: "comment",
        content:
          "/note\n<!-- pipeline:artifact stage=station_3 kind=prd -->\n\nPRD：[PRD - REQ-0241 跨端消息已读同步](mention://doc/doc-prd)",
        created_at: "2026-12-16T01:00:00Z",
      },
      {
        type: "comment",
        content:
          "/note\n<!-- pipeline:gate gate=gate_3 -->\n\nPRD 确认风险签认（2 项）：\n- BIZ-001 待确认知识\n- OQ-001 未决 OQ",
        created_at: "2026-12-17T00:00:00Z",
      },
      {
        type: "comment",
        content:
          "/note\n<!-- pipeline:artifact stage=station_4 kind=ued -->\n\nUED：[UED - REQ-0241 跨端消息已读同步](mention://doc/doc-ued)",
        created_at: "2026-12-17T01:00:00Z",
      },
      { type: "comment", content: G5_DECISION_COMMENT, created_at: "2026-12-17T07:00:00Z" },
    ];
    mocks.issueDescription = G4_DESCRIPTION;
    mocks.persistGateComment = true;
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();

    await waitFor(() =>
      expect(container.querySelector('[data-g3-risk-record="2"]')).toBeTruthy(),
    );
    const g4Card = await screen.findByRole("region", { name: "设计确认卡" });
    expect(
      container.querySelector('[data-epic-gate-step="gate_4"]')?.getAttribute("data-epic-gate-state"),
    ).toBe("now");
    const g4Approve = await within(g4Card).findByRole("button", { name: "通过设计确认" });
    await waitFor(() => expect((g4Approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(g4Approve);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_4"));

    const g5Card = await screen.findByRole("region", { name: "契约确认卡" });
    await waitFor(() =>
      expect(
        container.querySelector('[data-epic-gate-step="gate_4"]')?.getAttribute("data-epic-gate-state"),
      ).toBe("done"),
    );
    const g5Approve = await within(g5Card).findByRole("button", { name: "通过契约确认" });
    await waitFor(() => expect((g5Approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(g5Approve);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_5"));
    await waitFor(() =>
      expect(
        container.querySelector('[data-epic-gate-step="gate_5"]')?.getAttribute("data-epic-gate-state"),
      ).toBe("done"),
    );
    expect(container.querySelectorAll("[data-epic-gate-step][data-epic-gate-state='done']")).toHaveLength(4);
    expect(container.querySelector("[data-g5-handoff-notice]")?.textContent).toContain(
      "已生成契约确认交接清单并写入需求 Issue",
    );
    expect(container.querySelectorAll("[data-context-capsule]").length).toBeGreaterThanOrEqual(6);
    expect(container.querySelector("[data-g3-risk-record]")?.textContent).toContain(
      "PRD 确认已记录风险（2 项）",
    );

    fireEvent.click(container.querySelector('[data-context-view="artifacts"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-studio-artifacts]")).toBeTruthy());
    expect(container.querySelector("[data-studio-artifacts]")?.textContent).toContain(
      "PRD - REQ-0241 跨端消息已读同步",
    );
  });

  it("walks the read-only evidence path: keeps pending knowledge source and jumps to the research workbench", async () => {
    setupEvidence();
    const first = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(first.container.querySelector('[data-evidence-pending="BR-005"]')).toBeTruthy(),
    );
    const pending = first.container.querySelector('[data-evidence-pending="BR-005"]') as HTMLElement;
    expect(pending.textContent).toContain("来源：素材：M-001");
    expect(pending.textContent).toContain("待确认");
    expect(first.container.querySelector('[data-evidence-action="confirm"]')).toBeNull();
    fireEvent.click(pending.querySelector('[data-evidence-action="open-research"]') as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    openPending();
    expect(first.container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy();
    expect(
      first.container.querySelector('[data-pending-action="open-research"][data-pending-id="BR-005"]'),
    ).toBeTruthy();

    first.unmount();
    const second = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    await waitFor(() =>
      expect(second.container.querySelector('[data-evidence-pending="BR-005"]')?.textContent).toContain(
        "来源：素材：M-001",
      ),
    );
  });

  it("walks the workshop path from the library entry through outline, draft, review and finalize with the right rail", async () => {
    mocks.assistantReplies = [
      { available: true, reply: "# 需求确认单大纲\n1. 一、确认范围\n2. 二、排除项" },
      {
        available: true,
        reply:
          "## 一、确认范围\n- 范围：跨端消息已读同步（来源：REQ-0241）\n- 知识：门店补货流程（来源：BIZ-001，待确认）",
      },
    ];
    const { container } = renderWorkbench();
    openStageLibrary();
    await waitFor(() => expect(container.querySelector("[data-library-generate]")).toBeTruthy());
    fireEvent.click(container.querySelector("[data-library-generate]") as HTMLElement);
    await screen.findByRole("button", { name: "确认参数，生成大纲" });
    openContext();
    fireEvent.click(
      container.querySelector('[data-workshop-template="requirement_confirmation"]') as HTMLElement,
    );
    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));

    const outline = (await screen.findByLabelText("文档大纲")) as HTMLTextAreaElement;
    await waitFor(() => expect(outline.value).toContain("需求确认单大纲"));
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-preview]")?.textContent).toContain("确认范围"),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));

    const body = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("范围：跨端消息已读同步"));
    await waitFor(() =>
      expect(container.querySelector("[data-workshop-preview]")?.textContent).toContain(
        "范围：跨端消息已读同步",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "创建文档" }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const review = await screen.findByRole("region", { name: "审阅与定稿" });
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("AI 草稿"));

    fireEvent.click(container.querySelector('[data-workshop-right-tab="citations"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-workshop-citations]")).toBeTruthy());
    expect(
      container.querySelector('[data-workshop-citation-stage-doc="doc-prd"]')?.textContent,
    ).toContain("doc-prd@2");
    fireEvent.click(container.querySelector('[data-workshop-right-tab="versions"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-workshop-versions]")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "提交待审" }));
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("待审"));
    expect((screen.getByRole("button", { name: "定稿" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(review).getByRole("button", { name: "应用脱敏处理" }));
    await waitFor(() =>
      expect(review.querySelector('[data-redaction-kind="internal_id"]')).toBeNull(),
    );
    const ack = within(review).getByRole("button", {
      name: "确认脱敏检查结果",
    }) as HTMLButtonElement;
    await waitFor(() => expect(ack.disabled).toBe(false));
    fireEvent.click(ack);
    await waitFor(() =>
      expect(
        within(review).getByRole("region", { name: "对外脱敏检查" }).getAttribute(
          "data-desensitize-ack",
        ),
      ).toBe("true"),
    );
    fireEvent.click(screen.getByRole("button", { name: "定稿" }));
    await waitFor(() => expect(review.getAttribute("data-workshop-status")).toBe("已定稿"));
    expect(
      container.querySelector('[data-workshop-step="review"]')?.getAttribute("data-step-state"),
    ).toBe("done");
    expect(container.querySelector('[data-workshop-capsule="scope"]')?.textContent).toContain(
      "对外版",
    );
  });

  it("walks the document library path: stage doc edit, knowledge browse, artifact deep link and candidate jump", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    openStageLibrary();
    await waitFor(() => expect(container.querySelector('[data-doc="doc-prd"]')).toBeTruthy());

    fireEvent.click(container.querySelector('[data-stage-filter="UED"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-doc="doc-ued"]')).toBeTruthy());
    expect(container.querySelector('[data-doc="doc-prd"]')).toBeNull();
    fireEvent.click(container.querySelector('[data-doc="doc-ued"]') as HTMLElement);
    const editor = (await screen.findByLabelText("文档正文")) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: `${editor.value}\n补充说明` } });
    fireEvent.click(screen.getByRole("button", { name: "保存文档" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    expect(mocks.updateDoc.mock.calls[0]?.[0]).toMatchObject({ id: "doc-ued" });

    fireEvent.click(container.querySelector('[data-library-tab="knowledge"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-entry="BIZ-001"]')).toBeTruthy());
    fireEvent.click(container.querySelector('[data-knowledge-category="oq"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-entry="OQ-001"]')).toBeTruthy());

    openStudio();
    await screen.findByRole("region", { name: "逐需求分析" });
    fireEvent.click(container.querySelector('[data-context-view="artifacts"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-open="doc-prd"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-artifact-open="doc-prd"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    expect(
      container.querySelector('[data-library-tab="stageDocs"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    expect(container.querySelector('[data-action="new-candidate"]')).toBeTruthy();
    expect(screen.queryByRole("form", { name: "补充需求/来源" })).toBeNull();
    mocks.onSelectRequirement.mockClear();
    fireEvent.click(container.querySelector('[data-action="new-candidate"]') as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ zone: "output" });
    expect(mocks.createIssue).not.toHaveBeenCalled();
    expect(mocks.onSelectRequirement).not.toHaveBeenCalled();
  });

  it("offers retry on every catalog failure surface and recovers after retry", async () => {
    const requestImpl = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => Promise<unknown>;
    let knowledgeAttempts = 0;
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/knowledge-base")) {
          knowledgeAttempts += 1;
          if (knowledgeAttempts === 1) throw new Error("知识库服务异常");
        }
        return requestImpl(path, init);
      },
    );
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(categoryButton("pending") as HTMLElement);
    const pending = await waitFor(() => {
      const found = container.querySelector("[data-pending-view]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    await waitFor(() =>
      expect(within(pending).getByRole("alert").textContent).toContain("知识库服务异常"),
    );
    expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeNull();
    fireEvent.click(within(pending).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeTruthy(),
    );
    expect(knowledgeAttempts).toBeGreaterThanOrEqual(2);

    fireEvent.click(categoryButton("prd") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-index-open-library="prd"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-index-open-library="prd"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-doc="doc-prd"]')).toBeTruthy(),
    );
    expect(container.querySelector("[data-library-generate]")).toBeTruthy();
  });

  it("shows explicit loading states while the knowledge-base catalog is loading", async () => {
    const requestImpl = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => Promise<unknown>;
    const release: { resolve: () => void } = { resolve: () => {} };
    const gate = new Promise<void>((resolve) => {
      release.resolve = resolve;
    });
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path.endsWith("/knowledge-base")) await gate;
      return requestImpl(path, init);
    });
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(categoryButton("pending") as HTMLElement);
    expect(container.querySelector("[data-pending-view]")?.textContent).toContain(
      "正在加载待我拍板事项",
    );
    expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeNull();

    release.resolve();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeTruthy(),
    );
    expect(container.querySelector("[data-pending-view]")?.textContent).not.toContain(
      "正在加载待我拍板事项",
    );
  });

  it("shows timeline loading/failure states with retry in the studio and evidence panels, and recovers", async () => {
    mocks.timelineError = new Error("时间线读取失败");
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    openContext();
    const studio = container.querySelector('[data-work-workspace="studio"]') as HTMLElement;
    const studioError = await waitFor(() => {
      const found = container.querySelector('[data-studio-timeline-state="error"]') as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(studioError.textContent).toContain("时间线读取失败");
    const evidenceError = await waitFor(() => {
      const found = container.querySelector('[data-evidence-timeline-state="error"]') as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(evidenceError.textContent).toContain("时间线读取失败");
    expect(within(studio).getByRole("button", { name: "重试" })).toBeTruthy();
    expect(container.querySelectorAll("[data-evidence-timeline-state='error']")).toHaveLength(1);

    mocks.timelineError = null;
    fireEvent.click(within(studioError).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(
        container.querySelector('[data-epic-gate-step="gate_2"]')?.getAttribute("data-epic-gate-state"),
      ).toBe("done"),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-timeline-state]')).toBeNull(),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-evidence-pending="BIZ-001"]')).toBeTruthy(),
    );
  });

  it("shows a retryable workshop version-history error and recovers", async () => {
    const raw = mocks.catalogRaw as { stage_docs: unknown[] };
    raw.stage_docs.push({
      doc_id: "doc-ws",
      doc_title: "阶段进展周报 - 项目一",
      revision: 1,
      category: "阶段交流材料",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿 · v1",
      source_knowledge_ids: ["BIZ-001"],
    });
    mocks.docs["doc-ws"] = {
      id: "doc-ws",
      title: "阶段进展周报 - 项目一",
      revision: 1,
      content: [
        "- 项目：项目一",
        "- 文档类型：阶段交流材料",
        "- 状态/版本说明：AI 草稿 · v1",
        "- 文档模板：阶段进展周报 / 里程碑汇报",
        "- 文档状态：AI 草稿",
        "",
        "## 正文",
        "",
        "## 一、阶段概览",
        "- 原始内容（来源：BIZ-001，待确认）",
      ].join("\n"),
    };
    mocks.docVersionsErrors = ["doc-ws"];
    const { container } = renderWorkbench();
    openWorkshop();
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-doc-item="doc-ws"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-workshop-doc-item="doc-ws"]') as HTMLElement);
    await screen.findByRole("region", { name: "审阅与定稿" });
    fireEvent.click(container.querySelector('[data-workshop-right-tab="versions"]') as HTMLElement);
    const versionsError = await waitFor(() => {
      const found = container.querySelector("[data-workshop-versions-error]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(versionsError.textContent).toContain("版本历史暂不可用");

    mocks.docVersionsErrors = [];
    fireEvent.click(within(versionsError).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-version-fallback="doc-ws"]')).toBeTruthy(),
    );
  });

  it("uses semantic landmarks and pressed buttons without legacy zone tab roles, and keeps visible focus styles", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    openStudio();
    const toggle = container.querySelector(
      "[data-focus-review-header] [data-context-toggle]",
    ) as HTMLElement;
    if (container.querySelector("[data-context-panel]")) fireEvent.click(toggle);
    await screen.findByRole("region", { name: "逐需求分析" });

    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(0);
    expect(screen.getByRole("complementary", { name: "文档工作台导航" })).toBeTruthy();
    expect(container.querySelector('[data-work-type="studio"]')).toBeNull();
    expect(container.querySelector("[data-context-panel]")).toBeNull();
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();

    for (const selector of [
      '[data-secondary-entry="pending"]',
      "[data-current-epic]",
      "[data-return-to-chat]",
      "[data-focus-review-exit]",
    ]) {
      const control = container.querySelector(selector) as HTMLElement | null;
      expect(control).toBeTruthy();
      expect(control?.className).toMatch(/focus-visible:(outline|ring)/);
    }
    for (const button of container.querySelectorAll(
      "[data-docs-shell-sidebar] button, [data-focus-review-header] button",
    )) {
      const label =
        (button.textContent ?? "").trim() ||
        button.getAttribute("aria-label") ||
        button.getAttribute("title");
      expect(label).toBeTruthy();
    }
  });
});

describe("MULT-160 L0→L1 split tree, per-L1 artifacts and backlinks", () => {
  const SPLIT_L0 = requirementRow({
    id: "REQ-0241",
    issueId: "issue-REQ-0241",
    title: "跨端消息已读同步",
    statusKey: "station_3",
    status: "PRD 定稿",
  });
  const SPLIT_L1 = requirementRow({
    id: "REQ-0242",
    issueId: "issue-REQ-0242",
    title: "已读状态同步接口",
    parentIssueId: "issue-REQ-0241",
    statusKey: "station_2",
    status: "客户调研",
  });
  const SPLIT_L1_B = requirementRow({
    id: "REQ-0243",
    issueId: "issue-REQ-0243",
    title: "未读数角标",
    parentIssueId: "issue-REQ-0241",
    statusKey: "gate_4",
    status: "UED 确认",
  });
  const SPLIT_ROWS = [SPLIT_L0, SPLIT_L1, SPLIT_L1_B] as const;

  function splitCatalogRaw(options: { stageDocs?: unknown[]; knowledge?: unknown[] } = {}) {
    const raw = baseCatalogRaw();
    return {
      ...raw,
      knowledge: options.knowledge ?? raw.knowledge,
      stage_docs: options.stageDocs ?? [
        {
          doc_id: "doc-prd-l0",
          doc_title: "PRD - REQ-0241 跨端消息已读同步",
          revision: 2,
          category: "PRD",
          project: "项目一",
          related_requirements: ["REQ-0241"],
          version_note: "v2",
          source_knowledge_ids: [],
        },
        {
          doc_id: "doc-ued-l1",
          doc_title: "UED - REQ-0242 已读状态同步接口",
          revision: 1,
          category: "UED",
          project: "项目一",
          related_requirements: ["REQ-0242"],
          version_note: "v1",
          source_knowledge_ids: [],
          parent_requirement: "REQ-0241",
          split_item: "REQ-0242",
        },
      ],
    };
  }

  function validPrdDoc(id: string, reqId: string, title: string): DocRecord {
    return {
      id,
      title,
      revision: 2,
      content: [
        "- 项目：项目一",
        `- 关联需求：${reqId}`,
        "- 文档类型：PRD",
        "- 状态/版本说明：v1",
        "- 来源知识条目：无",
        "",
        "## 正文",
        "",
        "### REQ-001 列表导出",
        "- 优先级：P1",
        "- 验收标准：",
        "  - 导出列表仅包含已审批订单",
        "",
      ].join("\n"),
    };
  }

  it("renders the collapsible L0→L1 split tree with gate, PRD/UED and pending state per node", async () => {
    mocks.catalogRaw = splitCatalogRaw();
    const { container } = renderWorkbench({
      requirements: SPLIT_ROWS,
      projectRequirements: SPLIT_ROWS,
      selected: SPLIT_L0,
    });
    openStudio();
    openContext();
    const sidebar = screen.getByRole("complementary", { name: "文档工作台导航" });
    const tree = within(sidebar).getByRole("region", { name: "L0→L1 拆分树" });
    expect(tree.querySelector('[data-split-root="REQ-0241"]')).toBeTruthy();

    await waitFor(() =>
      expect(
        tree
          .querySelector('[data-split-prd="REQ-0241"]')
          ?.getAttribute("data-split-doc-state"),
      ).toBe("present"),
    );
    const l0 = tree.querySelector('[data-split-node="REQ-0241"]') as HTMLElement;
    expect(l0.getAttribute("data-split-level")).toBe("L0");
    expect(l0.textContent).toContain("跨端消息已读同步");
    expect(tree.querySelector('[data-split-gate="REQ-0241"]')?.textContent).toContain("PRD");
    expect(tree.querySelector('[data-split-pending="REQ-0241"]')?.textContent).toContain("2");

    const l1 = tree.querySelector('[data-split-node="REQ-0242"]') as HTMLElement;
    expect(l1.getAttribute("data-split-level")).toBe("L1");
    expect(l1.textContent).toContain("已读状态同步接口");
    expect(tree.querySelector('[data-split-gate="REQ-0242"]')?.textContent).toContain("范围确认");
    expect(
      tree.querySelector('[data-split-prd="REQ-0242"]')?.getAttribute("data-split-doc-state"),
    ).toBe("missing");
    expect(
      tree.querySelector('[data-split-ued="REQ-0242"]')?.getAttribute("data-split-doc-state"),
    ).toBe("present");
    expect(tree.querySelectorAll('[data-split-node="REQ-0243"]')).toHaveLength(1);
    expect(tree.querySelector('[data-split-gate="REQ-0243"]')?.textContent).toContain("设计确认");

    const toggle = tree.querySelector('[data-split-root-toggle="REQ-0241"]') as HTMLElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(tree.querySelector('[data-split-children="REQ-0241"]')).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(tree.querySelector('[data-split-children="REQ-0241"]')).toBeTruthy();

    fireEvent.click(tree.querySelector('[data-split-select="REQ-0242"]') as HTMLElement);
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0242");
    fireEvent.click(
      tree.querySelector(
        '[data-split-action="studio"][data-split-action-requirement="REQ-0242"]',
      ) as HTMLElement,
    );
    expect(mocks.onSelectRequirement).toHaveBeenLastCalledWith("REQ-0242");
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
  });

  it("keeps the L0 PRD confirmation flow scoped to the parent issue", async () => {
    mocks.catalogRaw = splitCatalogRaw({
      knowledge: [],
      stageDocs: [
        {
          doc_id: "doc-prd-l0",
          doc_title: "PRD - REQ-0241 跨端消息已读同步",
          revision: 2,
          category: "PRD",
          project: "项目一",
          related_requirements: ["REQ-0241"],
          version_note: "v1",
          source_knowledge_ids: [],
        },
      ],
    });
    mocks.docs = {
      ...baseDocs(),
      "doc-prd-l0": validPrdDoc("doc-prd-l0", "REQ-0241", "PRD - REQ-0241 跨端消息已读同步"),
    };
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-16T00:00:00Z",
      },
    ];
    mocks.issueDescription =
      "支持跨端已读同步。\n\n## 来源追溯\n\n- 来源：客户\n- 素材：M-001";
    renderWorkbench({
      requirements: SPLIT_ROWS,
      projectRequirements: SPLIT_ROWS,
      selected: SPLIT_L0,
    });
    openStudio();
    openContext();
    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    fireEvent.click(within(card).getByRole("button", { name: /通过 PRD 确认/ }));
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest).toMatchObject({
      issueId: "issue-REQ-0241",
      gateId: "gate_3",
    });
  });
});


describe("MULT-162 material scope and usage in workshop and studio", () => {
  it("lets the docs workshop select project materials and shows citations, unused materials and truncation", async () => {
    const raw = mocks.catalogRaw as { materials: Record<string, unknown>[] };
    raw.materials = [
      { doc_id: "doc-mat", doc_title: "M-001 访谈", material_id: "M-001", name: "访谈纪要", status: "已处理" },
      { doc_id: "doc-mat-2", doc_title: "M-002 导出访谈", material_id: "M-002", name: "导出访谈", status: "已处理" },
      { doc_id: "doc-mat-3", doc_title: "M-003 旧计划", material_id: "M-003", name: "旧计划", status: "待处理" },
    ];
    const usage = {
      available: [
        { id: "M-001", title: "访谈纪要", status: "已处理", confirmed: true, excerpt: "客户希望微信渠道也能查询订单。" },
        { id: "M-003", title: "旧计划", status: "待处理", confirmed: false, excerpt: "旧计划待确认。" },
      ],
      used: ["M-001"],
      unused: ["M-003"],
      truncated: true,
      truncationNotes: ["项目素材较多，索引仅列出前部素材。"],
    };
    mocks.assistantReplies = [
      {
        available: true,
        reply: "# 大纲\n1. 一、阶段概览",
        citations: [{ type: "material", id: "M-001", title: "访谈纪要", quote: "客户希望微信渠道也能查询订单。" }],
        materialUsage: usage,
      },
      {
        available: true,
        reply: "## 一、阶段概览\n- 客户希望微信渠道也能查询订单（来源：M-001）",
        citations: [{ type: "material", id: "M-001", title: "访谈纪要" }],
        materialUsage: usage,
      },
    ];
    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });

    expect(container.querySelector('[data-workshop-material-option="M-001"]')).toBeTruthy();
    expect(container.querySelector('[data-workshop-material-status="M-003"]')?.textContent).toContain("待确认");
    fireEvent.click(container.querySelector('[data-workshop-material-option="M-002"]') as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));

    await waitFor(() => expect(mocks.assistantRequests).toHaveLength(1));
    const request = mocks.assistantRequests[0] as { materialIds?: string[]; message: string };
    expect(request.materialIds).toEqual(["M-001", "M-003"]);
    expect(request.message).toContain("M-003");
    expect(request.message).toContain("待确认");

    const used = await waitFor(() => {
      const node = container.querySelector('[data-workshop-material-used="M-001"]');
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(used.textContent).toContain("访谈纪要");
    expect(container.querySelector('[data-workshop-material-quote="M-001"]')?.textContent).toContain(
      "客户希望微信渠道也能查询订单。",
    );
    expect(container.querySelector('[data-workshop-material-unused-id="M-003"]')?.textContent).toContain("旧计划");
    expect(container.querySelector("[data-workshop-material-truncated]")?.textContent).toContain(
      "项目素材较多",
    );
    expect(container.querySelector("[data-workshop-material-pending-note]")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    await waitFor(() => expect(mocks.assistantRequests).toHaveLength(2));
    const bodyRequest = mocks.assistantRequests[1] as { materialIds?: string[] };
    expect(bodyRequest.materialIds).toEqual(["M-001", "M-003"]);
    await waitFor(() =>
      expect(container.querySelector('[data-workshop-material-used="M-001"]')).toBeTruthy(),
    );
  });

  it("lets requirement analysis add extra materials and shows used/unused materials with excerpts", async () => {
    const raw = mocks.catalogRaw as { materials: Record<string, unknown>[] };
    raw.materials = [
      { doc_id: "doc-mat", doc_title: "M-001 访谈", material_id: "M-001", name: "访谈纪要", status: "已处理" },
      { doc_id: "doc-mat-2", doc_title: "M-002 折扣访谈", material_id: "M-002", name: "折扣访谈", status: "已处理" },
      { doc_id: "doc-mat-3", doc_title: "M-003 迁移计划", material_id: "M-003", name: "迁移计划", status: "待处理" },
    ];
    mocks.assistantReply = {
      available: true,
      reply: "折扣审批需要财务复核（M-002）。",
      citations: [
        { type: "material", id: "M-002", title: "折扣访谈", quote: "折扣审批需要财务复核。" },
      ],
      materialUsage: {
        available: [
          { id: "M-001", title: "访谈纪要", status: "已处理", confirmed: true, source: "trace" },
          { id: "M-002", title: "折扣访谈", status: "已处理", confirmed: true, source: "selected", excerpt: "折扣审批需要财务复核。" },
          { id: "M-003", title: "迁移计划", status: "待处理", confirmed: false, source: "selected", excerpt: "旧系统迁移计划尚未确认。" },
        ],
        used: ["M-002"],
        unused: ["M-001", "M-003"],
        truncated: true,
        truncationNotes: ["素材片段总长超过上下文预算，其余素材片段未放入上下文。"],
      },
    };
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    await screen.findByRole("region", { name: "分析会话" });

    const option = container.querySelector('[data-analysis-material-option="M-002"]') as HTMLElement;
    expect(option).toBeTruthy();
    expect(
      container.querySelector('[data-analysis-material-option-row="M-003"]')?.textContent,
    ).toContain("待确认");
    fireEvent.click(option);
    fireEvent.change(screen.getByLabelText("向分析助手提问"), {
      target: { value: "折扣审批怎么走？" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => expect(mocks.assistantRequests).toHaveLength(1));
    const request = mocks.assistantRequests[0] as { materialIds?: string[]; message: string };
    expect(request.materialIds).toEqual(["M-002"]);
    expect(request.message).toBe("折扣审批怎么走？");

    await waitFor(() =>
      expect(container.querySelector('[data-analysis-material-used="M-002"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-analysis-material-quote="M-002"]')?.textContent).toContain(
      "折扣审批需要财务复核。",
    );
    expect(container.querySelector('[data-analysis-material-unused-id="M-001"]')).toBeTruthy();
    expect(container.querySelector('[data-analysis-material-unused-id="M-003"]')).toBeTruthy();
    expect(container.querySelector("[data-analysis-material-truncated]")?.textContent).toContain(
      "素材片段总长超过上下文预算",
    );
    expect(container.querySelector("[data-analysis-material-pending-note]")).toBeTruthy();
  });
});

describe("MULT-185 待我拍板 unified decision cards", () => {
  it("renders gate, pending knowledge and unresolved OQ as unified read-only cards with real suggestions and counts", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();

    await waitFor(() => {
      expect(container.querySelectorAll('[data-pending-decision="gate"]')).toHaveLength(2);
      expect(container.querySelectorAll('[data-pending-decision="knowledge"]')).toHaveLength(1);
      expect(container.querySelectorAll('[data-pending-decision="oq"]')).toHaveLength(1);
    });
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
    expect(container.querySelector('[data-secondary-count="pending"]')?.textContent).toBe("4");
    expect(container.querySelector("[data-pending-summary]")?.textContent).toContain(
      "4 件事卡在你这儿",
    );

    const gate = container.querySelector('[data-pending-key="gate:REQ-0239:gate_3"]') as HTMLElement;
    expect(gate.querySelector("[data-pending-suggestion]")).toBeNull();
    fireEvent.click(gate.querySelector("[data-pending-toggle]") as HTMLElement);
    const gateSuggestion = gate.querySelector("[data-pending-suggestion]")?.textContent ?? "";
    expect(gateSuggestion).toContain("AI 建议的下一步");
    expect(gateSuggestion).toContain("PRD 确认");

    const knowledge = container.querySelector(
      '[data-pending-key="knowledge:BR-005"]',
    ) as HTMLElement;
    expect(knowledge.textContent).toContain("业务知识");
    expect(knowledge.textContent).not.toContain("来源：素材：M-001");
    fireEvent.click(knowledge.querySelector("[data-pending-toggle]") as HTMLElement);
    expect(knowledge.textContent).toContain("来源：素材：M-001");
    expect(knowledge.querySelector("[data-pending-suggestion]")?.textContent).toContain(
      "调研工作台",
    );
    expect(knowledge.querySelector('[data-pending-action="confirm-knowledge"]')).toBeNull();
    expect(knowledge.querySelector('[data-pending-action="revise-knowledge"]')).toBeNull();
    expect(knowledge.querySelector('[data-pending-action="reject-knowledge"]')).toBeNull();
    fireEvent.click(knowledge.querySelector('[data-pending-action="open-research"]') as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });

    const oq = container.querySelector('[data-pending-key="oq:OQ-001"]') as HTMLElement;
    expect(oq.textContent).toContain("未决 OQ");
    fireEvent.click(oq.querySelector("[data-pending-toggle]") as HTMLElement);
    expect(oq.querySelector("[data-pending-suggestion]")?.textContent).toContain("REQ-0241");
    expect(oq.querySelector('[data-pending-action="answer-oq"]')).toBeNull();
    expect(oq.querySelector('[data-pending-action="defer-oq"]')).toBeNull();
    fireEvent.click(oq.querySelector('[data-pending-action="open-research"]') as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenLastCalledWith({
      entryId: "OQ-001",
      categoryKey: "oq",
    });
  });

  it("jumps from the knowledge card to the research workbench without writing or changing counts", async () => {
    setupEvidence();
    const first = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(first.container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy(),
    );

    expect(first.container.querySelector('[data-pending-action="confirm-knowledge"]')).toBeNull();
    fireEvent.click(
      first.container.querySelector(
        '[data-pending-action="open-research"][data-pending-id="BR-005"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(first.container.querySelector('[data-pending-knowledge="BR-005"]')).toBeTruthy();
    expect(first.container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
    expect(first.container.querySelector('[data-secondary-count="pending"]')?.textContent).toBe("4");

    first.unmount();
    const second = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(second.container.querySelector('[data-pending-key="knowledge:BR-005"]')).toBeTruthy(),
    );
    expect(second.container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
  });

  it("keeps pending knowledge read-only in compact cards and only offers the research jump", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    const card = await waitFor(() => {
      const found = container.querySelector(
        '[data-pending-key="knowledge:BR-005"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });

    fireEvent.click(card.querySelector("[data-pending-toggle]") as HTMLElement);
    expect(card.querySelector('[data-pending-action="revise-knowledge"]')).toBeNull();
    expect(card.querySelector('[data-pending-action="reject-knowledge"]')).toBeNull();
    expect(container.querySelector('[data-pending-revise-form="BR-005"]')).toBeNull();
    expect(card.textContent).toContain("素材：M-001");
    fireEvent.click(
      card.querySelector('[data-pending-action="open-research"]') as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(container.querySelector('[data-pending-key="knowledge:BR-005"]')).toBeTruthy();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
  });

  it("keeps unresolved OQ read-only on the card and jumps to the research workbench", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="oq:OQ-001"]')).toBeTruthy(),
    );

    expect(container.querySelector('[data-pending-action="answer-oq"]')).toBeNull();
    expect(container.querySelector('[data-pending-action="defer-oq"]')).toBeNull();
    expect(container.querySelector('[data-pending-answer-form="OQ-001"]')).toBeNull();
    fireEvent.click(
      container.querySelector(
        '[data-pending-action="open-research"][data-pending-id="OQ-001"]',
      ) as HTMLElement,
    );
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "OQ-001",
      categoryKey: "oq",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(mocks.createComment).not.toHaveBeenCalled();
    expect(container.querySelector('[data-pending-key="oq:OQ-001"]')).toBeTruthy();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
  });

  it("shows unresolved OQ summary and suggestion without a defer action and keeps the count real", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="oq:OQ-001"]')).toBeTruthy(),
    );

    const oqCard = container.querySelector('[data-pending-key="oq:OQ-001"]') as HTMLElement;
    fireEvent.click(oqCard.querySelector("[data-pending-toggle]") as HTMLElement);
    expect(oqCard.querySelector("[data-pending-suggestion]")?.textContent).toContain("调研工作台");
    expect(oqCard.querySelector("[data-pending-suggestion]")?.textContent).toContain("REQ-0241");
    expect(oqCard.querySelector('[data-pending-action="defer-oq"]')).toBeNull();
    expect(oqCard.querySelector('[data-pending-action="answer-oq"]')).toBeNull();
    expect(mocks.createComment).not.toHaveBeenCalled();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
  });

  it("signs a gate from the pending card, syncs counts, and surfaces 409/forbidden problems", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="gate:REQ-0241:gate_2"]')).toBeTruthy(),
    );

    fireEvent.click(
      container.querySelector(
        '[data-pending-action="sign-gate"][data-pending-id="REQ-0241"]',
      ) as HTMLElement,
    );
    await waitFor(() => expect(mocks.gateRequest).not.toBeNull());
    expect(mocks.gateRequest).toMatchObject({
      issueId: "issue-REQ-0241",
      gateId: "gate_2",
    });
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="gate:REQ-0241:gate_2"]')).toBeNull(),
    );
    expect(container.querySelector('[data-pending-count]')?.textContent).toBe("3 项");

    mocks.gateError = { status: 409, body: { problems: ["必须先通过范围确认"] } };
    fireEvent.click(
      container.querySelector(
        '[data-pending-action="sign-gate"][data-pending-id="REQ-0239"]',
      ) as HTMLElement,
    );
    const error = await waitFor(() => {
      const found = container.querySelector(
        '[data-pending-error="gate:REQ-0239:gate_3"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(error.textContent).toContain("门禁签认失败");
    expect(error.querySelector("[data-pending-problems]")?.textContent).toContain(
      "必须先通过范围确认",
    );
    expect(container.querySelector('[data-pending-key="gate:REQ-0239:gate_3"]')).toBeTruthy();

    mocks.gateError = { status: 403, message: "forbidden" };
    fireEvent.click(
      container.querySelector(
        '[data-pending-action="sign-gate"][data-pending-id="REQ-0239"]',
      ) as HTMLElement,
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-pending-error="gate:REQ-0239:gate_3"]')?.textContent,
      ).toContain("无权限签认该门禁"),
    );
  });

  it("jumps from cards to real linked artifact previews in the flow and hides jumps without a link", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="knowledge:BR-005"]')).toBeTruthy(),
    );

    const knowledgeCard = container.querySelector(
      '[data-pending-key="knowledge:BR-005"]',
    ) as HTMLElement;
    fireEvent.click(knowledgeCard.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(knowledgeCard.querySelector("[data-pending-jump]") as HTMLElement);
    const preview = await waitFor(() => {
      const found = container.querySelector(
        "[data-pending-locate] [data-inline-artifact-preview]",
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(preview.getAttribute("data-inline-artifact-preview")).toBe("doc:doc-prd");
    fireEvent.click(container.querySelector("[data-pending-locate-close]") as HTMLElement);
    expect(container.querySelector("[data-pending-locate]")).toBeNull();

    const oqCard = container.querySelector('[data-pending-key="oq:OQ-001"]') as HTMLElement;
    fireEvent.click(oqCard.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(oqCard.querySelector("[data-pending-jump]") as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector(
          '[data-pending-locate] [data-inline-artifact-preview="doc:doc-ued"][data-inline-artifact-locate="OQ-001"]',
        ),
      ).toBeTruthy(),
    );

    const unlinkedGate = container.querySelector(
      '[data-pending-key="gate:REQ-0239:gate_3"]',
    ) as HTMLElement;
    expect(unlinkedGate.querySelector("[data-pending-jump]")).toBeNull();
  });

  it("shows an explicit forbidden state for 待我拍板 when the catalog denies access", async () => {
    const requestImpl = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => Promise<unknown>;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path.endsWith("/knowledge-base")) {
        throw { status: 403, message: "无权限" };
      }
      return requestImpl(path, init);
    });
    const { container } = renderWorkbench({ requirements: [] }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-state="forbidden"]')?.textContent).toContain(
        "无权限查看待我拍板事项",
      ),
    );
    expect(container.querySelector("[data-pending-decision]")).toBeNull();
  });

});

describe("MULT-189 待我拍板紧凑模式、筛选、键盘与批量保护", () => {
  function pendingCard(container: HTMLElement, key: string): HTMLElement {
    return container.querySelector(`[data-pending-key="${key}"]`) as HTMLElement;
  }

  function expandCard(container: HTMLElement, key: string) {
    const card = pendingCard(container, key);
    fireEvent.click(card.querySelector("[data-pending-toggle]") as HTMLElement);
  }

  function seedWaitingTimestamps() {
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
      },
    ];
    mocks.docs["doc-br"] = {
      ...mocks.docs["doc-br"]!,
      updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    };
    delete mocks.docs["doc-oq"]!.updatedAt;
  }

  it("defaults to compact rows, expands to source/risk details and shows only real waiting durations", async () => {
    setupEvidence();
    seedWaitingTimestamps();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();

    await waitFor(() =>
      expect(container.querySelector("[data-pending-decision]")).toBeTruthy(),
    );

    const gateCard = pendingCard(container, "gate:REQ-0239:gate_3");
    expect(gateCard.getAttribute("data-pending-expanded")).toBe("false");
    expect(gateCard.querySelector("[data-pending-details]")).toBeNull();
    expect(gateCard.querySelector("[data-pending-suggestion]")).toBeNull();
    expect(gateCard.querySelector("[data-pending-action='sign-gate']")).toBeTruthy();
    expect(gateCard.querySelector("[data-pending-wait='over24h']")?.textContent).toContain(
      "等待 3 天",
    );
    expect(gateCard.getAttribute("data-pending-high-risk")).toBe("true");

    const gate2Card = pendingCard(container, "gate:REQ-0241:gate_2");
    expect(gate2Card.querySelector("[data-pending-wait]")).toBeNull();

    const knowledgeCard = pendingCard(container, "knowledge:BR-005");
    expect(knowledgeCard.getAttribute("data-pending-expanded")).toBe("false");
    expect(knowledgeCard.textContent).not.toContain("来源：素材：M-001");
    expect(knowledgeCard.querySelector("[data-pending-wait='under1h']")?.textContent).toMatch(
      /等待 \d+ 分钟/,
    );
    expect(knowledgeCard.querySelector("[data-pending-action='open-research']")).toBeTruthy();
    expect(knowledgeCard.querySelector("[data-pending-action='confirm-knowledge']")).toBeNull();
    expect(knowledgeCard.querySelector("[data-pending-action='revise-knowledge']")).toBeNull();

    const oqCard = pendingCard(container, "oq:OQ-001");
    expect(oqCard.querySelector("[data-pending-action='open-research']")).toBeTruthy();
    expect(oqCard.querySelector("[data-pending-wait]")).toBeNull();

    expandCard(container, "knowledge:BR-005");
    expect(pendingCard(container, "knowledge:BR-005").getAttribute("data-pending-expanded")).toBe(
      "true",
    );
    expect(
      pendingCard(container, "knowledge:BR-005").querySelector("[data-pending-details]")?.textContent,
    ).toContain("来源：素材：M-001");
    expect(
      pendingCard(container, "knowledge:BR-005").querySelector("[data-pending-action='revise-knowledge']"),
    ).toBeNull();
    expect(
      pendingCard(container, "knowledge:BR-005").querySelector("[data-pending-action='open-research']"),
    ).toBeTruthy();

    expandCard(container, "gate:REQ-0239:gate_3");
    const gateDetails = pendingCard(container, "gate:REQ-0239:gate_3").querySelector(
      "[data-pending-details]",
    );
    expect(gateDetails?.textContent).toContain("AI 建议的下一步");
    expect(gateDetails?.querySelector("[data-pending-high-risk-reason]")?.textContent).toContain(
      "禁止批量通过",
    );

    expandCard(container, "gate:REQ-0241:gate_2");
    const gate2Details = pendingCard(container, "gate:REQ-0241:gate_2").querySelector(
      "[data-pending-details]",
    );
    expect(gate2Details?.textContent).toContain("关联产物：");
  });

  it("filters by kind and wait duration with matching counts and a reset empty state", async () => {
    setupEvidence();
    seedWaitingTimestamps();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();

    await waitFor(() =>
      expect(container.querySelector("[data-pending-decision]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
    expect(container.querySelector('[data-secondary-count="pending"]')?.textContent).toBe("4");

    fireEvent.click(container.querySelector('[data-pending-kind-filter="knowledge"]') as HTMLElement);
    expect(container.querySelectorAll("[data-pending-decision]")).toHaveLength(1);
    expect(container.querySelector("[data-pending-key='knowledge:BR-005']")).toBeTruthy();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("1 项");
    expect(container.querySelector('[data-secondary-count="pending"]')?.textContent).toBe("4");

    fireEvent.click(container.querySelector('[data-pending-wait-filter="over24h"]') as HTMLElement);
    expect(container.querySelectorAll("[data-pending-decision]")).toHaveLength(0);
    expect(container.querySelector("[data-pending-filter-empty]")).toBeTruthy();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("0 项");
    fireEvent.click(container.querySelector("[data-pending-filter-reset]") as HTMLElement);
    expect(container.querySelectorAll("[data-pending-decision]")).toHaveLength(4);

    fireEvent.click(container.querySelector('[data-pending-wait-filter="over24h"]') as HTMLElement);
    expect(container.querySelectorAll("[data-pending-decision]")).toHaveLength(1);
    expect(container.querySelector("[data-pending-key='gate:REQ-0239:gate_3']")).toBeTruthy();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("1 项");
    expect(
      container.querySelector('[data-pending-wait-filter="over24h"] [data-pending-filter-count]')
        ?.textContent,
    ).toBe("1");

    fireEvent.click(container.querySelector('[data-pending-wait-filter="under1h"]') as HTMLElement);
    expect(container.querySelectorAll("[data-pending-decision]")).toHaveLength(1);
    expect(container.querySelector("[data-pending-key='knowledge:BR-005']")).toBeTruthy();
  });

  it("moves selection with J/K, expands then opens the research workbench on Enter, and ignores focused inputs", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="knowledge:BR-005"]')).toBeTruthy(),
    );

    fireEvent.click(container.querySelector('[data-pending-kind-filter="knowledge"]') as HTMLElement);
    fireEvent.keyDown(window, { key: "j" });
    expect(
      container.querySelector("[data-pending-selected='true']")?.getAttribute("data-pending-key"),
    ).toBe("knowledge:BR-005");
    expect(container.querySelector("[data-pending-selected='true']")?.className).toMatch(
      /focus-visible:(outline|ring)/,
    );

    const composerInput = container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
    composerInput.focus();
    fireEvent.keyDown(composerInput, { key: "k" });
    expect(
      container.querySelector("[data-pending-selected='true']")?.getAttribute("data-pending-key"),
    ).toBe("knowledge:BR-005");
    composerInput.blur();

    fireEvent.keyDown(window, { key: "Enter" });
    expect(pendingCard(container, "knowledge:BR-005").getAttribute("data-pending-expanded")).toBe(
      "true",
    );
    expect(mocks.onOpenResearchWorkbench).not.toHaveBeenCalled();
    expect(mocks.updateDoc).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Enter" });
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({
      entryId: "BR-005",
      categoryKey: "business_rule",
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();

    fireEvent.click(container.querySelector('[data-pending-kind-filter="all"]') as HTMLElement);
    fireEvent.keyDown(window, { key: "j" });
    const firstSelected = container
      .querySelector("[data-pending-selected='true']")
      ?.getAttribute("data-pending-key");
    fireEvent.keyDown(window, { key: "j" });
    const secondSelected = container
      .querySelector("[data-pending-selected='true']")
      ?.getAttribute("data-pending-key");
    expect(secondSelected).not.toBe(firstSelected);
    fireEvent.keyDown(window, { key: "k" });
    expect(
      container.querySelector("[data-pending-selected='true']")?.getAttribute("data-pending-key"),
    ).toBe(firstSelected);
  });

  it("disables batch gate approval with a high-risk reason and offers no knowledge batch selection or write action", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector('[data-pending-key="knowledge:BR-005"]')).toBeTruthy(),
    );

    const batchGate = container.querySelector("[data-pending-batch-gate]") as HTMLButtonElement;
    expect(batchGate.disabled).toBe(true);
    expect(container.querySelector("[data-pending-batch-gate-reason]")?.textContent).toContain(
      "高风险门禁禁止批量通过",
    );
    expect(
      pendingCard(container, "gate:REQ-0239:gate_3").querySelector("[data-pending-batch-select]"),
    ).toBeNull();
    expect(container.querySelector("[data-pending-batch-knowledge]")).toBeNull();
    expect(container.querySelectorAll("[data-pending-batch-select]")).toHaveLength(0);
    expect(container.querySelector("[data-pending-batch-scope]")).toBeNull();
    expect(container.querySelector("[data-pending-batch-hint]")?.textContent).toContain(
      "调研工作台",
    );
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("4 项");
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });
});

describe("MULT-226 docs workbench guidance integration", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("任务页只展示一条门禁进度与下一步动作，不再叠加 5 步引导条", async () => {
    mocks.timelineComments = [];
    renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const row = await waitFor(() => {
      const node = document.querySelector(
        '[data-focus-review-enter]',
      ) as HTMLElement | null;
      if (!node) throw new Error("focus review entry missing");
      return node;
    });
    fireEvent.click(row);
    const strip = await waitFor(() => {
      const node = document.querySelector("[data-epic-gates]") as HTMLElement | null;
      if (!node) throw new Error("gate strip missing");
      return node;
    });
    expect(document.querySelector("[data-guidance-progress]")).toBeNull();
    expect(strip.querySelectorAll("[data-epic-gate-step]")).toHaveLength(4);
    const next = document.querySelector("[data-epic-next-strip]") as HTMLElement;
    expect(next.querySelector("[data-epic-next-action]")?.textContent).toContain(
      "去确认：范围确认",
    );
    fireEvent.click(next.querySelector("[data-epic-next-action]") as HTMLElement);
    expect(document.querySelector("[data-gate-card]")).toBeTruthy();
  });

  it("审阅页接入术语解释与确认清单，产物卡只保留一个主按钮", async () => {
    setupEvidence();
    renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const row = await waitFor(() => {
      const node = document.querySelector(
        '[data-focus-review-enter]',
      ) as HTMLElement | null;
      if (!node) throw new Error("focus review entry missing");
      return node;
    });
    fireEvent.click(row);
    await waitFor(() =>
      expect(document.querySelector("[data-analysis-review]")).toBeTruthy(),
    );
    expect(document.querySelector("[data-review-terms] [data-term]")).toBeTruthy();
    expect(document.querySelector("[data-guidance-review]")).toBeTruthy();

    const artifactPrimary = await waitFor(() => {
      const node = document.querySelector("[data-artifact-card-primary]") as HTMLElement | null;
      if (!node) throw new Error("artifact card primary action missing");
      return node;
    });
    expect(artifactPrimary.querySelectorAll("button").length).toBe(2);
    const artifactButtons = Array.from(
      artifactPrimary.querySelectorAll("[data-guidance-primary] button"),
    );
    expect(artifactButtons).toHaveLength(2);
    expect(
      artifactButtons.filter((button) => button.getAttribute("data-variant") !== "ghost"),
    ).toHaveLength(1);
  });

  it("「等我确认」卡片接入四段说明，签认失败时给出可重试提示", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    openCategory("pending");
    const card = await waitFor(() => {
      const node = container.querySelector(
        '[data-pending-key="gate:REQ-0241:gate_2"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("gate pending card missing");
      return node;
    });
    if (card.getAttribute("data-pending-expanded") === "false") {
      fireEvent.click(card.querySelector("[data-pending-toggle]") as HTMLElement);
    }
    const decision = card.querySelector("[data-guidance-decision]") as HTMLElement;
    expect(decision).toBeTruthy();
    expect(decision.textContent).toContain("是什么");
    expect(decision.textContent).toContain("为什么要你");
    expect(decision.textContent).toContain("AI 建议的下一步");
    expect(decision.textContent).toContain("点了会怎样");
    expect(card.querySelector("[data-pending-suggestion]")).toBeTruthy();

    mocks.gateError = { status: 500, message: "服务暂时不可用" };
    fireEvent.click(
      card.querySelector('[data-pending-action="sign-gate"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(card.querySelector('[data-guidance-toast="error"]')).toBeTruthy(),
    );
    expect(card.querySelector('[data-guidance-toast="error"]')?.textContent).toContain("重试");
  });

});

describe("MULT-231 L0→L1 split tree status accuracy", () => {
  function splitTree() {
    openStudio();
    openContext();
    const sidebar = screen.getByRole("complementary", { name: "文档工作台导航" });
    return within(sidebar).getByRole("region", { name: "L0→L1 拆分树" });
  }

  beforeEach(() => {
    mocks.childrenByParents = {};
    mocks.childrenByParentsError = null;
    mocks.childProgress = {};
    mocks.catalogRaw = baseCatalogRaw();
  });

  it("MULT-228 linear pipeline shows Chinese stage and real next action without G2 or PRD/UED fake missing", () => {
    const root = requirementRow({
      id: "MULT-228",
      issueId: "issue-228",
      title: "线性研发流水线 需求",
      statusKey: "flow_design",
      status: "方案设计",
    });
    renderWorkbench({ requirements: [root], projectRequirements: [root], selected: root });
    const tree = splitTree();
    expect(tree.querySelector('[data-split-gate="MULT-228"]')).toBeNull();
    expect(tree.querySelector('[data-split-prd="MULT-228"]')).toBeNull();
    expect(tree.querySelector('[data-split-ued="MULT-228"]')).toBeNull();
    expect(tree.querySelector('[data-split-status="MULT-228"]')?.textContent).toBe("研发");
    expect(tree.querySelector('[data-split-next-action="MULT-228"]')?.textContent).toContain(
      "等待方案设计完成",
    );
    expect(tree.querySelector('[data-split-pending="MULT-228"]')).toBeNull();
    expect(tree.textContent).not.toContain("待确认 0");
    expect(tree.textContent).not.toContain("flow_design");
  });

  it("distinguishes child issue loading and error from true empty state", async () => {
    const root = requirementRow({
      id: "MULT-222",
      issueId: "issue-222",
      title: "调研 oh-my-multica",
      statusKey: "done",
      status: "已完成",
    });
    mocks.childProgress = { "issue-222": { done: 0, total: 1 } };
    mocks.childrenByParentsError = new Error("网络错误");
    renderWorkbench({ requirements: [root], projectRequirements: [root], selected: root });
    const tree = splitTree();
    await waitFor(() =>
      expect(tree.querySelector('[data-split-children-state="MULT-222"]')?.textContent).toContain(
        "加载失败",
      ),
    );
    expect(tree.textContent).not.toContain("暂无 L1 子需求");
  });
});
describe("VTX-338 docs workbench unified chat shell", () => {
  it("opens on the single chat shell with secondary entries and an artifact placeholder", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy();
    expect(container.querySelector("[data-chat-surface]")).toBeTruthy();
    expect(container.querySelector("[data-docs-shell-sidebar]")).toBeTruthy();
    expect(container.querySelector("[data-category-sidebar]")).toBeNull();
    expect(container.querySelector("[data-home-hero]")).toBeNull();
    expect(container.querySelector("[data-ai-composer]")).toBeNull();

    const history = container.querySelector('[data-secondary-entry="history"]') as HTMLElement;
    const knowledge = container.querySelector('[data-secondary-entry="knowledge"]') as HTMLElement;
    const pending = container.querySelector('[data-secondary-entry="pending"]') as HTMLElement;
    expect(history).toBeTruthy();
    expect(knowledge).toBeTruthy();
    expect(pending).toBeTruthy();
    await waitFor(() => {
      expect(history.querySelector('[data-secondary-count="history"]')?.textContent).toBe("4");
      expect(knowledge.querySelector('[data-secondary-count="knowledge"]')?.textContent).toBe("2");
      expect(pending.querySelector("[data-pending-badge]")?.textContent).toBe("4");
    });
    expect(container.querySelector("[data-artifact-panel]")).toBeTruthy();
    expect(container.querySelector("[data-artifact-empty]")).toBeTruthy();
  });

  it("opens history, knowledge and pending from the sidebar and returns to the chat shell", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(
      container.querySelector('[data-secondary-entry="history"]') as HTMLElement,
    );
    await waitFor(() => expect(container.querySelector("[data-shell-toolbar]")).toBeTruthy());
    expect(container.querySelector("[data-docs-chat-shell]")).toBeNull();
    expect(container.querySelector("[data-docs-shell-sidebar]")).toBeTruthy();
    expect(container.querySelector("[data-category-sidebar]")).toBeNull();

    fireEvent.click(container.querySelector("[data-return-to-chat]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());

    fireEvent.click(
      container.querySelector('[data-secondary-entry="knowledge"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector("[data-return-to-chat]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());

    fireEvent.click(
      container.querySelector('[data-secondary-entry="pending"]') as HTMLElement,
    );
    await waitFor(() => expect(container.querySelector("[data-pending-view]")).toBeTruthy());
  });

  it("switches between only-artifacts focus and chat-collapsed notice from the header toggles", () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const root = container.querySelector("[data-docs-chat-shell]") as HTMLElement;
    const surface = () => container.querySelector("[data-chat-surface]") as HTMLElement | null;
    expect(surface()?.getAttribute("data-chat-collapsed")).toBe("false");

    const onlyArtifacts = container.querySelector("[data-only-artifacts-toggle]") as HTMLElement;
    const collapse = container.querySelector("[data-collapse-chat-toggle]") as HTMLElement;
    const panel = container.querySelector("[data-artifact-panel]") as HTMLElement;
    expect(panel.classList.contains("hidden")).toBe(true);
    fireEvent.click(onlyArtifacts);
    expect(root.getAttribute("data-docs-chat-view")).toBe("only-artifacts");
    expect(onlyArtifacts.getAttribute("aria-pressed")).toBe("true");
    expect(collapse.getAttribute("aria-pressed")).toBe("false");
    expect(surface()).toBeNull();
    expect(panel.classList.contains("hidden")).toBe(false);
    expect(panel.classList.contains("flex")).toBe(true);
    expect(panel.classList.contains("flex-1")).toBe(true);

    fireEvent.click(onlyArtifacts);
    expect(surface()?.getAttribute("data-chat-collapsed")).toBe("false");
    expect(panel.classList.contains("hidden")).toBe(true);

    fireEvent.click(collapse);
    expect(collapse.getAttribute("aria-pressed")).toBe("true");
    expect(surface()?.getAttribute("data-chat-collapsed")).toBe("true");
    expect(container.querySelector("[data-chat-collapsed-notice]")?.textContent).toContain(
      "已折叠 2 条对话，按产物排列",
    );

    fireEvent.click(container.querySelector("[data-expand-chat]") as HTMLElement);
    expect(surface()?.getAttribute("data-chat-collapsed")).toBe("false");
  });

  it("opens the artifact drawer on narrow widths and closes it on Escape with focus returned", () => {
    const { container } = renderWorkbench({}, { openContext: false });
    expect(container.querySelector("[data-artifact-drawer]")).toBeNull();
    const toggle = container.querySelector("[data-artifact-toggle]") as HTMLElement;
    toggle.focus();
    fireEvent.click(toggle);
    expect(container.querySelector("[data-artifact-drawer]")).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector("[data-artifact-drawer]")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("opens the sidebar drawer on narrow widths and closes it on Escape with focus returned", () => {
    const { container } = renderWorkbench({}, { openContext: false });
    expect(container.querySelector("[data-sidebar-overlay]")).toBeNull();
    const toggle = container.querySelector("[data-sidebar-toggle]") as HTMLElement;
    toggle.focus();
    fireEvent.click(toggle);
    expect(container.querySelector("[data-sidebar-overlay]")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector("[data-sidebar-overlay]")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("locates a rule id and a section from ⌘K global search inside the artifact panel", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({}, { openContext: false });
    expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy();
    await waitFor(() =>
      expect(
        container.querySelector('[data-secondary-count="history"]')?.textContent,
      ).toBe("5"),
    );

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      if (!found) throw new Error("search dialog missing");
      return found;
    });
    expect(container.querySelector('[data-search-empty="empty-query"]')).toBeTruthy();

    const input = dialog.querySelector("[data-global-search-input]") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "R-08" } });
    const ruleResult = await waitFor(() => {
      const found = dialog.querySelector('[data-search-result-type="rule"]') as HTMLElement | null;
      if (!found) throw new Error("rule result missing");
      return found;
    });
    expect(ruleResult.textContent).toContain("R-08");
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());
    const locate = await waitFor(() => {
      const found = container.querySelector(
        '[data-conversation-locate="doc:doc-prd"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("locate card missing");
      return found;
    });
    expect(container.querySelector("[data-artifact-panel]")?.contains(locate)).toBe(true);
    expect(container.querySelector("[data-conversation-locate-target]")?.textContent).toContain(
      "R-08",
    );
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-locate-match="R-08"]')).toBeTruthy(),
    );

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const reopened = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      if (!found) throw new Error("search dialog missing");
      return found;
    });
    const reopenedInput = reopened.querySelector(
      "[data-global-search-input]",
    ) as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
    fireEvent.keyDown(reopenedInput, { key: "Escape" });
    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const arrowDialog = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      if (!found) throw new Error("search dialog missing");
      return found;
    });
    const arrowInput = arrowDialog.querySelector(
      "[data-global-search-input]",
    ) as HTMLInputElement;
    fireEvent.change(arrowInput, { target: { value: "超期" } });
    await waitFor(() =>
      expect(arrowDialog.querySelectorAll("[data-search-result]").length).toBeGreaterThan(1),
    );
    const results = Array.from(arrowDialog.querySelectorAll("[data-search-result]")) as HTMLElement[];
    const firstSelected = results.find(
      (node) => node.getAttribute("data-search-selected") === "true",
    );
    expect(firstSelected).toBeTruthy();
    fireEvent.keyDown(arrowInput, { key: "ArrowDown" });
    const nextSelected = results.find(
      (node) => node.getAttribute("data-search-selected") === "true",
    );
    expect(nextSelected).toBeTruthy();
    expect(nextSelected?.getAttribute("data-search-result")).not.toBe(
      firstSelected?.getAttribute("data-search-result"),
    );
    fireEvent.keyDown(arrowInput, { key: "Escape" });
    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const sectionDialog = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      if (!found) throw new Error("search dialog missing");
      return found;
    });
    const sectionInput = sectionDialog.querySelector(
      "[data-global-search-input]",
    ) as HTMLInputElement;
    fireEvent.change(sectionInput, { target: { value: "超期退货特批申请" } });
    await waitFor(() =>
      expect(sectionDialog.querySelector('[data-search-result-type="section"]')).toBeTruthy(),
    );
    fireEvent.click(
      sectionDialog.querySelector('[data-search-result-type="section"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector("[data-conversation-locate-target]")?.textContent).toContain(
        "超期退货特批申请",
      ),
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-artifact-locate-match="超期退货特批申请"]'),
      ).toBeTruthy(),
    );
  });

  it("opens a history index artifact into the shell artifact panel and closes it", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    fireEvent.click(
      container.querySelector('[data-secondary-entry="history"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-mixed-artifact-open="doc:doc-prd"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-mixed-artifact-open="doc:doc-prd"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy(),
    );
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0241");
    const locate = await waitFor(() => {
      const found = container.querySelector(
        '[data-conversation-locate="doc:doc-prd"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("locate card missing");
      return found;
    });
    expect(container.querySelector("[data-artifact-panel]")?.contains(locate)).toBe(true);
    expect(locate.textContent).toContain("已在对话流中定位：REQ-0241 PRD");
    await waitFor(() =>
      expect(container.querySelector('[data-inline-artifact="doc:doc-prd"]')).toBeTruthy(),
    );

    fireEvent.click(container.querySelector("[data-conversation-locate-close]") as HTMLElement);
    expect(container.querySelector('[data-conversation-locate="doc:doc-prd"]')).toBeNull();
    // Closing the located card falls back to the selected requirement's artifact panel.
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-panel-content][data-artifact-doc="doc-prd"]')).toBeTruthy(),
    );
  });

  it("returns to the shell chat from a history index thread", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(
      container.querySelector('[data-secondary-entry="history"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-mixed-thread-open="req:REQ-0241"]')).toBeTruthy(),
    );
    mocks.onSelectRequirement.mockClear();
    fireEvent.click(
      container.querySelector('[data-mixed-thread-open="req:REQ-0241"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy(),
    );
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0241");
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeNull();
  });

  it("adds catalog materials as sources from the composer extras", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const addSource = container.querySelector("[data-add-source]") as HTMLElement;
    fireEvent.click(addSource);
    const option = await waitFor(() => {
      const found = container.querySelector('[data-source-option="M-001"]') as HTMLElement | null;
      if (!found) throw new Error("material option missing");
      return found;
    });
    fireEvent.click(option);
    expect(option.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[aria-label="已引用来源"]')?.textContent).toContain("M-001");
  });
});


describe("MULT-277 docs shell convergence", () => {
  function renderStatefulWorkbench(
    initialSelected: WorkbenchRequirement,
    requirements: readonly WorkbenchRequirement[],
  ) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    function Harness() {
      const [selected, setSelected] = useState<WorkbenchRequirement | null>(initialSelected);
      return (
        <QueryClientProvider client={client}>
          <DocsWorkbench
            wsId="ws-1"
            project={PROJECT}
            requirements={requirements}
            selected={selected}
            prd={null}
            onSelectRequirement={(id) => {
              mocks.onSelectRequirement(id);
              setSelected(requirements.find((row) => row.id === id) ?? null);
            }}
            onChanged={mocks.onChanged}
            onOpenWorkbench={mocks.onOpenWorkbench}
            onOpenResearchWorkbench={mocks.onOpenResearchWorkbench}
          />
        </QueryClientProvider>
      );
    }
    return render(<Harness />);
  }

  it("uses one focus review entry and shows the current Epic footer in the 264px sidebar", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const sidebar = container.querySelector("[data-docs-shell-sidebar]") as HTMLElement;
    expect(sidebar.className).toContain("w-[264px]");
    expect(container.querySelectorAll("[data-focus-review-enter]")).toHaveLength(1);
    expect(container.querySelector("[data-artifact-panel-focus-review]")).toBeNull();
    expect(container.querySelector("[data-return-to-chat]")).toBeNull();
    await waitFor(() =>
      expect(container.querySelector("[data-current-epic-id]")?.getAttribute("data-current-epic-id")).toBe(
        "REQ-0241",
      ),
    );
    const currentEpic = container.querySelector("[data-current-epic]") as HTMLElement;
    expect(currentEpic.textContent).toContain("跨端消息已读同步");
    expect(currentEpic.querySelector("[data-current-epic-switch]")?.textContent).toBe("切换");
  });

  it("switches the current Epic from the footer picker while staying in the chat shell", async () => {
    const { container } = renderStatefulWorkbench(ROWS[0]!, ROWS);
    await waitFor(() =>
      expect(container.querySelector("[data-current-epic]")?.getAttribute("data-current-epic-id")).toBe(
        "REQ-0241",
      ),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-panel] [data-artifact-doc="doc-prd"]')).toBeTruthy(),
    );

    fireEvent.click(container.querySelector("[data-current-epic]") as HTMLElement);
    const row = await waitFor(() => {
      const found = container.querySelector(
        '[data-epic-picker-row="REQ-0239"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("epic picker row missing");
      return found;
    });
    fireEvent.click(row);

    await waitFor(() =>
      expect(container.querySelector("[data-current-epic]")?.getAttribute("data-current-epic-id")).toBe(
        "REQ-0239",
      ),
    );
    expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy();
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-current-epic]")?.textContent).toContain("PRD 规则矩阵");
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0239");
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-panel] [data-artifact-doc="doc-prd"]')).toBeNull(),
    );
    expect(container.querySelector("[data-artifact-panel]")?.textContent).toContain(
      "当前需求还没有可展示的产物文档",
    );
  });

  it("keeps the unified sidebar across secondary views with a stable return to chat", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy();

    fireEvent.click(container.querySelector('[data-secondary-entry="history"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-shell-toolbar]")).toBeTruthy());
    expect(container.querySelector("[data-docs-chat-shell]")).toBeNull();
    const historySidebar = container.querySelector("[data-docs-shell-sidebar]") as HTMLElement;
    expect(historySidebar.className).toContain("w-[264px]");
    expect(historySidebar.querySelector('[data-secondary-entry="history"]')?.getAttribute("aria-current")).toBe("page");
    expect(
      within(screen.getByRole("complementary", { name: "文档工作台导航" })).getByRole("region", {
        name: "L0→L1 拆分树",
      }),
    ).toBeTruthy();
    expect(container.querySelector("[data-return-to-chat]")).toBeTruthy();

    fireEvent.click(container.querySelector("[data-return-to-chat]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    expect(container.querySelector("[data-focus-review]")).toBeNull();

    fireEvent.click(container.querySelector('[data-secondary-entry="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    const knowledgeSidebar = container.querySelector("[data-docs-shell-sidebar]") as HTMLElement;
    expect(knowledgeSidebar.className).toContain("w-[264px]");
    expect(knowledgeSidebar.querySelector('[data-secondary-entry="knowledge"]')?.getAttribute("aria-current")).toBe("page");
    fireEvent.click(container.querySelector("[data-return-to-chat]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());

    fireEvent.click(container.querySelector('[data-secondary-entry="pending"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-pending-view]")).toBeTruthy());
    const pendingSidebar = container.querySelector("[data-docs-shell-sidebar]") as HTMLElement;
    expect(pendingSidebar.className).toContain("w-[264px]");
    expect(pendingSidebar.querySelector('[data-secondary-entry="pending"]')?.getAttribute("aria-current")).toBe("page");
    fireEvent.click(container.querySelector("[data-return-to-chat]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
  });

  it("switches the current Epic from the old-shell split tree without entering focus review", async () => {
    const parent = requirementRow({
      id: "REQ-0241",
      title: "跨端消息已读同步",
      statusKey: "station_3",
    });
    const child = requirementRow({
      id: "REQ-0242",
      title: "已读状态同步接口",
      parentIssueId: "issue-REQ-0241",
      statusKey: "station_2",
    });
    const rows = [parent, child] as const;
    const { container } = renderStatefulWorkbench(parent, rows);
    await waitFor(() =>
      expect(container.querySelector("[data-current-epic]")?.getAttribute("data-current-epic-id")).toBe(
        "REQ-0241",
      ),
    );

    fireEvent.click(container.querySelector('[data-secondary-entry="history"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-shell-toolbar]")).toBeTruthy());
    const childRow = container.querySelector('[data-split-select="REQ-0242"]') as HTMLElement | null;
    expect(childRow).toBeTruthy();
    fireEvent.click(childRow as HTMLElement);

    await waitFor(() =>
      expect(container.querySelector("[data-current-epic]")?.getAttribute("data-current-epic-id")).toBe(
        "REQ-0242",
      ),
    );
    expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy();
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeNull();
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0242");
  });
});


function artifactPrecheck(overrides: Record<string, unknown> = {}) {
  return {
    available: true,
    degraded: false,
    reason: "",
    retryable: false,
    gateId: "gate_3",
    gateTitle: "PRD 确认",
    requirementType: "标准",
    conclusion: "blocked",
    passed: 0,
    missing: 1,
    risks: 0,
    disputed: 1,
    items: [
      {
        id: "gate_3-risk",
        key: "risks",
        checklist: "风险等级与应对",
        category: "acceptance",
        status: "missing",
        detail: "§4.3 缺风险等级与应对措施",
        evidence: [],
        requiresConfirmation: false,
      },
      {
        id: "gate_3-mobile",
        key: "scope",
        checklist: "范围是否包含移动端窄屏？",
        category: "acceptance",
        status: "disputed",
        detail: "PRD 只写了 1440 桌面端",
        evidence: [],
        requiresConfirmation: true,
      },
    ],
    signoffItems: [],
    evidence: [],
    ...overrides,
  };
}

function artifactDocContent() {
  return [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "",
    "4. 风险与假设",
    "4.1 对比表维度过多时窄屏会溢出。",
    "",
    "### 4.3 风险等级与应对",
    "此字段未填写：需要为每条风险标注等级与应对措施。",
  ].join("\n");
}

describe("VTX-340 docs artifact panel", () => {
  beforeEach(() => {
    mocks.docs["doc-prd"] = {
      id: "doc-prd",
      title: "REQ-0241 PRD",
      revision: 3,
      content: artifactDocContent(),
    };
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-23T10:20:00Z",
        actor_name: "徐海波",
      },
    ];
  });

  it("shows the doc body, version/status header and G2→G5 gate cards", async () => {
    mocks.precheckReport = artifactPrecheck();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });

    await waitFor(() =>
      expect(container.querySelector('[data-artifact-doc="doc-prd"]')).toBeTruthy(),
    );
    expect(container.querySelector("[data-artifact-title]")?.textContent).toBe("REQ-0241 PRD");
    expect(container.querySelector("[data-artifact-version]")?.textContent).toBe("v3");
    expect(container.querySelector("[data-artifact-status]")?.textContent).toBe("待签认");
    expect(container.querySelector('[data-doc-section="4.3"]')?.textContent).toContain(
      "风险等级与应对",
    );

    const card = (gateId: string) =>
      container.querySelector(`[data-gate-card="${gateId}"]`) as HTMLElement;
    expect(card("gate_2").getAttribute("data-gate-card-state")).toBe("passed");
    expect(card("gate_2").querySelector("[data-gate-record-signer]")?.textContent).toContain(
      "签认人：徐海波",
    );
    fireEvent.click(card("gate_2").querySelector("[data-gate-record-toggle]") as HTMLElement);
    expect(card("gate_2").querySelector("[data-gate-record-detail]")?.textContent).toContain(
      "签认结论",
    );

    expect(card("gate_3").getAttribute("data-gate-card-state")).toBe("pending");
    await waitFor(() =>
      expect(card("gate_3").querySelectorAll("[data-gate-item]")).toHaveLength(2),
    );
    expect(card("gate_3").getAttribute("data-gate-card-failed")).toBe("true");
    expect(
      card("gate_3").querySelector('[data-gate-item-kind="supplement"]')?.textContent,
    ).toContain("待补全");
    expect(
      card("gate_3").querySelector('[data-gate-item-kind="confirm"]')?.textContent,
    ).toContain("待确认");
    expect(card("gate_4").getAttribute("data-gate-card-state")).toBe("locked");
    expect(card("gate_4").querySelector("[data-gate-locked-hint]")?.textContent).toContain(
      "待前置门禁 G3 完成后可签认",
    );
    expect(card("gate_5").getAttribute("data-gate-card-state")).toBe("locked");
  });

  it("locates and focuses the § field from 去补全 and blocks signing until completion", async () => {
    mocks.precheckReport = artifactPrecheck();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const g3 = await waitFor(() => {
      const found = container.querySelector('[data-gate-card="gate_3"] [data-gate-go-complete]') as HTMLElement | null;
      if (!found) throw new Error("go complete missing");
      return found;
    });
    const card = container.querySelector('[data-gate-card="gate_3"]') as HTMLElement;
    const sign = card.querySelector("[data-gate-sign]") as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    expect(card.querySelector("[data-gate-sign-hint]")?.textContent).toContain("AI 不能代签");

    fireEvent.click(g3);
    const section = container.querySelector('[data-doc-section="4.3"]') as HTMLElement;
    expect(section.getAttribute("data-doc-section-focus")).toBe("true");
    expect(document.activeElement).toBe(section);

    // The legacy no-option confirm item only offers an honest acknowledgement,
    // never fake 确认通过 / 需补充 choices.
    expect(card.querySelector("[data-gate-confirm-yes]")).toBeNull();
    expect(card.querySelector("[data-gate-option]")).toBeNull();
    const ack = card.querySelector("[data-gate-confirm-ack]") as HTMLElement;
    expect(ack.textContent).toContain("已核对，继续签认");
    mocks.onDecision = () => {
      const current = mocks.precheckReport as Record<string, unknown>;
      const items = Array.isArray(current.items) ? (current.items as Record<string, unknown>[]) : [];
      mocks.precheckReport = {
        ...current,
        disputed: 0,
        passed: 1,
        items: items.map((item) =>
          item.id === "gate_3-mobile"
            ? {
                ...item,
                status: "pass",
                requiresConfirmation: true,
                selectedOptionId: "ack",
                selectedOptionLabel: "已核对",
              }
            : item,
        ),
      };
    };
    fireEvent.click(ack);
    await waitFor(() =>
      expect(mocks.decisionRequest).toMatchObject({
        issueId: "issue-REQ-0241",
        gateId: "gate_3",
        itemId: "gate_3-mobile",
        optionId: "ack",
      }),
    );
    await waitFor(() =>
      expect(card.querySelector("[data-gate-confirm-resolved]")?.textContent).toContain("已核对"),
    );
    expect((card.querySelector("[data-gate-sign]") as HTMLButtonElement).disabled).toBe(true);

    // Once the precheck no longer reports the missing item, a human click signs G3.
    mocks.precheckReport = artifactPrecheck({
      conclusion: "attention",
      passed: 2,
      missing: 0,
      disputed: 0,
      items: [
        {
          ...artifactPrecheck().items[1],
          status: "pass",
          requiresConfirmation: true,
          selectedOptionId: "ack",
          selectedOptionLabel: "已核对",
        },
      ],
    });
    mocks.persistGateComment = true;
    fireEvent.click(container.querySelector("[data-artifact-precheck-rerun]") as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelectorAll('[data-gate-card="gate_3"] [data-gate-item]'),
      ).toHaveLength(1),
    );
    const readySign = container.querySelector(
      '[data-gate-card="gate_3"] [data-gate-sign]',
    ) as HTMLButtonElement;
    expect(readySign.disabled).toBe(false);
    // Nothing signed before the human click.
    expect(mocks.gateRequest).toBeNull();
    fireEvent.click(readySign);
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest).toMatchObject({
      issueId: "issue-REQ-0241",
      gateId: "gate_3",
      choices: [{ itemId: "gate_3-mobile", optionId: "ack" }],
    });
  });

  it("renders real confirm options, saves the choice to the server and submits it with sign-off", async () => {
    const choiceItem = {
      id: "gate_3-scope",
      key: "scope",
      checklist: "范围是否包含移动端窄屏？",
      category: "acceptance",
      status: "missing",
      detail: "PRD 只写了 1440 桌面端",
      evidence: [],
      requiresConfirmation: true,
      question: "范围是否包含移动端窄屏？",
      options: [
        { id: "opt-mobile", label: "包含移动端" },
        { id: "opt-desktop", label: "仅桌面端" },
      ],
      selectedOptionId: "",
      selectedOptionLabel: "",
    };
    mocks.precheckReport = artifactPrecheck({
      conclusion: "blocked",
      missing: 1,
      items: [choiceItem],
    });
    mocks.onDecision = (body) => {
      const current = mocks.precheckReport as Record<string, unknown>;
      const items = Array.isArray(current.items) ? (current.items as Record<string, unknown>[]) : [];
      const label = body.optionId === "opt-mobile" ? "包含移动端" : "仅桌面端";
      mocks.precheckReport = {
        ...current,
        conclusion: "attention",
        missing: 0,
        passed: 1,
        items: items.map((item) =>
          item.id === body.itemId
            ? {
                ...item,
                status: "pass",
                selectedOptionId: body.optionId,
                selectedOptionLabel: label,
              }
            : item,
        ),
      };
    };
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const card = await waitFor(() => {
      const found = container.querySelector('[data-gate-card="gate_3"]') as HTMLElement | null;
      if (!found || !found.querySelector('[data-gate-option="opt-mobile"]')) {
        throw new Error("option button missing");
      }
      return found;
    });
    expect(card.textContent).not.toContain("确认通过");
    expect(card.querySelector("[data-gate-confirm-yes]")).toBeNull();
    const mobile = card.querySelector('[data-gate-option="opt-mobile"]') as HTMLButtonElement;
    const desktop = card.querySelector('[data-gate-option="opt-desktop"]') as HTMLButtonElement;
    expect(mobile.textContent).toBe("包含移动端");
    expect(desktop.textContent).toBe("仅桌面端");
    expect(mobile.getAttribute("aria-pressed")).toBe("false");
    expect((card.querySelector("[data-gate-sign]") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(mobile);
    await waitFor(() =>
      expect(mocks.decisionRequest).toMatchObject({
        issueId: "issue-REQ-0241",
        gateId: "gate_3",
        itemId: "gate_3-scope",
        optionId: "opt-mobile",
      }),
    );
    await waitFor(() =>
      expect(
        card.querySelector('[data-gate-option="opt-mobile"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(
      card.querySelector('[data-gate-option="opt-mobile"]')?.getAttribute("data-gate-option-selected"),
    ).toBe("true");
    expect(card.querySelector("[data-gate-confirm-resolved]")?.textContent).toContain(
      "已确认：包含移动端",
    );
    await waitFor(() =>
      expect((card.querySelector("[data-gate-sign]") as HTMLButtonElement).disabled).toBe(false),
    );
    mocks.persistGateComment = true;
    fireEvent.click(card.querySelector("[data-gate-sign]") as HTMLElement);
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest).toMatchObject({
      issueId: "issue-REQ-0241",
      gateId: "gate_3",
      choices: [{ itemId: "gate_3-scope", optionId: "opt-mobile" }],
    });
  });

  it("keeps the previous selection and shows an error when saving a choice fails", async () => {
    mocks.precheckReport = artifactPrecheck({
      conclusion: "blocked",
      missing: 1,
      items: [
        {
          id: "gate_3-scope",
          key: "scope",
          checklist: "范围是否包含移动端窄屏？",
          category: "acceptance",
          status: "missing",
          detail: "",
          evidence: [],
          requiresConfirmation: true,
          question: "范围是否包含移动端窄屏？",
          options: [
            { id: "opt-mobile", label: "包含移动端" },
            { id: "opt-desktop", label: "仅桌面端" },
          ],
          selectedOptionId: "opt-desktop",
          selectedOptionLabel: "仅桌面端",
        },
      ],
    });
    mocks.decisionError = Object.assign(new Error("保存失败"), { status: 500 });
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const card = await waitFor(() => {
      const found = container.querySelector('[data-gate-card="gate_3"]') as HTMLElement | null;
      if (!found || !found.querySelector('[data-gate-option="opt-mobile"]')) {
        throw new Error("option button missing");
      }
      return found;
    });
    expect(
      card.querySelector('[data-gate-option="opt-desktop"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(card.querySelector('[data-gate-option="opt-mobile"]') as HTMLElement);
    await waitFor(() =>
      expect(card.querySelector("[data-gate-decision-error]")?.textContent).toContain(
        "保存选择失败：",
      ),
    );
    expect(
      card.querySelector('[data-gate-option="opt-desktop"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      card.querySelector('[data-gate-option="opt-mobile"]')?.getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("shows recorded confirm decisions in the expanded passed-gate record", async () => {
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-23T10:20:00Z",
        actor_name: "徐海波",
      },
      {
        type: "comment",
        content:
          "/note\n<!-- pipeline:gate gate=gate_3 -->\n\n人工门禁「PRD 确认」已通过。\n\n已确认项：\n- 范围是否包含移动端窄屏？ → 包含移动端",
        created_at: "2026-12-23T11:20:00Z",
        actor_name: "徐海波",
      },
    ];
    mocks.precheckReport = artifactPrecheck({
      gateId: "gate_4",
      conclusion: "pass",
      passed: 1,
      missing: 0,
      items: [],
      signoffItems: [],
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const card = await waitFor(() => {
      const found = container.querySelector('[data-gate-card="gate_3"]') as HTMLElement | null;
      if (!found || found.getAttribute("data-gate-card-state") !== "passed") {
        throw new Error("passed gate card missing");
      }
      return found;
    });
    fireEvent.click(card.querySelector("[data-gate-record-toggle]") as HTMLElement);
    const decisions = card.querySelector("[data-gate-record-decisions]");
    expect(decisions?.textContent).toContain("已确认项");
    expect(decisions?.textContent).toContain("范围是否包含移动端窄屏？ → 包含移动端");
  });

  it("never signs a gate on its own (AI cannot sign for the human)", async () => {
    mocks.precheckReport = artifactPrecheck({ items: [], signoffItems: [], conclusion: "pass", missing: 0, disputed: 0, passed: 1 });
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() =>
      expect(container.querySelector('[data-gate-card="gate_3"] [data-gate-sign]')).toBeTruthy(),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.gateRequest).toBeNull();
    expect(container.querySelector('[data-gate-card="gate_3"]')?.getAttribute("data-gate-card-state")).toBe("pending");
  });

  it("saves an edited draft as a new version and re-runs the precheck", async () => {
    mocks.precheckReport = artifactPrecheck();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const edit = await waitFor(() => {
      const found = container.querySelector("[data-artifact-edit]") as HTMLButtonElement | null;
      if (!found) throw new Error("edit missing");
      return found;
    });
    await waitFor(() => expect(edit.disabled).toBe(false));
    fireEvent.click(edit);
    expect(container.querySelector("[data-artifact-editing-hint]")?.textContent).toContain(
      "草稿版本",
    );
    const editor = container.querySelector("[data-artifact-editor]") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: `${artifactDocContent()}\n\n补充：风险等级为高。` } });
    const precheckCalls = mocks.precheckRequests.length;
    fireEvent.click(container.querySelector("[data-artifact-save-draft]") as HTMLElement);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    expect(mocks.updateDoc.mock.calls[0]?.[0]).toMatchObject({ id: "doc-prd", baseRevision: 3 });
    expect(String(mocks.updateDoc.mock.calls[0]?.[0]?.content)).toContain("补充：风险等级为高。");
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-version]")?.textContent).toBe("v4"),
    );
    expect(container.querySelector("[data-artifact-notice]")?.textContent).toContain("已保存草稿 v4");
    await waitFor(() =>
      expect(mocks.precheckRequests.length).toBeGreaterThan(precheckCalls),
    );
  });

  it("shows a readable 409 conflict with 刷新最新 and 重试", async () => {
    mocks.precheckReport = artifactPrecheck();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const edit = await waitFor(() => {
      const found = container.querySelector("[data-artifact-edit]") as HTMLButtonElement | null;
      if (!found) throw new Error("edit missing");
      return found;
    });
    await waitFor(() => expect(edit.disabled).toBe(false));
    const defaultImpl = mocks.updateDoc.getMockImplementation() as (input: unknown) => Promise<unknown>;
    mocks.updateDoc.mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409 }));
    mocks.updateDoc.mockImplementationOnce(async (input: unknown) => {
      const record = input as { baseRevision: number; content?: string; id: string };
      mocks.docs["doc-prd"] = {
        ...(mocks.docs["doc-prd"] as DocRecord),
        content: record.content ?? "",
        revision: record.baseRevision + 1,
      };
      return mocks.docs["doc-prd"];
    });
    fireEvent.click(edit);
    fireEvent.change(container.querySelector("[data-artifact-editor]") as HTMLElement, {
      target: { value: `${artifactDocContent()}\n\n补充。` },
    });
    fireEvent.click(container.querySelector("[data-artifact-save-draft]") as HTMLElement);
    const error = await waitFor(() => {
      const found = container.querySelector("[data-artifact-save-error]") as HTMLElement | null;
      if (!found) throw new Error("save error missing");
      return found;
    });
    expect(error.textContent).toContain("正文已被其他成员更新");
    expect(error.textContent).toContain("刷新最新");
    expect(error.textContent).toContain("重试");
    expect(container.querySelector("[data-artifact-conflict-refresh]")).toBeTruthy();
    fireEvent.click(container.querySelector("[data-artifact-conflict-retry]") as HTMLElement);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-save-error]")).toBeNull(),
    );
    expect(mocks.updateDoc.mock.calls[1]?.[0]).toMatchObject({ baseRevision: 3 });
    void defaultImpl;
  });

  it("jumps to 待我拍板 from the artifact panel with the pending count", async () => {
    mocks.precheckReport = artifactPrecheck();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const link = await waitFor(() => {
      const found = container.querySelector("[data-artifact-pending-link]") as HTMLElement | null;
      if (!found) throw new Error("pending link missing");
      return found;
    });
    expect(link.textContent).toContain("待我拍板");
    fireEvent.click(link);
    await waitFor(() => expect(container.querySelector("[data-pending-view]")).toBeTruthy());
  });
});

describe("MULT-279 artifact header convergence and history preview", () => {
  const LATEST_SAVED_AT = "2026-12-27T10:40:00Z";
  const HISTORY_SAVED_AT = "2026-12-20T08:05:00Z";

  beforeEach(() => {
    mocks.docs["doc-prd"] = {
      id: "doc-prd",
      title: "REQ-0241 PRD",
      revision: 3,
      content: artifactDocContent(),
      updatedAt: LATEST_SAVED_AT,
    };
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-23T10:20:00Z",
        actor_name: "徐海波",
      },
    ];
    mocks.precheckReport = artifactPrecheck();
    mocks.docVersions["doc-prd"] = [
      {
        number: 3,
        message: "草稿",
        action: "edit",
        createdAt: "2026-12-27T10:40:00Z",
        updatedAt: LATEST_SAVED_AT,
      },
      {
        number: 2,
        message: "初稿",
        action: "create",
        createdAt: "2026-12-20T08:05:00Z",
        updatedAt: HISTORY_SAVED_AT,
      },
    ];
    mocks.docVersionByNumber[2] = {
      number: 2,
      title: "REQ-0241 PRD v2",
      content: "# 旧版标题\n旧版正文内容",
      updatedAt: HISTORY_SAVED_AT,
    } as never;
  });

  async function waitForPanel(container: HTMLElement) {
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-panel] [data-artifact-doc="doc-prd"]')).toBeTruthy(),
    );
  }

  async function openVersionMenu(container: HTMLElement) {
    fireEvent.click(container.querySelector("[data-artifact-version]") as HTMLElement);
    return waitFor(() => {
      const menu = container.querySelector("[data-artifact-version-menu]") as HTMLElement | null;
      if (!menu) throw new Error("version menu missing");
      return menu;
    });
  }

  async function selectVersion(container: HTMLElement, number: number) {
    const menu = await openVersionMenu(container);
    fireEvent.click(menu.querySelector(`[data-artifact-version-option="${number}"]`) as HTMLElement);
  }

  it("renders one panel header, the real save time and narrow summary", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);

    expect(container.querySelectorAll("[data-artifact-header]")).toHaveLength(1);
    const panel = container.querySelector("[data-artifact-panel]") as HTMLElement;
    expect(panel.querySelectorAll("[data-artifact-header]")).toHaveLength(1);
    expect(panel.querySelectorAll("[data-artifact-body]")).toHaveLength(1);
    const panelHeader = panel.querySelector("[data-artifact-header]") as HTMLElement;
    expect(panelHeader.closest("[data-artifact-body]")).toBeNull();
    expect(panelHeader.closest(".overflow-y-auto")).toBeNull();
    expect(container.querySelector("[data-artifact-title]")?.textContent).toBe("REQ-0241 PRD");
    expect(container.querySelector("[data-artifact-saved-at]")?.textContent).toBe(
      `保存于 ${artifactSavedAtValue(LATEST_SAVED_AT, new Date())}`,
    );
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-toggle]")?.textContent).toBe(
        "产物 · v3 待签认",
      ),
    );
    // MULT-277 keeps a single focus-review entry in the header.
    expect(container.querySelector("[data-artifact-panel-focus-review]")).toBeNull();
    expect(container.querySelectorAll("[data-focus-review-enter]")).toHaveLength(1);
  });

  it("hides the save time when updatedAt is missing", async () => {
    delete mocks.docs["doc-prd"]!.updatedAt;
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    expect(container.querySelector("[data-artifact-header]")).toBeTruthy();
    expect(container.querySelector("[data-artifact-saved-at]")).toBeNull();
  });

  it("previews a historical version read-only from the menu and version rows, then returns to latest", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);

    await selectVersion(container, 2);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
        "REQ-0241 PRD v2",
      ),
    );
    expect(container.querySelector("[data-artifact-body]")?.textContent).toContain("旧版标题");
    expect(container.querySelector("[data-artifact-body]")?.textContent).toContain("旧版正文内容");
    expect(container.querySelector("[data-artifact-readonly-banner]")?.textContent).toContain(
      "正在查看 v2（只读）",
    );
    expect(container.querySelector("[data-artifact-saved-at]")?.textContent).toBe(
      `保存于 ${artifactSavedAtValue(HISTORY_SAVED_AT, new Date())}`,
    );
    expect(
      (container.querySelector("[data-artifact-edit]") as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(container.querySelector("[data-artifact-back-latest]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe("REQ-0241 PRD"),
    );
    expect(container.querySelector("[data-artifact-readonly-banner]")).toBeNull();
    expect(container.querySelector("[data-artifact-saved-at]")?.textContent).toBe(
      `保存于 ${artifactSavedAtValue(LATEST_SAVED_AT, new Date())}`,
    );
    expect(
      (container.querySelector("[data-artifact-edit]") as HTMLButtonElement).disabled,
    ).toBe(false);

    // Version rows in the record section select the same read-only preview.
    fireEvent.click(container.querySelector("[data-artifact-versions-toggle]") as HTMLElement);
    const row = await waitFor(() => {
      const found = container.querySelector(
        '[data-artifact-version-row="2"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("version row missing");
      return found;
    });
    fireEvent.click(row);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
        "REQ-0241 PRD v2",
      ),
    );
    expect(container.querySelector("[data-artifact-body]")?.textContent).toContain("旧版正文内容");
  });

  it("disables edit and gate signing while a historical version is shown", async () => {
    mocks.precheckReport = artifactPrecheck({
      conclusion: "pass",
      passed: 1,
      missing: 0,
      disputed: 0,
      items: [],
      signoffItems: [],
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    const sign = await waitFor(() => {
      const found = container.querySelector("[data-gate-sign]") as HTMLButtonElement | null;
      if (!found) throw new Error("sign button missing");
      return found;
    });
    await waitFor(() => expect(sign.disabled).toBe(false));

    await selectVersion(container, 2);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
        "REQ-0241 PRD v2",
      ),
    );
    expect((container.querySelector("[data-gate-sign]") as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(container.querySelector("[data-gate-sign]") as HTMLElement);
    expect(mocks.gateRequest).toBeNull();
  });

  it("disables go-complete and confirm choices while a historical version is shown", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    await waitFor(() =>
      expect(container.querySelector("[data-gate-card=\"gate_3\"] [data-gate-item]")).toBeTruthy(),
    );
    await selectVersion(container, 2);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
        "REQ-0241 PRD v2",
      ),
    );
    const goComplete = container.querySelector(
      "[data-gate-card=\"gate_3\"] [data-gate-go-complete]",
    ) as HTMLButtonElement;
    expect(goComplete.disabled).toBe(true);
    const ack = container.querySelector(
      "[data-gate-card=\"gate_3\"] [data-gate-confirm-ack]",
    ) as HTMLButtonElement;
    expect(ack).toBeTruthy();
    expect(ack.disabled).toBe(true);
    fireEvent.click(ack);
    expect(mocks.decisionRequest).toBeNull();
    expect(container.querySelector("[data-artifact-readonly-hint]")?.textContent).toContain(
      "历史版本只读",
    );
  });

  it("refuses to switch versions while an edited draft is dirty", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    const edit = await waitFor(() => {
      const found = container.querySelector("[data-artifact-edit]") as HTMLButtonElement | null;
      if (!found) throw new Error("edit missing");
      return found;
    });
    await waitFor(() => expect(edit.disabled).toBe(false));
    fireEvent.click(edit);
    fireEvent.change(container.querySelector("[data-artifact-editor]") as HTMLElement, {
      target: { value: `${artifactDocContent()}\n\n未保存改动` },
    });
    await selectVersion(container, 2);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-notice]")?.textContent).toBe(
        "请先保存或取消编辑，再切换版本",
      ),
    );
    expect(container.querySelector("[data-artifact-readonly-banner]")).toBeNull();
    expect(container.querySelector("[data-artifact-title]")?.textContent).toBe("REQ-0241 PRD");
    expect(container.querySelector("[data-artifact-editor]")).toBeTruthy();
  });

  it("shows missing-version fallback with retry and back to latest", async () => {
    mocks.docVersionByNumber[2] = null;
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    await selectVersion(container, 2);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-version-error]")?.textContent).toContain(
        "该版本不存在或不可展示。",
      ),
    );
    expect(container.querySelector("[data-artifact-version-retry]")).toBeTruthy();
    fireEvent.click(container.querySelector("[data-artifact-back-latest]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe("REQ-0241 PRD"),
    );
    expect(container.querySelector("[data-artifact-version-error]")).toBeNull();
  });

  it("shows version load failure and recovers through retry", async () => {
    mocks.docVersionErrors[2] = new Error("网络错误");
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    await selectVersion(container, 2);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-version-error]")?.textContent).toContain(
        "版本读取失败：网络错误",
      ),
    );
    delete mocks.docVersionErrors[2];
    fireEvent.click(container.querySelector("[data-artifact-version-retry]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
        "REQ-0241 PRD v2",
      ),
    );
    expect(container.querySelector("[data-artifact-body]")?.textContent).toContain("旧版正文内容");
  });

  it("shows version list failure in the menu and record section with retry", async () => {
    mocks.docVersionsErrors = ["doc-prd"];
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    const menu = await openVersionMenu(container);
    const menuRetry = await waitFor(() => {
      const found = menu.querySelector("[data-artifact-version-menu-retry]") as HTMLElement | null;
      if (!found) throw new Error("version menu retry missing");
      return found;
    });
    expect(menuRetry).toBeTruthy();
    expect(container.querySelectorAll("[data-artifact-versions-retry]")).toHaveLength(0);
    expect(menu.textContent).toContain("版本列表读取失败");
    // The latest revision stays available as a fallback option.
    expect(menu.querySelector('[data-artifact-version-option="3"]')).toBeTruthy();

    fireEvent.click(container.querySelector("[data-artifact-versions-toggle]") as HTMLElement);
    const recordRetry = await waitFor(() => {
      const found = container.querySelector(
        "[data-artifact-versions] [data-artifact-versions-retry]",
      ) as HTMLElement | null;
      if (!found) throw new Error("versions retry missing");
      return found;
    });
    expect(recordRetry).toBeTruthy();
    expect(container.querySelectorAll("[data-artifact-versions-retry]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-artifact-version-menu-retry]")).toHaveLength(1);

    mocks.docVersionsErrors = [];
    fireEvent.click(menuRetry);
    await waitFor(() =>
      expect(menu.querySelector('[data-artifact-version-option="2"]')).toBeTruthy(),
    );
  });

  it("never renders placeholder text when version list errors have no message", async () => {
    mocks.docVersionsErrorValues["doc-prd"] = null;
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    const menu = await openVersionMenu(container);
    await waitFor(() =>
      expect(menu.querySelector("[data-artifact-version-menu-retry]")).toBeTruthy(),
    );
    expect(menu.textContent).toContain("版本列表读取失败");
    expect(menu.textContent).not.toContain("undefined");
    expect(menu.textContent).not.toContain("null");

    fireEvent.click(container.querySelector("[data-artifact-versions-toggle]") as HTMLElement);
    const record = await waitFor(() => {
      const found = container.querySelector("[data-artifact-versions]") as HTMLElement | null;
      if (!found) throw new Error("version record missing");
      return found;
    });
    expect(record.textContent).toContain("版本列表读取失败");
    expect(record.textContent).not.toContain("undefined");
    expect(record.textContent).not.toContain("null");
  });

  it("keeps the header aligned with the selected version when the latest doc fails to load", async () => {
    mocks.getDoc.mockRejectedValue(new Error("文档服务不可用"));
    mocks.docVersionByNumber[2] = null;
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-artifact-doc-error]")).toBeTruthy());
    fireEvent.click(container.querySelector("[data-artifact-versions-toggle]") as HTMLElement);
    const row = await waitFor(() => {
      const found = container.querySelector(
        '[data-artifact-version-row="2"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("version row missing");
      return found;
    });
    fireEvent.click(row);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-version-error]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
      "v2 · 跨端消息已读同步",
    );
    expect(container.querySelector("[data-artifact-version]")?.textContent).toBe("v2");
    expect(container.querySelector("[data-artifact-version-error]")?.textContent).toContain(
      "该版本不存在或不可展示。",
    );
  });

  it("keeps the header aligned while both the latest doc and the selected version are loading", async () => {
    let resolveDoc!: (value: DocRecord) => void;
    const docPromise = new Promise<DocRecord>((resolve) => {
      resolveDoc = resolve;
    });
    let resolveVersion!: (value: unknown) => void;
    const versionPromise = new Promise((resolve) => {
      resolveVersion = resolve;
    });
    mocks.getDoc.mockImplementation(() => docPromise);
    mocks.docVersionByNumber[2] = versionPromise as never;
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    fireEvent.click(container.querySelector("[data-artifact-versions-toggle]") as HTMLElement);
    const row = await waitFor(() => {
      const found = container.querySelector(
        '[data-artifact-version-row="2"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("version row missing");
      return found;
    });
    fireEvent.click(row);
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-version-loading]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
      "v2 · 跨端消息已读同步",
    );
    expect(container.querySelector("[data-artifact-version]")?.textContent).toBe("v2");

    resolveVersion({
      number: 2,
      title: "REQ-0241 PRD v2",
      content: "# 旧版\n旧版正文内容",
      updatedAt: HISTORY_SAVED_AT,
    });
    resolveDoc({
      id: "doc-prd",
      title: "REQ-0241 PRD",
      revision: 3,
      content: artifactDocContent(),
      updatedAt: LATEST_SAVED_AT,
    });
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-title]")?.textContent).toBe(
        "REQ-0241 PRD v2",
      ),
    );
  });

  it("shows the doc load error with retry and recovers", async () => {
    mocks.getDoc.mockRejectedValueOnce(new Error("文档读取失败"));
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const retry = await waitFor(() => {
      const found = container.querySelector("[data-artifact-doc-retry]") as HTMLElement | null;
      if (!found) throw new Error("doc retry missing");
      return found;
    });
    expect(container.querySelector("[data-artifact-doc-error]")?.textContent).toContain(
      "读取文档失败：文档读取失败",
    );
    fireEvent.click(retry);
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-doc="doc-prd"]')).toBeTruthy(),
    );
    expect(container.querySelector("[data-artifact-doc-error]")).toBeNull();
  });

  it("aligns the narrow drawer header with the panel and closes back to the toggle", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPanel(container);
    const toggle = container.querySelector("[data-artifact-toggle]") as HTMLElement;
    toggle.focus();
    fireEvent.click(toggle);
    const drawer = await waitFor(() => {
      const found = container.querySelector("[data-artifact-drawer]") as HTMLElement | null;
      if (!found) throw new Error("drawer missing");
      return found;
    });
    expect(drawer.querySelectorAll("[data-artifact-header]")).toHaveLength(1);
    expect(drawer.querySelectorAll("[data-artifact-body]")).toHaveLength(1);
    const drawerHeader = drawer.querySelector("[data-artifact-header]") as HTMLElement;
    expect(drawerHeader.closest("[data-artifact-body]")).toBeNull();
    expect(drawerHeader.closest(".overflow-y-auto")).toBeNull();
    expect(drawer.querySelector("[data-artifact-title]")?.textContent).toBe("REQ-0241 PRD");
    expect(drawer.querySelector("[data-artifact-version]")?.textContent).toBe("v3");
    const close = drawer.querySelector("[data-artifact-close]") as HTMLElement;
    expect(close).toBeTruthy();
    fireEvent.click(close);
    expect(container.querySelector("[data-artifact-drawer]")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });
});

describe("MULT-263 docs workbench deep-link and first-visit guidance", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("lands directly in focus review for the selected requirement and does not re-enter after exit", async () => {
    const { container } = renderWorkbench(
      { selected: ROWS[0]!, initialView: "review" },
      { openContext: false },
    );
    await waitFor(() =>
      expect(container.querySelector('[data-focus-review="true"]')).toBeTruthy(),
    );
    expect(
      container.querySelector("[data-focus-review-work]")?.getAttribute("data-focus-review-work"),
    ).toBe("studio");
    expect(container.querySelector("[data-focus-review-title]")?.textContent).toContain("专注审阅模式");

    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    expect(container.querySelector("[data-focus-review]")).toBeNull();
  });

  it("stays in the chat view when docsView=review cannot resolve a selected requirement", async () => {
    const { container } = renderWorkbench(
      { selected: null, initialView: "review" },
      { openContext: false },
    );
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    expect(container.querySelector("[data-focus-review]")).toBeNull();
  });

  it("highlights the chat-view focus review entry and opens focus review on click", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    const entry = container.querySelector("[data-focus-review-enter]") as HTMLElement;
    expect(entry.getAttribute("data-focus-review-enter-highlight")).toBe("true");
    fireEvent.click(entry);
    await waitFor(() => expect(container.querySelector("[data-focus-review]")).toBeTruthy());
    expect(
      container.querySelector("[data-focus-review-work]")?.getAttribute("data-focus-review-work"),
    ).toBe("studio");
  });

  it("shows first-visit guidance inline, remembers the skip and allows manual replay", async () => {
    const first = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() =>
      expect(first.container.querySelector("[data-docs-tour-slot] [data-guidance-tour]")).toBeTruthy(),
    );
    expect(first.container.querySelector("[data-guidance-tour]")?.className).not.toContain("fixed");
    fireEvent.click(first.container.querySelector("[data-guidance-tour-skip]") as HTMLElement);
    await waitFor(() => expect(first.container.querySelector("[data-guidance-tour]")).toBeNull());
    expect(window.localStorage.getItem(TOUR_STORAGE_KEY)).toBe("1");
    first.unmount();

    const second = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitFor(() => expect(second.container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    expect(second.container.querySelector("[data-guidance-tour]")).toBeNull();
    fireEvent.click(second.container.querySelector("[data-replay-tour]") as HTMLElement);
    await waitFor(() =>
      expect(second.container.querySelector("[data-guidance-tour]")).toBeTruthy(),
    );
  });

  it("does not auto-open guidance when landing directly in focus review", async () => {
    const { container } = renderWorkbench(
      { selected: ROWS[0]!, initialView: "review" },
      { openContext: false },
    );
    await waitFor(() =>
      expect(container.querySelector('[data-focus-review="true"]')).toBeTruthy(),
    );
    expect(container.querySelector("[data-guidance-tour]")).toBeNull();
    expect(window.localStorage.getItem(TOUR_STORAGE_KEY)).toBeNull();
  });
});

describe("MULT-275 workbench scenario artifact closure", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  async function pickScenario(container: HTMLElement, scenarioId: string) {
    fireEvent.click(container.querySelector("[data-scenario-trigger]") as HTMLElement);
    const menu = await waitFor(() => {
      const node = container.querySelector("[data-scenario-menu]") as HTMLElement | null;
      if (!node) throw new Error("scenario menu missing");
      return node;
    });
    fireEvent.click(
      menu.querySelector(`[data-scenario-option="${scenarioId}"]`) as HTMLElement,
    );
    const dialog = await waitFor(() => {
      const node = container.querySelector(
        '[data-scenario-switch-dialog="scenario"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("scenario switch dialog missing");
      return node;
    });
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull());
  }

  it("renames the 资料 workshop entry to 旧文档工坊 with a hint while keeping workshop and history reachable", async () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    const entry = container.querySelector(
      '[data-secondary-entry="workshop"][data-quick-action="workshop"]',
    ) as HTMLElement | null;
    expect(entry).toBeTruthy();
    expect(entry?.textContent).toContain("旧文档工坊");
    expect(entry?.querySelector("[data-workshop-entry-hint]")?.textContent).toBe(
      "周报、评审结论、用户手册等非需求文档；调研 / 会议纪要走上方场景",
    );
    expect(container.querySelector('[data-secondary-entry="history"]')).toBeTruthy();

    fireEvent.click(entry as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy(),
    );
    expect(container.querySelectorAll("[data-workshop-template]")).toHaveLength(9);
  });

  it("renders 调研整理 / 会议纪要 / 写规格与契约 artifacts instead of DocsArtifactPanel and gates", async () => {
    const cases = [
      ["research", "调研纪要", "调研结论正文"],
      ["meeting", "会议纪要", "会议纪要正文"],
      ["spec", "规格与契约", "接口契约正文"],
    ] as const;
    for (const [scenarioId, artifactName, reply] of cases) {
      cleanup();
      window.localStorage.clear();
      window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
      writeSessionDocsScenario("ws-1", "p1", "s-wb", scenarioId);
      mocks.chatController.activeSessionId = null;
      mocks.chatStore.activeSessionId = null;
      mocks.chatController.messages = [
        { id: "u1", role: "user", content: "整理材料" },
        { id: "a1", role: "assistant", content: reply },
      ];

      const { container, rerenderWith } = renderWorkbench(
        { selected: ROWS[0]! },
        { openContext: false },
      );
      await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
      // Entering starts a new conversation; clicking the history session restores its bound scenario.
      expect(mocks.chatController.activeSessionId).toBeNull();
      mocks.chatController.activeSessionId = "s-wb";
      mocks.chatStore.activeSessionId = "s-wb";
      rerenderWith({});

      const panel = await waitFor(() => {
        const node = container.querySelector(
          `[data-scenario-document-artifact-id="${scenarioId}"]`,
        ) as HTMLElement | null;
        if (!node) throw new Error(`scenario panel ${scenarioId} missing`);
        return node;
      });
      expect(panel.querySelector("[data-scenario-artifact-title]")?.textContent).toBe(
        `${artifactName} · 整理材料`,
      );
      expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(reply);
      expect(container.querySelector("[data-artifact-panel-title]")?.textContent?.trim()).toBe(
        `${artifactName} · 整理材料`,
      );
      expect(container.querySelector("[data-artifact-panel-content]")).toBeNull();
      expect(container.querySelector("[data-artifact-doc]")).toBeNull();
      expect(container.querySelector("[data-gate-card]")).toBeNull();
      expect(container.querySelector("[data-split-artifact]")).toBeNull();
    }
  });

  it("shows explicit PRD / split empty states with no selected Epic and never borrows another Epic PRD", async () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "1");
    const { container } = renderWorkbench(
      {
        requirements: [ROWS[0]!],
        projectRequirements: [ROWS[0]!],
        selected: null,
      },
      { openContext: false },
    );
    await waitFor(() => expect(container.querySelector("[data-docs-chat-shell]")).toBeTruthy());
    const prdEmpty = await waitFor(() => {
      const node = container.querySelector(
        '[data-scenario-artifact-empty="prd"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("prd empty state missing");
      return node;
    });
    expect(prdEmpty.textContent).toContain("还没有可展示的 PRD");
    expect(prdEmpty.textContent).toContain("先在左侧「当前 Epic」选择一个需求");
    expect(container.querySelector("[data-artifact-panel-content]")).toBeNull();
    expect(container.querySelector("[data-gate-card]")).toBeNull();

    await pickScenario(container, "split");
    const splitEmpty = await waitFor(() => {
      const node = container.querySelector(
        '[data-scenario-artifact-empty="split"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("split empty state missing");
      return node;
    });
    expect(splitEmpty.textContent).toContain("还没有可拆分的需求");
    expect(splitEmpty.textContent).toContain("再用「需求拆分建议」发起拆分");
    expect(container.querySelector("[data-split-artifact]")).toBeNull();
    expect(container.querySelector("[data-artifact-panel]")?.textContent).not.toContain(
      ROWS[0]!.title,
    );
  });
});

describe("MULT-254 count scope, explanations and adjustable default material selection", () => {
  it("labels studio counts with scope hints, glossary and an explainable extra-material ratio", async () => {
    const raw = mocks.catalogRaw as { materials: Record<string, unknown>[] };
    raw.materials.push({
      doc_id: "doc-mat-2",
      doc_title: "M-002 迁移计划",
      material_id: "M-002",
      name: "迁移计划",
      status: "待处理",
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    await screen.findByRole("region", { name: "分析会话" });

    const extra = container.querySelector(
      '[data-context-capsule="selectedMaterials"]',
    ) as HTMLElement;
    await waitFor(() => expect(extra.textContent).toContain("追加素材 0/1"));
    expect(extra.getAttribute("data-count-scope")).toBe("extra");
    expect(extra.getAttribute("data-count-hint")).toContain("可追加到本次分析会话的原始素材共 1 份");
    expect(extra.getAttribute("aria-label")).toContain("追加素材 0/1");
    expect(extra.getAttribute("data-count-hint")).toContain("来源追溯引用的 1 份默认带入");

    const materials = container.querySelector('[data-context-capsule="materials"]') as HTMLElement;
    expect(materials.textContent).toBe("本需求素材 1");
    expect(materials.getAttribute("data-count-hint")).toContain("项目共 2 份 = 已就绪 1 + 可追加 1");

    const knowledge = container.querySelector('[data-context-capsule="knowledge"]') as HTMLElement;
    expect(knowledge.textContent).toBe("本需求知识 1");
    expect(knowledge.getAttribute("data-count-hint")).toContain("文档工坊按模板范围另行统计");
    expect(container.querySelector('[data-context-capsule="pending"]')?.textContent).toBe(
      "待确认知识 1",
    );
    expect(container.querySelector('[data-count-glossary="studio"]')?.textContent).toContain(
      "本需求范围（专注审阅）",
    );

    const option = container.querySelector(
      '[data-analysis-material-option="M-002"]',
    ) as HTMLElement;
    expect(option).toBeTruthy();
    fireEvent.click(option);
    await waitFor(() => expect(extra.textContent).toContain("追加素材 1/1"));
    expect(extra.getAttribute("data-count-hint")).toContain("本次已勾选追加 1 份");
  });

  it("explains workshop default-all selection, allows cancel-to-manual and restore, and shows basis counts", async () => {
    const raw = mocks.catalogRaw as { materials: Record<string, unknown>[] };
    raw.materials = [
      {
        doc_id: "doc-m1",
        doc_title: "MAT-001 访谈",
        material_id: "MAT-001",
        name: "访谈",
        status: "已处理",
      },
      {
        doc_id: "doc-m2",
        doc_title: "MAT-002 计划",
        material_id: "MAT-002",
        name: "计划",
        status: "待处理",
      },
    ];
    const { container } = renderWorkbench();
    openWorkshop();
    await screen.findByRole("button", { name: "确认参数，生成大纲" });

    const materialsCapsule = container.querySelector(
      '[data-workshop-capsule="materials"]',
    ) as HTMLElement;
    expect(materialsCapsule.textContent).toContain("已选素材 2/2");
    expect(materialsCapsule.textContent).toContain("默认全选");
    expect(materialsCapsule.getAttribute("data-workshop-material-mode")).toBe("default_all");
    expect(materialsCapsule.getAttribute("data-count-scope")).toBe("project");
    expect(materialsCapsule.getAttribute("data-count-hint")).toContain(
      "MAT-001 已处理、MAT-002 待确认",
    );
    expect(materialsCapsule.getAttribute("aria-label")).toContain("默认全选");
    expect(
      container.querySelector("[data-workshop-material-mode-note]")?.textContent,
    ).toContain("默认全选项目全部原始素材（共 2 份）");

    const basisKnowledge = container.querySelector(
      '[data-workshop-capsule="basis-knowledge"]',
    ) as HTMLElement;
    expect(basisKnowledge.textContent).toBe(
      "依据知识 已确认 0 · 待确认 1 · 未决 OQ 1",
    );
    expect(basisKnowledge.getAttribute("data-count-scope")).toBe("workshop_basis");
    expect(basisKnowledge.getAttribute("data-count-hint")).toContain("模板上限 12 条");
    expect(basisKnowledge.getAttribute("data-count-hint")).toContain("专注审阅");
    expect(container.querySelector('[data-workshop-capsule="basis-docs"]')?.textContent).toContain(
      "依据阶段文档 2 篇",
    );
    const groupLabels = Array.from(
      container.querySelectorAll("[data-workshop-source-group]"),
    ).map((node) => node.textContent ?? "");
    expect(groupLabels).toContain("知识条目（1 条：已确认 0 · 待确认 1）");
    expect(groupLabels).toContain("未决 OQ（1）");
    expect(groupLabels).toContain("原始素材（文本上下文 2 份：已处理 1 · 待确认 1）");
    expect(container.querySelector('[data-count-glossary="workshop"]')?.textContent).toContain(
      "项目 / 模板范围（文档工坊）",
    );

    fireEvent.click(
      container.querySelector('[data-workshop-material-option="MAT-001"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(materialsCapsule.getAttribute("data-workshop-material-mode")).toBe("manual"),
    );
    expect(materialsCapsule.textContent).toContain("已选素材 1/2");
    expect(materialsCapsule.textContent).toContain("手动选择");
    expect(materialsCapsule.getAttribute("data-count-hint")).toContain(
      "手动选择：已选 1/2 份",
    );
    expect(
      container.querySelector("[data-workshop-material-mode-note]")?.textContent,
    ).toContain("手动选择：已选 1/2 份");
    expect(container.querySelector("[data-workshop-material-reset]")).toBeTruthy();

    fireEvent.click(
      container.querySelector('[data-workshop-material-option="MAT-002"]') as HTMLElement,
    );
    expect(materialsCapsule.textContent).toContain("已选素材 1/2");
    expect(
      container.querySelector("[data-workshop-material-min-note]")?.textContent,
    ).toContain("至少保留 1 份素材");

    fireEvent.click(container.querySelector("[data-workshop-material-reset]") as HTMLElement);
    await waitFor(() =>
      expect(materialsCapsule.getAttribute("data-workshop-material-mode")).toBe("default_all"),
    );
    expect(materialsCapsule.textContent).toContain("已选素材 2/2");
    expect(materialsCapsule.textContent).toContain("默认全选");
  });

  it("locates and focuses the extra material selector after opening from a non-evidence context tab", async () => {
    const raw = mocks.catalogRaw as { materials: Record<string, unknown>[] };
    raw.materials.push({
      doc_id: "doc-mat-2",
      doc_title: "M-002 迁移计划",
      material_id: "M-002",
      name: "迁移计划",
      status: "待处理",
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    openStudio();
    await screen.findByRole("region", { name: "分析会话" });

    fireEvent.click(container.querySelector('[data-context-view="artifacts"]') as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector('[data-context-view="artifacts"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    const extra = container.querySelector(
      '[data-context-capsule="selectedMaterials"]',
    ) as HTMLElement;
    await waitFor(() => expect(extra.textContent).toContain("追加素材 0/1"));

    fireEvent.click(extra);
    await waitFor(() =>
      expect(
        container.querySelector('[data-context-view="evidence"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await waitFor(() => {
      const option = container.querySelector(
        '[data-analysis-material-option="M-002"]',
      ) as HTMLElement | null;
      expect(option).toBeTruthy();
      expect(document.activeElement).toBe(option);
    });
    expect(
      (container.querySelector("[data-analysis-package]") as HTMLDetailsElement).open,
    ).toBe(true);
  });
});
