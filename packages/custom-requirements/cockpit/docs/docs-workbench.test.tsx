// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { autoAdvanceStorageKey } from "./auto-advance-model";
import { DocsWorkbench, type DocsWorkbenchProps } from "./docs-workbench";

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
  createdIssueInput: null as unknown,
  onSelectRequirement: vi.fn(),
  onChanged: vi.fn(),
  onOpenWorkbench: vi.fn(),
  onOpenResearchWorkbench: vi.fn(),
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
  docVersions: {} as Record<string, DocVersionRecord[]>,
  docVersionsErrors: [] as string[],
  persistGateComment: false,
  timelineError: null as unknown,
  issueDetailError: null as unknown,
  childrenByParents: {} as Record<string, unknown[]>,
  childrenByParentsError: null as unknown,
  childProgress: {} as Record<string, { done: number; total: number }>,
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
      if (mocks.docVersionsErrors.includes(id)) throw new Error("版本历史读取失败");
      return mocks.docVersions[id] ?? [];
    },
  }),
  docVersionOptions: (wsId: string, id: string, number: number) => ({
    queryKey: ["test-doc-version", wsId, id, number],
    queryFn: async () =>
      Object.prototype.hasOwnProperty.call(mocks.docVersionByNumber, number)
        ? mocks.docVersionByNumber[number]
        : mocks.docVersion,
  }),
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

const LIGHTWEIGHT_ROW = requirementRow({
  id: "REQ-LW",
  title: "轻量需求",
  requirementType: "轻量",
});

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

function renderWorkbench(
  overrides: Partial<DocsWorkbenchProps> = {},
  options: { openContext?: boolean } = {},
) {
  lastRenderedSelectedId = overrides.selected?.id ?? null;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const result = render(
    <QueryClientProvider client={client}>
      <DocsWorkbench
        wsId="ws-1"
        project={PROJECT}
        requirements={ROWS}
        selected={null}
        prd={null}
        onSelectRequirement={mocks.onSelectRequirement}
        onChanged={mocks.onChanged}
        onOpenWorkbench={mocks.onOpenWorkbench}
        onOpenResearchWorkbench={mocks.onOpenResearchWorkbench}
        {...overrides}
      />
    </QueryClientProvider>,
  );
  if (options.openContext !== false) openContext();
  return result;
}

function openCategory(id: string) {
  const button = document.querySelector(`[data-category="${id}"]`) as HTMLElement | null;
  if (button) fireEvent.click(button);
}

function openHome() {
  const button = document.querySelector("[data-new-conversation]") as HTMLElement | null;
  if (!button) return;
  fireEvent.click(button);
  const confirm = document.querySelector("[data-new-conversation-confirm]") as HTMLElement | null;
  if (confirm) fireEvent.click(confirm);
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
  const preferred = lastRenderedSelectedId
    ? (document.querySelector(`[data-progress-requirement="${lastRenderedSelectedId}"]`) as HTMLElement | null)
    : null;
  const row = preferred ?? (document.querySelector("[data-progress-requirement]") as HTMLElement | null);
  if (row) {
    fireEvent.click(row);
  } else {
    const continueAction = document.querySelector("[data-continue-action]") as HTMLElement | null;
    if (continueAction) fireEvent.click(continueAction);
  }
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
  window.sessionStorage.clear();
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
  mocks.createdIssueInput = null;
  mocks.changesEntries = {};
  mocks.assistantReply = { available: true, reply: "建议补充超期 >30 天禁用逻辑" };
  mocks.assistantReplies = [];
  mocks.assistantRequests = [];
  mocks.assistantError = null;
  mocks.docVersion = null;
  mocks.docVersionByNumber = {};
  mocks.docVersions = {};
  mocks.docVersionsErrors = [];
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
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("DocsWorkbench four zones", () => {
  it("renders the two-column category shell with real counts, pending queues and home entry", async () => {
    const { container } = renderWorkbench(
      { requirements: [...ROWS, LIGHTWEIGHT_ROW] },
      { openContext: false },
    );
    expect(container.querySelector("[data-docs-workbench]")).toBeTruthy();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.querySelectorAll("[data-work-type]")).toHaveLength(0);

    const sidebar = screen.getByRole("complementary", { name: "文档分类" });
    expect(within(sidebar).getByRole("button", { name: /全部产物/ })).toBeTruthy();
    const expectedCounts: Record<string, string> = {
      all: "4",
      pending: "4",
      prd: "1",
      ued: "1",
      contract: "0",
      "stage-docs": "2",
      knowledge: "2",
    };
    await waitFor(() => {
      for (const [id, count] of Object.entries(expectedCounts)) {
        expect(container.querySelector(`[data-category-count="${id}"]`)?.textContent).toBe(count);
      }
    });
    expect(screen.getByRole("heading", { name: "想推进哪份文档？直接说。" })).toBeTruthy();
    expect(container.querySelector("[data-ai-composer]")).toBeTruthy();
    expect(container.querySelector("[data-context-panel]")).toBeNull();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-progress-requirement]")).toHaveLength(2),
    );
    expect(container.querySelector('[data-progress-requirement="REQ-LW"]')).toBeNull();
    expect(
      container.querySelector('[data-progress-requirement="REQ-0241"]')?.textContent,
    ).toContain("待分析");
    expect(
      container.querySelector('[data-progress-requirement="REQ-0239"]')?.textContent,
    ).toContain("分析中");

    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
    expect(
      container.querySelector('[data-category="pending"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeTruthy(),
    );
    expect(container.querySelectorAll('[data-gate-todo="gate_2"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-gate-todo="gate_3"]')).toHaveLength(1);
    const gateTodo = container.querySelector(
      '[data-gate-todo-requirement="REQ-0241"]',
    ) as HTMLElement;
    expect(gateTodo.textContent).toContain("范围确认");
    expect(gateTodo.textContent).toContain("REQ-0241");
    expect(gateTodo.textContent).not.toContain("需求调研");
    fireEvent.click(gateTodo.querySelector("[data-pending-toggle]") as HTMLElement);
    expect(gateTodo.textContent).toContain("需求调研");
    const bizPendingCard = container.querySelector(
      '[data-pending-knowledge="BIZ-001"]',
    ) as HTMLElement;
    expect(bizPendingCard.textContent).not.toContain("素材：M-001");
    fireEvent.click(bizPendingCard.querySelector("[data-pending-toggle]") as HTMLElement);
    expect(bizPendingCard.textContent).toContain("素材：M-001");
    expect(container.querySelectorAll("[data-unresolved-oq]")).toHaveLength(1);
    expect(
      container.querySelector('[data-unresolved-oq="OQ-001"]')?.textContent,
    ).toContain("支付方式？");

    fireEvent.click(gateTodo.querySelector('[data-pending-open="gate"]') as HTMLElement);
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0241");
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
    expect(
      container.querySelector('[data-studio-mode="analysis"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-pending-knowledge="BIZ-001"]')).toBeTruthy(),
    );
    const bizCardAgain = container.querySelector(
      '[data-pending-knowledge="BIZ-001"]',
    ) as HTMLElement;
    fireEvent.click(bizCardAgain.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(bizCardAgain.querySelector('[data-pending-open="knowledge"]') as HTMLElement);
    expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy();
    await waitFor(() =>
      expect(
        container.querySelector('[data-knowledge-category="biz"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(
      container.querySelector('[data-library-tab="knowledge"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-unresolved-oq="OQ-001"]')).toBeTruthy(),
    );
    const oqCardAgain = container.querySelector(
      '[data-unresolved-oq="OQ-001"]',
    ) as HTMLElement;
    fireEvent.click(oqCardAgain.querySelector("[data-pending-toggle]") as HTMLElement);
    fireEvent.click(oqCardAgain.querySelector('[data-pending-open="oq"]') as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector('[data-knowledge-category="oq"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
  });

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

  it("replaces candidate creation with a jump to the research workbench output zone", async () => {
    const { container } = renderWorkbench();
    expect(screen.queryByRole("form", { name: "补充需求/来源" })).toBeNull();
    expect(screen.queryByRole("button", { name: "补充需求/来源" })).toBeNull();
    expect(screen.queryByRole("button", { name: "创建候选需求" })).toBeNull();

    const quick = container.querySelector('[data-quick-action="new-candidate"]') as HTMLElement;
    expect(quick).toBeTruthy();
    mocks.onSelectRequirement.mockClear();
    fireEvent.click(quick);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ zone: "output" });

    mocks.onOpenResearchWorkbench.mockClear();
    openStudio();
    mocks.onSelectRequirement.mockClear();
    fireEvent.click(container.querySelector('[data-action="new-candidate"]') as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ zone: "output" });

    expect(mocks.createIssue).not.toHaveBeenCalled();
    expect(mocks.createdIssueInput).toBeNull();
    expect(mocks.onSelectRequirement).not.toHaveBeenCalled();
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

    expect(screen.queryByText(/调研成稿|会议纪要|会议总结/)).toBeNull();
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

  it("lists unfinalized workshop docs in 进行中 and opens the 文档工坊 work", async () => {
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

    const { container } = renderWorkbench();
    await waitFor(() =>
      expect(container.querySelector('[data-progress-workshop="doc-ws-draft"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-progress-workshop="doc-ws-done"]')).toBeNull();
    expect(
      container.querySelector('[data-progress-workshop="doc-ws-draft"]')?.textContent,
    ).toContain("AI 草稿 · revision 1");
    expect(container.querySelector('[data-progress-requirement="REQ-0241"]')).toBeTruthy();

    fireEvent.click(container.querySelector('[data-progress-workshop="doc-ws-draft"]') as HTMLElement);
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
    expect(container.querySelector('[data-category-count="stage-docs"]')?.textContent).toBe("2");
    expect(container.querySelector('[data-category-count="knowledge"]')?.textContent).toBe("2");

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

  it("shows clear empty states for zero requirements and zero catalog data", async () => {
    mocks.catalogRaw = {
      ...baseCatalogRaw(),
      materials: [],
      knowledge: [],
      stage_docs: [],
    };
    const { container } = renderWorkbench({ requirements: [] }, { openContext: false });
    const sidebar = screen.getByRole("complementary", { name: "文档分类" });
    expect(within(sidebar).getByRole("button", { name: /全部产物/ })).toBeTruthy();
    for (const id of ["all", "pending", "prd", "ued", "contract", "stage-docs", "knowledge"]) {
      expect(container.querySelector(`[data-category-count="${id}"]`)?.textContent).toBe("0");
    }
    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-pending-empty]")?.textContent).toContain(
        "当前没有待你拍板的事项",
      ),
    );
    fireEvent.click(container.querySelector('[data-category="all"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-all-artifacts-view]")?.textContent).toContain(
        "当前项目还没有产物",
      ),
    );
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
    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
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
      expect(container.querySelectorAll("[data-studio-step]")).toHaveLength(4),
    );
    const steps = container.querySelectorAll("[data-studio-step]");
    expect(steps).toHaveLength(4);
    expect(
      container.querySelector('[data-studio-step="gate_2"]')?.getAttribute("data-step-state"),
    ).toBe("done");
    expect(
      container.querySelector('[data-studio-step="gate_3"]')?.getAttribute("data-step-state"),
    ).toBe("now");
    expect(container.querySelector('[data-studio-step="gate_3"]')?.textContent).toContain("PRD");
    expect(container.querySelector('[data-studio-step="gate_3"]')?.textContent).toContain("待签认");
    expect(
      container.querySelector('[data-studio-step="gate_4"]')?.getAttribute("data-step-state"),
    ).toBe("pending");
    expect(
      container.querySelector('[data-studio-step="gate_5"]')?.getAttribute("data-step-state"),
    ).toBe("pending");
    expect(container.querySelector('[data-studio-step="gate_5"]')?.textContent).toContain(
      "契约与交接",
    );

    await waitFor(() =>
      expect(container.querySelector('[data-context-capsule="materials"]')?.textContent).toBe(
        "素材 1",
      ),
    );
    expect(container.querySelector('[data-context-capsule="assembled"]')?.textContent).toContain(
      "分析包已装配",
    );
    expect(container.querySelector('[data-context-capsule="knowledge"]')?.textContent).toBe(
      "业务知识 1",
    );
    await waitFor(() =>
      expect(container.querySelector('[data-context-capsule="pending"]')?.textContent).toBe(
        "待确认 1",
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
        first.container.querySelector('[data-studio-step="gate_3"]')?.getAttribute("data-step-state"),
      ).toBe("done"),
    );
    expect(
      first.container.querySelector('[data-studio-step="gate_4"]')?.getAttribute("data-step-state"),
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
      second.container.querySelector('[data-studio-step="gate_3"]')?.getAttribute("data-step-state"),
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
      container.querySelector('[data-studio-step="gate_3"]')?.getAttribute("data-step-state"),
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
    fireEvent.click(container.querySelector('[data-category="ued"]') as HTMLElement);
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
      container.querySelector('[data-studio-step="gate_4"]')?.getAttribute("data-step-state"),
    ).toBe("now");
    const g4Approve = await within(g4Card).findByRole("button", { name: "通过设计确认" });
    await waitFor(() => expect((g4Approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(g4Approve);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_4"));

    const g5Card = await screen.findByRole("region", { name: "契约确认卡" });
    await waitFor(() =>
      expect(
        container.querySelector('[data-studio-step="gate_4"]')?.getAttribute("data-step-state"),
      ).toBe("done"),
    );
    const g5Approve = await within(g5Card).findByRole("button", { name: "通过契约确认" });
    await waitFor(() => expect((g5Approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(g5Approve);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_5"));
    await waitFor(() =>
      expect(
        container.querySelector('[data-studio-step="gate_5"]')?.getAttribute("data-step-state"),
      ).toBe("done"),
    );
    expect(container.querySelectorAll("[data-studio-step][data-step-state='done']")).toHaveLength(4);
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
    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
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

    fireEvent.click(container.querySelector('[data-category="prd"]') as HTMLElement);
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
    fireEvent.click(container.querySelector('[data-category="pending"]') as HTMLElement);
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
        container.querySelector('[data-studio-step="gate_2"]')?.getAttribute("data-step-state"),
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
    expect(screen.getByRole("complementary", { name: "文档分类" })).toBeTruthy();
    expect(container.querySelector('[data-work-type="studio"]')).toBeNull();
    expect(container.querySelector("[data-context-panel]")).toBeNull();
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();

    for (const selector of [
      '[data-category="pending"]',
      '[data-new-conversation]',
      "[data-focus-review-exit]",
    ]) {
      const control = container.querySelector(selector) as HTMLElement | null;
      expect(control).toBeTruthy();
      expect(control?.className).toMatch(/focus-visible:(outline|ring)/);
    }
    for (const button of container.querySelectorAll(
      "[data-category-sidebar] button, [data-focus-review-header] button",
    )) {
      const label =
        (button.textContent ?? "").trim() ||
        button.getAttribute("aria-label") ||
        button.getAttribute("title");
      expect(label).toBeTruthy();
    }
  });
});

describe("MULT-183 docs workbench v2 shell and AI entry", () => {
  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  function composerInputOrNull(container: HTMLElement): HTMLTextAreaElement | null {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement | null;
  }

  it("opens on the AI home and routes a typed requirement into the conversation stream", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    expect(screen.getByRole("heading", { name: "想推进哪份文档？直接说。" })).toBeTruthy();
    expect(container.querySelector("[data-continue-last]")).toBeNull();
    const input = composerInput(container);
    expect(input.placeholder).toBe("直接说你要做什么，或引用素材…");

    fireEvent.change(input, { target: { value: "把客户反馈整理成 PRD，并补全 UED 状态" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);

    await waitFor(() =>
      expect(container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(1),
    );
    expect(container.querySelector('[data-turn="user"]')?.textContent).toContain(
      "把客户反馈整理成 PRD",
    );
    expect(container.querySelector('[data-turn="assistant"]')?.textContent).toContain(
      "建议补充超期 >30 天禁用逻辑",
    );
    const route = container.querySelector('[data-route-card="studio"]') as HTMLElement;
    expect(route.textContent).toContain("进入规格流程");
    const request = mocks.assistantRequests[mocks.assistantRequests.length - 1] as {
      stageId: string;
      message: string;
    };
    expect(request.stageId).toBe("docs.spec");
    expect(request.message).toContain("把客户反馈整理成 PRD");

    fireEvent.click(container.querySelector('[data-route-action="studio"]') as HTMLElement);
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
  });

  it("routes non-requirement and library intents with matching cards and reachable works", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.change(composerInput(container), { target: { value: "起草发布说明" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-route-card="workshop"]')).toBeTruthy(),
    );
    expect(mocks.assistantRequests[mocks.assistantRequests.length - 1]).toMatchObject({
      stageId: "docs.workshop",
    });
    fireEvent.click(container.querySelector('[data-route-action="workshop"]') as HTMLElement);
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    fireEvent.click(container.querySelector("[data-new-conversation-confirm]") as HTMLElement);
    fireEvent.change(composerInput(container), {
      target: { value: "查找阶段文档里的导出说明" },
    });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-route-card="library"]')).toBeTruthy(),
    );
    expect(mocks.assistantRequests[mocks.assistantRequests.length - 1]).toMatchObject({
      stageId: "docs.spec",
    });
    fireEvent.click(container.querySelector('[data-route-action="library"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-stage-filter="全部"]')).toBeTruthy(),
    );
  });

  it("shows an explicit unavailable state when the assistant fails without fabricating a reply", async () => {
    mocks.assistantError = new Error("接口不可用");
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.change(composerInput(container), { target: { value: "生成接口契约" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);

    const alert = await waitFor(() => {
      const found = container.querySelector(
        '[data-turn="assistant"] [role="alert"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(alert.textContent).toContain("助手请求失败：接口不可用");
    expect(container.querySelector('[data-turn="assistant"]')?.textContent).not.toContain(
      "建议补充超期 >30 天禁用逻辑",
    );
    expect(container.querySelector("[data-retry-assistant]")).toBeTruthy();
    expect(container.querySelector('[data-route-card="studio"]')).toBeTruthy();

    mocks.assistantError = null;
    fireEvent.click(container.querySelector("[data-retry-assistant]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(2),
    );
    const replies = container.querySelectorAll('[data-turn="assistant"]');
    expect(replies[1]?.textContent).toContain("建议补充超期 >30 天禁用逻辑");

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    fireEvent.click(container.querySelector("[data-new-conversation-confirm]") as HTMLElement);
    mocks.assistantReply = { available: false, reason: "模型未配置" };
    fireEvent.change(composerInput(container), { target: { value: "补全 UED 状态" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-turn="assistant"] [role="alert"]')?.textContent).toContain(
        "AI 助手不可用：模型未配置",
      ),
    );
  });

  it("shows continue last with a real artifact row after leaving a conversation and resumes it", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(screen.getByRole("heading", { name: "想推进哪份文档？直接说。" })).toBeTruthy();

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    const card = await waitFor(() => {
      const found = container.querySelector("[data-continue-last]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(card.textContent).toContain("继续上次");
    expect(card.textContent).toContain("REQ-0241 跨端消息已读同步");
    await waitFor(() =>
      expect(
        container.querySelector("[data-continue-artifact]")?.textContent,
      ).toContain("REQ-0241 PRD"),
    );
    expect(
      container.querySelector("[data-continue-artifact]")?.textContent,
    ).toContain("PRD · revision 2");

    fireEvent.click(card.querySelector("[data-continue-action]") as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
    expect(await screen.findByRole("region", { name: "逐需求分析" })).toBeTruthy();
  });

  it("references real catalog materials and dropped files in the entry message", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(container.querySelector("[data-add-source]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-material-option="M-001"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-material-option="M-001"]') as HTMLElement);

    const form = container.querySelector("[data-ai-composer]") as HTMLElement;
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [{ name: "客户访谈.md" }] } });
    fireEvent(form, drop);
    expect(form.textContent).toContain("已引用：M-001 访谈纪要");
    expect(form.textContent).toContain("已引用：文件：客户访谈.md");

    fireEvent.change(composerInput(container), { target: { value: "整理这些素材" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-turn="user"]')).toBeTruthy());
    const userTurn = container.querySelector('[data-turn="user"]') as HTMLElement;
    expect(userTurn.textContent).toContain("整理这些素材");
    expect(userTurn.textContent).toContain("M-001 访谈纪要");
    expect(userTurn.textContent).toContain("文件：客户访谈.md");
    const request = mocks.assistantRequests[mocks.assistantRequests.length - 1] as {
      message: string;
    };
    expect(request.message).toContain("引用来源：M-001 访谈纪要、文件：客户访谈.md");
  });

  it("collapses the category sidebar on narrow screens and keeps category views and callbacks reachable", async () => {
    const onOpenStageDoc = vi.fn();
    const onOpenKnowledge = vi.fn();
    const { container } = renderWorkbench(
      { onOpenStageDoc, onOpenKnowledge },
      { openContext: false },
    );
    const sidebar = container.querySelector("[data-category-sidebar]") as HTMLElement;
    expect(sidebar.className).toContain("hidden");
    expect(sidebar.className).toContain("min-[1100px]:flex");
    const toggle = container.querySelector("[data-sidebar-toggle]") as HTMLElement;
    fireEvent.click(toggle);
    expect(sidebar.className).not.toContain("hidden");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(sidebar.className).toContain("hidden");
    expect(container.querySelector("[data-main-scroll]")?.className).toContain(
      "overflow-x-hidden",
    );

    await waitFor(() =>
      expect(container.querySelector('[data-category-count="all"]')?.textContent).toBe("4"),
    );
    fireEvent.click(container.querySelector('[data-category="all"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-mixed-artifact="doc:doc-prd"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-mixed-artifact="entry:BIZ-001"]')).toBeTruthy();
    fireEvent.click(
      container.querySelector('[data-index-open-library="doc:doc-prd"]') as HTMLElement,
    );
    expect(onOpenStageDoc).toHaveBeenCalledWith("doc-prd");
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy();
    expect(composerInputOrNull(container)).toBeNull();
    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();

    fireEvent.click(container.querySelector('[data-category="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-index-category="knowledge"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-index-open-library="knowledge"]') as HTMLElement,
    );
    expect(onOpenKnowledge).toHaveBeenCalledWith(null);
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(
      container.querySelector('[data-library-tab="knowledge"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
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
    const sidebar = screen.getByRole("complementary", { name: "文档分类" });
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
    expect(tree.querySelector('[data-split-gate="REQ-0243"]')?.textContent).toContain("契约确认");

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

  it("opens an L1 UED from its split node and links back to parent L0 and split item", async () => {
    mocks.catalogRaw = splitCatalogRaw();
    const { container } = renderWorkbench({
      requirements: SPLIT_ROWS,
      projectRequirements: SPLIT_ROWS,
      selected: SPLIT_L1,
    });
    openStudio();
    openContext();
    const tree = screen.getByRole("region", { name: "L0→L1 拆分树" });
    await waitFor(() =>
      expect(
        tree
          .querySelector('[data-split-ued="REQ-0242"]')
          ?.getAttribute("data-split-doc-state"),
      ).toBe("present"),
    );
    fireEvent.click(
      tree.querySelector(
        '[data-split-action="ued"][data-split-action-requirement="REQ-0242"]',
      ) as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy(),
    );
    await waitFor(() => expect(container.querySelector('[data-doc="doc-ued-l1"]')).toBeTruthy());
    expect(
      container.querySelector('[data-doc="doc-ued-l1"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() =>
      expect(container.querySelector("[data-stage-doc-backlinks]")).toBeTruthy(),
    );
    const backlinks = container.querySelector("[data-stage-doc-backlinks]")!;
    const splitLink = backlinks.querySelector('[data-backlink="split"]') as HTMLElement;
    expect(splitLink.textContent).toContain("REQ-0242");
    expect(backlinks.querySelector('[data-backlink="parent"]')?.textContent).toContain(
      "REQ-0241",
    );
    fireEvent.click(splitLink);
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0242");
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();

    openStageLibrary();
    fireEvent.click(container.querySelector('[data-library-tab="stageDocs"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-doc="doc-ued-l1"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-doc="doc-ued-l1"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-backlink="parent"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-backlink="parent"]') as HTMLElement);
    expect(mocks.onSelectRequirement).toHaveBeenLastCalledWith("REQ-0241");
  });

  it("generates an L1 PRD from the split node with parent/split backlinks and never writes to L0", async () => {
    mocks.catalogRaw = splitCatalogRaw({ stageDocs: [] });
    mocks.timelineComments = [];
    mocks.issueDescription =
      "支持跨端已读同步。\n\n## 来源追溯\n\n- 来源：客户\n- 素材：M-001";
    renderWorkbench({
      requirements: SPLIT_ROWS,
      projectRequirements: SPLIT_ROWS,
      selected: SPLIT_L1,
    });
    openStudio();
    openContext();
    const tree = screen.getByRole("region", { name: "L0→L1 拆分树" });
    await waitFor(() =>
      expect(
        tree.querySelector('[data-split-action="prd"][data-split-action-requirement="REQ-0242"]'),
      ).toBeTruthy(),
    );
    fireEvent.click(
      tree.querySelector(
        '[data-split-action="prd"][data-split-action-requirement="REQ-0242"]',
      ) as HTMLElement,
    );
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      message: string;
    };
    expect(created.title).toBe("PRD - REQ-0242 已读状态同步接口");
    expect(created.message).toBe("AI 生成 PRD 草稿");
    expect(created.content).toContain("- 关联需求：REQ-0242");
    expect(created.content).toContain("- 父需求：REQ-0241");
    expect(created.content).toContain("- 拆分项：REQ-0242");
    expect(created.content).not.toContain("- 关联需求：REQ-0241");
    expect(mocks.createDoc).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        mocks.createComment.mock.calls.some((call) =>
          String((call[0] as { content?: string }).content ?? "").includes(
            "<!-- pipeline:artifact stage=station_3 kind=prd -->",
          ),
        ),
      ).toBe(true),
    );
  });

  it("generates an L1 UED from the split node using the L1 PRD and records both backlinks", async () => {
    mocks.catalogRaw = splitCatalogRaw({
      stageDocs: [
        {
          doc_id: "doc-prd-l1",
          doc_title: "PRD - REQ-0242 已读状态同步接口",
          revision: 2,
          category: "PRD",
          project: "项目一",
          related_requirements: ["REQ-0242"],
          version_note: "v1",
          source_knowledge_ids: [],
          parent_requirement: "REQ-0241",
          split_item: "REQ-0242",
        },
      ],
    });
    mocks.docs = {
      ...baseDocs(),
      "doc-prd-l1": validPrdDoc("doc-prd-l1", "REQ-0242", "PRD - REQ-0242 已读状态同步接口"),
    };
    mocks.timelineComments = [];
    renderWorkbench({
      requirements: SPLIT_ROWS,
      projectRequirements: SPLIT_ROWS,
      selected: SPLIT_L1,
    });
    openStudio();
    openContext();
    const tree = screen.getByRole("region", { name: "L0→L1 拆分树" });
    await waitFor(() =>
      expect(
        tree.querySelector('[data-split-ued="REQ-0242"]')?.getAttribute("data-split-doc-state"),
      ).toBe("missing"),
    );
    fireEvent.click(
      tree.querySelector(
        '[data-split-action="ued"][data-split-action-requirement="REQ-0242"]',
      ) as HTMLElement,
    );
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalled());
    const created = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      message: string;
    };
    expect(created.title).toBe("UED - REQ-0242 已读状态同步接口");
    expect(created.message).toBe("AI 生成 UED 草稿");
    expect(created.content).toContain("- 关联需求：REQ-0242");
    expect(created.content).toContain("- 父需求：REQ-0241");
    expect(created.content).toContain("- 拆分项：REQ-0242");
    expect(created.content).not.toContain("- 关联需求：REQ-0241");
    expect(created.content).toContain("- 文档类型：UED");
  });

  it("keeps the selected L1 G3 confirmation card and gate call scoped to the L1 issue", async () => {
    mocks.catalogRaw = splitCatalogRaw({
      knowledge: [],
      stageDocs: [
        {
          doc_id: "doc-prd-l1",
          doc_title: "PRD - REQ-0242 已读状态同步接口",
          revision: 2,
          category: "PRD",
          project: "项目一",
          related_requirements: ["REQ-0242"],
          version_note: "v1",
          source_knowledge_ids: [],
          parent_requirement: "REQ-0241",
          split_item: "REQ-0242",
        },
      ],
    });
    mocks.docs = {
      ...baseDocs(),
      "doc-prd-l1": validPrdDoc("doc-prd-l1", "REQ-0242", "PRD - REQ-0242 已读状态同步接口"),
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
    const { container } = renderWorkbench({
      requirements: SPLIT_ROWS,
      projectRequirements: SPLIT_ROWS,
      selected: SPLIT_L1,
    });
    openStudio();
    openContext();
    const card = await screen.findByRole("region", { name: "PRD 确认卡" });
    await waitFor(() =>
      expect(
        container.querySelector('[data-studio-step="gate_2"]')?.getAttribute("data-step-state"),
      ).toBe("done"),
    );
    expect(
      container.querySelector('[data-studio-step="gate_3"]')?.getAttribute("data-step-state"),
    ).toBe("now");
    fireEvent.click(within(card).getByRole("button", { name: /通过 PRD 确认/ }));
    await waitFor(() => expect(mocks.gateRequest).toBeTruthy());
    expect(mocks.gateRequest).toMatchObject({
      issueId: "issue-REQ-0242",
      gateId: "gate_3",
    });
    expect(mocks.gateRequest?.issueId).not.toBe("issue-REQ-0241");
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

describe("MULT-184 inline artifacts and inline gate signing", () => {
  const CURRENT_PRD = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "- 状态/版本说明：v2",
    "- 来源知识条目：BIZ-001",
    "",
    "## 正文",
    "",
    "### REQ-001 超期退货特批申请",
    "- 优先级：P0",
    "- 业务规则：新规则：退款金额超限自动拒绝",
    "- 验收标准：输入 6000 元时按钮置灰",
    "- GWT-01：Given 客户超期 When 输入 6000 Then 按钮置灰",
    "",
  ].join("\n");
  const OLD_PRD = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "- 状态/版本说明：v1",
    "- 来源知识条目：BIZ-001",
    "",
    "## 正文",
    "",
    "### REQ-001 超期退货特批申请",
    "- 优先级：P0",
    "- 业务规则：旧规则：退款需主管审批",
    "- 验收标准：输入 6000 元时按钮置灰",
    "",
  ].join("\n");
  const UED_BODY =
    "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：UED\n- 状态/版本说明：v1\n\n## 正文\n\n## 超期退货特批申请\n- 字段：申请金额\n- 交互规则：金额超过 5000 禁用提交\n";
  const CONTRACT_BODY =
    "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：契约与决策\n\n## 正文\n\n### 接口\n- POST /api/requirements/refund 创建退款申请\n";
  const STAGE_BODY =
    "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：交付与培训\n\n## 正文\n\n交付前需完成回归清单并归档。\n";

  function inlineCatalogRaw() {
    const base = baseCatalogRaw();
    return {
      ...base,
      stage_docs: [
        ...base.stage_docs,
        {
          doc_id: "doc-contract",
          doc_title: "REQ-0241 契约与决策",
          revision: 3,
          category: "契约与决策",
          project: "项目一",
          related_requirements: ["REQ-0241"],
          version_note: "v3",
          source_knowledge_ids: ["BIZ-001"],
        },
        {
          doc_id: "doc-stage",
          doc_title: "REQ-0241 交付说明",
          revision: 1,
          category: "交付与培训",
          project: "项目一",
          related_requirements: ["REQ-0241"],
          version_note: "待确认",
          source_knowledge_ids: [],
        },
      ],
    };
  }

  function inlineDocs(): Record<string, DocRecord> {
    const docs = baseDocs();
    docs["doc-prd"] = {
      id: "doc-prd",
      title: "REQ-0241 PRD",
      revision: 2,
      content: CURRENT_PRD,
    };
    docs["doc-ued"] = {
      id: "doc-ued",
      title: "REQ-0241 UED",
      revision: 1,
      content: UED_BODY,
    };
    docs["doc-contract"] = {
      id: "doc-contract",
      title: "REQ-0241 契约与决策",
      revision: 3,
      content: CONTRACT_BODY,
    };
    docs["doc-stage"] = {
      id: "doc-stage",
      title: "REQ-0241 交付说明",
      revision: 1,
      content: STAGE_BODY,
    };
    return docs;
  }

  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  async function sendMessage(container: HTMLElement, text: string) {
    fireEvent.change(composerInput(container), { target: { value: text } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-inline-artifacts]")).toBeTruthy(),
    );
  }

  function artifact(container: HTMLElement, key: string): HTMLElement {
    const found = container.querySelector(
      `[data-inline-artifact="${key}"]`,
    ) as HTMLElement | null;
    expect(found).toBeTruthy();
    return found as HTMLElement;
  }

  it("embeds PRD/UED/contract/stage-doc/knowledge cards with tabs, status, version, summary and inline expansion", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");

    const prd = await waitFor(() => {
      const card = container.querySelector(
        '[data-inline-artifact="doc:doc-prd"]',
      ) as HTMLElement | null;
      expect(card?.textContent).toContain("新规则：退款金额超限自动拒绝");
      return card as HTMLElement;
    });
    expect(prd.getAttribute("data-artifact-kind")).toBe("prd");
    expect(prd.getAttribute("data-artifact-status")).toBe("草稿");
    expect(prd.textContent).toContain("REQ-0241 PRD");
    expect(prd.textContent).toContain("状态：草稿");
    expect(prd.textContent).toContain("版本：v2");
    expect(prd.textContent).toContain("关联需求：REQ-0241 跨端消息已读同步");
    expect(prd.textContent).toContain("来源摘要：来源 2 项：BIZ-001、M-001");
    expect(prd.querySelector("[data-prd-rules]")?.textContent).toContain(
      "新规则：退款金额超限自动拒绝",
    );
    expect(prd.querySelector("[data-prd-gwt]")?.textContent).toContain(
      "Given 客户超期；When 输入 6000；Then 按钮置灰",
    );
    expect(
      Array.from(prd.querySelectorAll("[data-artifact-tab]")).map((node) => node.textContent),
    ).toEqual(["正文", "变更", "来源 2", "评论"]);

    expect(prd.querySelector("[data-artifact-fulltext]")).toBeNull();
    fireEvent.click(prd.querySelector("[data-artifact-expand]") as HTMLElement);
    expect(prd.querySelector("[data-artifact-fulltext]")?.textContent).toContain(
      "REQ-001 超期退货特批申请",
    );
    expect(prd.querySelector("[data-artifact-expand]")?.textContent).toBe("收起全文");
    fireEvent.click(prd.querySelector("[data-artifact-expand]") as HTMLElement);
    expect(prd.querySelector("[data-artifact-fulltext]")).toBeNull();

    fireEvent.click(prd.querySelector('[data-artifact-tab="comments"]') as HTMLElement);
    expect(prd.querySelector("[data-artifact-comments]")?.textContent).toContain("暂无评论");

    const ued = artifact(container, "doc:doc-ued");
    expect(ued.getAttribute("data-artifact-kind")).toBe("ued");
    expect(ued.querySelector("[data-artifact-wireframe]")).toBeNull();
    fireEvent.click(ued.querySelector("[data-wireframe-toggle]") as HTMLElement);
    const wireframe = ued.querySelector("[data-artifact-wireframe]") as HTMLElement;
    expect(wireframe.textContent).toContain("超期退货特批申请");
    expect(wireframe.textContent).toContain("字段：申请金额");
    expect(ued.querySelector("[data-wireframe-toggle]")?.textContent).toBe("收起线框");

    const contract = await waitFor(() => {
      const card = container.querySelector(
        '[data-inline-artifact="doc:doc-contract"]',
      ) as HTMLElement | null;
      expect(card?.querySelector("[data-contract-snippet]")?.textContent).toContain(
        "POST /api/requirements/refund 创建退款申请",
      );
      return card as HTMLElement;
    });
    expect(contract.getAttribute("data-artifact-kind")).toBe("contract");

    const stage = await waitFor(() => {
      const card = container.querySelector(
        '[data-inline-artifact="doc:doc-stage"]',
      ) as HTMLElement | null;
      expect(card?.textContent).toContain("交付前需完成回归清单并归档");
      return card as HTMLElement;
    });
    expect(stage.getAttribute("data-artifact-kind")).toBe("stage-doc");
    expect(stage.getAttribute("data-artifact-status")).toBe("待确认");

    const knowledge = await waitFor(() => {
      const card = container.querySelector(
        '[data-inline-artifact="entry:BIZ-001"]',
      ) as HTMLElement | null;
      expect(card?.textContent).toContain("门店补货流程");
      expect(card?.textContent).toContain("店长提交补货单");
      return card as HTMLElement;
    });
    expect(knowledge.getAttribute("data-artifact-kind")).toBe("knowledge");
    expect(knowledge.getAttribute("data-artifact-status")).toBe("待确认");
  });

  it("compares real version content in the 变更 tab and toggles the comparison switch", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    mocks.docVersion = { content: OLD_PRD, revision: 1 };
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");
    const prd = await waitFor(() => {
      const card = container.querySelector(
        '[data-inline-artifact="doc:doc-prd"]',
      ) as HTMLElement | null;
      expect(card?.textContent).toContain("新规则：退款金额超限自动拒绝");
      return card as HTMLElement;
    });

    fireEvent.click(prd.querySelector('[data-artifact-tab="diff"]') as HTMLElement);
    const toggle = prd.querySelector("[data-compare-toggle]") as HTMLElement;
    expect(toggle.textContent).toBe("对比 v1");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const diffView = await waitFor(() => {
      const found = prd.querySelector("[data-diff-view]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const removed = Array.from(diffView.querySelectorAll('[data-diff-line="removed"]'))
      .map((node) => node.textContent)
      .join("\n");
    const added = Array.from(diffView.querySelectorAll('[data-diff-line="added"]'))
      .map((node) => node.textContent)
      .join("\n");
    expect(removed).toContain("旧规则：退款需主管审批");
    expect(added).toContain("新规则：退款金额超限自动拒绝");
    expect(prd.querySelector("[data-diff-summary]")?.textContent).toMatch(/行新增/);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(prd.querySelector("[data-diff-off]")?.textContent).toContain("已关闭版本对比");
    expect(prd.querySelector("[data-diff-view]")).toBeNull();
  });

  it("locates real evidence entries and materials from the 来源 tab", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");
    const prd = await waitFor(() => {
      const card = container.querySelector(
        '[data-inline-artifact="doc:doc-prd"]',
      ) as HTMLElement | null;
      expect(card?.textContent).toContain("来源摘要：来源 2 项：BIZ-001、M-001");
      return card as HTMLElement;
    });

    fireEvent.click(prd.querySelector('[data-artifact-tab="sources"]') as HTMLElement);
    const biz = prd.querySelector('[data-source-locate="BIZ-001"]') as HTMLElement;
    expect(biz.textContent).toBe("定位到 BIZ-001");
    fireEvent.click(biz);
    const locatedBiz = prd.querySelector('[data-source-located="BIZ-001"]') as HTMLElement;
    expect(locatedBiz.textContent).toContain("门店补货流程");
    expect(locatedBiz.textContent).toContain("店长提交补货单");
    expect(locatedBiz.textContent).toContain("状态：待确认");
    expect(locatedBiz.textContent).toContain("来源：素材：M-001");

    fireEvent.click(prd.querySelector('[data-source-locate="M-001"]') as HTMLElement);
    const locatedMaterial = prd.querySelector('[data-source-located="M-001"]') as HTMLElement;
    expect(locatedMaterial.textContent).toContain("访谈纪要");
    expect(locatedMaterial.textContent).toContain("M-001 访谈");
  });

  it("signs G2→G5 only on human click, records G3 soft risks, and restores the state after refresh", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    mocks.timelineComments = [];
    mocks.persistGateComment = true;
    const first = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(first.container, "查看 REQ-0241 的产物");

    const gate2 = await waitFor(() => {
      const found = first.container.querySelector(
        '[data-inline-gate="gate_2"][data-gate-state="pending"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(mocks.gateRequest).toBeNull();
    expect(gate2.textContent).toContain("需由人点击签认，AI 不能代签");
    const requestedGates: string[] = [];

    fireEvent.click(first.container.querySelector('[data-gate-sign="gate_2"]') as HTMLElement);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_2"));
    requestedGates.push(mocks.gateRequest!.gateId);
    expect(mocks.gateRequest?.issueId).toBe("issue-REQ-0241");
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({
        id: "issue-REQ-0241",
        status: "gate_2",
        suppress_run: true,
      }),
    );
    await waitFor(() =>
      expect(
        first.container.querySelector('[data-inline-gate="gate_2"][data-gate-state="passed"]'),
      ).toBeTruthy(),
    );

    const g3Button = await waitFor(() => {
      const button = first.container.querySelector(
        '[data-gate-sign="gate_3"]',
      ) as HTMLElement | null;
      expect(button).toBeTruthy();
      return button as HTMLElement;
    });
    expect(g3Button.textContent).toBe("记录 2 项风险并通过 PRD 确认");
    const prdCard = artifact(first.container, "doc:doc-prd");
    expect(prdCard.textContent).toContain("BIZ-001");
    expect(prdCard.textContent).toContain("OQ-001");
    fireEvent.click(g3Button);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_3"));
    requestedGates.push(mocks.gateRequest!.gateId);
    expect(mocks.gateRequest?.note).toContain("PRD 确认风险签认（2 项）");
    expect(mocks.gateRequest?.note).toContain("BIZ-001");
    expect(mocks.gateRequest?.note).toContain("OQ-001");

    await waitFor(() =>
      expect(
        first.container.querySelector(
          '[data-inline-gate="gate_3"][data-gate-state="passed"]',
        ),
      ).toBeTruthy(),
    );
    expect(
      first.container.querySelector('[data-inline-artifact="doc:doc-prd"]')?.getAttribute(
        "data-artifact-status",
      ),
    ).toBe("已定稿");
    const record = first.container.querySelector(
      '[data-gate-record="gate_3"]',
    ) as HTMLElement;
    expect(record.textContent).toContain("已通过 · 签认人：");
    expect(record.textContent).toContain("时间：");
    expect(record.textContent).toContain("处理结果：记录 2 项风险并通过");
    expect(first.container.querySelector('[data-gate-risks="2"]')?.textContent).toContain(
      "BIZ-001",
    );
    expect(
      first.container.querySelector('[data-inline-next-step="gate_4"]')?.textContent,
    ).toContain("AI 自动继续下一步：设计确认准备中（等待人工签认）");

    const g4Button = await waitFor(() => {
      const button = first.container.querySelector(
        '[data-gate-sign="gate_4"]',
      ) as HTMLElement | null;
      expect(button).toBeTruthy();
      return button as HTMLElement;
    });
    expect(g4Button.textContent).toBe("通过设计确认");
    fireEvent.click(g4Button);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_4"));
    requestedGates.push(mocks.gateRequest!.gateId);
    await waitFor(() =>
      expect(
        first.container.querySelector('[data-inline-next-step="gate_5"]'),
      ).toBeTruthy(),
    );

    const g5Button = await waitFor(() => {
      const button = first.container.querySelector(
        '[data-gate-sign="gate_5"]',
      ) as HTMLElement | null;
      expect(button).toBeTruthy();
      return button as HTMLElement;
    });
    expect(g5Button.textContent).toBe("通过契约确认");
    fireEvent.click(g5Button);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_5"));
    requestedGates.push(mocks.gateRequest!.gateId);
    expect(requestedGates).toEqual(["gate_2", "gate_3", "gate_4", "gate_5"]);
    await waitFor(() =>
      expect(first.container.querySelector("[data-inline-all-gates-passed]")).toBeTruthy(),
    );

    first.unmount();
    const second = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(second.container, "查看 REQ-0241 的产物");
    await waitFor(() =>
      expect(
        second.container.querySelector(
          '[data-inline-gate="gate_3"][data-gate-state="passed"]',
        ),
      ).toBeTruthy(),
    );
    expect(second.container.querySelector('[data-gate-risks="2"]')?.textContent).toContain(
      "OQ-001",
    );
    expect(second.container.querySelector("[data-inline-all-gates-passed]")).toBeTruthy();
  });

  it("shows 409 precheck problems without marking the gate passed and keeps later gates locked", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-16T00:00:00Z",
      },
    ];
    mocks.gateError = Object.assign(new Error("blocked"), {
      body: {
        code: "requirement_gate_blocked",
        problems: ["PRD 确认预检：已确认规则 BR-001 未被 PRD 覆盖"],
      },
    });
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");

    const g3Button = await waitFor(() => {
      const button = container.querySelector(
        '[data-gate-sign="gate_3"]',
      ) as HTMLElement | null;
      expect(button).toBeTruthy();
      return button as HTMLElement;
    });
    expect(
      container.querySelector('[data-inline-gate="gate_4"]')?.getAttribute("data-gate-state"),
    ).toBe("locked");
    fireEvent.click(g3Button);
    const alert = await waitFor(() => {
      const found = container.querySelector(
        '[data-gate-error="gate_3"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(alert.textContent).toContain("门禁签认失败：blocked");
    expect(alert.querySelector("[data-gate-problems]")?.textContent).toContain(
      "PRD 确认预检：已确认规则 BR-001 未被 PRD 覆盖",
    );
    expect(
      container.querySelector('[data-inline-gate="gate_3"]')?.getAttribute("data-gate-state"),
    ).toBe("pending");
    expect(container.querySelector('[data-inline-next-step="gate_4"]')).toBeNull();
    expect(
      container.querySelector('[data-inline-next-step="gate_3"]'),
    ).toBeTruthy();
    expect(
      container.querySelector('[data-inline-artifact="doc:doc-prd"]')?.getAttribute(
        "data-artifact-status",
      ),
    ).toBe("草稿");
  });

  it("shows explicit forbidden, timeline failure and retry states for inline artifacts", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    mocks.timelineComments = [];
    mocks.timelineError = new Error("时间线不可用");
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");

    const gateError = await waitFor(() => {
      const found = container.querySelector(
        '[data-inline-gate-state="error"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(gateError.textContent).toContain("门禁状态加载失败：时间线不可用");
    expect(container.querySelector('[data-gate-sign="gate_2"]')).toBeNull();

    mocks.timelineError = null;
    fireEvent.click(container.querySelector("[data-inline-gate-retry]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-gate-sign="gate_2"]')).toBeTruthy(),
    );

    cleanup();
    const defaultGetDoc = mocks.getDoc.getMockImplementation() as (
      id: string,
    ) => Promise<DocRecord>;
    mocks.getDoc.mockImplementation(async (id: string) => {
      if (id === "doc-prd") {
        throw Object.assign(new Error("forbidden"), { status: 403 });
      }
      return defaultGetDoc(id);
    });
    const second = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(second.container, "查看 REQ-0241 的产物");
    const forbidden = await waitFor(() => {
      const found = second.container.querySelector(
        '[data-artifact-state="forbidden"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(forbidden.textContent).toContain("无权限查看该产物");

    mocks.getDoc.mockImplementation(defaultGetDoc);
    fireEvent.click(forbidden.querySelector("[data-artifact-retry]") as HTMLElement);
    await waitFor(() =>
      expect(
        second.container.querySelector(
          '[data-inline-artifact="doc:doc-prd"] [data-prd-rules]',
        ),
      ).toBeTruthy(),
    );
  });

  it("shows a retryable catalog failure inside inline cards and recovers after retry", async () => {
    mocks.catalogRaw = inlineCatalogRaw();
    mocks.docs = inlineDocs();
    const requestImpl = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => Promise<unknown>;
    let failKnowledge = true;
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (failKnowledge && path.endsWith("/knowledge-base")) {
          throw new Error("目录服务不可用");
        }
        return requestImpl(path, init);
      },
    );
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");
    const state = await waitFor(() => {
      const found = container.querySelector('[data-inline-state="error"]') as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(state.textContent).toContain("产物目录加载失败：目录服务不可用");

    failKnowledge = false;
    fireEvent.click(within(state).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(container.querySelector('[data-inline-artifact="doc:doc-prd"]')).toBeTruthy(),
    );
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
    expect(container.querySelector('[data-category-count="pending"]')?.textContent).toBe("4");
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
    expect(first.container.querySelector('[data-category-count="pending"]')?.textContent).toBe("4");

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

  it("places related pending knowledge/OQ cards inline beside conversation artifacts with AI suggestions", async () => {
    setupEvidence();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const input = container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "查看 REQ-0241 的产物" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);

    await waitFor(() =>
      expect(container.querySelector("[data-inline-pending-decisions]")).toBeTruthy(),
    );
    const inline = container.querySelector("[data-inline-pending-decisions]") as HTMLElement;
    expect(inline.querySelector('[data-pending-key="knowledge:BR-005"]')).toBeTruthy();
    expect(inline.querySelector('[data-pending-key="oq:OQ-001"]')).toBeTruthy();
    expect(inline.textContent).toContain("AI 建议的下一步");
    expect(
      container.querySelector('[data-inline-gate-suggestion]')?.textContent,
    ).toContain("AI 建议的下一步");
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

  it("offers an AI entry from the pending empty state and keeps the flat list ready for compact density", async () => {
    mocks.catalogRaw = {
      ...baseCatalogRaw(),
      knowledge: [],
      stage_docs: [],
      materials: [],
    };
    const { container } = renderWorkbench({ requirements: [] }, { openContext: false });
    openPending();
    await waitFor(() =>
      expect(container.querySelector("[data-pending-empty]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-pending-empty-ai]")?.textContent).toBe("让 AI 生成");
    fireEvent.click(container.querySelector("[data-pending-empty-ai]") as HTMLElement);
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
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
    expect(container.querySelector('[data-category-count="pending"]')?.textContent).toBe("4");

    fireEvent.click(container.querySelector('[data-pending-kind-filter="knowledge"]') as HTMLElement);
    expect(container.querySelectorAll("[data-pending-decision]")).toHaveLength(1);
    expect(container.querySelector("[data-pending-key='knowledge:BR-005']")).toBeTruthy();
    expect(container.querySelector("[data-pending-count]")?.textContent).toBe("1 项");
    expect(container.querySelector('[data-category-count="pending"]')?.textContent).toBe("4");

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

describe("MULT-186 产物写路径：让 AI 改与手动编辑", () => {
  const WRITE_PRD = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "- 状态/版本说明：v2",
    "- 来源知识条目：BIZ-001",
    "",
    "## 正文",
    "",
    "### REQ-001 列表导出",
    "- 优先级：P1",
    "- 关联规则：R-08",
    "- 业务规则：R-08 导出最多 1 万行",
    "- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件",
    "",
    "### REQ-002 超期申请",
    "- 优先级：P2",
    "- 业务规则：超期超过 30 天禁止申请",
    "",
  ].join("\n");
  const REVISED_SECTION = [
    "### REQ-001 列表导出",
    "- 优先级：P1",
    "- 关联规则：R-08",
    "- 业务规则：R-08 导出最多 5000 行",
    "- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件",
  ].join("\n");

  function setupWriteWorkbench() {
    mocks.catalogRaw = baseCatalogRaw();
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": {
        id: "doc-prd",
        title: "REQ-0241 PRD",
        revision: 2,
        content: WRITE_PRD,
      },
    };
  }

  async function openPrdCard(container: HTMLElement): Promise<HTMLElement> {
    mocks.assistantReply = { available: true, reply: "已展示 REQ-0241 的产物" };
    const input = container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "查看 REQ-0241 的产物" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    return waitFor(() => {
      const card = container.querySelector('[data-inline-artifact="doc:doc-prd"]') as HTMLElement | null;
      expect(card?.querySelector("[data-artifact-body]")?.textContent).toContain("导出最多 1 万行");
      return card as HTMLElement;
    });
  }

  function fillRevision(prd: HTMLElement, target: string, instruction: string) {
    fireEvent.click(prd.querySelector("[data-artifact-ai-edit]") as HTMLElement);
    const panel = prd.querySelector("[data-artifact-ai-revision]") as HTMLElement;
    expect(panel).toBeTruthy();
    fireEvent.change(panel.querySelector("[data-revision-target]") as HTMLInputElement, {
      target: { value: target },
    });
    fireEvent.change(panel.querySelector("[data-revision-instruction]") as HTMLTextAreaElement, {
      target: { value: instruction },
    });
    fireEvent.click(panel.querySelector("[data-revision-submit]") as HTMLElement);
    return panel;
  }

  it("generates an AI revision draft with real diff, sources and risks without writing, and cancel keeps the current version", async () => {
    setupWriteWorkbench();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const prd = await openPrdCard(container);

    mocks.assistantReply = {
      available: true,
      reply: REVISED_SECTION,
      citations: [{ type: "knowledge", id: "BR-001", title: "导出限额规则" }],
      grounded: true,
    };
    const panel = fillRevision(prd, "R-08", "改为最多 5000 行");

    const draft = await waitFor(() => {
      const found = prd.querySelector("[data-revision-draft]") as HTMLElement | null;
      expect(found?.querySelector("[data-revision-summary]")?.textContent).toContain(
        "定向修订 R-08",
      );
      return found as HTMLElement;
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(draft.querySelector("[data-revision-summary]")?.textContent).toContain("行新增");
    const diffText = draft.querySelector("[data-revision-diff]")?.textContent ?? "";
    expect(diffText).toContain("R-08 导出最多 1 万行");
    expect(diffText).toContain("R-08 导出最多 5000 行");
    expect(draft.querySelector("[data-revision-sources]")?.textContent).toContain("BR-001");
    expect(draft.querySelector("[data-revision-risks]")?.textContent).toContain("OQ-001");
    expect(panel.textContent).toContain("待你确认");
    expect(prd.querySelector("[data-artifact-body]")?.textContent).toContain("导出最多 1 万行");
    expect(prd.querySelector("[data-artifact-version]")?.textContent).toContain("v2");

    const request = mocks.assistantRequests.at(-1) as { stageId?: string; message?: string };
    expect(request.stageId).toBe("docs.workshop");
    expect(request.message).toContain("改为最多 5000 行");
    expect(request.message).toContain("REQ-001 列表导出");
    expect(request.message).not.toContain("超期超过 30 天禁止申请");

    fireEvent.click(draft.querySelector("[data-revision-cancel]") as HTMLElement);
    expect(prd.querySelector("[data-revision-draft]")).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(prd.querySelector("[data-artifact-body]")?.textContent).toContain("导出最多 1 万行");
    expect(prd.querySelector("[data-artifact-version]")?.textContent).toContain("v2");
  });

  it("confirms an AI revision only on human click, writes via the doc API and shows the new version and pending status", async () => {
    setupWriteWorkbench();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const prd = await openPrdCard(container);

    mocks.assistantReply = {
      available: true,
      reply: REVISED_SECTION,
      citations: [{ type: "knowledge", id: "BR-001", title: "导出限额规则" }],
    };
    fillRevision(prd, "R-08", "改为最多 5000 行");
    await waitFor(() => expect(prd.querySelector("[data-revision-draft]")).toBeTruthy());
    expect(mocks.updateDoc).not.toHaveBeenCalled();

    fireEvent.click(prd.querySelector("[data-revision-confirm]") as HTMLElement);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const written = mocks.updateDoc.mock.calls[0]?.[0] as {
      id: string;
      baseRevision: number;
      content: string;
      message: string;
    };
    expect(written.id).toBe("doc-prd");
    expect(written.baseRevision).toBe(2);
    expect(written.content).toContain("R-08 导出最多 5000 行");
    expect(written.content).toContain("- 状态/版本说明：待确认 · v3");
    expect(written.content).toContain("超期超过 30 天禁止申请");
    expect(written.message).toContain("AI 修订");

    await waitFor(() =>
      expect(prd.querySelector("[data-artifact-version]")?.textContent).toContain("v3"),
    );
    expect(prd.getAttribute("data-artifact-status")).toBe("待确认");
    expect(prd.querySelector("[data-artifact-body]")?.textContent).toContain("导出最多 5000 行");
    expect(prd.querySelector("[data-revision-draft]")).toBeNull();
    expect(mocks.onChanged).toHaveBeenCalled();
  });

  it("shows explicit unavailable and failure states with retry and never fabricates a change", async () => {
    setupWriteWorkbench();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const prd = await openPrdCard(container);

    mocks.assistantReply = {
      available: false,
      reason: "助手智能体未配置，助手不可用",
    };
    const panel = fillRevision(prd, "R-08", "改为最多 5000 行");
    await waitFor(() =>
      expect(prd.querySelector("[data-revision-error]")?.textContent).toContain(
        "助手智能体未配置，助手不可用",
      ),
    );
    expect(prd.querySelector("[data-revision-draft]")).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();

    mocks.assistantError = new Error("网络超时");
    fireEvent.click(prd.querySelector("[data-revision-retry]") as HTMLElement);
    await waitFor(() =>
      expect(prd.querySelector("[data-revision-error]")?.textContent).toContain("AI 修订失败"),
    );
    expect(prd.querySelector("[data-revision-error]")?.textContent).toContain("网络超时");
    expect(prd.querySelector("[data-revision-draft]")).toBeNull();
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(panel.querySelector("[data-revision-instruction]")).toBeTruthy();

    mocks.assistantError = null;
    mocks.assistantReply = { available: true, reply: REVISED_SECTION };
    fireEvent.click(prd.querySelector("[data-revision-retry]") as HTMLElement);
    await waitFor(() => expect(prd.querySelector("[data-revision-draft]")).toBeTruthy());
    expect(prd.querySelector("[data-artifact-body]")?.textContent).toContain("导出最多 1 万行");
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it("switches to manual editing in the conversation and saves through the existing editor API as a traceable version", async () => {
    setupWriteWorkbench();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const prd = await openPrdCard(container);

    fireEvent.click(prd.querySelector("[data-artifact-manual-edit]") as HTMLElement);
    const editorSection = await waitFor(() => {
      const found = prd.querySelector("[data-artifact-manual-editor]") as HTMLElement | null;
      expect(found?.querySelector("textarea")).toBeTruthy();
      return found as HTMLElement;
    });
    const editor = editorSection.querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: `${editor.value}- 说明：人工补充要求\n` } });
    fireEvent.click(
      within(editorSection).getByRole("button", { name: "保存文档" }) as HTMLElement,
    );

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const written = mocks.updateDoc.mock.calls[0]?.[0] as {
      id: string;
      baseRevision: number;
      content: string;
      message: string;
    };
    expect(written.id).toBe("doc-prd");
    expect(written.baseRevision).toBe(2);
    expect(written.content).toContain("人工补充要求");
    expect(written.content).toContain("- 状态/版本说明：待确认 · v3");
    expect(written.message).toBe("docs workbench edit");

    await waitFor(() => expect(mocks.onChanged).toHaveBeenCalled());
    await waitFor(() =>
      expect(prd.querySelector("[data-artifact-version]")?.textContent).toContain("v3"),
    );
    expect(prd.getAttribute("data-artifact-status")).toBe("待确认");
    expect(prd.querySelector("[data-artifact-body]")?.textContent).toContain("人工补充要求");
  });
});

describe("MULT-187 版本与签认账本", () => {
  const LEDGER_V1 = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "- 状态/版本说明：v1",
    "- 来源知识条目：BIZ-001",
    "",
    "## 正文",
    "",
    "### REQ-001 列表导出",
    "- 优先级：P1",
    "- 业务规则：R-08 导出最多 1 万行",
    "- 验收标准：Given 已选择范围 When 点击导出 Then 生成文件",
    "",
  ].join("\n");

  const LEDGER_V2 = LEDGER_V1.replace("状态/版本说明：v1", "状态/版本说明：v2").replace(
    "R-08 导出最多 1 万行",
    "R-08 导出最多 5000 行",
  );

  const LEDGER_V3 = LEDGER_V2.replace("状态/版本说明：v2", "状态/版本说明：v3").replace(
    "R-08 导出最多 5000 行",
    "R-08 导出最多 3000 行",
  );

  const LEDGER_G3_COMMENT = [
    "/note",
    "<!-- pipeline:gate gate=gate_3 -->",
    "",
    "人工门禁「PRD 确认」已通过。",
    "",
    "PRD 确认风险签认（2 项）：",
    "- BIZ-001 待确认知识",
    "- OQ-001 未决 OQ",
    "",
    "依据文档：",
    "- PRD：《REQ-0241 PRD》（doc-prd）revision=2",
  ].join("\n");

  function setupLedgerWorkbench(options: { signedAt?: string } = {}) {
    mocks.catalogRaw = baseCatalogRaw();
    mocks.docs = {
      ...baseDocs(),
      "doc-prd": {
        id: "doc-prd",
        title: "REQ-0241 PRD",
        revision: 3,
        content: LEDGER_V3,
      },
    };
    mocks.docVersions = {
      "doc-prd": [
        {
          number: 3,
          message: "AI 修订：将导出上限改为 3000 行",
          action: "edit",
          createdAt: "2026-12-18T03:00:00Z",
          authorType: "agent",
          authorId: "agent-1",
        },
        {
          number: 2,
          message: "人工将导出上限改为 5000 行",
          action: "edit",
          createdAt: "2026-12-18T02:00:00Z",
          authorType: "member",
          authorId: "user-zhang",
        },
        {
          number: 1,
          message: "初始创建",
          action: "create",
          createdAt: "2026-12-18T00:00:00Z",
          authorType: "member",
          authorId: "user-zhang",
        },
      ],
    };
    mocks.docVersionByNumber = {
      1: { content: LEDGER_V1 },
      2: { content: LEDGER_V2 },
      3: { content: LEDGER_V3 },
    };
    mocks.timelineComments = [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->\n\n人工门禁「范围确认」已通过。",
        created_at: "2026-12-18T01:00:00Z",
        actor_name: "张三",
      },
      {
        type: "comment",
        content: LEDGER_G3_COMMENT,
        created_at: options.signedAt ?? new Date().toISOString(),
        actor_name: "李四",
      },
    ];
  }

  async function openLedgerCard(
    container: HTMLElement,
    options: { openLedger?: boolean } = {},
  ): Promise<HTMLElement> {
    mocks.assistantReply = { available: true, reply: "已展示 REQ-0241 的产物" };
    const input = container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "查看 REQ-0241 的产物" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    const card = await waitFor(() => {
      const found = container.querySelector(
        '[data-inline-artifact="doc:doc-prd"]',
      ) as HTMLElement | null;
      expect(found?.querySelector("[data-artifact-body]")?.textContent).toContain(
        "R-08 导出最多 3000 行",
      );
      return found as HTMLElement;
    });
    if (options.openLedger !== false) {
      fireEvent.click(card.querySelector("[data-artifact-ledger-toggle]") as HTMLElement);
      await waitFor(() => {
        expect(card.querySelector("[data-artifact-ledger]")).toBeTruthy();
        expect(card.querySelector('[data-ledger-versions-state="loading"]')).toBeNull();
        expect(card.querySelector('[data-ledger-signoff-state="loading"]')).toBeNull();
      });
    }
    return card;
  }

  it("renders real versions and signoff records, binds signoffs to revisions and jumps to that version's diff", async () => {
    setupLedgerWorkbench();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const card = await openLedgerCard(container);
    const ledger = card.querySelector("[data-artifact-ledger]") as HTMLElement;

    const v3 = ledger.querySelector('[data-ledger-version="3"]') as HTMLElement;
    expect(v3.getAttribute("data-ledger-version-current")).toBe("true");
    expect(v3.querySelector("[data-ledger-version-author]")?.textContent).toContain(
      "AI 代理（agent-1）",
    );
    expect(v3.querySelector("[data-ledger-version-summary]")?.textContent).toContain(
      "AI 修订：将导出上限改为 3000 行",
    );
    const v2 = ledger.querySelector('[data-ledger-version="2"]') as HTMLElement;
    expect(v2.querySelector("[data-ledger-version-author]")?.textContent).toContain(
      "项目成员（user-zhang）",
    );
    expect(v2.querySelector("[data-ledger-version-signoff]")?.textContent).toContain("PRD");
    const v1 = ledger.querySelector('[data-ledger-version="1"]') as HTMLElement;
    expect(v1.querySelector("[data-ledger-version-basis-empty]")?.textContent).toContain(
      "依据来源：未记录",
    );

    const g2 = ledger.querySelector('[data-ledger-signoff="gate_2"]') as HTMLElement;
    expect(g2.textContent).toContain("签认人：张三");
    expect(g2.querySelector("[data-ledger-signoff-binding-empty]")?.textContent).toContain(
      "该签认记录未绑定文档版本",
    );
    const g3 = ledger.querySelector('[data-ledger-signoff="gate_3"]') as HTMLElement;
    expect(g3.textContent).toContain("签认人：李四");
    expect(g3.textContent).toContain("结果：记录 2 项风险并通过");
    expect(g3.querySelector('[data-ledger-signoff-risks="2"]')?.textContent).toContain("BIZ-001");
    expect(g3.querySelector("[data-ledger-signoff-handling]")?.textContent).toContain(
      "处理方式：记录风险后通过",
    );
    expect(
      g3.querySelector('[data-ledger-signoff-binding="doc-prd:2"]')?.textContent,
    ).toContain("绑定版本：PRD《REQ-0241 PRD》v2");
    const pending = ledger.querySelector(
      '[data-ledger-signoff-pending="gate_4"]',
    ) as HTMLElement;
    expect(pending.textContent).toContain("AI 只能将产物置为「待签认」");
    expect(pending.textContent).not.toContain("签认人：");

    fireEvent.click(g3.querySelector('[data-ledger-jump-version="2"]') as HTMLElement);
    await waitFor(() =>
      expect(card.querySelector('[data-diff-target-version="2"]')).toBeTruthy(),
    );
    expect(card.querySelector("[data-artifact-ledger]")).toBeNull();
    const diffView = await waitFor(() => {
      const found = card.querySelector("[data-diff-view]") as HTMLElement | null;
      expect(found?.textContent).toContain("R-08 导出最多 5000 行");
      return found as HTMLElement;
    });
    expect(diffView.textContent).toContain("R-08 导出最多 1 万行");
    expect(card.querySelector("[data-diff-target-label]")?.textContent).toContain("v1 → v2");

    fireEvent.click(card.querySelector("[data-artifact-ledger-toggle]") as HTMLElement);
    const reopened = await waitFor(() => {
      const found = card.querySelector("[data-artifact-ledger]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    fireEvent.click(
      reopened.querySelector('[data-ledger-version-diff="1"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(card.querySelector('[data-diff-target-version="1"]')).toBeTruthy(),
    );
    expect(card.querySelector("[data-diff-initial-version]")?.textContent).toContain(
      "R-08 导出最多 1 万行",
    );
  });

  it("shows honest empty states when there are no version or signoff records", async () => {
    setupLedgerWorkbench();
    mocks.timelineComments = [];
    mocks.docVersions = {};
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const card = await openLedgerCard(container);
    const ledger = card.querySelector("[data-artifact-ledger]") as HTMLElement;
    await waitFor(() =>
      expect(ledger.querySelector('[data-ledger-versions-empty="empty"]')).toBeTruthy(),
    );
    expect(ledger.querySelector("[data-ledger-versions-empty]")?.textContent).toBe(
      "暂无版本记录",
    );
    expect(ledger.querySelector('[data-ledger-signoff-empty="empty"]')?.textContent).toBe(
      "暂无门禁签认记录",
    );
    expect(ledger.querySelector("[data-ledger-signoff]")).toBeNull();
    expect(ledger.querySelector("[data-ledger-signoff-pending]")?.textContent).toContain(
      "AI 不能代签",
    );
    expect(ledger.textContent).not.toContain("签认人：");
  });

  it("explicitly marks AI-cannot-sign and disables signing with a member reason when the viewer is not allowed", async () => {
    setupLedgerWorkbench();
    mocks.timelineError = Object.assign(new Error("无权限"), { status: 403 });
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const card = await openLedgerCard(container, { openLedger: false });
    expect(card.querySelector("[data-artifact-signoff]")?.getAttribute("data-artifact-signoff")).toBe(
      "unavailable",
    );
    const gateBar = card.querySelector(
      '[data-inline-gate="gate_3"][data-signoff-state="unavailable"]',
    ) as HTMLElement;
    expect(gateBar).toBeTruthy();
    const blockedButton = gateBar.querySelector('[data-gate-sign="gate_3"]') as HTMLButtonElement;
    expect(blockedButton.disabled).toBe(true);
    expect(blockedButton.getAttribute("data-gate-sign-blocked")).toBe("member-required");
    expect(gateBar.querySelector('[data-gate-sign-reason="member-required"]')?.textContent).toContain(
      "需项目成员确认",
    );
    fireEvent.click(blockedButton);
    expect(mocks.gateRequest).toBeNull();

    fireEvent.click(card.querySelector("[data-artifact-ledger-toggle]") as HTMLElement);
    const ledger = await waitFor(() => {
      const found = card.querySelector("[data-artifact-ledger]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(ledger.querySelector('[data-ledger-signoff-state="forbidden"]')?.textContent).toContain(
      "无权限读取该需求的签认记录（需项目成员确认）",
    );
    expect(ledger.querySelector("[data-ledger-signoff-retry]")).toBeTruthy();
  });

  it("offers a bounded withdrawal window, restores through the real doc restore API and keeps audit entries", async () => {
    setupLedgerWorkbench();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const card = await openLedgerCard(container);
    const ledger = card.querySelector("[data-artifact-ledger]") as HTMLElement;
    const withdrawal = ledger.querySelector("[data-ledger-withdrawal]") as HTMLElement;
    expect(withdrawal.getAttribute("data-withdrawal-state")).toBe("open");
    expect(withdrawal.textContent).toContain("PRD 已签认 v2");
    expect(withdrawal.textContent).toContain("30 分钟撤回窗口");
    const withdrawButton = withdrawal.querySelector('[data-ledger-withdraw="1"]') as HTMLElement;
    expect(withdrawButton.textContent).toContain("撤回为 v1 并生成新版本");

    fireEvent.click(withdrawButton);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    expect(mocks.updateDoc).toHaveBeenCalledWith({
      id: "doc-prd",
      baseRevision: 3,
      action: "restore",
      actionRef: 1,
      message: "留痕修订：恢复为 v1",
    });
    await waitFor(() =>
      expect(ledger.querySelector("[data-ledger-restore-notice]")?.textContent).toContain(
        "已生成留痕修订版本 v4（恢复自 v1）",
      ),
    );
    expect(ledger.querySelector("[data-ledger-restore-notice]")?.textContent).toContain(
      "原签认记录保留",
    );
    const restored = await waitFor(() => {
      const found = ledger.querySelector('[data-ledger-version="4"]') as HTMLElement | null;
      expect(found?.querySelector("[data-ledger-version-summary]")?.textContent).toContain(
        "留痕修订：恢复为 v1",
      );
      return found as HTMLElement;
    });
    expect(restored.getAttribute("data-ledger-version-current")).toBe("true");
    expect(restored.querySelector("[data-ledger-version-basis]")?.textContent).toContain(
      "依据：恢复自 v1",
    );
    expect(ledger.querySelector('[data-ledger-signoff="gate_3"]')).toBeTruthy();
    expect(ledger.querySelector('[data-ledger-signoff-binding="doc-prd:2"]')).toBeTruthy();
    expect(
      ledger.querySelector('[data-ledger-version="2"] [data-ledger-version-signoff]')?.textContent,
    ).toContain("PRD");
    await waitFor(() =>
      expect(card.querySelector("[data-artifact-body]")?.textContent).toContain(
        "R-08 导出最多 1 万行",
      ),
    );
  });

  it("shows ledger load failures with retry and reports a failed traceable restore without fabricating a version", async () => {
    setupLedgerWorkbench();
    mocks.docVersionsErrors = ["doc-prd"];
    mocks.timelineError = new Error("时间线不可用");
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    const card = await openLedgerCard(container);
    const ledger = card.querySelector("[data-artifact-ledger]") as HTMLElement;
    const versionsError = await waitFor(() => {
      const found = ledger.querySelector(
        '[data-ledger-versions-state="error"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(versionsError.textContent).toContain("版本记录加载失败：版本历史读取失败");
    expect(
      ledger.querySelector('[data-ledger-signoff-state="error"]')?.textContent,
    ).toContain("签认记录加载失败：时间线不可用");

    mocks.docVersionsErrors = [];
    mocks.timelineError = null;
    fireEvent.click(ledger.querySelector("[data-ledger-versions-retry]") as HTMLElement);
    await waitFor(() =>
      expect(ledger.querySelector('[data-ledger-version="3"]')).toBeTruthy(),
    );
    fireEvent.click(ledger.querySelector("[data-ledger-signoff-retry]") as HTMLElement);
    await waitFor(() =>
      expect(ledger.querySelector('[data-ledger-signoff="gate_3"]')).toBeTruthy(),
    );

    mocks.updateDoc.mockRejectedValueOnce(new Error("写入失败"));
    fireEvent.click(ledger.querySelector('[data-ledger-version-restore="1"]') as HTMLElement);
    await waitFor(() =>
      expect(ledger.querySelector("[data-ledger-restore-error]")?.textContent).toContain(
        "留痕修订失败：写入失败",
      ),
    );
    expect(ledger.querySelector('[data-ledger-version="4"]')).toBeNull();
    expect(ledger.querySelector('[data-ledger-version="3"]')).toBeTruthy();
  });
});

describe("MULT-188 产物索引与全局搜索", () => {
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

  it("builds conversation-thread mixed lists per category with synced counts and real chip details", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({}, { openContext: false });

    await waitFor(() =>
      expect(container.querySelector('[data-category-count="all"]')?.textContent).toBe("5"),
    );
    fireEvent.click(container.querySelector('[data-category="all"]') as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-mixed-list="all"]')).toBeTruthy());

    const reqThread = container.querySelector('[data-mixed-thread="req:REQ-0241"]') as HTMLElement;
    expect(reqThread.textContent).toContain("REQ-0241 跨端消息已读同步");
    const prdChip = container.querySelector('[data-mixed-artifact="doc:doc-prd"]') as HTMLElement;
    expect(prdChip.textContent).toContain("PRD");
    expect(prdChip.textContent).toContain("REQ-0241 PRD");
    expect(prdChip.textContent).toContain("状态：草稿");
    expect(prdChip.textContent).toContain("版本：v2");
    expect(prdChip.textContent).toContain("关联需求：REQ-0241");
    expect(prdChip.textContent).toContain("更新时间：2026-12-19T08:00:00Z");
    const knowledgeChip = container.querySelector(
      '[data-mixed-artifact="entry:BIZ-001"]',
    ) as HTMLElement;
    expect(knowledgeChip.textContent).toContain("状态：待确认");
    expect(knowledgeChip.textContent).toContain("更新时间：未记录");
    const unlinkedThread = container.querySelector(
      '[data-mixed-thread="unlinked"]',
    ) as HTMLElement;
    expect(unlinkedThread.textContent).toContain("未关联需求的产物");
    expect(unlinkedThread.textContent).toContain("M-04");

    for (const id of ["all", "pending", "prd", "ued", "contract", "stage-docs", "knowledge"]) {
      expect(container.querySelector(`[data-category-count="${id}"]`)?.textContent).toBe(
        container.querySelector(`[data-index-filter-count="${id}"]`)?.textContent,
      );
    }
    expect(container.querySelector('[data-index-filter-count="all"]')?.textContent).toBe("5");

    fireEvent.click(container.querySelector('[data-index-filter="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-index-category="knowledge"]')).toBeTruthy(),
    );
    expect(container.querySelector('[data-mixed-artifact="doc:doc-prd"]')).toBeNull();
    expect(container.querySelector('[data-mixed-artifact="entry:M-04"]')).toBeTruthy();

    fireEvent.click(container.querySelector('[data-category="prd"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-index-category="prd"]')).toBeTruthy(),
    );
    expect(container.querySelectorAll("[data-mixed-artifact]")).toHaveLength(1);
    expect(container.querySelector('[data-mixed-artifact="doc:doc-prd"]')).toBeTruthy();
  });

  it("returns to the conversation flow from an artifact chip and to its requirement from a thread", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeNull();
    fireEvent.click(container.querySelector('[data-category="all"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-mixed-artifact-open="doc:doc-prd"]')).toBeTruthy(),
    );

    fireEvent.click(
      container.querySelector('[data-mixed-artifact-open="doc:doc-prd"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-conversation-locate="doc:doc-prd"]')).toBeTruthy(),
    );
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0241");
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeNull();
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
    const locate = container.querySelector(
      '[data-conversation-locate="doc:doc-prd"]',
    ) as HTMLElement;
    expect(locate.textContent).toContain("已在对话流中定位：REQ-0241 PRD");
    await waitFor(() =>
      expect(container.querySelector('[data-inline-artifact="doc:doc-prd"]')).toBeTruthy(),
    );

    fireEvent.click(container.querySelector("[data-conversation-locate-close]") as HTMLElement);
    expect(container.querySelector('[data-conversation-locate="doc:doc-prd"]')).toBeNull();

    mocks.onSelectRequirement.mockClear();
    fireEvent.click(container.querySelector('[data-category="all"]') as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-mixed-thread-open="req:REQ-0241"]')).toBeTruthy(),
    );
    fireEvent.click(
      container.querySelector('[data-mixed-thread-open="req:REQ-0241"]') as HTMLElement,
    );
    expect(mocks.onSelectRequirement).toHaveBeenCalledWith("REQ-0241");
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeNull();
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
  });

  it("opens global search with Ctrl+K / ⌘K and locates a rule id and a section with keyboard navigation", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() =>
      expect(container.querySelector('[data-category-count="all"]')?.textContent).toBe("5"),
    );

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(container.querySelector('[data-search-empty="empty-query"]')).toBeTruthy();

    const input = dialog.querySelector("[data-global-search-input]") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "R-08" } });
    const ruleResult = await waitFor(() => {
      const found = dialog.querySelector('[data-search-result-type="rule"]') as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(ruleResult.textContent).toContain("R-08");
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());
    await waitFor(() =>
      expect(container.querySelector('[data-conversation-locate="doc:doc-prd"]')).toBeTruthy(),
    );
    expect(container.querySelector("[data-conversation-locate-target]")?.textContent).toContain(
      "R-08",
    );
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-locate-match="R-08"]')).toBeTruthy(),
    );

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const reopened = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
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
      expect(found).toBeTruthy();
      return found as HTMLElement;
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
      expect(found).toBeTruthy();
      return found as HTMLElement;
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

  it("searches knowledge rule ids, filters result types and shows honest empty / no-result states", async () => {
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() =>
      expect(container.querySelector('[data-category-count="all"]')?.textContent).toBe("5"),
    );

    fireEvent.click(container.querySelector("[data-open-search-sidebar]") as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const input = dialog.querySelector("[data-global-search-input]") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "M-04" } });
    const ruleHit = await waitFor(() => {
      const found = dialog.querySelector('[data-search-result-type="rule"]') as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(ruleHit.textContent).toContain("M-04");
    fireEvent.click(ruleHit);
    await waitFor(() =>
      expect(container.querySelector('[data-conversation-locate="entry:M-04"]')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-artifact-locate-match="M-04"]')).toBeTruthy(),
    );

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const secondDialog = await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const secondInput = secondDialog.querySelector(
      "[data-global-search-input]",
    ) as HTMLInputElement;
    fireEvent.change(secondInput, { target: { value: "完全不存在的条目" } });
    await waitFor(() =>
      expect(secondDialog.querySelector('[data-search-empty="no-results"]')).toBeTruthy(),
    );
    fireEvent.change(secondInput, { target: { value: "" } });
    expect(secondDialog.querySelector('[data-search-empty="empty-query"]')).toBeTruthy();

    fireEvent.change(secondInput, { target: { value: "REQ-0241" } });
    await waitFor(() =>
      expect(secondDialog.querySelector('[data-search-result-type="artifact"]')).toBeTruthy(),
    );
    fireEvent.click(secondDialog.querySelector('[data-search-filter="section"]') as HTMLElement);
    await waitFor(() =>
      expect(secondDialog.querySelector('[data-search-empty="no-results"]')).toBeTruthy(),
    );
    fireEvent.click(secondDialog.querySelector('[data-search-filter="rule"]') as HTMLElement);
    expect(secondDialog.querySelector('[data-search-result-type="artifact"]')).toBeNull();
    fireEvent.click(secondDialog.querySelector('[data-search-filter="all"]') as HTMLElement);
    await waitFor(() =>
      expect(secondDialog.querySelector('[data-search-result-type="artifact"]')).toBeTruthy(),
    );
    expect(secondDialog.querySelectorAll("[data-search-group]").length).toBeGreaterThan(0);
    fireEvent.keyDown(secondInput, { key: "Escape" });
    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());
  });

  it("shows retryable index loading/error states and partial search index notices", async () => {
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
    fireEvent.click(container.querySelector('[data-category="all"]') as HTMLElement);
    const errorState = await waitFor(() => {
      const found = container.querySelector('[data-index-state="error"]') as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(errorState.textContent).toContain("知识库服务异常");
    fireEvent.click(container.querySelector("[data-index-retry]") as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-mixed-list="all"]')).toBeTruthy());
    cleanup();

    const okImpl = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => Promise<unknown>;
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/knowledge-base")) throw new Error("知识库不可用");
        return okImpl(path, init);
      },
    );
    const failed = renderWorkbench({}, { openContext: false });
    fireEvent.click(failed.container.querySelector("[data-open-search]") as HTMLElement);
    await waitFor(() =>
      expect(failed.container.querySelector("[data-search-state='error']")?.textContent).toContain(
        "知识库不可用",
      ),
    );
    cleanup();

    mocks.request.mockImplementation(requestImpl);
    mocks.catalogRaw = stage6CatalogRaw();
    mocks.docs = stage6Docs();
    const originalGetDoc = mocks.getDoc.getMockImplementation() as (id: string) => Promise<unknown>;
    mocks.getDoc.mockImplementation(async (id: string) => {
      if (id === "doc-prd") throw new Error("文档读取失败");
      return originalGetDoc(id);
    });
    const partialRender = renderWorkbench({}, { openContext: false });
    await waitFor(() =>
      expect(partialRender.container.querySelector('[data-category-count="all"]')?.textContent).toBe(
        "5",
      ),
    );
    fireEvent.click(
      partialRender.container.querySelector('[data-category="all"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(
        partialRender.container.querySelector('[data-mixed-artifact="doc:doc-prd"]')?.textContent,
      ).toContain("更新时间：读取失败"),
    );
    fireEvent.click(partialRender.container.querySelector("[data-open-search]") as HTMLElement);
    const partialDialog = await waitFor(() => {
      const found = partialRender.container.querySelector(
        "[data-global-search-dialog]",
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const partialInput = partialDialog.querySelector(
      "[data-global-search-input]",
    ) as HTMLInputElement;
    fireEvent.change(partialInput, { target: { value: "超期退货特批申请" } });
    await waitFor(() => expect(partialDialog.querySelector("[data-search-partial]")).toBeTruthy());
    mocks.getDoc.mockImplementation(originalGetDoc);
    fireEvent.click(partialDialog.querySelector("[data-search-retry-details]") as HTMLElement);
    await waitFor(() =>
      expect(partialDialog.querySelector('[data-search-result-type="section"]')).toBeTruthy(),
    );
  });
});

describe("MULT-190 长文档阅读优化：吸顶目录、仅看产物与摘要/全文", () => {
  const LONG_PRD = [
    "- 项目：项目一",
    "- 关联需求：REQ-0241",
    "- 文档类型：PRD",
    "- 状态/版本说明：v3",
    "- 来源知识条目：BIZ-001",
    "",
    "## 正文",
    "",
    "### REQ-001 超期退货特批申请",
    "- 优先级：P0",
    "- 业务规则：新规则：退款金额超限自动拒绝",
    "- 验收标准：输入 6000 元时按钮置灰",
    "",
    "### REQ-002 导出限额",
    "- 优先级：P1",
    "- 业务规则：超过 5000 行时提示分批导出",
    "",
    "### REQ-003 验收口径",
    "- 验收标准：导出按钮在超限时禁用",
    "",
  ].join("\n");

  function setLongPrd() {
    mocks.docs["doc-prd"] = {
      ...mocks.docs["doc-prd"]!,
      revision: 3,
      content: LONG_PRD,
    };
  }

  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  async function sendMessage(container: HTMLElement, text: string) {
    fireEvent.change(composerInput(container), { target: { value: text } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-inline-artifacts]")).toBeTruthy(),
    );
  }

  function prdCard(container: HTMLElement): HTMLElement {
    const found = container.querySelector(
      '[data-inline-artifact="doc:doc-prd"]',
    ) as HTMLElement | null;
    expect(found).toBeTruthy();
    return found as HTMLElement;
  }

  it("shows a sticky chapter directory with progress, jumps to a chapter and omits it without real sections", async () => {
    setLongPrd();
    const scrollSpy = vi.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      const { container } = renderWorkbench({ selected: ROWS[0]! });
      await sendMessage(container, "查看 REQ-0241 的产物");
      const prd = await waitFor(() => {
        const card = prdCard(container);
        expect(card.textContent).toContain("REQ-001 超期退货特批申请");
        return card;
      });

      const toc = prd.querySelector("[data-artifact-toc]") as HTMLElement | null;
      expect(toc).toBeTruthy();
      expect(toc?.className).toMatch(/sticky/);
      expect(toc?.className).toMatch(/top-0/);
      expect(toc?.className).toMatch(/min-w-0/);
      const items = Array.from(toc!.querySelectorAll("[data-artifact-toc-item]"));
      expect(items.map((item) => item.textContent)).toEqual([
        "REQ-001 超期退货特批申请",
        "REQ-002 导出限额",
        "REQ-003 验收口径",
      ]);
      for (const item of items) {
        expect(item.tagName).toBe("BUTTON");
        expect(item.getAttribute("type")).toBe("button");
        expect(item.className).toMatch(/focus-visible:(outline|ring)/);
      }
      const progress = toc!.querySelector('[role="progressbar"]') as HTMLElement;
      expect(progress.getAttribute("aria-valuemin")).toBe("1");
      expect(progress.getAttribute("aria-valuemax")).toBe("3");
      expect(progress.getAttribute("aria-valuenow")).toBe("1");
      expect(toc!.textContent).toContain("第 1 / 3 节");
      expect(items[0]?.getAttribute("aria-current")).toBe("true");

      const second = toc!.querySelector('[data-artifact-toc-item="section-2"]') as HTMLElement;
      fireEvent.click(second);
      await waitFor(() =>
        expect(prd.getAttribute("data-artifact-reading-mode")).toBe("full"),
      );
      const fulltext = prd.querySelector("[data-artifact-fulltext]") as HTMLElement;
      expect(fulltext).toBeTruthy();
      const anchor = fulltext.querySelector('[data-artifact-section-anchor="section-2"]');
      expect(anchor?.textContent).toContain("REQ-002 导出限额");
      expect(second.getAttribute("aria-current")).toBe("true");
      expect(
        prd.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
      ).toBe("2");
      expect(prd.querySelector("[data-artifact-toc]")?.textContent).toContain("第 2 / 3 节");
      await waitFor(() => expect(scrollSpy).toHaveBeenCalled());

      const ued = container.querySelector(
        '[data-inline-artifact="doc:doc-ued"]',
      ) as HTMLElement | null;
      expect(ued).toBeTruthy();
      expect(ued!.querySelector("[data-artifact-toc]")).toBeNull();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }

    cleanup();
    mocks.catalogRaw = baseCatalogRaw();
    mocks.docs = baseDocs();
    mocks.docs["doc-prd"] = {
      ...mocks.docs["doc-prd"]!,
      content: "- 项目：项目一\n- 关联需求：REQ-0241\n- 文档类型：PRD\n\n## 正文\n\n没有章节结构的纯文本说明。\n",
    };
    const plain = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(plain.container, "查看 REQ-0241 的产物");
    const plainPrd = await waitFor(() => {
      const card = prdCard(plain.container);
      expect(card.textContent).toContain("没有章节结构的纯文本说明");
      return card;
    });
    expect(plainPrd.querySelector("[data-artifact-toc]")).toBeNull();
  });

  it("switches artifact cards between summary and full text and keeps the reading position", async () => {
    setLongPrd();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");
    const prd = await waitFor(() => {
      const card = prdCard(container);
      expect(card.textContent).toContain("REQ-001 超期退货特批申请");
      return card;
    });

    expect(prd.getAttribute("data-artifact-reading-mode")).toBe("summary");
    expect(prd.querySelector("[data-artifact-summary]")).toBeTruthy();
    expect(prd.querySelector("[data-artifact-fulltext]")).toBeNull();
    const summaryButton = prd.querySelector('[data-artifact-mode="summary"]') as HTMLElement;
    const expandButton = prd.querySelector("[data-artifact-expand]") as HTMLElement;
    expect(summaryButton.textContent).toBe("摘要");
    expect(summaryButton.getAttribute("aria-pressed")).toBe("true");
    expect(expandButton.textContent).toBe("展开全文");
    expect(expandButton.getAttribute("aria-pressed")).toBe("false");
    expect(summaryButton.className).toMatch(/focus-visible:(outline|ring)/);

    fireEvent.click(prd.querySelector('[data-artifact-toc-item="section-2"]') as HTMLElement);
    await waitFor(() => expect(prd.getAttribute("data-artifact-reading-mode")).toBe("full"));
    fireEvent.click(prd.querySelector('[data-artifact-mode="summary"]') as HTMLElement);
    expect(prd.getAttribute("data-artifact-reading-mode")).toBe("summary");
    expect(prd.querySelector("[data-artifact-fulltext]")).toBeNull();
    expect(
      prd.querySelector('[data-artifact-toc-item="section-2"]')?.getAttribute("aria-current"),
    ).toBe("true");

    fireEvent.click(prd.querySelector("[data-artifact-expand]") as HTMLElement);
    expect(prd.getAttribute("data-artifact-reading-mode")).toBe("full");
    expect(prd.querySelector("[data-artifact-fulltext]")?.textContent).toContain(
      "REQ-003 验收口径",
    );
    expect(prd.querySelector("[data-artifact-expand]")?.textContent).toBe("收起全文");
    expect(
      prd.querySelector('[data-artifact-toc-item="section-2"]')?.getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.click(prd.querySelector('[data-artifact-mode="summary"]') as HTMLElement);
    expect(prd.querySelector("[data-artifact-expand]")?.textContent).toBe("展开全文");
  });

  it("collapses conversation bubbles into a timeline for 仅看产物, keeps artifacts mounted and persists across turns", async () => {
    setLongPrd();
    const { container } = renderWorkbench({ selected: ROWS[0]! });
    await sendMessage(container, "查看 REQ-0241 的产物");
    const cardBefore = await waitFor(() => {
      const card = prdCard(container);
      expect(card.textContent).toContain("REQ-001 超期退货特批申请");
      return card;
    });
    const toggle = container.querySelector("[data-only-artifacts-toggle]") as HTMLElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.textContent).toContain("仅看产物");
    expect(toggle.className).toMatch(/focus-visible:(outline|ring)/);
    expect(container.querySelector('[data-turn="user"]')?.getAttribute("data-turn-compact")).toBeNull();
    expect(
      container.querySelector('[data-turn="assistant"] [data-turn-timeline]'),
    ).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const userTurn = container.querySelector('[data-turn="user"]') as HTMLElement;
    const assistantTurn = container.querySelector('[data-turn="assistant"]') as HTMLElement;
    expect(userTurn.getAttribute("data-turn-compact")).toBe("true");
    expect(assistantTurn.getAttribute("data-turn-compact")).toBe("true");
    expect(userTurn.querySelector("[data-turn-timeline]")?.textContent).toContain(
      "查看 REQ-0241 的产物",
    );
    expect(assistantTurn.querySelector("[data-turn-timeline]")?.textContent).toContain(
      "建议补充超期 >30 天禁用逻辑",
    );
    expect(prdCard(container)).toBe(cardBefore);
    expect(assistantTurn.querySelector("[data-inline-artifacts]")).toBeTruthy();

    await sendMessage(container, "继续查看 REQ-0241 的产物");
    expect(container.querySelector("[data-only-artifacts-toggle]")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(container.querySelectorAll('[data-turn="user"][data-turn-compact="true"]').length).toBe(2);
    expect(container.querySelectorAll("[data-turn-timeline]").length).toBeGreaterThanOrEqual(4);

    fireEvent.click(container.querySelector("[data-only-artifacts-toggle]") as HTMLElement);
    expect(container.querySelector("[data-only-artifacts-toggle]")?.getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(container.querySelector('[data-turn="user"] [data-turn-timeline]')).toBeNull();
    expect(container.querySelector('[data-turn="user"]')?.textContent).toContain(
      "查看 REQ-0241 的产物",
    );
  });
});

describe("MULT-191 自动推进刹车：门禁边界、暂停中断与恢复", () => {
  const STORAGE_KEY = autoAdvanceStorageKey("ws-1", "p1");
  const ROW_AFTER_GATE2: WorkbenchRequirement = {
    ...ROWS[0]!,
    statusKey: "gate_2",
    status: "G2 已通过",
  };
  const ROW_AFTER_GATE4: WorkbenchRequirement = {
    ...ROWS[0]!,
    statusKey: "gate_4",
    status: "G4 已通过",
  };
  const ROW_ALL_GATES_PASSED: WorkbenchRequirement = {
    ...ROWS[0]!,
    statusKey: "gate_5",
    status: "已定稿",
  };

  function renderWithRow(row: WorkbenchRequirement) {
    return renderWorkbench(
      { selected: row, requirements: [row, ...ROWS.slice(1)] },
      { openContext: false },
    );
  }

  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  function autoBar(container: HTMLElement): HTMLElement {
    const found = container.querySelector("[data-auto-advance-bar]") as HTMLElement | null;
    expect(found).toBeTruthy();
    return found as HTMLElement;
  }

  async function waitForPhase(
    container: HTMLElement,
    phase: string,
    stopGate?: string | null,
  ): Promise<HTMLElement> {
    return waitFor(() => {
      const bar = autoBar(container);
      expect(bar.getAttribute("data-auto-advance-phase")).toBe(phase);
      if (stopGate !== undefined) {
        expect(bar.getAttribute("data-auto-advance-stop-gate")).toBe(stopGate);
      }
      return bar;
    });
  }

  beforeEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
  });

  afterEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
  });

  it("shows auto-advance above the composer, default on, stops at the next real human gate and opens 待我拍板", async () => {
    const { container } = renderWithRow(ROW_AFTER_GATE2);
    const bar = await waitForPhase(container, "waiting_human", "gate_3");
    const composer = container.querySelector("[data-ai-composer]") as HTMLElement;
    expect(bar.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.querySelector("[data-auto-advance-title]")?.textContent).toBe(
      "自动推进到下一门禁前停下",
    );
    const toggle = bar.querySelector("[data-auto-advance-toggle]") as HTMLElement;
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.textContent).toContain("已开启");
    expect(toggle.className).toMatch(/focus-visible:(outline|ring)/);
    const detail = bar.querySelector("[data-auto-advance-detail]")?.textContent ?? "";
    expect(detail).toContain("PRD 确认");
    expect(detail).toContain("不会自动签认");
    expect(detail).toContain("等待你拍板");
    expect(bar.querySelector("[data-auto-advance-human-gate]")?.textContent).toContain(
      "AI 不能代签",
    );
    expect(mocks.gateRequest).toBeNull();
    expect(mocks.updateIssue).not.toHaveBeenCalled();

    fireEvent.click(bar.querySelector("[data-auto-advance-pending-entry]") as HTMLElement);
    expect(container.querySelector("[data-pending-view]")).toBeTruthy();

    cleanup();
    const home = renderWorkbench({ selected: null }, { openContext: false });
    const homeBar = await waitForPhase(home.container, "idle", null);
    expect(homeBar.querySelector("[data-auto-advance-toggle]")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(homeBar.querySelector("[data-auto-advance-detail]")?.textContent).toContain(
      "等待你描述要推进的文档",
    );
    expect(homeBar.querySelector("[data-auto-advance-pending-entry]")).toBeNull();
  });

  it("stops before each human gate, advances only after human sign-off, and restores real gate state after refresh", async () => {
    mocks.timelineComments = [];
    mocks.persistGateComment = true;
    const first = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    await waitForPhase(first.container, "waiting_human", "gate_2");

    fireEvent.change(composerInput(first.container), {
      target: { value: "查看 REQ-0241 的产物" },
    });
    fireEvent.click(first.container.querySelector("[data-composer-send]") as HTMLElement);
    const gate2 = await waitFor(() => {
      const button = first.container.querySelector('[data-gate-sign="gate_2"]') as HTMLElement | null;
      expect(button).toBeTruthy();
      return button as HTMLElement;
    });
    expect(mocks.gateRequest).toBeNull();
    expect(mocks.updateIssue).not.toHaveBeenCalled();

    fireEvent.click(gate2);
    await waitFor(() => expect(mocks.gateRequest?.gateId).toBe("gate_2"));
    const advanced = await waitForPhase(first.container, "waiting_human", "gate_3");
    expect(advanced.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "到达 PRD 确认前停下",
    );
    expect(advanced.querySelector("[data-auto-advance-detail]")?.textContent).toContain(
      "AI 当前准备：PRD 确认",
    );
    expect(mocks.gateRequest?.gateId).toBe("gate_2");
    expect(
      first.container.querySelector('[data-inline-gate="gate_3"][data-gate-state="pending"]'),
    ).toBeTruthy();
    expect(mocks.updateIssue).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: "gate_3" }),
    );

    first.unmount();
    const second = renderWithRow(ROW_AFTER_GATE2);
    const refreshed = await waitForPhase(second.container, "waiting_human", "gate_3");
    expect(refreshed.querySelector("[data-auto-advance-detail]")?.textContent).toContain(
      "PRD 确认",
    );
  });

  it("pauses, persists across refresh, resumes and toggles the default-on switch", async () => {
    const first = renderWithRow(ROW_AFTER_GATE2);
    const bar = await waitForPhase(first.container, "waiting_human", "gate_3");
    fireEvent.click(bar.querySelector("[data-auto-advance-pause]") as HTMLElement);

    const paused = await waitForPhase(first.container, "paused", "gate_3");
    expect(paused.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "已暂停自动推进",
    );
    const pausedDetail = paused.querySelector("[data-auto-advance-detail]")?.textContent ?? "";
    expect(pausedDetail).toContain("已停在 PRD 确认前");
    expect(pausedDetail).toContain("可手动恢复");
    expect(paused.querySelector("[data-auto-advance-pause]")).toBeNull();
    expect(paused.querySelector("[data-auto-advance-resume]")).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")).toMatchObject({
      enabled: true,
      paused: true,
    });
    expect(mocks.gateRequest).toBeNull();

    first.unmount();
    const second = renderWithRow(ROW_AFTER_GATE2);
    const restored = await waitForPhase(second.container, "paused", "gate_3");
    expect(restored.querySelector("[data-auto-advance-detail]")?.textContent).toContain(
      "PRD 确认",
    );
    fireEvent.click(restored.querySelector("[data-auto-advance-resume]") as HTMLElement);
    const resumed = await waitForPhase(second.container, "waiting_human", "gate_3");
    expect(resumed.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "到达 PRD 确认前停下",
    );
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")).toMatchObject({
      enabled: true,
      paused: false,
    });

    const toggle = resumed.querySelector("[data-auto-advance-toggle]") as HTMLElement;
    fireEvent.click(toggle);
    const disabled = await waitForPhase(second.container, "disabled", "gate_3");
    expect(
      disabled.querySelector("[data-auto-advance-toggle]")?.getAttribute("aria-checked"),
    ).toBe("false");
    expect(disabled.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "已关闭自动推进",
    );
    expect(disabled.querySelector("[data-auto-advance-detail]")?.textContent).toContain(
      "不会自动继续",
    );
    expect(disabled.querySelector("[data-auto-advance-toggle]")?.textContent).toContain("已关闭");
    expect(disabled.querySelector("[data-auto-advance-pending-entry]")).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")).toMatchObject({
      enabled: false,
      paused: false,
    });
  });

  it("derives the real stop gate from requirement status, shows completed after G5 and never fabricates a gate", async () => {
    const beforeLast = renderWithRow(ROW_AFTER_GATE4);
    const gate5 = await waitForPhase(beforeLast.container, "waiting_human", "gate_5");
    expect(gate5.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "到达契约确认前停下",
    );
    expect(
      gate5.querySelector("[data-auto-advance-toggle]")?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(gate5.querySelector("[data-auto-advance-pending-entry]")).toBeTruthy();

    cleanup();
    const completed = renderWithRow(ROW_ALL_GATES_PASSED);
    const done = await waitForPhase(completed.container, "completed", null);
    expect(done.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "分析阶段确认已全部通过",
    );
    expect(done.querySelector("[data-auto-advance-detail]")?.textContent).toContain(
      "自动推进已按边界完成",
    );
    expect(done.querySelector("[data-auto-advance-pending-entry]")).toBeNull();
    expect(done.querySelector("[data-auto-advance-pause]")).toBeTruthy();
  });

  it("interrupts an in-flight generation via real AbortSignal, shows no fake reply, and allows resuming", async () => {
    const originalImpl = mocks.request.getMockImplementation();
    expect(originalImpl).toBeTruthy();
    const { container } = renderWithRow(ROW_AFTER_GATE2);
    await waitForPhase(container, "waiting_human", "gate_3");

    let capturedSignal: AbortSignal | undefined;
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => {
        if (path === "/api/workbench/assistant") {
          capturedSignal = init?.signal;
          return new Promise((_resolve, reject) => {
            const abort = () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            };
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        return originalImpl!(path, init);
      },
    );

    fireEvent.change(composerInput(container), {
      target: { value: "继续推进当前需求" },
    });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    const interrupt = await waitFor(() => {
      const button = container.querySelector("[data-auto-advance-interrupt]") as HTMLElement | null;
      expect(button).toBeTruthy();
      return button as HTMLElement;
    });
    expect(interrupt.textContent).toContain("中断生成");
    expect(container.querySelector("[data-assistant-sending]")).toBeTruthy();
    await waitFor(() => expect(capturedSignal).toBeInstanceOf(AbortSignal));
    expect(capturedSignal?.aborted).toBe(false);

    fireEvent.click(interrupt);
    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));
    const interrupted = await waitFor(() => {
      const alert = container.querySelector(
        '[data-turn="assistant"] [role="alert"]',
      ) as HTMLElement | null;
      expect(alert?.textContent).toContain("已中断当前生成，未产生回复。");
      return alert as HTMLElement;
    });
    expect(container.textContent).not.toContain("建议补充超期 >30 天禁用逻辑");
    expect(container.querySelector("[data-assistant-sending]")).toBeNull();
    expect(interrupted.querySelector("[data-retry-assistant]")).toBeTruthy();
    const paused = await waitForPhase(container, "paused", "gate_3");
    expect(paused.querySelector("[data-auto-advance-state]")?.textContent).toBe(
      "已暂停自动推进",
    );
    expect(paused.querySelector("[data-auto-advance-resume]")).toBeTruthy();

    mocks.request.mockImplementation(originalImpl!);
    fireEvent.click(paused.querySelector("[data-auto-advance-resume]") as HTMLElement);
    await waitForPhase(container, "waiting_human", "gate_3");
    fireEvent.change(composerInput(container), {
      target: { value: "重新推进当前需求" },
    });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    expect(await screen.findByText("建议补充超期 >30 天禁用逻辑")).toBeTruthy();
    await waitFor(() => expect(mocks.assistantRequests).toHaveLength(1));
  });
});

describe("MULT-192 旧多栏工作台收敛为专注审阅模式", () => {
  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  async function openArtifactCard(container: HTMLElement, message: string, key: string) {
    mocks.assistantReply = { available: true, reply: "已展示相关产物" };
    fireEvent.change(composerInput(container), { target: { value: message } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    return waitFor(() => {
      const card = container.querySelector(
        `[data-inline-artifact="${key}"]`,
      ) as HTMLElement | null;
      expect(card).toBeTruthy();
      expect(card?.querySelector("[data-artifact-body]")).toBeTruthy();
      return card as HTMLElement;
    });
  }

  it("keeps the conversation shell as default even with a selected requirement and enters focus review only from the artifact header", async () => {
    const { container } = renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(container.querySelector("[data-context-panel]")).toBeNull();

    const card = await openArtifactCard(container, "查看 REQ-0241 的产物", "doc:doc-prd");
    const entry = card.querySelector("[data-artifact-focus-review]") as HTMLElement;
    expect(entry).toBeTruthy();
    expect(entry.textContent).toBe("专注审阅");
    expect(entry.closest("header")).toBeTruthy();
    expect(entry.className).toMatch(/focus-visible:(outline|ring)/);

    fireEvent.click(entry);
    expect(container.querySelector('[data-focus-review="true"]')).toBeTruthy();
    expect(container.querySelector("[data-focus-review-title]")?.textContent).toBe(
      "专注审阅模式",
    );
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();
    expect(await screen.findByRole("region", { name: "逐需求分析" })).toBeTruthy();
    await waitFor(() => expect(container.querySelector("[data-context-panel]")).toBeTruthy());
    expect(container.querySelector("[data-ai-composer]")).toBeNull();

    const toggle = container.querySelector("[data-focus-review-header] [data-context-toggle]") as
      | HTMLElement
      | null;
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle!);
    expect(container.querySelector("[data-context-panel]")).toBeNull();
    fireEvent.click(toggle!);
    expect(container.querySelector("[data-context-panel]")).toBeTruthy();

    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
    expect(container.querySelector("[data-ai-composer]")).toBeTruthy();
    expect(container.querySelector('[data-inline-artifact="doc:doc-prd"]')).toBeTruthy();
  });

  it("opens the matching legacy workspace for knowledge artifacts and exits with Escape", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const card = await openArtifactCard(container, "查看 BIZ-001 业务知识", "entry:BIZ-001");
    fireEvent.click(card.querySelector("[data-artifact-focus-review]") as HTMLElement);

    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy();
    expect(
      container.querySelector('[data-library-tab="knowledge"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() =>
      expect(
        container.querySelector('[data-knowledge-category="biz"]')?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
  });

  it("keeps legacy entries compatible by entering focus review mode and returning to the conversation shell", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(container.querySelector('[data-quick-action="workshop"]') as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();
    expect(container.querySelector("[data-focus-review-exit]")).toBeTruthy();
    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(container.querySelector("[data-home-view]")).toBeTruthy();

    fireEvent.click(container.querySelector('[data-category="stage-docs"]') as HTMLElement);
    const enter = await waitFor(() => {
      const found = container.querySelector(
        '[data-index-open-library="stage-docs"]',
      ) as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    fireEvent.click(enter);
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy();
    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(container.querySelector("[data-index-category]")).toBeTruthy();
  });

  it("keeps every legacy work surface reachable through focus review tabs and preserves callbacks", async () => {
    const onOpenStageDoc = vi.fn();
    const { container } = renderWorkbench({ selected: ROWS[0]!, onOpenStageDoc });
    const card = await openArtifactCard(container, "查看 REQ-0241 的产物", "doc:doc-prd");
    fireEvent.click(card.querySelector("[data-artifact-focus-review]") as HTMLElement);
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();

    const tabs = container.querySelectorAll("[data-focus-review-header] [data-focus-review-work]");
    expect(tabs).toHaveLength(3);
    fireEvent.click(
      container.querySelector('[data-focus-review-header] [data-focus-review-work="workshop"]') as HTMLElement,
    );
    expect(container.querySelector('[data-focus-review]')).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="workshop"]')).toBeTruthy();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-workshop-template]").length).toBeGreaterThan(0),
    );

    fireEvent.click(
      container.querySelector('[data-focus-review-header] [data-focus-review-work="library"]') as HTMLElement,
    );
    expect(container.querySelector('[data-focus-review]')).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="library"]')).toBeTruthy();

    fireEvent.click(
      container.querySelector('[data-focus-review-header] [data-focus-review-work="studio"]') as HTMLElement,
    );
    expect(container.querySelector("[data-focus-review]")).toBeTruthy();
    expect(container.querySelector('[data-work-workspace="studio"]')).toBeTruthy();

    fireEvent.click(container.querySelector("[data-focus-review-exit]") as HTMLElement);
    expect(container.querySelector("[data-focus-review]")).toBeNull();
    expect(container.querySelector("[data-work-workspace]")).toBeNull();
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
  });
});

describe("MULT-218 docs workbench cross-intent routing to research", () => {
  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  it.each([
    ["帮我上传这份客户访谈素材", "去调研工作台登记素材", { zone: "materials" }],
    ["提炼这些素材里的知识", "去调研工作台处理知识", { zone: "knowledge" }],
    ["确认 OQ-001 并写回", "去调研工作台处理 OQ", { categoryKey: "open_question" }],
    ["新建候选需求", "去调研工作台新建候选需求", { zone: "output" }],
  ] as const)(
    "guides %s to the research workbench without calling the assistant",
    async (input, action, target) => {
      const { container } = renderWorkbench({}, { openContext: false });
      const before = mocks.assistantRequests.length;
      fireEvent.change(composerInput(container), { target: { value: input } });
      fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);

      const notice = await waitFor(() => {
        const found = container.querySelector("[data-boundary-notice]") as HTMLElement | null;
        if (!found) throw new Error("boundary notice missing");
        return found;
      });
      expect(notice.textContent).toContain("调研工作台");
      const routeCard = container.querySelector('[data-route-card="research"]') as HTMLElement | null;
      expect(routeCard).toBeTruthy();
      expect(routeCard?.textContent).toContain(action);
      expect(mocks.assistantRequests).toHaveLength(before);
      expect(mocks.updateDoc).not.toHaveBeenCalled();

      fireEvent.click(container.querySelector('[data-route-action="research"]') as HTMLElement);
      expect(mocks.onOpenResearchWorkbench).toHaveBeenLastCalledWith(target);
    },
  );

  it("keeps normal docs intents calling the assistant after a boundary redirect", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.change(composerInput(container), { target: { value: "新建候选需求" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() => expect(container.querySelector('[data-route-card="research"]')).toBeTruthy());
    expect(mocks.assistantRequests).toHaveLength(0);

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    fireEvent.click(container.querySelector("[data-new-conversation-confirm]") as HTMLElement);
    fireEvent.change(composerInput(container), { target: { value: "生成接口契约" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() => expect(mocks.assistantRequests).toHaveLength(1));
    expect(container.querySelector('[data-route-card="studio"]')).toBeTruthy();
    expect(container.querySelector("[data-turn=\"assistant\"]")?.textContent).toContain(
      "建议补充超期 >30 天禁用逻辑",
    );
  });
});

describe("MULT-226 docs workbench guidance integration", () => {
  const TOUR_KEY = "multica.docs.guidance.tour.v1";

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("空数据首访可直接开始新需求，并挂载 no-requirement 空态与可点击下一步", async () => {
    const { container } = renderWorkbench(
      { requirements: [], projectRequirements: [] },
      { openContext: false },
    );
    await waitFor(() => expect(container.querySelector("[data-guidance-home]")).toBeTruthy());
    const starter = container.querySelector('[data-starter="newRequirement"]') as HTMLButtonElement;
    expect(starter).toBeTruthy();
    expect(starter.disabled).toBe(false);
    fireEvent.click(starter);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ zone: "output" });

    const empty = await waitFor(() => {
      const node = container.querySelector('[data-guidance-empty="no-requirement"]') as HTMLElement | null;
      if (!node) throw new Error("no-requirement empty state missing");
      return node;
    });
    expect(empty.textContent).toContain("还没有需求");
    fireEvent.click(empty.querySelector("[data-guidance-empty-action]") as HTMLElement);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledTimes(2);
  });

  it("有历史首屏显示真实起手卡；引导首次自动弹出一次，Escape 后可重看", async () => {
    const first = renderWorkbench({ requirements: ROWS }, { openContext: false });
    await waitFor(() =>
      expect(first.container.querySelector("[data-guidance-home]")).toBeTruthy(),
    );
    expect(
      (first.container.querySelector('[data-starter="continue"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (first.container.querySelector('[data-starter="newRequirement"]') as HTMLButtonElement).disabled,
    ).toBe(false);

    const tour = first.container.querySelector("[data-guidance-tour]") as HTMLElement;
    expect(tour).toBeTruthy();
    expect(tour.className).not.toContain("inset-0");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(window.localStorage.getItem(TOUR_KEY)).toBe("1");
    expect(first.container.querySelector("[data-guidance-tour]")).toBeNull();

    first.unmount();
    const second = renderWorkbench({ requirements: ROWS }, { openContext: false });
    await waitFor(() =>
      expect(second.container.querySelector("[data-guidance-home]")).toBeTruthy(),
    );
    expect(second.container.querySelector("[data-guidance-tour]")).toBeNull();
    const replay = second.container.querySelector("[data-guidance-tour-replay]") as HTMLElement;
    expect(replay).toBeTruthy();
    fireEvent.click(replay);
    expect(second.container.querySelector("[data-guidance-tour]")).toBeTruthy();
  });

  it("任务页展示真实进度、打勾清单与单一主操作，点击后跳到待拍板", async () => {
    renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const row = await waitFor(() => {
      const node = document.querySelector(
        '[data-progress-requirement="REQ-0241"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("requirement row missing");
      return node;
    });
    fireEvent.click(row);
    const progress = await waitFor(() => {
      const node = document.querySelector("[data-guidance-progress]") as HTMLElement | null;
      if (!node) throw new Error("progress missing");
      return node;
    });
    expect(progress.querySelector("[data-guidance-checklist]")).toBeTruthy();
    expect(
      progress.querySelector('[data-guidance-checklist-item="scope"]')?.getAttribute("data-checklist-done"),
    ).toBe("false");
    const primary = within(progress).getByRole("button", { name: "去签认范围确认" });
    fireEvent.click(primary);
    expect(document.querySelector("[data-pending-view]")).toBeTruthy();
  });

  it("审阅页接入术语解释与确认清单，产物卡只保留一个主按钮", async () => {
    setupEvidence();
    renderWorkbench({ selected: ROWS[0]! }, { openContext: false });
    const row = await waitFor(() => {
      const node = document.querySelector(
        '[data-progress-requirement="REQ-0241"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("requirement row missing");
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

  it("发送给 AI 后给出成功反馈与下一步入口", async () => {
    const { container } = renderWorkbench({ requirements: ROWS }, { openContext: false });
    const input = container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "给这个需求写一份 PRD" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    const toast = await waitFor(() => {
      const node = container.querySelector('[data-guidance-toast="success"]') as HTMLElement | null;
      if (!node) throw new Error("success toast missing");
      return node;
    });
    expect(toast.textContent).toContain("已发送给 AI");
    expect(toast.textContent).toContain("查看下一步");
  });
});

describe("MULT-231 L0→L1 split tree status accuracy", () => {
  function splitTree() {
    openStudio();
    openContext();
    const sidebar = screen.getByRole("complementary", { name: "文档分类" });
    return within(sidebar).getByRole("region", { name: "L0→L1 拆分树" });
  }

  beforeEach(() => {
    mocks.childrenByParents = {};
    mocks.childrenByParentsError = null;
    mocks.childProgress = {};
    mocks.catalogRaw = baseCatalogRaw();
  });

  it("MULT-222 done research shows no fake G2/PRD/UED and renders real child issue MULT-224", async () => {
    const doneRoot = requirementRow({
      id: "MULT-222",
      issueId: "issue-222",
      title: "调研 oh-my-multica",
      statusKey: "done",
      status: "已完成",
      requirementType: "轻量",
      startPhase: "调研",
    });
    mocks.childrenByParents = {
      "issue-222": [
        {
          id: "issue-224",
          identifier: "MULT-224",
          title: "修复 MULT-222 门禁失败 #1",
          status: "done",
          status_name: "已完成",
          parent_issue_id: "issue-222",
          project_id: "p1",
        },
      ],
    };
    renderWorkbench({ requirements: [doneRoot], projectRequirements: [doneRoot], selected: doneRoot });
    const tree = splitTree();
    await waitFor(() => expect(tree.querySelector('[data-split-node="MULT-224"]')).toBeTruthy());
    expect(tree.querySelector('[data-split-gate="MULT-222"]')).toBeNull();
    expect(tree.querySelector('[data-split-prd="MULT-222"]')).toBeNull();
    expect(tree.querySelector('[data-split-ued="MULT-222"]')).toBeNull();
    expect(tree.querySelector('[data-split-status="MULT-222"]')?.textContent).toBe("完成");
    expect(tree.querySelector('[data-split-pending="MULT-222"]')).toBeNull();
    expect(tree.textContent).not.toContain("暂无 L1 子需求");
    expect(tree.querySelector('[data-split-child-kind="MULT-224"]')?.textContent).toBe(
      "子 Issue（返工/修复）",
    );
    expect(tree.querySelector('[data-split-status="MULT-224"]')?.textContent).toBe("完成");
    expect(tree.querySelector('[data-split-action="prd"][data-split-action-requirement="MULT-224"]')).toBeNull();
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
    expect(tree.querySelector('[data-split-status="MULT-228"]')?.textContent).toBe("方案设计");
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
describe("MULT-233 docs workbench home layout", () => {
  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  it("首屏只有一个主按钮，机制说明文案与三层重复入口不再出现", async () => {
    const { container } = renderWorkbench(
      { requirements: [], projectRequirements: [] },
      { openContext: false },
    );
    await waitFor(() => {
      if (!container.querySelector("[data-home-primary]")) throw new Error("home primary missing");
    });
    expect(container.querySelectorAll("[data-home-primary]")).toHaveLength(1);
    expect(container.textContent).not.toContain("折叠对话气泡为时间线摘要");
    expect(container.textContent).not.toContain("按意图分流");
    expect(container.textContent).not.toContain("文档工作台：一步步把需求写成文档");

    const more = container.querySelector("[data-home-more]") as HTMLElement;
    expect(more).toBeTruthy();
    expect(more.querySelector("[data-guidance-teaching]")).toBeTruthy();
    expect(more.querySelector("[data-guidance-how]")).toBeTruthy();
    expect(more.querySelector("[data-guidance-terms]")).toBeTruthy();
    expect(more.querySelector("[data-guidance-tour-entry]")).toBeTruthy();
  });

  it("空数据主按钮来自真实数据，点击后新建候选需求", async () => {
    const { container } = renderWorkbench(
      { requirements: [], projectRequirements: [] },
      { openContext: false },
    );
    const primary = await waitFor(() => {
      const node = container.querySelector("[data-home-primary]") as HTMLButtonElement | null;
      if (!node) throw new Error("home primary missing");
      return node;
    });
    expect(primary.textContent).toContain("新建候选需求");
    fireEvent.click(primary);
    expect(mocks.onOpenResearchWorkbench).toHaveBeenCalledWith({ zone: "output" });
  });

  it("真实会话出现对话记录分隔，路由卡降级为用户语言 caption", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.change(composerInput(container), { target: { value: "生成接口契约" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-home-divider]")).toBeTruthy());
    const route = await waitFor(() => {
      const node = container.querySelector('[data-route-card="studio"]') as HTMLElement | null;
      if (!node) throw new Error("route card missing");
      return node;
    });
    expect(route.textContent).toContain("已按你的描述找到入口：规格流程");
    expect(route.querySelector("p")?.className).toContain("text-caption");
    expect(route.className).toContain("border-dashed");
  });

  it("输入区 grid 对齐且按钮不被压缩，建议提示响应窄视口", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-ai-composer]")).toBeTruthy());
    const send = container.querySelector("[data-composer-send]") as HTMLElement;
    expect(send.className).toContain("shrink-0");
    expect((send.parentElement as HTMLElement).className).toContain("grid-cols-[minmax(0,1fr)_auto]");
    expect(composerInput(container).className).toContain("min-w-0");
    const suggestions = container.querySelector("[data-home-suggestions]") as HTMLElement;
    expect(suggestions.className).toContain("min-w-0");
    expect(suggestions.querySelector("button")?.className).toContain("break-words");
  });

  it("示例块并入居中的输入区，空闲刹车不重复标题，侧栏不再常驻机制说明", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-ai-composer]")).toBeTruthy());
    const composer = container.querySelector("[data-ai-composer]") as HTMLElement;
    expect(composer.querySelector("[data-guidance-composer]")).toBeTruthy();

    const bar = container.querySelector("[data-auto-advance-bar]") as HTMLElement;
    expect(bar.querySelector("[data-auto-advance-title]")?.textContent).toBe(
      "自动推进到下一门禁前停下",
    );
    expect(bar.querySelector("[data-auto-advance-state]")).toBeNull();

    const sidebar = container.querySelector("[data-category-sidebar]") as HTMLElement;
    expect(sidebar.textContent).not.toContain("分类只筛选对话与其中的产物");
    const tree = sidebar.querySelector("[data-split-tree]") as HTMLElement;
    expect(tree).toBeTruthy();
    expect(tree.querySelector("[data-split-tree-hint]")).toBeNull();
    fireEvent.click(tree.querySelector("[data-split-tree-hint-toggle]") as HTMLElement);
    expect(tree.querySelector("[data-split-tree-hint]")?.textContent).toContain("真实子 Issue");
  });

  it("已有对话时不再叠显示首屏引导，助手失败只保留一处重试", async () => {
    mocks.assistantError = new Error("接口不可用");
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-home-hero]")).toBeTruthy());
    fireEvent.change(composerInput(container), { target: { value: "生成接口契约" } });
    fireEvent.click(container.querySelector("[data-composer-send]") as HTMLElement);
    const alert = await waitFor(() => {
      const found = container.querySelector(
        '[data-turn="assistant"] [role="alert"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("assistant alert missing");
      return found;
    });
    expect(alert.textContent).toContain("助手请求失败：接口不可用");
    expect(container.querySelector("[data-home-view]")).toBeTruthy();
    expect(container.querySelector("[data-home-hero]")).toBeNull();
    expect(container.querySelector("[data-home-primary]")).toBeNull();
    expect(container.querySelector("[data-guidance-home]")).toBeNull();
    expect(container.querySelector("[data-home-more]")).toBeNull();
    expect(container.querySelector("[data-continue-last]")).toBeNull();
    expect(container.querySelectorAll("[data-retry-assistant]")).toHaveLength(1);
    expect(container.querySelector('[data-guidance-toast="error"]')).toBeNull();
  });

  it("示例与自动推进说明默认收起，拖拽前不常驻拖拽提示", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-ai-composer]")).toBeTruthy());
    const composer = container.querySelector("[data-ai-composer]") as HTMLElement;
    const more = composer.querySelector("[data-guidance-composer-more]") as HTMLDetailsElement;
    expect(more.open).toBe(false);
    expect(composer.textContent).not.toContain("也可以把素材拖到这里引用");
    const explanation = container.querySelector(
      "[data-auto-advance-explanation]",
    ) as HTMLDetailsElement;
    expect(explanation.open).toBe(false);
  });
});

describe("MULT-236 docs workbench usability", () => {
  function composerInput(container: HTMLElement): HTMLTextAreaElement {
    return container.querySelector("[data-ai-composer] textarea") as HTMLTextAreaElement;
  }

  function sendButton(container: HTMLElement): HTMLButtonElement {
    return container.querySelector("[data-composer-send]") as HTMLButtonElement;
  }

  it("sends on Enter, keeps Shift+Enter for newline, ignores IME composition and disables empty send", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const input = composerInput(container);
    const send = sendButton(container);
    expect(send.disabled).toBe(true);
    expect(send.getAttribute("aria-busy")).toBe("false");
    expect(container.querySelector("[data-composer-shortcut]")?.textContent).toBe(
      "Enter 发送 · Shift+Enter 换行",
    );

    fireEvent.change(input, { target: { value: "把客户反馈整理成 PRD" } });
    expect(send.disabled).toBe(false);

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(container.querySelector('[data-turn="user"]')).toBeNull();
    expect(mocks.assistantRequests).toHaveLength(0);

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(container.querySelector('[data-turn="user"]')).toBeNull();
    expect(mocks.assistantRequests).toHaveLength(0);

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(1),
    );
    expect(container.querySelector('[data-turn="user"]')?.textContent).toContain(
      "把客户反馈整理成 PRD",
    );
    expect(mocks.assistantRequests).toHaveLength(1);
    expect(send.disabled).toBe(true);
  });

  it("restores turns, draft and references after remount without calling the assistant again", async () => {
    const first = renderWorkbench({}, { openContext: false });
    const input = composerInput(first.container);
    fireEvent.change(input, { target: { value: "把客户反馈整理成 PRD" } });
    fireEvent.click(sendButton(first.container));
    await waitFor(() =>
      expect(first.container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(1),
    );
    const requestsAfterSend = mocks.assistantRequests.length;
    fireEvent.click(first.container.querySelector("[data-add-source]") as HTMLElement);
    await waitFor(() =>
      expect(first.container.querySelector('[data-material-option="M-001"]')).toBeTruthy(),
    );
    fireEvent.click(first.container.querySelector('[data-material-option="M-001"]') as HTMLElement);
    fireEvent.change(composerInput(first.container), { target: { value: "还没发送的草稿" } });

    first.unmount();
    const second = renderWorkbench({}, { openContext: false });
    await waitFor(() =>
      expect(second.container.querySelectorAll('[data-turn="user"]')).toHaveLength(1),
    );
    expect(second.container.querySelector('[data-turn="user"]')?.textContent).toContain(
      "把客户反馈整理成 PRD",
    );
    expect(second.container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(1);
    expect(composerInput(second.container).value).toBe("还没发送的草稿");
    expect(second.container.querySelector("[data-ai-composer]")?.textContent).toContain(
      "已引用：M-001 访谈纪要",
    );
    expect(mocks.assistantRequests).toHaveLength(requestsAfterSend);
  });

  it("keeps snapshots isolated per project and degrades silently when storage is corrupted", async () => {
    const first = renderWorkbench({}, { openContext: false });
    fireEvent.change(composerInput(first.container), { target: { value: "把客户反馈整理成 PRD" } });
    fireEvent.click(sendButton(first.container));
    await waitFor(() =>
      expect(first.container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(1),
    );
    first.unmount();

    const other = renderWorkbench({ project: { ...PROJECT, id: "p2" } }, { openContext: false });
    expect(composerInput(other.container).value).toBe("");
    expect(other.container.querySelector('[data-turn="user"]')).toBeNull();
    other.unmount();

    window.sessionStorage.setItem("multica.docs.session.v1:ws-1:p1", "{broken");
    const restored = renderWorkbench({}, { openContext: false });
    expect(composerInput(restored.container).value).toBe("");
    expect(restored.container.querySelector('[data-turn="user"]')).toBeNull();
  });

  it("guards new conversation with inline confirmation, cancel preserves, confirm clears", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const input = composerInput(container);
    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    expect(container.querySelector("[data-new-conversation-confirm-region]")).toBeNull();

    fireEvent.change(input, { target: { value: "把客户反馈整理成 PRD" } });
    fireEvent.click(sendButton(container));
    await waitFor(() =>
      expect(container.querySelectorAll('[data-turn="assistant"]')).toHaveLength(1),
    );
    fireEvent.change(input, { target: { value: "草稿保留" } });

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    const region = container.querySelector(
      "[data-new-conversation-confirm-region]",
    ) as HTMLElement;
    expect(region).toBeTruthy();
    expect(region.getAttribute("role")).toBe("alertdialog");
    expect(region.textContent).toContain("清空当前对话？");
    expect(document.activeElement).toBe(
      container.querySelector("[data-new-conversation-confirm]"),
    );
    expect(container.querySelector('[data-turn="user"]')).toBeTruthy();

    fireEvent.click(container.querySelector("[data-new-conversation-cancel]") as HTMLElement);
    expect(container.querySelector("[data-new-conversation-confirm-region]")).toBeNull();
    expect(container.querySelector('[data-turn="user"]')).toBeTruthy();
    expect(composerInput(container).value).toBe("草稿保留");
    expect(document.activeElement).toBe(
      container.querySelector("[data-new-conversation]"),
    );

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    fireEvent.keyDown(
      container.querySelector("[data-new-conversation-confirm-region]") as HTMLElement,
      { key: "Escape" },
    );
    expect(container.querySelector("[data-new-conversation-confirm-region]")).toBeNull();
    expect(container.querySelector('[data-turn="user"]')).toBeTruthy();

    fireEvent.click(container.querySelector("[data-new-conversation]") as HTMLElement);
    fireEvent.click(container.querySelector("[data-new-conversation-confirm]") as HTMLElement);
    expect(container.querySelector('[data-turn="user"]')).toBeNull();
    expect(composerInput(container).value).toBe("");
    const stored = JSON.parse(
      window.sessionStorage.getItem("multica.docs.session.v1:ws-1:p1") ?? "{}",
    ) as { turns?: unknown[]; composerText?: string; references?: string[] };
    expect(stored.turns ?? []).toEqual([]);
    expect(stored.composerText ?? "").toBe("");
    expect(stored.references ?? []).toEqual([]);
  });

  it("traps Tab inside global search, restores focus to the trigger, and annotates search buttons", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const openSearch = container.querySelector("[data-open-search]") as HTMLButtonElement;
    expect(openSearch.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(openSearch.getAttribute("title")).toBe("全局搜索（⌘K / Ctrl+K）");
    const sidebarSearch = container.querySelector(
      "[data-open-search-sidebar]",
    ) as HTMLButtonElement;
    expect(sidebarSearch.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(sidebarSearch.getAttribute("title")).toBe("全局搜索（⌘K / Ctrl+K）");

    openSearch.focus();
    fireEvent.click(openSearch);
    const dialog = (await waitFor(() => {
      const found = container.querySelector("[data-global-search-dialog]") as HTMLElement | null;
      expect(found).toBeTruthy();
      return found as HTMLElement;
    })) as HTMLElement;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    expect(document.activeElement).toBe(
      dialog.querySelector("[data-global-search-input]"),
    );

    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(openSearch));

    const input = composerInput(container);
    input.focus();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await waitFor(() =>
      expect(container.querySelector("[data-global-search-dialog]")).toBeTruthy(),
    );
    fireEvent.keyDown(
      container.querySelector("[data-global-search-dialog]") as HTMLElement,
      { key: "Escape" },
    );
    await waitFor(() => expect(container.querySelector("[data-global-search-dialog]")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("closes the narrow sidebar on Escape and restores focus to its toggle", () => {
    const { container } = renderWorkbench({}, { openContext: false });
    const sidebar = container.querySelector("[data-category-sidebar]") as HTMLElement;
    const toggle = container.querySelector("[data-sidebar-toggle]") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-controls")).toBe("docs-category-sidebar");
    expect(sidebar.id).toBe("docs-category-sidebar");

    fireEvent.click(toggle);
    expect(sidebar.className).not.toContain("hidden");
    expect(document.activeElement).toBe(sidebar.querySelector("[data-sidebar-close]"));

    fireEvent.keyDown(window, { key: "Escape" });
    expect(sidebar.className).toContain("hidden");
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    fireEvent.click(sidebar.querySelector("[data-sidebar-close]") as HTMLElement);
    expect(sidebar.className).toContain("hidden");
    expect(document.activeElement).toBe(toggle);
  });

  it("enlarges reference remove targets and exposes full source names", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    fireEvent.click(container.querySelector("[data-add-source]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-material-option="M-001"]')).toBeTruthy(),
    );
    fireEvent.click(container.querySelector('[data-material-option="M-001"]') as HTMLElement);
    const remove = container.querySelector(
      '[data-ai-composer] button[aria-label="移除引用 M-001 访谈纪要"]',
    ) as HTMLButtonElement;
    expect(remove).toBeTruthy();
    expect(remove.className).toContain("size-6");
    const chip = remove.parentElement as HTMLElement;
    const name = Array.from(chip.querySelectorAll("span")).find((span) =>
      (span.textContent ?? "").includes("已引用：M-001 访谈纪要"),
    );
    expect(name?.getAttribute("title")).toBe("已引用：M-001 访谈纪要");
  });
});

describe("MULT-230 文档工作台页脚与主滚动区布局", () => {
  it("主内容区为唯一滚动区并预留底部安全间距，页脚不参与滚动", async () => {
    const row222 = requirementRow({
      id: "MULT-222",
      title: "调研 oh-my-multica",
      statusKey: "station_1",
      status: "需求调研",
    });
    const { container } = renderWorkbench(
      { requirements: [row222, ...ROWS], projectRequirements: [row222, ...ROWS] },
      { openContext: false },
    );
    await waitFor(() => expect(container.querySelector("[data-docs-workbench]")).toBeTruthy());
    const root = container.querySelector("[data-docs-workbench]") as HTMLElement;
    expect(root.className).toContain("overflow-hidden");
    const main = container.querySelector("main") as HTMLElement;
    expect(main.className).toContain("min-h-0");
    expect(main.className).toContain("overflow-hidden");

    const scroll = container.querySelector("[data-main-scroll]") as HTMLElement;
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll.className).toContain("pt-4");
    expect(scroll.className).toContain("pb-6");
    expect(scroll.className).toContain("sm:pb-8");
    expect(scroll.className).not.toContain("py-4");

    const footer = container.querySelector("[data-docs-footer]") as HTMLElement;
    expect(footer).toBeTruthy();
    expect(footer.className).toContain("shrink-0");
    expect(footer.className).toContain("bg-background");
    expect(footer.className).toContain("border-t");
    expect(main.contains(footer)).toBe(true);
    expect(footer.contains(scroll)).toBe(false);
    expect(scroll.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const bar = footer.querySelector("[data-auto-advance-bar]") as HTMLElement;
    expect(bar.className).toContain("shrink-0");
    expect(bar.className).toContain("bg-muted");
    expect(bar.className).not.toContain("bg-muted/20");
    expect(footer.querySelector("[data-ai-composer]")).toBeTruthy();

    const row = scroll.querySelector('[data-progress-requirement="MULT-222"]') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain("MULT-222");
    expect(row.textContent).toContain("调研 oh-my-multica");
    expect(footer.contains(row)).toBe(false);
  });

  it("切换自动推进与展开收起示例后滚动区与页脚结构保持稳定", async () => {
    const { container } = renderWorkbench({}, { openContext: false });
    await waitFor(() => expect(container.querySelector("[data-docs-footer]")).toBeTruthy());
    const scroll = container.querySelector("[data-main-scroll]") as HTMLElement;
    const footer = container.querySelector("[data-docs-footer]") as HTMLElement;
    const bar = footer.querySelector("[data-auto-advance-bar]") as HTMLElement;
    const toggle = bar.querySelector("[data-auto-advance-toggle]") as HTMLElement;
    const before = bar.getAttribute("data-auto-advance-enabled");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(bar.getAttribute("data-auto-advance-enabled")).not.toBe(before),
    );
    expect(footer.className).toContain("shrink-0");
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const more = footer.querySelector("[data-guidance-composer-more]") as HTMLDetailsElement;
    expect(more.open).toBe(false);
    fireEvent.click(more.querySelector("summary") as HTMLElement);
    expect(more.open).toBe(true);
    expect(footer.contains(more)).toBe(true);
    expect(footer.className).toContain("shrink-0");
    expect(scroll.className).toContain("sm:pb-8");
  });
});
