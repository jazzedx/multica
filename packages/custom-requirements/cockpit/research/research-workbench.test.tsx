// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { GAP_QUESTION_PRIORITY_LABELS, GAP_QUESTION_TYPE_LABELS, RESEARCH_COPY } from "./copy";
import { researchDraftStorageKey, serializeDraftEntries } from "./model";
import {
  emptyExtractionStore,
  parseExtractionStore,
  recordExtractionStart,
  researchExtractionStorageKey,
  serializeExtractionStore,
} from "./extraction-model";
import {
  applyReviewDecision,
  candidateFingerprint,
  emptyReviewStore,
  researchReviewStorageKey,
  serializeReviewStore,
  type CandidateFact,
  type ChangeProposal,
  type ReviewStore,
} from "./review-model";

const mocks = vi.hoisted(() => {
  const m = {
    docs: new Map<string, { id: string; title: string; content: string; revision: number }>(),
    comments: new Map<string, { id: string; docId: string; content: string }[]>(),
    catalog: null as Record<string, unknown> | null,
    assistantReply: { available: true, reply: "客户希望支持导出（MAT-001）。" } as Record<string, unknown>,
    draftsReply: { available: true, entries: [] } as Record<string, unknown>,
    gapReply: { available: true, questions: [] } as Record<string, unknown>,
    projectResources: [] as Record<string, unknown>[],
    importReply: { available: true, reply: "", materials: [] } as Record<string, unknown>,
    changesEntries: null as Record<string, unknown> | null,
    reviewStates: new Map<string, { revision: number; store: ReviewStore; updatedAt: string; updatedBy: string }>(),
    ensureError: null as Error | null,
    request: vi.fn(),
    getDoc: vi.fn(),
    updateDoc: vi.fn(),
    createDoc: vi.fn(),
    deleteDoc: vi.fn(),
    knowledgeWrites: [] as Record<string, unknown>[],
    sheetCalls: [] as { lockedOnly: boolean }[],
    uploadFile: vi.fn(),
    getAttachmentTextContent: vi.fn(),
    attachmentTexts: new Map<string, string>(),
    listDocComments: vi.fn(),
    listDocTree: vi.fn(),
    createDocComment: vi.fn(),
    createIssue: vi.fn(),
    updateIssue: vi.fn(),
    batchUpdateIssues: vi.fn(),
    getProjectMembers: vi.fn(),
    members: [
      { project_id: "p1", user_id: "u1", name: "张敏", email: "zm@example.com", avatar_url: null },
    ],
    replace: vi.fn(),
    push: vi.fn((href?: string) => {
      if (typeof href === "string") {
        const index = href.indexOf("?");
        mocks.search = index >= 0 ? href.slice(index + 1) : "";
      }
    }),
    search: "project=p1",
    labels: [
      { id: "label-req", name: "需求" },
      { id: "label-src-用户反馈", name: "来源:用户反馈" },
      { id: "label-src-客户", name: "来源:客户" },
    ],
    properties: [
      { id: "prop-type", name: "类型", config: { options: [{ id: "opt-req", name: "需求" }] } },
      {
        id: "prop-source",
        name: "来源",
        config: {
          options: [
            { id: "opt-src-客户", name: "客户" },
            { id: "opt-src-用户反馈", name: "用户反馈" },
          ],
        },
      },
      { id: "prop-version", name: "目标版本", config: {} },
      {
        id: "prop-req-type",
        name: "需求类型",
        config: { options: [{ id: "opt-standard", name: "标准" }, { id: "opt-light", name: "轻量" }] },
      },
      {
        id: "prop-start",
        name: "起始阶段",
        config: {
          options: [
            { id: "opt-research", name: "调研" },
            { id: "opt-analysis", name: "分析" },
            { id: "opt-dev", name: "研发" },
          ],
        },
      },
      {
        id: "prop-level",
        name: "需求层级",
        config: {
          options: [
            { id: "opt-l0", name: "L0 包需求" },
            { id: "opt-l1", name: "L1 Feature/Story" },
            { id: "opt-l2", name: "L2 Task" },
          ],
        },
      },
      {
        id: "prop-req-state",
        name: "需求状态",
        config: {
          options: [
            { id: "opt-state-candidate", name: "候选" },
            { id: "opt-state-pending", name: "待确认" },
            { id: "opt-state-confirmed", name: "已确认" },
            { id: "opt-state-scheduled", name: "已排期" },
          ],
        },
      },
      {
        id: "prop-confirmer",
        name: "确认人",
        config: { options: [{ id: "opt-confirmer-customer", name: "客户" }] },
      },
    ],
    workflows: [
      {
        id: "wf-1",
        is_default: false,
        steps: [{ status_key: "station_1" }, { status_key: "station_2" }],
      },
    ],
  };
  return m;
});

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
    getDoc: (...args: unknown[]) => mocks.getDoc(...args),
    updateDoc: (...args: unknown[]) => mocks.updateDoc(...args),
    createDoc: (...args: unknown[]) => mocks.createDoc(...args),
    deleteDoc: (...args: unknown[]) => mocks.deleteDoc(...args),
    uploadFile: (...args: unknown[]) => mocks.uploadFile(...args),
    getAttachmentTextContent: (...args: unknown[]) => mocks.getAttachmentTextContent(...args),
    listDocComments: (...args: unknown[]) => mocks.listDocComments(...args),
    createDocComment: (...args: unknown[]) => mocks.createDocComment(...args),
    createIssue: (...args: unknown[]) => mocks.createIssue(...args),
    batchUpdateIssues: (...args: unknown[]) => mocks.batchUpdateIssues(...args),
    getProjectMembers: (...args: unknown[]) => mocks.getProjectMembers(...args),
  },
}));

vi.mock("@multica/core/docs", () => ({
  useCreateDoc: () => ({ mutateAsync: mocks.createDoc }),
  useUpdateDoc: () => ({ mutateAsync: mocks.updateDoc }),
  docCommentsOptions: (wsId: string, docId: string) => ({
    queryKey: ["test-doc-comments", wsId, docId],
    queryFn: () => mocks.listDocComments(docId),
  }),
  docTreeOptions: (wsId: string) => ({
    queryKey: ["test-doc-tree", wsId],
    queryFn: async () => mocks.listDocTree(),
    staleTime: 30_000,
  }),
}));

vi.mock("@multica/core/issues", () => ({
  useCreateIssue: () => ({ mutateAsync: mocks.createIssue }),
  useUpdateIssue: () => ({ mutateAsync: mocks.updateIssue }),
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["test-timeline", issueId],
    queryFn: async () => [],
  }),
}));

vi.mock("@multica/core/labels/queries", () => ({
  labelListOptions: () => ({
    queryKey: ["test-labels"],
    queryFn: async () => mocks.labels,
  }),
}));

vi.mock("@multica/core/properties/queries", () => ({
  propertyListOptions: () => ({
    queryKey: ["test-properties"],
    queryFn: async () => mocks.properties,
  }),
}));

vi.mock("@multica/core/projects/queries", () => ({
  projectDetailOptions: (_wsId: string, projectId: string) => ({
    queryKey: ["test-project", projectId],
    queryFn: async () => ({ id: projectId, workflow_id: "wf-1" }),
  }),
  projectMembersOptions: (_wsId: string, projectId: string) => ({
    queryKey: ["test-project-members", projectId],
    queryFn: async () => ({ members: mocks.members, total: mocks.members.length, manager_id: null }),
  }),
}));

vi.mock("@multica/core/issue-workflows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/issue-workflows")>();
  return {
    ...actual,
    issueWorkflowListOptions: () => ({
      queryKey: ["test-workflows"],
      queryFn: async () => mocks.workflows,
    }),
  };
});

vi.mock("@multica/views/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/views/navigation")>();
  return {
    ...actual,
    useOptionalNavigation: () => ({
      push: mocks.push,
      replace: mocks.replace,
      pathname: "/acme/cockpit/research",
      searchParams: new URLSearchParams(mocks.search),
      hash: "",
    }),
  };
});

vi.mock("../requirement-detail", () => ({
  RequirementDetail: ({ requirement }: { requirement: WorkbenchRequirement }) => (
    <div data-testid="requirement-detail" data-req={requirement.id} />
  ),
}));

import { ResearchWorkbench } from "./research-workbench";

function catalogFixture(overrides: Record<string, unknown> = {}) {
  const baseFolders = {
    materials: { id: "f-materials", title: "01 原始素材", exists: true },
    knowledge: { id: "f-knowledge", title: "02 业务知识", exists: true },
    stages: { id: "f-stages", title: "03 阶段文档", exists: true },
    archive: { id: "f-archive", title: "04 复盘归档", exists: true },
  };
  const category = (key: string, title: string, prefix: string, docId: string, entries: unknown[] = []) => ({
    key,
    title,
    prefix,
    documents: [{ id: docId, title, revision: 1 }],
    entries,
  });
  return {
    project_id: "p1",
    project_name: "项目一",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: { id: "f-root", title: "项目知识库", exists: true },
      project_folder: { id: "f-project", title: "项目一 (p1)", exists: true },
      folders: baseFolders,
      index_doc: { id: "doc-index", title: "00 项目知识索引", revision: 1 },
    },
    materials: [
      {
        doc_id: "doc-mat-1",
        doc_title: "MAT-001 客户访谈",
        revision: 1,
        material_id: "MAT-001",
        name: "客户访谈",
        material_type: "访谈纪要",
        source: "客户现场",
        collected_at: "2026-12-01",
        related_requirements: ["MULT-101"],
        status: "已处理",
        searchable_text: "客户希望支持导出。",
        issues: [],
      },
    ],
    knowledge: [
      category("business_process", "业务流程", "BP", "doc-bp"),
      category("business_rule", "业务规则", "BR", "doc-br", [
        {
          id: "BR-001",
          title: "退款规则",
          content: "7 天内可退款",
          source: "MAT-001",
          related_requirements: [],
          status: "已确认",
          source_material_ids: ["MAT-001"],
          evidence_refs: ["MAT-001#p-01"],
          line: 3,
          issues: [],
        },
      ]),
      category("business_term", "业务术语", "TM", "doc-tm"),
      category("role_responsibility", "角色与职责", "RL", "doc-rl"),
      category("pain_goal", "业务痛点与目标", "PN", "doc-pn"),
      category("open_question", "待确认问题", "OQ", "doc-oq", [
        {
          id: "OQ-001",
          title: "发票规则",
          content: "电子发票待确认",
          source: "MAT-001",
          related_requirements: [],
          status: "待确认",
          line: 3,
          issues: [],
        },
      ]),
    ],
    stage_docs: [],
    archive_docs: [],
    validation_issues: [],
    ...overrides,
  };
}

const PROJECT: Project = {
  id: "p1",
  workspace_id: "ws-1",
  title: "项目一",
  visibility: "workspace",
  description: null,
  icon: null,
  status: "planned",
  priority: "none",
  lead_type: "member",
  lead_id: "u1",
  workflow_id: "wf-1",
  start_date: null,
  due_date: null,
  created_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z",
  issue_count: 0,
  done_count: 0,
  resource_count: 0,
};

const CANDIDATE: WorkbenchRequirement = {
  id: "MULT-101",
  issueId: "issue-1",
  projectId: "p1",
  title: "导出门店报表",
  group: "human",
  statusKey: "station_1",
  status: "需求调研",
  priority: "期望",
  specStatus: "clarifying",
  openQuestions: 0,
  slices: { done: 0, total: 2 },
  todos: [],
  href: "/acme/requirements/collab/issue-1",
  requirementType: "标准",
  startPhase: "调研",
  lifecycle: "candidate",
  lifecycleLabel: "候选",
  workbenchSlices: ["research", "docs"],
  origin: "pool",
  description:
    "门店报表导出需求\n\n## 来源追溯\n\n- 来源：客户\n- 素材：MAT-001#p-01、MAT-001\n- 知识条目：BR-001",
  properties: { "prop-req-state": "opt-state-candidate" },
  sourceTrace: {
    present: true,
    source: "客户",
    materials: ["MAT-001"],
    knowledge: ["BR-001"],
    stageDocs: [],
    feedback: null,
    directInputBy: null,
    note: "门店访谈反馈",
  },
};

function resetFixtures() {
  mocks.request.mockReset();
  mocks.getDoc.mockReset();
  mocks.updateDoc.mockReset();
  mocks.createDoc.mockReset();
  mocks.deleteDoc.mockReset();
  mocks.deleteDoc.mockResolvedValue(undefined);
  mocks.knowledgeWrites = [];
  mocks.sheetCalls = [];
  mocks.uploadFile.mockReset();
  mocks.getAttachmentTextContent.mockReset();
  mocks.getAttachmentTextContent.mockResolvedValue({ text: "", originalContentType: "text/plain" });
  mocks.attachmentTexts.clear();
  mocks.listDocComments.mockReset();
  mocks.listDocTree.mockReset();
  mocks.listDocTree.mockResolvedValue({ folders: [], docs: [] });
  mocks.createDocComment.mockReset();
  mocks.createIssue.mockReset();
  mocks.updateIssue.mockReset();
  mocks.batchUpdateIssues.mockReset();
  mocks.push.mockReset();
  mocks.replace.mockReset();
  mocks.docs.clear();
  mocks.docs.set("doc-mat-1", {
    id: "doc-mat-1",
    title: "MAT-001 客户访谈",
    revision: 1,
    content:
      "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：MULT-101\n- 处理状态：已处理\n\n## 可检索文本\n\n客户希望支持导出。\n\n## 附件\n\n- [访谈.pdf](https://files/访谈.pdf)\n",
  });
  mocks.docs.set("doc-br", {
    id: "doc-br",
    title: "业务规则",
    revision: 4,
    content: "# 业务规则\n\n### BR-001 退款规则\n- 标题：退款规则\n- 内容：7 天内可退款\n- 来源：MAT-001\n- 关联需求：无\n- 状态：已确认\n",
  });
  mocks.docs.set("doc-oq", {
    id: "doc-oq",
    title: "待确认问题",
    revision: 1,
    content: "# 待确认问题\n\n### OQ-001 发票规则\n- 标题：发票规则\n- 内容：电子发票待确认\n- 来源：MAT-001\n- 关联需求：无\n- 状态：待确认\n",
  });
  mocks.docs.set("doc-index", {
    id: "doc-index",
    title: "00 项目知识索引",
    revision: 1,
    content: "# 项目知识索引\n",
  });
  for (const id of ["doc-bp", "doc-tm", "doc-rl", "doc-pn"]) {
    mocks.docs.set(id, { id, title: id, revision: 1, content: "# 说明\n" });
  }
  mocks.comments.clear();
  mocks.comments.set("doc-mat-1", [
    { id: "c-1", docId: "doc-mat-1", content: "【调研追问助手】\n问：之前的问题\n答：之前的回答" },
  ]);
  mocks.catalog = catalogFixture();
  mocks.assistantReply = { available: true, reply: "客户希望支持导出（MAT-001）。" };
  mocks.draftsReply = { available: true, entries: [] };
  mocks.gapReply = { available: true, questions: [] };
  mocks.projectResources = [];
  mocks.importReply = { available: true, reply: "", materials: [] };
  mocks.changesEntries = null;
  mocks.reviewStates = new Map();
  mocks.ensureError = null;
  mocks.members = [
    { project_id: "p1", user_id: "u1", name: "张敏", email: "zm@example.com", avatar_url: null },
  ];

  mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    const reviewMatch = /^\/api\/projects\/([^/]+)\/research-review(?:\/([^/]+))?$/.exec(path);
    if (reviewMatch) {
      const projectId = decodeURIComponent(reviewMatch[1]!);
      const action = reviewMatch[2] ?? "";
      const current =
        mocks.reviewStates.get(projectId) ?? {
          revision: 0,
          store: emptyReviewStore(),
          updatedAt: "",
          updatedBy: "",
        };
      const docResponse = (state: typeof current) => ({
        project_id: projectId,
        revision: state.revision,
        updated_at: state.updatedAt,
        updated_by: state.updatedBy,
        store: state.store,
      });
      if (!action && (!init?.method || init.method === "GET")) {
        return docResponse(current);
      }
      const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      if (body.baseRevision !== current.revision) {
        throw Object.assign(new Error("审核队列已被更新，请刷新后重试"), {
          status: 409,
          body: { code: "revision_conflict", current_revision: current.revision },
        });
      }
      const nextStore: ReviewStore = JSON.parse(JSON.stringify(current.store)) as ReviewStore;
      const nextState = {
        revision: current.revision + 1,
        store: nextStore,
        updatedAt: new Date().toISOString(),
        updatedBy: "当前用户",
      };
      if (action === "extractions") {
        const candidates = (body.candidates ?? []) as CandidateFact[];
        const proposals = (body.proposals ?? []) as ChangeProposal[];
        let appliedCandidates = 0;
        let skippedCandidates = 0;
        let appliedProposals = 0;
        let skippedProposals = 0;
        const knownCandidates = new Set(nextStore.candidates.map((item) => item.fingerprint));
        for (const fact of candidates) {
          if (knownCandidates.has(fact.fingerprint)) {
            skippedCandidates += 1;
            continue;
          }
          knownCandidates.add(fact.fingerprint);
          nextStore.candidates.push(fact);
          appliedCandidates += 1;
        }
        const pendingByFingerprint = new Map(
          nextStore.proposals
            .filter((item) => item.status === "待审核")
            .map((item) => [item.fingerprint, item.id] as const),
        );
        const usedIds = new Set(nextStore.proposals.map((item) => item.id));
        const pendingById = new Map(
          nextStore.proposals
            .filter((item) => item.status === "待审核")
            .map((item) => [item.id, item] as const),
        );
        for (const proposal of proposals) {
          if (pendingByFingerprint.has(proposal.fingerprint)) {
            skippedProposals += 1;
            continue;
          }
          const existing = pendingById.get(proposal.id);
          if (existing) {
            Object.assign(existing, proposal);
            pendingByFingerprint.set(proposal.fingerprint, proposal.id);
            appliedProposals += 1;
            continue;
          }
          let id = proposal.id;
          if (!id || usedIds.has(id)) {
            let index = nextStore.counters.proposal;
            do {
              index += 1;
              id = `CP-${String(index).padStart(3, "0")}`;
            } while (usedIds.has(id));
            nextStore.counters.proposal = index;
          }
          usedIds.add(id);
          const added = { ...proposal, id, status: "待审核" as const };
          nextStore.proposals.push(added);
          pendingById.set(id, added);
          pendingByFingerprint.set(added.fingerprint, id);
          appliedProposals += 1;
        }
        nextStore.counters.candidate = Math.max(
          nextStore.counters.candidate,
          Number((body.counters as { candidate?: number } | undefined)?.candidate ?? 0),
        );
        nextStore.counters.proposal = Math.max(
          nextStore.counters.proposal,
          Number((body.counters as { proposal?: number } | undefined)?.proposal ?? 0),
        );
        mocks.reviewStates.set(projectId, nextState);
        return {
          ...docResponse(nextState),
          applied: {
            candidates: appliedCandidates,
            proposals: appliedProposals,
            skippedCandidates,
            skippedProposals,
          },
        };
      }
      if (action === "decisions") {
        const writes = (body.knowledgeWrites ?? []) as Record<string, unknown>[];
        for (const write of writes) {
          mocks.knowledgeWrites.push({
            projectId,
            ...write,
            ...(write.entries
              ? {
                  entries: (write.entries as Record<string, unknown>[]).map((entry) => ({
                    ...entry,
                    status: entry.status ?? "待确认",
                  })),
                }
              : {}),
          });
        }
        const proposalId = String(body.proposalId ?? "");
        const proposal = nextStore.proposals.find((item) => item.id === proposalId);
        const firstWrite = writes[0];
        const writeEntry = (firstWrite?.entry ?? undefined) as { id?: string } | undefined;
        const entryId =
          proposal?.target.entryId ||
          writeEntry?.id ||
          ((firstWrite?.entries as { id?: string }[] | undefined)?.[0]?.id ?? "");
        const at = new Date().toISOString();
        const actionName = String(body.action ?? "accepted") as
          | "accepted"
          | "modified"
          | "rejected"
          | "marked_conflict"
          | "arbitrated";
        const applied = applyReviewDecision(nextStore, {
          proposalId,
          action: actionName,
          actor: "当前用户",
          at,
          note: String(body.note ?? ""),
          entryId,
          decisionCode: body.decisionCode as
            | "keep_existing"
            | "adopt_new"
            | "merge_branch"
            | "defer_customer"
            | undefined,
          followUpEntryId: body.followUpEntryId as string | undefined,
        });
        nextState.store = applied;
        const record = applied.records[applied.records.length - 1] ?? null;
        mocks.reviewStates.set(projectId, nextState);
        return { ...docResponse(nextState), record };
      }
      if (action === "legacy-import") {
        const legacy = (body.store ?? emptyReviewStore()) as ReviewStore;
        let candidates = 0;
        let proposals = 0;
        let records = 0;
        let skipped = 0;
        const knownFingerprints = new Set(nextStore.candidates.map((item) => item.fingerprint));
        const candidateIdMap = new Map<string, string>();
        for (const fact of legacy.candidates ?? []) {
          if (knownFingerprints.has(fact.fingerprint)) {
            skipped += 1;
            candidateIdMap.set(fact.id, nextStore.candidates.find((item) => item.fingerprint === fact.fingerprint)?.id ?? fact.id);
            continue;
          }
          knownFingerprints.add(fact.fingerprint);
          nextStore.candidates.push(fact);
          candidateIdMap.set(fact.id, fact.id);
          candidates += 1;
        }
        const knownPending = new Set(
          nextStore.proposals.filter((item) => item.status === "待审核").map((item) => item.fingerprint),
        );
        const knownDecided = new Set(
          nextStore.proposals
            .filter((item) => item.status !== "待审核")
            .map((item) => `${item.fingerprint}|${item.status}`),
        );
        for (const proposal of legacy.proposals ?? []) {
          if (proposal.status === "待审核") {
            if (knownPending.has(proposal.fingerprint)) {
              skipped += 1;
              continue;
            }
            knownPending.add(proposal.fingerprint);
          } else {
            const key = `${proposal.fingerprint}|${proposal.status}`;
            if (knownDecided.has(key)) {
              skipped += 1;
              continue;
            }
            knownDecided.add(key);
          }
          nextStore.proposals.push({
            ...proposal,
            candidateIds: proposal.candidateIds.map((id) => candidateIdMap.get(id) ?? id),
          });
          proposals += 1;
        }
        for (const record of legacy.records ?? []) {
          const duplicate = nextStore.records.some(
            (item) =>
              item.action === record.action &&
              item.proposalId === record.proposalId &&
              item.actor === record.actor &&
              item.at === record.at &&
              item.note === record.note,
          );
          if (duplicate) {
            skipped += 1;
            continue;
          }
          nextStore.records.push(record);
          records += 1;
        }
        const decided = new Set([
          ...nextStore.decidedFingerprints,
          ...(legacy.decidedFingerprints ?? []),
        ]);
        nextStore.decidedFingerprints = Array.from(decided);
        mocks.reviewStates.set(projectId, nextState);
        return { ...docResponse(nextState), imported: { candidates, proposals, records, skipped } };
      }
      throw new Error(`unexpected research-review action ${action}`);
    }
    if (path.endsWith("/knowledge-base")) {
      if (init?.method === "POST") {
        if (mocks.ensureError) throw mocks.ensureError;
        mocks.catalog = catalogFixture({ exists: true });
      }
      return mocks.catalog;
    }
    if (path.endsWith("/knowledge-base/changes")) {
      return {
        project_id: "p1",
        entries:
          mocks.changesEntries ??
          {
            "BR-001": {
              change: "unchanged",
              doc_id: "doc-br",
              revision: 4,
              version_number: 4,
              previous_version: 3,
              changed_fields: [],
            },
            "OQ-001": {
              change: "added",
              doc_id: "doc-oq",
              revision: 1,
              version_number: 1,
              previous_version: 0,
              changed_fields: [],
            },
          },
      };
    }
    if (path.endsWith("/knowledge-base/confirmation-sheets")) {
      const body = JSON.parse(init?.body ?? "{}") as { lockedOnly?: boolean };
      const lockedOnly = Boolean(body.lockedOnly);
      mocks.sheetCalls.push({ lockedOnly });
      return {
        doc: { id: "doc-sheet", title: lockedOnly ? "项目一 已锁定调研确认单" : "项目一 调研确认单", revision: 1 },
        created: true,
        updated: false,
        entry_count: lockedOnly ? 1 : 2,
      };
    }
    if (path === "/api/workbench/knowledge-entries") {
      const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      mocks.knowledgeWrites.push(body);
      return { documents: [], entries: [] };
    }
    if (path === "/api/projects/p1/resources") {
      return { resources: mocks.projectResources };
    }
    if (path === "/api/workbench/assistant") {
      const body = JSON.parse(init?.body ?? "{}") as { intent?: string };
      if (body.intent === "gap_questions") return mocks.gapReply;
      if (body.intent === "extract_drafts") return mocks.draftsReply;
      if (body.intent === "import_resources") return mocks.importReply;
      return mocks.assistantReply;
    }
    if (path === "/api/workbench/knowledge-drafts") return mocks.draftsReply;
    const attachmentTextMatch = /^\/api\/attachments\/([^/]+)\/text$/.exec(path);
    if (attachmentTextMatch) {
      return { text: mocks.attachmentTexts.get(decodeURIComponent(attachmentTextMatch[1]!)) ?? "" };
    }
    throw new Error(`unexpected request ${path}`);
  });
  mocks.getDoc.mockImplementation(async (id: string) => {
    const doc = mocks.docs.get(id);
    if (!doc) throw new Error(`missing doc ${id}`);
    return { ...doc };
  });
  mocks.updateDoc.mockImplementation(
    async (args: { id: string; baseRevision: number; content?: string; title?: string }) => {
      const doc = mocks.docs.get(args.id);
      if (!doc) throw new Error(`missing doc ${args.id}`);
      const next = {
        ...doc,
        title: args.title ?? doc.title,
        content: args.content ?? doc.content,
        revision: args.baseRevision + 1,
      };
      mocks.docs.set(args.id, next);
      const material = (mocks.catalog?.materials as Record<string, unknown>[] | undefined)?.find(
        (item) => item.doc_id === args.id,
      );
      if (material && typeof next.content === "string") {
        const body = next.content.split("## 可检索文本\n\n")[1]?.split(/\n\n## /)[0]?.trim() ?? "";
        if (body) material.searchable_text = body;
        const status = /^- 解析状态：(.*)$/m.exec(next.content)?.[1]?.trim();
        if (status) material.parse_status = status;
        const error = /^- 解析错误：(.*)$/m.exec(next.content)?.[1]?.trim();
        if (error) material.parse_error = error;
      }
      return { ...next };
    },
  );
  mocks.createDoc.mockImplementation(async (args: { title: string; content?: string; folderId?: string }) => {
    const doc = {
      id: "doc-created",
      title: args.title,
      content: args.content ?? "",
      revision: 1,
      folderId: args.folderId ?? null,
    };
    mocks.docs.set(doc.id, doc);
    return doc;
  });
  mocks.uploadFile.mockResolvedValue({
    id: "att-1",
    filename: "补充附件.png",
    url: "https://files/补充附件.png",
  });
  mocks.listDocComments.mockImplementation(async (docId: string) => mocks.comments.get(docId) ?? []);
  mocks.createDocComment.mockImplementation(async (docId: string, data: { content: string }) => {
    const list = mocks.comments.get(docId) ?? [];
    const comment = { id: `c-${list.length + 1}`, docId, content: data.content };
    list.push(comment);
    mocks.comments.set(docId, list);
    return comment;
  });
  mocks.createIssue.mockResolvedValue({ id: "issue-new", identifier: "MULT-102", title: "导出门店报表" });
  mocks.updateIssue.mockResolvedValue({ id: "issue-1" });
  mocks.batchUpdateIssues.mockResolvedValue({ updated: 1, results: [] });
  mocks.workflows = [
    {
      id: "wf-1",
      is_default: false,
      steps: [{ status_key: "station_1" }, { status_key: "station_2" }],
    },
  ];
}

function renderWorkbench(overrides: Partial<React.ComponentProps<typeof ResearchWorkbench>> = {}) {
  const onSelectRequirement = vi.fn();
  const onChanged = vi.fn();
  const onOpenWorkbench = vi.fn();
  const props: React.ComponentProps<typeof ResearchWorkbench> = {
    wsId: "ws-1",
    slug: "acme",
    project: PROJECT,
    candidates: [CANDIDATE],
    selected: CANDIDATE,
    contracts: [],
    prd: null,
    requirementContext: null,
    onSelectRequirement,
    onChanged,
    onOpenWorkbench,
    ...overrides,
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ResearchWorkbench {...props} />
    </QueryClientProvider>,
  );
  const rerenderWith = (next: Partial<React.ComponentProps<typeof ResearchWorkbench>> = {}) => {
    Object.assign(props, next);
    view.rerender(
      <QueryClientProvider client={client}>
        <ResearchWorkbench {...props} />
      </QueryClientProvider>,
    );
  };
  return { ...view, props, onSelectRequirement, onChanged, onOpenWorkbench, rerenderWith };
}

async function openZoneFromRail(zone: string) {
  fireEvent.click(document.querySelector(`[data-zone="${zone}"]`) as HTMLElement);
  await waitFor(() =>
    expect(document.querySelector("[data-research-layout]")?.getAttribute("data-zone")).toBe(zone),
  );
}

async function waitForCatalog() {
  // The zone rail renders for every zone inside the catalog gate; the nav tree
  // only shows on the evidence/knowledge zones.
  await waitFor(() => expect(document.querySelector("[data-zone-rail]")).toBeTruthy());
}

function pushCreatedMaterialIntoCatalog() {
  const baseCreate = mocks.createDoc.getMockImplementation()!;
  mocks.createDoc.mockImplementation(async (args: { title: string; content?: string; folderId?: string }) => {
    const doc = await baseCreate(args as never);
    const match = /^(MAT-\d+)\s+(.*)$/.exec(args.title);
    const materialId = match?.[1] ?? "MAT-002";
    const name = match?.[2] ?? "素材";
    const searchableText = args.content?.split("## 可检索文本\n\n")[1]?.split(/\n\n## |\n*$/)[0]?.trim() ?? "";
    (mocks.catalog!.materials as Record<string, unknown>[]).push({
      doc_id: doc.id,
      doc_title: args.title,
      revision: 1,
      material_id: materialId,
      name,
      material_type: "访谈纪要",
      source: "随手记",
      collected_at: "2026-12-18",
      related_requirements: [],
      status: "待处理",
      searchable_text: searchableText,
      attachments: [],
      issues: [],
    });
    return doc;
  });
}

function extractRequestBodies() {
  return mocks.request.mock.calls
    .filter(([path]) => path === "/api/workbench/assistant")
    .map(([, init]) => {
      const body = (init as { body?: string } | undefined)?.body ?? "{}";
      return JSON.parse(body) as {
        intent?: string;
        message?: string;
        context?: { scope?: string; materialIds?: string[]; entryId?: string };
      };
    })
    .filter((body) => body.intent === "extract_drafts");
}

function knowledgeDraftRequestBodies() {
  return mocks.request.mock.calls
    .filter(([path]) => path === "/api/workbench/knowledge-drafts")
    .map(([, init]) => {
      const body = (init as { body?: string } | undefined)?.body ?? "{}";
      return JSON.parse(body) as {
        projectId?: string;
        materialId?: string;
        materialIds?: string[];
      };
    });
}

function fileWithSize(name: string, size: number, type = "application/pdf") {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function clickDomain(key: string) {
  // Knowledge domain navigation moved into the controlled directory category
  // select; requirements/conflict remain reachable from the rail/filter groups.
  if (key === "output") {
    fireEvent.click(document.querySelector('[data-zone="requirements"]') as HTMLElement);
    return;
  }
  if (key === "conflict") {
    fireEvent.click(document.querySelector('[data-filter-group="status"][data-filter="conflict"]') as HTMLElement);
    return;
  }
  const categoryByDomain: Record<string, string> = {
    rule: "business_rule",
    flow: "business_process",
    other: "open_question",
  };
  const select = document.querySelector('select[aria-label="全部类别"]') as HTMLSelectElement | null;
  if (select) {
    fireEvent.change(select, { target: { value: categoryByDomain[key] ?? key } });
  }
}

function entryChange(change: string, extra: Record<string, unknown> = {}) {
  return {
    change,
    doc_id: "doc-entry",
    revision: 2,
    version_number: 2,
    previous_version: 1,
    changed_fields: [],
    ...extra,
  };
}

const OQ_PREVIOUS_SNAPSHOT = {
  id: "OQ-001",
  title: "发票旧规则",
  content: "纸质发票需盖章",
  source: "MAT-001",
  related_requirements: [],
  status: "已确认",
};

function reviewCandidateFixture(overrides: Partial<CandidateFact> = {}): CandidateFact {
  return {
    id: "CF-001",
    materialId: "MAT-001",
    anchor: "p-01",
    evidenceRef: "MAT-001#p-01",
    quote: "客户希望支持导出。",
    category: "business_rule",
    title: "导出规则",
    content: "客户希望支持导出。",
    confidence: "高",
    createdAt: "2026-12-20T00:00:00Z",
    fingerprint: "fp-cf-001",
    ...overrides,
  };
}

function reviewProposalFixture(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
  return {
    id: "CP-001",
    target: { kind: "new", categoryKey: "business_rule", title: "导出规则" },
    kind: "new",
    candidateIds: ["CF-001"],
    sources: [
      { materialId: "MAT-001", quotes: [{ quote: "客户希望支持导出。", evidenceRef: "MAT-001#p-01" }] },
    ],
    diff: {
      added: [{ field: "content", text: "客户希望支持导出。", evidenceRefs: ["MAT-001#p-01"] }],
      removed: [],
    },
    proposed: {
      title: "导出规则",
      content: "客户希望支持导出。",
      keyPoints: [],
      details: "",
      evidenceRefs: ["MAT-001#p-01"],
    },
    status: "待审核",
    requiresReconfirm: false,
    fingerprint: "pfp-001",
    ...overrides,
  };
}

function seedReviewStore(candidates: CandidateFact[], proposals: ChangeProposal[], projectId = "p1") {
  const store: ReviewStore = {
    ...emptyReviewStore(),
    candidates,
    proposals,
    counters: { candidate: candidates.length, proposal: proposals.length, record: 0 },
  };
  mocks.reviewStates.set(projectId, {
    revision: 1,
    store,
    updatedAt: "2026-12-20T00:00:00Z",
    updatedBy: "当前用户",
  });
}

function openDeliverPanel() {
  let trigger = document.querySelector("[data-deliver-open], [data-top-deliver]") as HTMLElement | null;
  if (!trigger) {
    ensureMaterialsZone();
    trigger = (document.querySelector("[data-deliver-open]") ??
      document.querySelector("[data-primary-deliver]")) as HTMLElement | null;
  }
  fireEvent.click(trigger as HTMLElement);
}

function ensureMaterialsZone() {
  if (document.querySelector("[data-materials-zone]")) return;
  fireEvent.click(document.querySelector('[data-zone="materials"]') as HTMLElement);
  expect(document.querySelector("[data-materials-zone]")).toBeTruthy();
}

function clickMaterial(materialId: string) {
  ensureMaterialsZone();
  const node = document.querySelector(`[data-material="${materialId}"]`) as HTMLElement | null;
  if (!node) throw new Error(`material ${materialId} missing`);
  fireEvent.click(node);
}

function assistantPanel() {
  let node = screen.queryByRole("region", { name: RESEARCH_COPY.agentRailTitle });
  if (!node) {
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    node = screen.getByRole("region", { name: RESEARCH_COPY.agentRailTitle });
  }
  return node;
}

beforeEach(() => {
  localStorage.clear();
  mocks.search = "project=p1&zone=knowledge&filter=all";
  resetFixtures();
});

afterEach(() => {
  cleanup();
});

describe("ResearchWorkbench three-column layout", () => {
  it("renders the zone rail, knowledge toolbar, controlled directory and structured canvas without the old nav tree", async () => {
    renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-stat]")).toBeNull();
    const rail = screen.getByRole("navigation", { name: RESEARCH_COPY.zoneRailLabel });
    expect(rail.querySelector('[data-zone="knowledge"]')?.textContent).toContain("2");
    expect(rail.querySelector('[data-zone="requirements"]')?.textContent).toContain("候选需求");
    expect(rail.querySelector('[data-zone="materials"]')?.textContent).toContain("资料");
    expect(document.querySelector('nav[aria-label="调研工作台区域"]')).toBeNull();
    expect(document.querySelector("[data-materials-zone]")).toBeNull();

    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    expect(within(toolbar).getByRole("button", { name: RESEARCH_COPY.topDeliverOpen })).toBeTruthy();
    const moreButton = within(toolbar).getByRole("button", { name: RESEARCH_COPY.toolbarMore });
    expect(moreButton.getAttribute("aria-expanded")).toBe("false");
    expect(within(toolbar).queryByRole("button", { name: RESEARCH_COPY.exportSheet })).toBeNull();
    expect(within(toolbar).queryByRole("button", { name: RESEARCH_COPY.lockAndPush })).toBeNull();
    fireEvent.click(moreButton);
    expect(moreButton.getAttribute("aria-expanded")).toBe("true");
    expect(within(toolbar).getByRole("menuitem", { name: RESEARCH_COPY.exportSheet })).toBeTruthy();
    expect(within(toolbar).getByRole("menuitem", { name: RESEARCH_COPY.lockAndPush })).toBeTruthy();
    fireEvent.click(moreButton);
    expect(moreButton.getAttribute("aria-expanded")).toBe("false");
    expect(within(toolbar).getByTitle(RESEARCH_COPY.diffToggleHint)).toBeTruthy();

    expect(document.querySelector("[data-knowledge-main]")).toBeTruthy();
    expect(document.querySelectorAll("[data-directory-category]")).toHaveLength(6);
    expect(screen.getByRole("region", { name: RESEARCH_COPY.overviewTitle })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle })).toBeTruthy();

    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    const oq = document.querySelector('[data-entry="OQ-001"]') as HTMLElement;
    expect(oq).toBeTruthy();
    await waitFor(() => expect(oq.getAttribute("data-kind")).toBe("added"));
    expect(within(oq).queryByText(RESEARCH_COPY.conflictBadge)).toBeNull();
    expect(oq.querySelector("[data-conflict-block]")).toBeNull();
    expect(within(oq).getByText(RESEARCH_COPY.knowledgePendingBadge)).toBeTruthy();

    expect(screen.queryByText(/G[2-5]/)).toBeNull();
    expect(screen.queryByText(/阶段文档/)).toBeNull();
    expect(screen.queryByRole("button", { name: /发布|研发|拆分|部署/ })).toBeNull();
  });

  it("scopes the directory and canvas together through the category select, including unmapped categories under 其他", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const categorySelect = document.querySelector('select[aria-label="全部类别"]') as HTMLSelectElement;
    fireEvent.change(categorySelect, { target: { value: "open_question" } });
    await waitFor(() => {
      const node = document.querySelector('[data-group="other"]') as HTMLElement | null;
      if (!node) throw new Error("other group missing");
      return node;
    });
    const group = document.querySelector('[data-group="other"]') as HTMLElement;
    expect(group.textContent).toContain("其他");
    expect(group.querySelector('[data-entry="OQ-001"]')).toBeTruthy();
    expect(document.querySelector('[data-entry="BR-001"]')).toBeNull();
    expect(document.querySelector('[data-group="conflict"]')).toBeNull();

    // The directory list follows the same scoped set as the canvas.
    const directory = document.querySelector('nav[aria-label="知识目录"]') as HTMLElement;
    expect(directory.querySelector('[data-directory-page="OQ-001"]')).toBeTruthy();
    expect(directory.querySelector('[data-directory-page="BR-001"]')).toBeNull();
  });

  it("separates rail, canvas and card surfaces and keeps focus semantics explicit", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const rail = screen.getByRole("navigation", { name: RESEARCH_COPY.zoneRailLabel });
    const aside = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    const group = document.querySelector('[data-group="rule"]') as HTMLElement;
    const card = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    const oq = document.querySelector('[data-entry="OQ-001"]') as HTMLElement;

    expect(rail.getAttribute("data-surface")).toBe("rail");
    expect(aside.getAttribute("data-surface")).toBe("rail");
    expect(group.getAttribute("data-surface")).toBe("canvas");
    expect(card.getAttribute("data-surface")).toBe("card");
    await waitFor(() => expect(oq.getAttribute("data-kind")).toBe("added"));
    expect(oq.getAttribute("data-kind")).not.toBe("conflict");

    // Cards read as the raised surface against the group canvas, not the reverse.
    expect(card.className).not.toMatch(/(^|\s)bg-background(\s|$)/);
    expect(group.className).not.toMatch(/(^|\s)bg-card(\s|$)/);

    fireEvent.click(card.querySelector("button") as HTMLElement);
    await waitFor(() => expect(card.getAttribute("data-selected")).toBe("true"));
    expect(card.querySelector("button")?.getAttribute("aria-pressed")).toBe("true");

    const confirmed = within(card).getByText(RESEARCH_COPY.lockedBadge);
    expect(confirmed.getAttribute("data-status-tone")).toBe("confirmed");
    const pending = within(oq).getByText(RESEARCH_COPY.knowledgePendingBadge);
    expect(pending.getAttribute("data-status-tone")).toBe("pending");
  });

  it("initializes the knowledge base once when the project has none", async () => {
    mocks.request.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.endsWith("/knowledge-base")) {
        if (init?.method === "POST") return catalogFixture({ exists: true });
        return catalogFixture({ exists: false });
      }
      throw new Error(`unexpected request ${path}`);
    });
    renderWorkbench();

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/projects/p1/knowledge-base", { method: "POST" }),
    );
  });
});

describe("ResearchWorkbench material verification and intake", () => {
  it("shows a focused material as read-only anchored paragraphs without edit or upload entries", async () => {
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(detail.textContent).toContain("客户希望支持导出。");
    expect(await within(detail).findByRole("link", { name: "访谈.pdf" })).toBeTruthy();
    // The original text is immutable: no edit-body and no attachment upload entry.
    expect(within(detail).queryByRole("button", { name: RESEARCH_COPY.materialEditBody })).toBeNull();
    expect(within(detail).queryByLabelText(RESEARCH_COPY.materialUpload)).toBeNull();
    expect(detail.querySelector("[data-material-paragraphs] [data-anchor='p-01']")).toBeTruthy();
    expect(within(detail).getByText(RESEARCH_COPY.evidence.readonlyNotice(1, 2))).toBeTruthy();
    // Metadata labels pair each value with its own label (type, source, time, parse state).
    const metaItems = Array.from(detail.querySelectorAll("dl > div")).map((node) => [
      node.querySelector("dt")?.textContent ?? "",
      node.querySelector("dd")?.textContent ?? "",
    ]);
    expect(metaItems).toEqual(
      expect.arrayContaining([
        [RESEARCH_COPY.materialTypeLabel, "访谈纪要"],
        [RESEARCH_COPY.materialSourceLabel, "客户现场"],
        [RESEARCH_COPY.evidence.collectedAtLabel, "2026-12-01"],
        [RESEARCH_COPY.evidence.parseStatusLabel, RESEARCH_COPY.evidence.parseStatuses.ready],
      ]),
    );
  });

  it("offers supplement body on a failed material and freezes the written text", async () => {
    const failed = catalogFixture({ knowledge: [] });
    const material = (failed.materials as Record<string, unknown>[])[0]!;
    material.parse_status = "解析失败";
    material.parse_error = RESEARCH_COPY.evidence.failNoTextLayer;
    material.searchable_text = "";
    mocks.catalog = failed;
    mocks.docs.set("doc-mat-1", {
      id: "doc-mat-1",
      title: "MAT-001 客户访谈",
      revision: 1,
      content:
        "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：MULT-101\n- 处理状态：待处理\n- 解析状态：解析失败\n- 解析错误：无法读取文本层\n\n## 可检索文本\n\n",
    });
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(await within(detail).findByText(`${RESEARCH_COPY.evidence.failedPrefix}${RESEARCH_COPY.evidence.failNoTextLayer}`)).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.evidence.supplementBody }));
    fireEvent.change(within(detail).getByLabelText(RESEARCH_COPY.evidence.supplementBody), {
      target: { value: "张明：盘点每月一次。" },
    });
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.evidence.supplementSave }));

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const saved = mocks.updateDoc.mock.calls[0]![0] as { content: string; message?: string };
    expect(saved.content).toContain("## 可检索文本\n\n张明：盘点每月一次。");
    expect(saved.content).toContain("- 解析状态：已解析");
    expect(saved.content).toContain("- 解析方式：补录");
    expect(saved.content).toContain("- 原文来源：补录");
  });

  it("shows parse failure reason and offers retry parse", async () => {
    const failed = catalogFixture({ knowledge: [] });
    const material = (failed.materials as Record<string, unknown>[])[0]!;
    material.parse_status = "解析失败";
    material.parse_error = RESEARCH_COPY.evidence.failNoTextLayer;
    mocks.catalog = failed;
    mocks.docs.set("doc-mat-1", {
      id: "doc-mat-1",
      title: "MAT-001 客户访谈",
      revision: 1,
      content:
        "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：MULT-101\n- 处理状态：待处理\n- 解析状态：解析失败\n- 解析错误：无法读取文本层\n\n## 可检索文本\n\n已有正文\n",
    });
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    fireEvent.click(await within(detail).findByRole("button", { name: RESEARCH_COPY.evidence.retryParse }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const last = mocks.updateDoc.mock.calls[mocks.updateDoc.mock.calls.length - 1]![0] as { content: string };
    expect(last.content).toContain("- 解析状态：已解析");
    expect(last.content).toContain("已有正文");
  });

  it("shows material detail and disables extraction for a material without extractable text", async () => {
    const empty = catalogFixture({ knowledge: [] });
    (empty.materials as Record<string, unknown>[])[0]!.status = "待处理";
    (empty.materials as Record<string, unknown>[])[0]!.searchable_text = "";
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(detail.textContent).toContain(RESEARCH_COPY.materialBodyEmpty);
    expect(
      (within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(RESEARCH_COPY.materialLinkedKnowledgeEmpty)).toBeTruthy();
  });

  it("extracts knowledge from a material card into the review queue without writing entries", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        {
          category: "business_rule",
          title: "导出规则",
          content: "客户希望支持导出。",
          source: "MAT-001",
          quote: "客户希望支持导出。",
          confidence: "高",
        },
        { category: "open_question", title: "导出格式", content: "导出格式待确认。", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }));

    await waitFor(() => expect(knowledgeDraftRequestBodies()).toHaveLength(1));
    expect(knowledgeDraftRequestBodies()[0]).toEqual({ projectId: "p1", materialId: "MAT-001" });
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(2));
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect(extractRequestBodies()).toHaveLength(0);

    const cards = Array.from(document.querySelectorAll("[data-review-card]")) as HTMLElement[];
    expect(cards.map((card) => card.getAttribute("data-review-kind"))).toEqual(["new", "new"]);
    expect(cards[0]!.textContent).toContain(RESEARCH_COPY.review.targetNew("业务规则", "导出规则"));
    expect(cards[0]!.querySelector("[data-review-confidence]")?.getAttribute("aria-label")).toBe(
      RESEARCH_COPY.review.confidence.high,
    );
    fireEvent.click(cards[0]!.querySelector("[data-review-evidence-toggle]") as HTMLElement);
    expect(cards[0]!.textContent).toContain("MAT-001#p-01");
    expect(cards[1]!.textContent).toContain(RESEARCH_COPY.review.targetNew("待确认问题", "导出格式"));
    expect(cards[1]!.querySelector("[data-review-confidence]")?.getAttribute("aria-label")).toBe(
      RESEARCH_COPY.review.confidence.low,
    );
    fireEvent.click(cards[1]!.querySelector("[data-review-expand]") as HTMLElement);
    fireEvent.click(cards[1]!.querySelector("[data-review-evidence-toggle]") as HTMLElement);
    expect(cards[1]!.querySelector("[data-review-unresolved]")).toBeTruthy();
    expect(await screen.findByText(RESEARCH_COPY.review.toastExtracted(2, 2))).toBeTruthy();
    expect(mocks.push).toHaveBeenLastCalledWith(expect.stringContaining("knowledgeView=review"));
  });

  it("reports an unavailable draft assistant without writing knowledge entries", async () => {
    mocks.draftsReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }));

    const unavailableNotice = `${RESEARCH_COPY.materialExtractUnavailable}服务端未配置模型，助手不可用`;
    await waitFor(() =>
      expect(document.querySelector("[data-workbench-status]")?.textContent).toContain(
        unavailableNotice,
      ),
    );
    expect(
      document.querySelector("[data-material-extraction-summary]")?.textContent,
    ).toContain(unavailableNotice);
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it("switches materials aggregation by material, topic and speaker and filters by parse status", async () => {
    const catalog = catalogFixture({ knowledge: [] });
    const base = (catalog.materials as Record<string, unknown>[])[0]!;
    base.topics = ["库存"];
    base.searchable_text = "张明：库存盘点每月一次。\n\n李华：盘点差异需复核。";
    (catalog.materials as Record<string, unknown>[]).push({
      ...base,
      doc_id: "doc-mat-2",
      material_id: "MAT-002",
      name: "扫描件",
      searchable_text: "",
      topics: [],
      parse_status: "解析失败",
      parse_error: RESEARCH_COPY.evidence.failNoTextLayer,
    });
    mocks.catalog = catalog;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();
    expect(document.querySelector('[data-aggregate="material"]')).toBeTruthy();

    fireEvent.click(document.querySelector('[data-aggregate="topic"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-material-group="库存"]')).toBeTruthy());
    expect(document.querySelector(`[data-material-group="${RESEARCH_COPY.evidence.untagged}"]`)).toBeTruthy();

    fireEvent.click(document.querySelector('[data-aggregate="speaker"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-material-group="张明"]')).toBeTruthy());
    expect(document.querySelector('[data-material-group="李华"]')).toBeTruthy();

    fireEvent.change(document.querySelector("[data-material-status-filter]") as HTMLElement, {
      target: { value: "failed" },
    });
    await waitFor(() => expect(document.querySelector('[data-material="MAT-002"]')).toBeTruthy());
    expect(document.querySelector('[data-material="MAT-001"]')).toBeNull();
  });

});

describe("ResearchWorkbench structured canvas", () => {
  it("shows orthogonal status/change filter groups whose counts stay stable when a filter is selected", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')?.getAttribute("data-kind")).toBe("added"));

    // Scoped set: BR-001 (已确认) + OQ-001 (待核实 + AI 新增).
    const countOf = (group: "status" | "change", key: string) =>
      (document.querySelector(`[data-filter-group="${group}"][data-filter="${key}"]`) as HTMLElement)
        .textContent ?? "";
    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    const statusGroup = toolbar.querySelector('[role="group"][aria-label="页面状态"]') as HTMLElement;
    const changeGroup = toolbar.querySelector('[role="group"][aria-label="AI 变更"]') as HTMLElement;
    expect(statusGroup.querySelectorAll("[data-filter]")).toHaveLength(5);
    expect(changeGroup.querySelectorAll("[data-filter]")).toHaveLength(3);
    expect(toolbar.querySelector('[data-filter="locked"]')).toBeNull();
    expect(toolbar.querySelectorAll("[data-filter]")).toHaveLength(8);

    expect(countOf("status", "all")).toContain("2");
    expect(countOf("status", "pending")).toContain("1");
    expect(countOf("status", "confirmed")).toContain("1");
    expect(countOf("status", "conflict")).toContain("0");
    expect(countOf("status", "deprecated")).toContain("0");
    expect(countOf("change", "all")).toContain("2");
    expect(countOf("change", "added")).toContain("1");
    expect(countOf("change", "revised")).toContain("0");

    fireEvent.click(document.querySelector('[data-filter-group="change"][data-filter="added"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')).toBeTruthy());
    expect(document.querySelector('[data-entry="BR-001"]')).toBeNull();
    // Counts still describe the full scoped set, not just the filtered rows.
    expect(countOf("status", "all")).toContain("2");
    expect(countOf("status", "confirmed")).toContain("1");
    expect(countOf("change", "added")).toContain("1");
    expect(mocks.push).toHaveBeenCalledWith(expect.stringContaining("change=added"));

    fireEvent.click(document.querySelector('[data-filter-group="status"][data-filter="conflict"]') as HTMLElement);
    expect(await screen.findByText(RESEARCH_COPY.filterEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.clearFilter }));
    console.log("DEBUG-CLEAR " + JSON.stringify({ search: mocks.search, entries: Array.from(document.querySelectorAll("[data-entry]")).map((n) => n.getAttribute("data-entry")), filters: Array.from(document.querySelectorAll("[data-filter]")).map((n) => `${n.getAttribute("data-filter-group")}:${n.getAttribute("data-filter")}:${n.getAttribute("aria-pressed")}:${n.textContent}`) }));
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')).toBeTruthy());
  });

  it("renders pending OQ entries in the 待确认问题（OQ） group instead of 冲突待决", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')?.getAttribute("data-kind")).toBe("added"));

    const oqGroup = document.querySelector('[data-group="conflict"]') as HTMLElement;
    expect(oqGroup).toBeTruthy();
    expect(oqGroup.textContent).toContain(RESEARCH_COPY.oqGroupTitle);
    expect(oqGroup.querySelector("[data-conflict-block]")).toBeNull();
    const groupHeading = oqGroup.querySelector("button") as HTMLElement;
    expect(groupHeading.textContent).not.toContain(RESEARCH_COPY.navConflicts);
    expect(groupHeading.textContent).toContain(RESEARCH_COPY.oqGroupTitle);
    const oq = oqGroup.querySelector('[data-entry="OQ-001"]') as HTMLElement;
    expect(oq.getAttribute("data-kind")).toBe("added");
    expect(oq.getAttribute("data-review-state")).toBe("added");
    expect(oq.querySelector('[data-asset-category="RULE"]')).toBeTruthy();
    expect(oq.textContent).toContain("电子发票待确认");
    expect(oq.querySelector("[data-conflict-diff]")).toBeNull();
    expect(oq.querySelector("[data-conflict-degraded]")).toBeNull();
    expect(oq.querySelector("[data-arbitrate]")).toBeNull();
    expect(within(oq).queryByRole("button", { name: RESEARCH_COPY.conflictAdoptNew })).toBeNull();
    expect(within(oq).queryByRole("button", { name: RESEARCH_COPY.conflictKeepExisting })).toBeNull();
    expect(within(oq).queryByRole("button", { name: RESEARCH_COPY.conflictMerge })).toBeNull();
    expect(within(oq).queryByText(RESEARCH_COPY.conflictArbitrationTitle)).toBeNull();
    expect(within(oq).queryByText(RESEARCH_COPY.conflictOldMissing)).toBeNull();
  });

  it("renders structured IF/THEN/ELSE fields on pending OQ cards with normal RULE styling", async () => {
    const fixture = catalogFixture() as {
      knowledge: { key: string; entries: Record<string, unknown>[] }[];
    };
    const oq = fixture.knowledge.find((category) => category.key === "open_question")!.entries[0]!;
    oq.condition = "已支付";
    oq.action = "自动对账";
    oq.exception = "超期人工核对";
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')?.getAttribute("data-kind")).toBe("added"));

    const card = document.querySelector('[data-entry="OQ-001"]') as HTMLElement;
    expect(card.textContent).toContain("IF");
    expect(card.textContent).toContain("已支付");
    expect(card.textContent).toContain("THEN");
    expect(card.textContent).toContain("自动对账");
    expect(card.textContent).toContain("ELSE");
    expect(card.textContent).toContain("超期人工核对");
    expect(card.querySelector("[data-conflict-block]")).toBeNull();
  });

  it("reconciles orthogonal status and change counts across all entries", async () => {
    const fixture = catalogFixture() as {
      knowledge: { key: string; entries: Record<string, unknown>[] }[];
    };
    const rule = fixture.knowledge.find((category) => category.key === "business_rule")!;
    const oq = fixture.knowledge.find((category) => category.key === "open_question")!;
    rule.entries.push(
      {
        id: "BR-002",
        title: "新增规则",
        content: "新增规则内容",
        source: "MAT-001",
        related_requirements: [],
        status: "待确认",
        line: 5,
        issues: [],
      },
      {
        id: "BR-003",
        title: "待确认规则",
        content: "待人工确认",
        source: "MAT-001",
        related_requirements: [],
        status: "待确认",
        line: 6,
        issues: [],
      },
      {
        id: "BR-004",
        title: "废弃规则",
        content: "已停用",
        source: "MAT-001",
        related_requirements: [],
        status: "已废弃",
        line: 7,
        issues: [],
      },
    );
    oq.entries.push(
      {
        id: "OQ-002",
        title: "待确认问题",
        content: "仍然待确认",
        source: "MAT-001",
        related_requirements: [],
        status: "待确认",
        line: 4,
        issues: [],
      },
      {
        id: "OQ-003",
        title: "修订问题",
        content: "已修订",
        source: "MAT-001",
        related_requirements: [],
        status: "待确认",
        line: 5,
        issues: [],
      },
    );
    mocks.catalog = fixture;
    mocks.changesEntries = {
      "BR-001": entryChange("unchanged"),
      "OQ-001": entryChange("conflict", { previous: OQ_PREVIOUS_SNAPSHOT }),
      "BR-002": entryChange("added"),
      "BR-003": entryChange("unchanged"),
      "BR-004": entryChange("unchanged"),
      "OQ-002": entryChange("unchanged"),
      "OQ-003": entryChange("revised", { previous: OQ_PREVIOUS_SNAPSHOT }),
    };
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')?.getAttribute("data-kind")).toBe("conflict"));

    const countOf = (group: "status" | "change", key: string) =>
      (document.querySelector(`[data-filter-group="${group}"][data-filter="${key}"]`) as HTMLElement)
        .textContent ?? "";
    expect(countOf("status", "all")).toContain("7");
    expect(countOf("status", "pending")).toContain("4");
    expect(countOf("status", "confirmed")).toContain("1");
    expect(countOf("status", "conflict")).toContain("1");
    expect(countOf("status", "deprecated")).toContain("1");
    expect(countOf("change", "all")).toContain("6");
    expect(countOf("change", "added")).toContain("1");
    expect(countOf("change", "revised")).toContain("1");
    const statusTotal = ["pending", "confirmed", "conflict", "deprecated"].reduce(
      (sum, key) => sum + Number(countOf("status", key).replace(/.*?(\d+)$/, "$1")),
      0,
    );
    expect(statusTotal).toBe(7);
    // Deprecated pages are excluded from the AI change facet.
    expect(
      Number(countOf("change", "added").replace(/.*?(\d+)$/, "$1")) +
        Number(countOf("change", "revised").replace(/.*?(\d+)$/, "$1")),
    ).toBeLessThanOrEqual(6);

    fireEvent.click(document.querySelector('[data-filter-group="change"][data-filter="added"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-entry="BR-002"]')).toBeTruthy());
    expect(document.querySelector('[data-entry="OQ-003"]')).toBeNull();
    expect(document.querySelector('[data-entry="BR-004"]')).toBeNull();

    fireEvent.click(document.querySelector('[data-filter-group="change"][data-filter="all"]') as HTMLElement);
    fireEvent.click(document.querySelector('[data-filter-group="status"][data-filter="deprecated"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-entry="BR-004"]')).toBeTruthy());
    expect(document.querySelector('[data-entry="BR-001"]')).toBeNull();
    expect(document.querySelector('[data-entry="OQ-001"]')).toBeNull();

    fireEvent.click(document.querySelector('[data-filter-group="status"][data-filter="pending"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-entry="BR-003"]')).toBeTruthy());
    expect(document.querySelector('[data-entry="OQ-002"]')).toBeTruthy();
    // 待核实 now covers every pending page, including the newly added BR-002.
    expect(document.querySelector('[data-entry="BR-002"]')).toBeTruthy();
    expect(document.querySelector('[data-entry="BR-004"]')).toBeNull();
  });

  it("jumps an open question to the docs analysis entry for the selected candidate", async () => {
    renderWorkbench();
    await waitForCatalog();

    const entry = await waitFor(() => {
      const node = document.querySelector('[data-entry="OQ-001"]');
      if (!node) throw new Error("OQ card missing");
      return node as HTMLElement;
    });
    expect(entry.querySelector('[data-open-question="true"]') || entry.getAttribute("data-kind")).toBeTruthy();
    fireEvent.click(within(entry).getByRole("button", { name: `跳转分析入口 OQ-001` }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/docs?project=p1&req=MULT-101");
  });

  it("adds and edits entries through the existing doc API with human-only confirmation copy", async () => {
    renderWorkbench();
    await waitForCatalog();
    clickDomain("rule");
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const existing = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    expect(existing.textContent).toContain(RESEARCH_COPY.lockedBadge);
    fireEvent.click(within(existing).getByRole("button", { name: "编辑 BR-001" }));
    expect(screen.getByText(/只由人在此处确认/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entryContentLabel), {
      target: { value: "14 天内可退款" },
    });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entryConditionLabel), {
      target: { value: "已支付" },
    });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entrySave }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const editedWrite = mocks.knowledgeWrites[0]!;
    expect(editedWrite.action).toBe("upsert");
    expect(editedWrite.docId).toBe("doc-br");
    expect(editedWrite.baseRevision).toBe(4);
    const editedEntry = editedWrite.entry as {
      id: string;
      content: string;
      condition: string;
      status: string;
    };
    expect(editedEntry.id).toBe("BR-001");
    expect(editedEntry.content).toBe("14 天内可退款");
    expect(editedEntry.condition).toBe("已支付");
    expect(editedEntry.status).toBe("已确认");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(within(document.querySelector('[data-group="rule"]') as HTMLElement).getByRole("button", { name: RESEARCH_COPY.addEntry }));
    expect((screen.getByLabelText(RESEARCH_COPY.knowledgeIdLabel) as HTMLInputElement).value).toBe("BR-002");
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entryTitleLabel), { target: { value: "退款流程" } });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entryContentLabel), { target: { value: "先审核后退款" } });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entrySourceLabel), { target: { value: "MAT-001" } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entrySave }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(2));
    const createdEntry = mocks.knowledgeWrites[1]!.entry as {
      id: string;
      title: string;
      source: string;
      relatedRequirements: string[];
    };
    expect(createdEntry.id).toBe("BR-002");
    expect(createdEntry.title).toBe("退款流程");
    expect(createdEntry.source).toBe("MAT-001");
    expect(createdEntry.relatedRequirements).toEqual([]);
  });

  it("toggles the graph view and locks/unlocks an entry through the doc API", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.viewGraph }));
    await waitFor(() => expect(document.querySelector("[data-graph-view]")).toBeTruthy());
    expect(document.querySelector('[data-graph-node="BR-001"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.viewCards }));

    // BR-001 arrives 已确认, so the action is to unlock it.
    const br = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    fireEvent.click(within(br).getByRole("button", { name: RESEARCH_COPY.unlockAction }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const saved = mocks.knowledgeWrites[0]!;
    expect(saved.action).toBe("unconfirm");
    expect(saved.entryId).toBe("BR-001");
    expect(saved.docId).toBe("doc-br");
    expect(saved.baseRevision).toBe(4);
  });

  it("exports the confirmation sheet and pushes only locked assets", async () => {
    renderWorkbench();
    await waitForCatalog();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.toolbarMore }));
    fireEvent.click(screen.getByRole("menuitem", { name: RESEARCH_COPY.exportSheet }));
    await waitFor(() => expect(mocks.sheetCalls).toEqual([{ lockedOnly: false }]));
    expect(
      await screen.findByText(RESEARCH_COPY.exportSheetReady("项目一 调研确认单")),
    ).toBeTruthy();
    const exportLink = await screen.findByRole("link", {
      name: RESEARCH_COPY.sheetDocOpen("项目一 调研确认单"),
    });
    expect(exportLink.getAttribute("href")).toBe("/acme/docs/doc-sheet");
    fireEvent.click(exportLink);
    expect(mocks.push).toHaveBeenCalledWith("/acme/docs/doc-sheet");

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.toolbarMore }));
    fireEvent.click(screen.getByRole("menuitem", { name: RESEARCH_COPY.lockAndPush }));
    await waitFor(() => expect(mocks.sheetCalls).toEqual([{ lockedOnly: false }, { lockedOnly: true }]));
    expect(
      await screen.findByText(
        RESEARCH_COPY.lockAndPushDone(1, "项目一 已锁定调研确认单"),
      ),
    ).toBeTruthy();
    const lockedLink = await screen.findByRole("link", {
      name: RESEARCH_COPY.sheetDocOpen("项目一 已锁定调研确认单"),
    });
    expect(lockedLink.getAttribute("href")).toBe("/acme/docs/doc-sheet");
    expect(mocks.createDoc).not.toHaveBeenCalled();
  });

  it("shows an explicit error and no document link when generating the confirmation sheet fails", async () => {
    renderWorkbench();
    await waitForCatalog();
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path.endsWith("/knowledge-base/confirmation-sheets")) throw new Error("归档服务不可用");
      return baseRequest(path, init);
    });

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.toolbarMore }));
    fireEvent.click(screen.getByRole("menuitem", { name: RESEARCH_COPY.exportSheet }));
    expect(await screen.findByText("归档服务不可用")).toBeTruthy();
    expect(document.querySelector("[data-sheet-doc-link]")).toBeNull();
  });

  it("creates an open question from the conflict filter through the server write endpoint", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')).toBeTruthy());
    clickDomain("conflict");
    expect(await screen.findByText(RESEARCH_COPY.filterEmpty)).toBeTruthy();
    const center = screen.getByRole("region", { name: RESEARCH_COPY.overviewTitle });
    fireEvent.click(within(center).getByRole("button", { name: RESEARCH_COPY.addOpenQuestion }));
    expect((screen.getByLabelText(RESEARCH_COPY.knowledgeIdLabel) as HTMLInputElement).value).toBe("OQ-002");
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entryTitleLabel), { target: { value: "导出格式" } });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entryContentLabel), { target: { value: "导出格式待确认" } });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.entrySourceLabel), { target: { value: "MAT-001" } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entrySave }));

    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.categoryKey).toBe("open_question");
    expect(write.docId).toBe("doc-oq");
    expect(write.action).toBe("upsert");
    expect((write.entry as { id: string; title: string; status: string }).id).toBe("OQ-002");
    expect((write.entry as { title: string }).title).toBe("导出格式");
    expect((write.entry as { status: string }).status).toBe("待确认");
  });

  it("arbitrates a conflict through the server action without appending to 内容", async () => {
    mocks.changesEntries = {
      "OQ-001": entryChange("conflict", { previous: OQ_PREVIOUS_SNAPSHOT }),
    };
    renderWorkbench();
    await waitForCatalog();
    const oq = await waitFor(() => {
      const node = document.querySelector('[data-entry="OQ-001"]') as HTMLElement | null;
      if (!node || node.getAttribute("data-kind") !== "conflict") throw new Error("conflict card missing");
      return node;
    });

    fireEvent.click(within(oq).getByRole("button", { name: RESEARCH_COPY.conflictMerge }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.action).toBe("arbitrate");
    expect(write.entryId).toBe("OQ-001");
    expect(write.decision).toBe(RESEARCH_COPY.conflictMerge);
    expect(write.entry).toBeUndefined();
    expect(String(write.message)).toContain("裁决冲突 OQ-001");
  });
});

describe("ResearchWorkbench material intake (drop box)", () => {
  it("archives a pasted note as a new MAT-NNN material doc and starts knowledge extraction", async () => {
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.title).toBe("MAT-002 门店每周一补货");
    expect(created.folderId).toBe("f-materials");
    expect(created.content).toContain("- 素材类型：访谈纪要");
    expect(created.content).toContain("- 来源：随手记");
    expect(created.content).toContain("## 可检索文本\n\n门店每周一补货。");
    expect(await screen.findByText("已归档 MAT-002，画布已刷新。")).toBeTruthy();
    await waitFor(() => {
      const bodies = knowledgeDraftRequestBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toEqual({ projectId: "p1", materialId: "MAT-002" });
    });
    expect(await screen.findByText(RESEARCH_COPY.materialExtractEmpty)).toBeTruthy();
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("auto-extracts knowledge after a pasted note is archived into the review queue", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "每周补货", content: "门店每周一补货。", source: "MAT-002" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(knowledgeDraftRequestBodies()).toHaveLength(1));
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(mocks.knowledgeWrites).toHaveLength(0);
    const card = document.querySelector("[data-review-card]") as HTMLElement;
    expect(card.getAttribute("data-review-kind")).toBe("new");
    expect(card.textContent).toContain(RESEARCH_COPY.review.targetNew("业务规则", "每周补货"));
    expect(await screen.findByText(RESEARCH_COPY.review.toastExtracted(1, 1))).toBeTruthy();
  });

  it("reads plain-text attachments into searchable text and auto-extracts on delivery", async () => {
    mocks.uploadFile.mockImplementation(async (file: File) => ({
      id: `att-${file.name}`,
      filename: file.name,
      url: `https://files/${file.name}`,
      markdown_url: `/api/attachments/att-${file.name}/download`,
    }));
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: {
        files: [new File(["# 操作手册\n\n门店每周一补货。"], "新人上手操作手册.md", { type: "text/markdown" })],
      },
    });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.content).toContain("## 可检索文本\n\n# 操作手册\n\n门店每周一补货。");
    expect(created.content).toContain("- [新人上手操作手册.md](/api/attachments/att-新人上手操作手册.md/download)");
    await waitFor(() => {
      const bodies = knowledgeDraftRequestBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toEqual({ projectId: "p1", materialId: "MAT-002" });
    });
    expect(screen.queryByText(RESEARCH_COPY.dropDoneNeedsText("MAT-002"))).toBeNull();
  });

  it("extracts text from a delivered Word attachment and auto-extracts knowledge", async () => {
    mocks.uploadFile.mockImplementation(async (file: File) => ({
      id: "att-docx",
      filename: file.name,
      url: `https://files/${file.name}`,
      markdown_url: "/api/attachments/att-docx/download",
    }));
    mocks.attachmentTexts.set("att-docx", "液压支架设计计算引擎梳理正文");
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: {
        files: [
          new File(["binary"], "液压支架设计计算引擎梳理.docx", {
            type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          }),
        ],
      },
    });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.content).toContain("## 可检索文本\n\n液压支架设计计算引擎梳理正文");
    expect(created.content).toContain("- [液压支架设计计算引擎梳理.docx](/api/attachments/att-docx/download)");
    await waitFor(() => {
      const bodies = knowledgeDraftRequestBodies();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toEqual({ projectId: "p1", materialId: "MAT-002" });
    });
    expect(screen.queryByText(RESEARCH_COPY.dropDoneNeedsText("MAT-002"))).toBeNull();
  });

  it("rejects files over the 100 MB upload limit before calling the API", async () => {
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [fileWithSize("模板.pdf", 100 * 1024 * 1024 + 1)] },
    });
    expect(within(dropBox).getByText(`${RESEARCH_COPY.dropFailed}${RESEARCH_COPY.uploadFileTooLarge("模板.pdf")}`)).toBeTruthy();

    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));
    expect(mocks.uploadFile).not.toHaveBeenCalled();
    expect(mocks.createDoc).not.toHaveBeenCalled();
  });

  it("stages multiple picked or dropped files, removes one, and appends the rest", async () => {
    mocks.uploadFile.mockImplementation(async (file: File) => ({
      id: `att-${file.name}`,
      filename: file.name,
      url: `https://files/${file.name}`,
    }));
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: {
        files: [
          new File(["a"], "访谈一.pdf", { type: "application/pdf" }),
          new File(["b"], "白板.png", { type: "image/png" }),
        ],
      },
    });
    fireEvent.drop(dropBox, {
      dataTransfer: { files: [new File(["c"], "现场照片.jpg", { type: "image/jpeg" })] },
    });
    expect(within(dropBox).getByText("访谈一.pdf")).toBeTruthy();
    expect(within(dropBox).getByText("白板.png")).toBeTruthy();
    expect(within(dropBox).getByText("现场照片.jpg")).toBeTruthy();

    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.attachRemove("访谈一.pdf") }));
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.attachRemove("现场照片.jpg") }));
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFile).toHaveBeenCalledTimes(1);
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.title).toBe("MAT-002 白板");
    expect(created.content).toContain("- [白板.png](https://files/白板.png)");
    expect(created.content).not.toContain("访谈一.pdf");
    expect(created.content).not.toContain("现场照片.jpg");
  });

  it("opens material delivery from the persistent left button and restores it after closing", async () => {
    renderWorkbench();
    await waitForCatalog();

    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();
    const openButton = document.querySelector("[data-deliver-open]") as HTMLElement;
    expect(openButton.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(openButton);
    expect(openButton.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["a"], "访谈一.pdf", { type: "application/pdf" })] },
    });

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    expect(openButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();

    fireEvent.click(openButton);
    const restored = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect((within(restored).getByLabelText(RESEARCH_COPY.dropNoteLabel) as HTMLTextAreaElement).value).toBe("门店每周一补货。");
    expect(within(restored).getByText("访谈一.pdf")).toBeTruthy();
  });

  it("keeps the delivery form out of the unified Agent rail and opens evidence in a temporary drawer", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(within(panel).getByRole("button", { name: RESEARCH_COPY.deliverOpen })).toBeTruthy();
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();
    expect(within(panel).queryByRole("button", { name: RESEARCH_COPY.rightViewAssistant })).toBeNull();
    expect(within(panel).queryByRole("button", { name: RESEARCH_COPY.rightViewEvidence })).toBeNull();
    expect(within(panel).getByRole("region", { name: RESEARCH_COPY.agentRailTitle })).toBeTruthy();
    expect(within(panel).queryByRole("region", { name: RESEARCH_COPY.gapRadarTitle })).toBeNull();

    const br = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    fireEvent.click(within(br).getByRole("button", { name: RESEARCH_COPY.evidenceDrawerOpen("BR-001") }));
    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(drawer.querySelector('[data-evidence-material="MAT-001"]')).toBeTruthy();
    expect(await within(drawer).findByText("客户希望支持导出。")).toBeTruthy();
    expect(await within(drawer).findByRole("link", { name: "访谈.pdf" })).toBeTruthy();

    fireEvent.click(within(drawer).getByRole("button", { name: RESEARCH_COPY.evidenceDrawerBack }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle })).toBeNull());
    expect(within(panel).getByRole("region", { name: RESEARCH_COPY.agentRailTitle })).toBeTruthy();
    expect(within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel)).toBeTruthy();
  });

  it("uses one delivery name across copy and removes legacy labels", () => {
    const serialized = JSON.stringify(RESEARCH_COPY);
    expect(serialized).not.toContain("统一素材投递");
    expect(serialized).not.toContain("投递与追问");
    expect(RESEARCH_COPY.dropTitle).toBe(RESEARCH_COPY.deliverOpen);
    expect(RESEARCH_COPY.emptyDropHint).toContain(RESEARCH_COPY.emptyDropCta);
    expect(RESEARCH_COPY.navMaterialsEmpty).toBe("暂无素材");
  });
});

describe("ResearchWorkbench delivery panel readability", () => {
  it("shows a complete placeholder in a taller auto-growing textarea without internal scrolling", async () => {
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    const textarea = within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel) as HTMLTextAreaElement;
    expect(textarea.getAttribute("placeholder")).toBe(RESEARCH_COPY.dropPlaceholder);
    expect(RESEARCH_COPY.dropPlaceholder.length).toBeLessThanOrEqual(16);
    expect(textarea.rows).toBe(3);
    expect(textarea.className).toContain("overflow-hidden");
    expect(textarea.className).toContain("min-h-20");
    expect(textarea.className).not.toContain("overflow-y-auto");

    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 120 });
    fireEvent.change(textarea, { target: { value: "第一行\n第二行\n第三行\n第四行" } });
    expect(textarea.style.height).toBe("120px");
  });

  it("defers the empty-content error until submit and clears it on input or attachment", async () => {
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(within(dropBox).queryByRole("alert")).toBeNull();
    expect(within(dropBox).queryByText(RESEARCH_COPY.dropQuestionRequired)).toBeNull();

    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));
    expect(within(dropBox).getByRole("alert").textContent).toContain(RESEARCH_COPY.dropQuestionRequired);

    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    expect(within(dropBox).queryByRole("alert")).toBeNull();

    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "" } });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));
    expect(within(dropBox).getByRole("alert").textContent).toContain(RESEARCH_COPY.dropQuestionRequired);

    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["a"], "访谈一.pdf", { type: "application/pdf" })] },
    });
    expect(within(dropBox).queryByRole("alert")).toBeNull();
  });

  it("renders one unified delivery form with title, note and attachments instead of mode tabs", async () => {
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(dropBox.querySelector("[data-drop-mode]")).toBeNull();
    expect(dropBox.querySelector("[data-drop-zone]")).toBeNull();
    expect(within(dropBox).getByText(RESEARCH_COPY.dropHint)).toBeTruthy();
    expect(within(dropBox).getByLabelText(RESEARCH_COPY.dropTitleLabel)).toBeTruthy();
    expect((within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel) as HTMLTextAreaElement).getAttribute("placeholder")).toBe(
      RESEARCH_COPY.dropPlaceholder,
    );

    const attachButton = within(dropBox).getByRole("button", { name: RESEARCH_COPY.attachFiles });
    expect(attachButton.id).toBe("research-drop-attachment");
    expect(attachButton.getAttribute("data-variant")).toBe("outline");
    expect(attachButton.className).toContain("text-foreground");
  });

  it("delivers a file together with an optional title in one step", async () => {
    mocks.uploadFile.mockImplementation(async (file: File) => ({
      id: `att-${file.name}`,
      filename: file.name,
      url: `https://files/${file.name}`,
    }));
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropTitleLabel), {
      target: { value: "客户访谈记录" },
    });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["a"], "访谈一.pdf", { type: "application/pdf" })] },
    });
    expect(within(dropBox).getByText("访谈一.pdf")).toBeTruthy();
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.title).toBe("MAT-002 客户访谈记录");
    expect(created.content).toContain("- [访谈一.pdf](https://files/访谈一.pdf)");
  });

  it("keeps the same unified form when delivery is opened for file upload", async () => {
    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();
    await openZoneFromRail("materials");

    const center = document.querySelector("[data-materials-zone]") as HTMLElement;
    fireEvent.click(within(center).getByRole("button", { name: RESEARCH_COPY.coldStartUploadTitle }));
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-attachment")));
    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(dropBox.querySelector("[data-drop-mode]")).toBeNull();
    expect(within(dropBox).getByLabelText(RESEARCH_COPY.dropTitleLabel)).toBeTruthy();
    expect(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel)).toBeTruthy();
  });
});

describe("ResearchWorkbench rail width constraints", () => {
  it("keeps the left rail header, deliver panel and center column inside shrinkable tracks", async () => {
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const grid = document.querySelector("[data-workbench-grid]") as HTMLElement;
    expect(grid.className).toContain("min-w-0");
    const rail = document.querySelector("[data-zone-rail]") as HTMLElement;
    expect(rail.className).toContain("min-w-0");
    expect(rail.className).toContain("max-w-full");

    const panel = document.getElementById("research-deliver-panel") as HTMLElement;
    expect(panel.className).toContain("min-w-0");
    expect(panel.className).toContain("grid-cols-1");
    expect(panel.className).toContain("sm:max-w-[480px]");
    expect(rail.contains(panel)).toBe(false);

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(dropBox.className).toContain("min-w-0");
    expect(dropBox.className).toContain("grid-cols-1");
    const hint = dropBox.querySelector("[data-drop-hint]") as HTMLElement;
    expect(hint.className).toContain("min-w-0");
    expect(hint.className).toContain("break-words");

    const actions = dropBox.querySelector("[data-drop-actions]") as HTMLElement;
    expect(actions.className).toContain("min-w-0");
    expect(actions.className).toContain("flex-wrap");
    const submit = within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend });
    expect(submit.className).toContain("shrink-0");
    const textarea = within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel);
    expect(textarea.className).toContain("min-w-0");

    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: {
        files: [
          new File(["a"], "一个非常非常长的文件名用于验证投递面板不会横向撑破左栏宽度.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });
    const staged = dropBox.querySelector("ul") as HTMLElement;
    expect(staged.className).toContain("min-w-0");
    expect(staged.className).toContain("max-w-full");
    const chip = within(staged).getByText(/一个非常非常长的文件名/);
    expect(chip.className).toContain("break-all");

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    await waitFor(() => expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull());

    clickMaterial("MAT-001");
    await waitFor(() =>
      expect(document.querySelector('[data-surface="card"][aria-label="' + RESEARCH_COPY.materialDetailTitle + '"]')).toBeTruthy(),
    );
    const center = document.querySelector("[data-materials-zone]") as HTMLElement;
    expect(center.className).toContain("min-w-0");
    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(detail.className).toContain("min-w-0");
    const detailTitle = detail.querySelector("h3") as HTMLElement;
    expect(detailTitle.className).toContain("break-words");
    expect(detailTitle.className).toContain("min-w-0");
  });
});

describe("ResearchWorkbench output zone", () => {
  it("lists the candidate slice, shows requirement detail and jumps to the docs analysis", async () => {
    renderWorkbench();
    await waitForCatalog();
    clickDomain("output");

    const row = await waitFor(() => {
      const node = document.querySelector('[data-requirement="MULT-101"]');
      if (!node) throw new Error("candidate row missing");
      return node as HTMLElement;
    });
    fireEvent.click(row);
    const detail = document.querySelector('[data-requirement-detail="MULT-101"]') as HTMLElement;
    expect(detail).toBeTruthy();
    expect(detail.querySelector('[data-evidence-ref="MAT-001#p-01"]')).toBeTruthy();
    expect(detail.textContent).toContain("客户访谈 · p-01");
    expect(detail.textContent).toContain("BR-001");
    fireEvent.click(
      within(detail.parentElement as HTMLElement).getByRole("button", { name: RESEARCH_COPY.candidateAnalyze }),
    );
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/docs?project=p1&req=MULT-101");
  });

  it("shows evidence, description summary, role-based confirmer and jump links in the list", async () => {
    mocks.search = "project=p1&zone=requirements";
    const confirmed = {
      ...CANDIDATE,
      id: "MULT-102",
      title: "拣货波次",
      priority: "必达",
      description: [
        "拣货按 20～30 单一个波次批量处理",
        "",
        "## 来源追溯",
        "",
        "- 来源：客户",
        "- 素材：MAT-001",
        "",
        "## 确认记录",
        "",
        "- 2026-12-25 10:05 · 客户 · 李四 · 口径已核对",
      ].join("\n"),
      properties: {
        "prop-req-state": "opt-state-confirmed",
        "prop-confirmer": "opt-confirmer-customer",
      },
    } as WorkbenchRequirement;
    renderWorkbench({ candidates: [CANDIDATE, confirmed], selected: null });
    await waitForCatalog();

    const header = document.querySelector("[data-output-header]") as HTMLElement;
    expect(header.querySelector("[data-requirement-count-summary]")?.textContent).toBe(
      "2 条 · 已确认 1 · 候选 1",
    );
    const table = document.querySelector("[data-candidate-table]") as HTMLElement;
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(headers).toEqual([
      RESEARCH_COPY.requirementColId,
      RESEARCH_COPY.requirementColTitle,
      RESEARCH_COPY.requirementColEvidence,
      RESEARCH_COPY.requirementColPriority,
      RESEARCH_COPY.requirementColStatus,
      RESEARCH_COPY.requirementColConfirmer,
      "",
    ]);

    const firstRow = document.querySelector('[data-requirement="MULT-101"]') as HTMLElement;
    expect(firstRow.querySelector("[data-requirement-summary-line]")?.textContent).toBe(
      "门店报表导出需求",
    );
    expect(
      firstRow.querySelector("[data-requirement-evidence]")?.getAttribute("data-requirement-evidence"),
    ).toBe("MAT-001#p-01");
    expect(firstRow.querySelector("[data-requirement-evidence]")?.textContent).toBe(
      `客户访谈 · ${RESEARCH_COPY.evidence.paragraphPosition(1)}`,
    );
    expect(
      firstRow.querySelector("[data-requirement-confirmer-label]")?.getAttribute(
        "data-requirement-confirmer-label",
      ),
    ).toBe("—");
    expect(firstRow.textContent).toContain("—");

    const secondRow = document.querySelector('[data-requirement="MULT-102"]') as HTMLElement;
    expect(secondRow.querySelector("[data-requirement-summary-line]")?.textContent).toBe(
      "拣货按 20～30 单一个波次批量处理",
    );
    expect(
      secondRow.querySelector("[data-requirement-confirmer-label]")?.textContent,
    ).toBe("客户：李四");

    const evidenceTrigger = firstRow.querySelector("[data-requirement-evidence]") as HTMLElement;
    const pushCallsBefore = mocks.push.mock.calls.length;
    fireEvent.keyDown(evidenceTrigger, { key: "Shift" });
    fireEvent.keyDown(evidenceTrigger, { key: "Tab" });
    fireEvent.keyDown(evidenceTrigger, { key: "Escape" });
    expect(mocks.push.mock.calls.length).toBe(pushCallsBefore);
    fireEvent.click(evidenceTrigger);
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&zone=materials&material=MAT-001&anchor=p-01",
    );
  });

  it("opens the whole material from the list evidence when no paragraph ref is present", async () => {
    mocks.search = "project=p1&zone=requirements";
    const whole = {
      ...CANDIDATE,
      id: "MULT-103",
      description: "整体素材引用\n\n## 来源追溯\n\n- 素材：MAT-001",
    } as WorkbenchRequirement;
    renderWorkbench({ candidates: [whole], selected: null });
    await waitForCatalog();
    const row = await waitFor(() => {
      const node = document.querySelector('[data-requirement="MULT-103"]');
      if (!node) throw new Error("candidate row missing");
      return node as HTMLElement;
    });
    const trigger = row.querySelector("[data-requirement-evidence]") as HTMLElement;
    expect(trigger.getAttribute("data-requirement-evidence")).toBe("MAT-001");
    expect(trigger.textContent).toBe("客户访谈");
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(document.querySelector('[data-surface="card"]')).toBeTruthy(),
    );
  });

  it("opens the spec dialog from requirement detail with the current requirement preselected", async () => {
    const pendingCandidate: WorkbenchRequirement = {
      ...CANDIDATE,
      id: "MULT-103",
      issueId: "issue-MULT-103",
      title: "发票导出",
      properties: { "prop-req-state": "opt-state-pending" },
    };
    renderWorkbench({
      candidates: [pendingCandidate],
      selected: pendingCandidate,
      projectRequirements: [pendingCandidate],
    });
    await waitForCatalog();
    clickDomain("output");

    const detail = await waitFor(() => {
      const node = document.querySelector('[data-requirement-detail="MULT-103"]');
      if (!node) throw new Error("requirement detail missing");
      return node as HTMLElement;
    });
    const generate = detail.querySelector("[data-requirement-generate-spec]") as HTMLElement;
    expect(generate).toBeTruthy();
    fireEvent.click(generate);
    expect(document.querySelector("[data-spec-gen-dialog]")).toBeTruthy();
    const checkbox = screen.getByRole("checkbox", { name: "MULT-103 发票导出" });
    expect((checkbox as HTMLElement).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(document.querySelector("[data-spec-gen-cancel]") as HTMLElement);
    fireEvent.click(detail.querySelector("[data-requirement-view-deliverables]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector("[data-research-deliverable-spec]")).toBeTruthy(),
    );
  });

  it("creates a candidate requirement with 需求 label, project ownership and source trace", async () => {
    const { onChanged } = renderWorkbench({ selected: null });
    await waitForCatalog();
    clickDomain("output");
    await waitFor(() => expect(document.querySelector('[data-requirement="MULT-101"]')).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.newCandidate }));
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateTitleLabel), {
      target: { value: "新候选需求" },
    });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateDescriptionLabel), {
      target: { value: "支持导出报表" },
    });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateSourceLabel), {
      target: { value: "用户反馈" },
    });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateTraceFeedbackLabel), {
      target: { value: "客户群反馈" },
    });
    const createForm = screen.getByRole("form", { name: RESEARCH_COPY.newCandidate });
    fireEvent.click(await within(createForm).findByRole("checkbox", { name: /MAT-001/ }));
    fireEvent.click(within(createForm).getByRole("checkbox", { name: /BR-001/ }));
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));

    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const created = mocks.createIssue.mock.calls[0]![0] as {
      title: string;
      project_id: string;
      status: string;
      label_ids: string[];
      properties: Record<string, string>;
      description: string;
    };
    expect(created.title).toBe("新候选需求");
    expect(created.project_id).toBe("p1");
    expect(created.status).toBe("station_1");
    expect(created.label_ids).toEqual(["label-req", "label-src-用户反馈"]);
    expect(created.properties["prop-req-type"]).toBe("opt-standard");
    expect(created.properties["prop-start"]).toBe("opt-research");
    expect(created.properties["prop-level"]).toBe("opt-l0");
    expect(created.description).toContain("支持导出报表");
    expect(created.description).toContain("## 来源追溯");
    expect(created.description).toContain("- 来源：用户反馈");
    expect(created.description).toContain("- 素材：MAT-001");
    expect(created.description).toContain("- 知识条目：BR-001");
    expect(created.description).toContain("- 外部反馈：客户群反馈");
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText("已创建 Epic MULT-102")).toBeTruthy();
  });
});

describe("ResearchWorkbench requirement layer", () => {
  function requirementRow(overrides: Partial<WorkbenchRequirement> = {}): WorkbenchRequirement {
    return { ...CANDIDATE, ...overrides } as WorkbenchRequirement;
  }

  it("switches between list and board and mirrors reqView onto the URL", async () => {
    mocks.search = "project=p1&zone=requirements";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-candidate-table]")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementViewBoard }));
    await waitFor(() => expect(document.querySelector("[data-requirement-board]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=requirements&reqView=board",
    );

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementViewList }));
    await waitFor(() => expect(document.querySelector("[data-candidate-table]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=requirements",
    );
  });

  it("restores the board view and selected requirement from the deep link", async () => {
    mocks.search = "project=p1&zone=requirements&reqView=board&req=MULT-101";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-requirement-board]")).toBeTruthy());
    expect(document.querySelector('[data-board-card="MULT-101"]')?.getAttribute("data-selected")).toBe(
      "true",
    );
    expect(document.querySelector('[data-requirement-detail="MULT-101"]')).toBeTruthy();
  });

  it("filters by state, priority and confirmer and resets when the project changes", async () => {
    mocks.search = "project=p1&zone=requirements";
    const other = requirementRow({
      id: "MULT-102",
      title: "退货规则",
      priority: "必达",
      properties: {
        "prop-req-state": "opt-state-confirmed",
        "prop-confirmer": "opt-confirmer-customer",
      },
    });
    const { rerenderWith } = renderWorkbench({ candidates: [CANDIDATE, other], selected: null });
    await waitForCatalog();
    await waitFor(() => expect(document.querySelectorAll("[data-requirement]")).toHaveLength(2));

    const stateSelect = screen.getByLabelText(RESEARCH_COPY.requirementFilterState) as HTMLSelectElement;
    fireEvent.change(stateSelect, { target: { value: "已确认" } });
    await waitFor(() => expect(document.querySelectorAll("[data-requirement]")).toHaveLength(1));
    expect(document.querySelector('[data-requirement="MULT-102"]')).toBeTruthy();

    fireEvent.change(stateSelect, { target: { value: "all" } });
    const prioritySelect = screen.getByLabelText(RESEARCH_COPY.requirementFilterPriority) as HTMLSelectElement;
    fireEvent.change(prioritySelect, { target: { value: "必达" } });
    await waitFor(() => expect(document.querySelectorAll("[data-requirement]")).toHaveLength(1));
    expect(document.querySelector('[data-requirement="MULT-102"]')).toBeTruthy();

    fireEvent.change(prioritySelect, { target: { value: "all" } });
    const confirmerSelect = screen.getByLabelText(RESEARCH_COPY.requirementFilterConfirmer) as HTMLSelectElement;
    fireEvent.change(confirmerSelect, { target: { value: "客户" } });
    await waitFor(() => expect(document.querySelectorAll("[data-requirement]")).toHaveLength(1));
    expect(document.querySelector('[data-requirement="MULT-102"]')).toBeTruthy();

    rerenderWith({ project: { ...PROJECT, id: "p2", title: "项目二" } });
    await waitFor(() =>
      expect(
        (screen.getByLabelText(RESEARCH_COPY.requirementFilterConfirmer) as HTMLSelectElement).value,
      ).toBe("all"),
    );
  });

  it("writes a state transition through the detail panel and refreshes", async () => {
    mocks.search = "project=p1&zone=requirements";
    const { onChanged } = renderWorkbench();
    await waitForCatalog();
    fireEvent.click(await screen.findByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("待确认") }));
    await waitFor(() => expect(mocks.updateIssue).toHaveBeenCalledTimes(1));

    const payload = mocks.updateIssue.mock.calls[0]![0] as {
      id: string;
      description: string;
      description_base: string;
    };
    expect(payload.id).toBe("issue-1");
    expect(payload.description_base).toBe(CANDIDATE.description);
    expect(payload.description).toContain("## 需求变更记录");
    expect(payload.description).toContain("状态：候选 → 待确认");
    await waitFor(() => expect(mocks.batchUpdateIssues).toHaveBeenCalledTimes(1));
    expect(mocks.batchUpdateIssues.mock.calls[0]).toEqual([
      ["issue-1"],
      {},
      { properties: { set: { "prop-req-state": "opt-state-pending" } } },
    ]);
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText(RESEARCH_COPY.requirementTransitionDone("待确认"))).toBeTruthy();
  });

  it("requires a confirmer name and writes the confirmation record plus confirmer property", async () => {
    mocks.search = "project=p1&zone=requirements";
    const pending = requirementRow({ properties: { "prop-req-state": "opt-state-pending" } });
    renderWorkbench({ candidates: [pending], selected: pending });
    await waitForCatalog();
    fireEvent.click(await screen.findByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("已确认") }));
    const form = await screen.findByRole("form", { name: RESEARCH_COPY.requirementConfirmTitle });
    const submit = within(form).getByRole("button", { name: RESEARCH_COPY.requirementConfirmSubmit });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.requirementConfirmName), {
      target: { value: "李四" },
    });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.requirementConfirmNote), {
      target: { value: "口径已核对" },
    });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.updateIssue).toHaveBeenCalledTimes(1));

    const payload = mocks.updateIssue.mock.calls[0]![0] as { description: string };
    expect(payload.description).toContain("## 确认记录");
    expect(payload.description).toContain("· 客户 · 李四 · 口径已核对");
    expect(payload.description).toContain("状态：待确认 → 已确认");
    await waitFor(() => expect(mocks.batchUpdateIssues).toHaveBeenCalledTimes(1));
    expect(mocks.batchUpdateIssues.mock.calls[0]).toEqual([
      ["issue-1"],
      {},
      {
        properties: {
          set: {
            "prop-req-state": "opt-state-confirmed",
            "prop-confirmer": "opt-confirmer-customer",
          },
        },
      },
    ]);
  });

  it("edits the AS-IS section and writes the fixed section plus change log", async () => {
    mocks.search = "project=p1&zone=requirements";
    renderWorkbench();
    await waitForCatalog();
    fireEvent.click(
      await screen.findByRole("button", {
        name: RESEARCH_COPY.requirementEditLabel("现状（AS-IS）"),
      }),
    );
    const textarea = screen.getByLabelText("现状（AS-IS）", { selector: "textarea" });
    fireEvent.change(textarea, { target: { value: "每月手工盘点" } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementSaveSection }));
    await waitFor(() => expect(mocks.updateIssue).toHaveBeenCalledTimes(1));

    const payload = mocks.updateIssue.mock.calls[0]![0] as { description: string };
    expect(payload.description).toContain("## 现状（AS-IS）\n\n每月手工盘点");
    expect(payload.description).toContain("修改了 现状（AS-IS）");
    expect(mocks.batchUpdateIssues).not.toHaveBeenCalled();
  });

  it("shows the free description in the detail panel and edits it with a change log row", async () => {
    mocks.search = "project=p1&zone=requirements";
    renderWorkbench();
    await waitForCatalog();
    const summary = await waitFor(() => {
      const node = document.querySelector("[data-requirement-summary]");
      if (!node) throw new Error("summary missing");
      return node as HTMLElement;
    });
    expect(summary.textContent).toBe("门店报表导出需求");

    fireEvent.click(
      screen.getByRole("button", {
        name: RESEARCH_COPY.requirementEditLabel(RESEARCH_COPY.requirementDetailDescription),
      }),
    );
    const textarea = screen.getByLabelText(RESEARCH_COPY.requirementDetailDescription, {
      selector: "textarea",
    });
    fireEvent.change(textarea, { target: { value: "门店报表导出需求，含多门店汇总" } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementSaveSection }));
    await waitFor(() => expect(mocks.updateIssue).toHaveBeenCalledTimes(1));

    const payload = mocks.updateIssue.mock.calls[0]![0] as { description: string };
    expect(payload.description).toContain("门店报表导出需求，含多门店汇总");
    expect(payload.description).toContain("## 来源追溯");
    expect(payload.description).toContain("修改了 描述");
    expect(mocks.batchUpdateIssues).not.toHaveBeenCalled();
  });

  it("refreshes and asks to retry when the state property write fails after the description lands", async () => {
    mocks.search = "project=p1&zone=requirements";
    mocks.batchUpdateIssues.mockRejectedValue(new Error("属性接口失败"));
    const { onChanged } = renderWorkbench();
    await waitForCatalog();
    fireEvent.click(await screen.findByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("待确认") }));
    expect(
      await screen.findByText(
        `${RESEARCH_COPY.requirementPropertyWriteFailed}属性接口失败`,
      ),
    ).toBeTruthy();
    expect(mocks.updateIssue).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalled();
  });

  it("follows evidence back links and linked knowledge pages from the requirement detail", async () => {
    mocks.search = "project=p1&zone=requirements";
    renderWorkbench();
    await waitForCatalog();
    const detail = await waitFor(() => {
      const node = document.querySelector('[data-requirement-detail="MULT-101"]');
      if (!node) throw new Error("detail missing");
      return node as HTMLElement;
    });

    fireEvent.click(detail.querySelector('[data-evidence-ref="MAT-001#p-01"]') as HTMLElement);
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&zone=materials&material=MAT-001&anchor=p-01",
    );
    fireEvent.click(within(detail).getByRole("button", { name: /BR-001/ }));
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=knowledge&page=BR-001",
    );
  });

  it("lists linked requirements on the knowledge page and opens one in the requirement zone", async () => {
    mocks.search = "project=p1&zone=knowledge&page=BR-001&filter=all";
    renderWorkbench();
    await waitForCatalog();
    const section = await waitFor(() => {
      const node = document.querySelector("[data-knowledge-linked-requirements]");
      if (!node) throw new Error("linked requirements section missing");
      return node as HTMLElement;
    });
    expect(section.textContent).toContain("MULT-101");
    fireEvent.click(
      within(section).getByRole("button", { name: RESEARCH_COPY.requirementLinkedOpen("MULT-101") }),
    );
    expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=requirements",
    );
  });

  it("surfaces a description conflict and refreshes on 409", async () => {
    mocks.search = "project=p1&zone=requirements";
    mocks.updateIssue.mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 }));
    const { onChanged } = renderWorkbench();
    await waitForCatalog();
    fireEvent.click(await screen.findByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("待确认") }));
    expect(
      await screen.findByText(
        `${RESEARCH_COPY.requirementWriteFailed}${RESEARCH_COPY.requirementWriteConflict}`,
      ),
    ).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
    expect(mocks.batchUpdateIssues).not.toHaveBeenCalled();
  });

  it("prefills paragraph evidence refs when promoting a knowledge entry to a requirement", async () => {
    mocks.search = "project=p1&zone=knowledge&filter=all";
    renderWorkbench({ selected: null });
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    fireEvent.click(
      screen.getByRole("button", { name: `${RESEARCH_COPY.cardCreateCandidate} BR-001` }),
    );
    const createForm = await screen.findByRole("form", { name: RESEARCH_COPY.newCandidate });
    const paragraphOption = createForm.querySelector(
      '[data-evidence-option="MAT-001#p-01"]',
    ) as HTMLElement;
    expect(paragraphOption).toBeTruthy();
    expect((paragraphOption.querySelector("input") as HTMLInputElement).checked).toBe(true);
    expect(createForm.textContent).toContain("MAT-001#p-01");
  });
});

describe("ResearchWorkbench assistant", () => {
  it("asks the project-scoped assistant, records the trace in doc comments and never rewrites knowledge", async () => {
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    await screen.findByRole("link", { name: "访谈.pdf" });

    const panel = assistantPanel();
    fireEvent.change(within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel), {
      target: { value: "这个素材说了什么？" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }));

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/workbench/assistant", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          projectId: "p1",
          intent: "auto",
          message: "这个素材说了什么？",
          context: {
            scope: "preview",
            materialIds: ["MAT-001"],
            previewMaterialId: "MAT-001",
            entryId: "MAT-001",
          },
        }),
      })),
    );
    await waitFor(() => expect(mocks.createDocComment).toHaveBeenCalledTimes(1));
    const [docId, comment] = mocks.createDocComment.mock.calls[0]! as [
      string,
      { content: string; anchorQuote: string },
    ];
    expect(docId).toBe("doc-mat-1");
    expect(comment.content).toContain("【调研追问助手】");
    expect(comment.content).toContain("问：这个素材说了什么？");
    expect(comment.content).toContain("答：客户希望支持导出（MAT-001）。");
    expect(comment.anchorQuote).toBe("MAT-001 客户访谈");
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(await within(panel).findByText("客户希望支持导出（MAT-001）。")).toBeTruthy();
  });

  it("shows an unavailable assistant reply and still records the question trace", async () => {
    mocks.assistantReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    renderWorkbench();
    await waitForCatalog();
    clickDomain("rule");
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    const card = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    fireEvent.click(card.querySelector("button") as HTMLElement);
    // Selecting a knowledge card puts its detail in the right rail; switch back to the assistant tab.
    fireEvent.click(document.querySelector('[data-right-tab="assistant"]') as HTMLElement);

    const panel = assistantPanel();
    fireEvent.change(within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel), {
      target: { value: "退款规则是什么？" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }));

    await waitFor(() => expect(mocks.createDocComment).toHaveBeenCalledTimes(1));
    const [docId, comment] = mocks.createDocComment.mock.calls[0]! as [string, { content: string }];
    expect(docId).toBe("doc-br");
    expect(comment.content).toContain("助手暂时不可用：服务端未配置模型，助手不可用");
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(panel.querySelector("[data-agent-error]")?.textContent).toContain(
        "助手暂时不可用：服务端未配置模型，助手不可用",
      ),
    );
  });
});

describe("ResearchWorkbench review fixes", () => {
  it("guides the empty state to the delivery entry and reopens it after closing", async () => {
    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();
    await openZoneFromRail("materials");
    expect(document.querySelector("[data-materials-zone]")).toBeTruthy();
    expect(screen.getAllByText(RESEARCH_COPY.emptyDropTitle).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: RESEARCH_COPY.exportSheet })).toBeNull();
    expect(screen.queryByRole("button", { name: RESEARCH_COPY.lockAndPush })).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.emptyDropCta }));
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    expect(screen.getByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.emptyDropCta }));
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    expect(screen.getByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
  });

  it("renders cold-start entries without a sample extraction preview and focuses the matching delivery field", async () => {
    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();
    await openZoneFromRail("materials");

    const center = document.querySelector("[data-coldstart]") as HTMLElement;
    const uploadEntry = within(center).getByRole("button", { name: RESEARCH_COPY.coldStartUploadTitle });
    const pasteEntry = within(center).getByRole("button", { name: RESEARCH_COPY.coldStartPasteTitle });
    const importEntry = within(center).getByRole("button", { name: RESEARCH_COPY.coldStartImportTitle });
    const resourceEntry = within(center).getByRole("button", { name: RESEARCH_COPY.coldStartResourceImportTitle });
    expect(uploadEntry).toBeTruthy();
    expect(pasteEntry).toBeTruthy();
    expect(importEntry).toBeTruthy();
    expect(resourceEntry).toBeTruthy();
    expect(center.querySelectorAll("[data-coldstart-entry]")).toHaveLength(4);
    expect(center.querySelector("[data-coldstart] svg")).toBeNull();
    expect(
      within(center.parentElement as HTMLElement).getByRole("button", { name: RESEARCH_COPY.emptyDropCta }),
    ).toBeTruthy();

    expect(center.querySelector("[data-coldstart-preview]")).toBeNull();
    expect(center.querySelector("[data-coldstart-sample]")).toBeNull();
    expect(center.textContent).not.toContain("抽取效果示意");
    expect(center.textContent).not.toContain("示例");
    expect(center.textContent).not.toContain("客户现场");
    expect(center.textContent).not.toContain("客户访谈纪要");
    expect(center.textContent).not.toContain("RULE / FLOW / MOD");

    const requestCount = mocks.request.mock.calls.length;
    fireEvent.click(uploadEntry);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-attachment")));
    expect(screen.getByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));

    fireEvent.click(pasteEntry);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    fireEvent.click(importEntry);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-attachment")));
    expect(mocks.request.mock.calls.length).toBe(requestCount);

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    fireEvent.click(resourceEntry);
    await waitFor(() => expect(document.querySelector("[data-import-dialog]")).toBeTruthy());
    await waitFor(() => expect(document.querySelector("[data-import-no-resources]")).toBeTruthy());
    expect(mocks.request.mock.calls.length).toBe(requestCount + 1);
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.importResourceClose }));
    await waitFor(() => expect(document.querySelector("[data-import-dialog]")).toBeNull());
  });

  it("uses plain task-focused assistant copy without AI jargon or emoji", async () => {
    expect(RESEARCH_COPY.agentRailTitle).toBe("调研助手");
    expect(RESEARCH_COPY.agentLabel).toBe(RESEARCH_COPY.agentRailTitle);
    const visibleCopy = [
      RESEARCH_COPY.agentRailHint,
      RESEARCH_COPY.agentInputLabel,
      RESEARCH_COPY.agentInputPlaceholder,
      RESEARCH_COPY.agentEmptyGuide,
      RESEARCH_COPY.agentConversationLabel,
      RESEARCH_COPY.evidenceDrawerBack,
      RESEARCH_COPY.contextGlobal,
      RESEARCH_COPY.contextSelection(2),
      RESEARCH_COPY.contextPreview("客户访谈"),
    ];
    for (const text of visibleCopy) {
      expect(text).not.toMatch(/Agent|复合指令|意图识别|Generative UI|示例|📎|📄|🌐/);
    }
    expect(RESEARCH_COPY.contextGlobal).toBe("全局项目知识库");
    expect(RESEARCH_COPY.contextSelection(2)).toBe("已选 2 份素材");
    expect(RESEARCH_COPY.contextPreview("客户访谈")).toBe("当前预览：客户访谈");

    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();

    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(within(panel).getByRole("heading", { name: RESEARCH_COPY.agentRailTitle }).querySelector("svg")).toBeNull();
    const input = within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;
    expect(input.placeholder).toBe(RESEARCH_COPY.agentInputPlaceholder);
    expect(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }).querySelector("svg")).toBeNull();
    expect(document.querySelector("[data-context-scope]")?.textContent).toContain(RESEARCH_COPY.contextGlobal);
    expect(document.querySelector("[data-agent-composer]")?.textContent).not.toMatch(/📎|📄|🌐/);
  });

  it("guides the empty agent state to deliver the first material without stale fixed cards", async () => {
    mocks.catalog = catalogFixture({ materials: [] });
    renderWorkbench();
    await waitForCatalog();

    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    const emptyGuide = panel.querySelector("[data-agent-empty]") as HTMLElement;
    expect(emptyGuide).toBeTruthy();
    expect(emptyGuide.textContent).toContain(RESEARCH_COPY.agentEmptyTitle);
    expect(emptyGuide.textContent).toContain(RESEARCH_COPY.agentEmptyGuide);
    expect(within(panel).queryByRole("region", { name: RESEARCH_COPY.assistantDraftSectionTitle })).toBeNull();
    expect(within(panel).queryByRole("region", { name: RESEARCH_COPY.assistantGapSectionTitle })).toBeNull();
    expect(within(panel).queryByRole("button", { name: RESEARCH_COPY.rightViewAssistant })).toBeNull();
    expect(within(panel).queryByRole("button", { name: RESEARCH_COPY.rightViewEvidence })).toBeNull();

    const requestCount = mocks.request.mock.calls.length;
    expect(within(emptyGuide).getAllByRole("button")).toHaveLength(2);
    expect(mocks.request.mock.calls.length).toBe(requestCount);
  });

  it("keeps the conflict filter, category scope and counts in sync", async () => {
    mocks.changesEntries = {
      "BR-001": entryChange("unchanged"),
      "OQ-001": entryChange("conflict", { previous: OQ_PREVIOUS_SNAPSHOT }),
    };
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')?.getAttribute("data-kind")).toBe("conflict"));

    const statusCount = (key: string) =>
      document
        .querySelector(`[data-filter-group="status"][data-filter="${key}"]`)
        ?.textContent ?? "";
    expect(statusCount("all")).toContain("2");
    expect(statusCount("conflict")).toContain("1");
    expect(statusCount("confirmed")).toContain("1");

    clickDomain("conflict");
    expect(
      document
        .querySelector('[data-filter-group="status"][data-filter="conflict"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(document.querySelector('[data-entry="OQ-001"]')).toBeTruthy();
    expect(document.querySelector('[data-entry="BR-001"]')).toBeNull();
    const oqGroup = document.querySelector('[data-group="conflict"]') as HTMLElement;
    expect(oqGroup.textContent).toContain(RESEARCH_COPY.oqGroupTitle);

    // Scoping the directory to business_rule makes the conflict bucket empty.
    fireEvent.change(document.querySelector('select[aria-label="全部类别"]') as HTMLElement, {
      target: { value: "business_rule" },
    });
    await waitFor(() =>
      expect(
        document.querySelector('[data-filter-group="status"][data-filter="conflict"]')?.textContent,
      ).toContain("0"),
    );
    expect(await screen.findByText(RESEARCH_COPY.filterEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.clearFilter }));
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    expect(document.querySelector('[data-entry="OQ-001"]')).toBeNull();
  });

  it("offers a pending filter and clears an empty search", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    expect(document.querySelector('[data-filter-group="status"][data-filter="pending"]')).toBeTruthy();
    const search = screen.getByLabelText(RESEARCH_COPY.knowledge.filterSearchPlaceholder);
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(await screen.findByText(RESEARCH_COPY.knowledge.filterEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.knowledge.filterClear }));
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
  });

  it("updates the context capsule when switching from an entry to a material preview", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const capsule = () => document.querySelector("[data-context-scope]")?.textContent ?? "";
    expect(capsule()).toContain(RESEARCH_COPY.contextGlobal);
    const br = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    fireEvent.click(br.querySelector("button") as HTMLElement);
    expect(capsule()).toContain(RESEARCH_COPY.contextGlobal);

    clickMaterial("MAT-001");
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    await waitFor(() => expect(capsule()).toContain(RESEARCH_COPY.contextPreview("客户访谈")));
    expect(document.querySelector('[data-entry="BR-001"] button[aria-pressed="true"]')).toBeNull();
  });

  it("seeds a candidate requirement from a knowledge card with its trace", async () => {
    renderWorkbench({ selected: null });
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: `${RESEARCH_COPY.cardCreateCandidate} BR-001` }));
    await waitFor(() =>
      expect((screen.getByLabelText(RESEARCH_COPY.candidateTitleLabel) as HTMLInputElement).value).toBe(
        "退款规则",
      ),
    );
    expect(
      (screen.getByLabelText(RESEARCH_COPY.candidateDescriptionLabel) as HTMLTextAreaElement).value,
    ).toBe("7 天内可退款");
    const createForm = screen.getByRole("form", { name: RESEARCH_COPY.newCandidate });
    expect(
      (await within(createForm).findByRole("checkbox", { name: /MAT-001/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect((within(createForm).getByRole("checkbox", { name: /BR-001/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("ResearchWorkbench empty-state deliver convergence", () => {
  it("keeps one primary deliver CTA and hides filter noise in the zero-material empty state", async () => {
    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();

    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    const emptyGuide = panel.querySelector("[data-agent-empty]") as HTMLElement;
    expect(emptyGuide).toBeTruthy();
    expect(emptyGuide.textContent).toContain(RESEARCH_COPY.agentEmptyGuide);
    expect(within(emptyGuide).getAllByRole("button")).toHaveLength(2);

    await openZoneFromRail("materials");
    expect(screen.queryByRole("complementary", { name: RESEARCH_COPY.agentRailTitle })).toBeNull();

    const coldStart = document.querySelector("[data-coldstart]") as HTMLElement;
    const deliverButtons = within(coldStart).getAllByRole("button", { name: /投递素材|投递第一份素材/ });
    expect(deliverButtons).toHaveLength(1);
    const primary = within(coldStart).getByRole("button", { name: RESEARCH_COPY.emptyDropCta });
    expect(primary.getAttribute("data-primary-deliver")).toBeTruthy();
    expect(primary).toBe(deliverButtons[0]);
    expect(screen.queryByRole("button", { name: RESEARCH_COPY.topDeliverOpen })).toBeNull();
    expect(document.querySelector("[data-deliver-open]")).toBeNull();
    expect(document.querySelector("[data-filter-group]")).toBeNull();

    fireEvent.click(primary);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    expect(screen.getByRole("dialog", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(dropBox).toBeTruthy();

    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["a"], "访谈一.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
      expect(created.content).toContain("## 可检索文本\n\n门店每周一补货。");
      expect(created.content).toContain("- [补充附件.png](https://files/补充附件.png)");
    });
  });

  it("restores the topbar deliver entry and full change filters once materials exist", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    expect(within(toolbar).getByRole("button", { name: RESEARCH_COPY.topDeliverOpen })).toBeTruthy();
    expect(document.querySelector("[data-deliver-open]")).toBeTruthy();
    const statusGroup = within(toolbar).getByRole("group", { name: "页面状态" });
    const changeGroup = within(toolbar).getByRole("group", { name: "AI 变更" });
    for (const key of ["all", "pending", "confirmed", "conflict", "deprecated"]) {
      expect(statusGroup.querySelector(`[data-filter="${key}"]`)).toBeTruthy();
    }
    for (const key of ["all", "added", "revised"]) {
      expect(changeGroup.querySelector(`[data-filter="${key}"]`)).toBeTruthy();
    }
    expect(statusGroup.querySelector('[data-filter="all"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(changeGroup.querySelector('[data-filter="all"]')?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("ResearchWorkbench visibility guardrails", () => {
  it("keeps every material visible by default with a single extraction status icon", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: "doc-mat-2",
      doc_title: "MAT-002 现场录音",
      revision: 1,
      material_id: "MAT-002",
      name: "现场录音",
      material_type: "音视频",
      source: "现场走访",
      collected_at: "2026-12-02",
      related_requirements: [],
      status: "待处理",
      searchable_text: "待整理录音",
      issues: [],
    });
    mocks.catalog = fixture;
    mocks.docs.set("doc-mat-2", {
      id: "doc-mat-2",
      title: "MAT-002 现场录音",
      revision: 1,
      content: "- 素材类型：音视频\n\n## 可检索文本\n\n待整理录音\n",
    });
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const mat1 = document.querySelector('[data-material="MAT-001"]') as HTMLElement;
    const mat2 = document.querySelector('[data-material="MAT-002"]') as HTMLElement;
    expect(mat1).toBeTruthy();
    expect(mat2).toBeTruthy();
    expect(mat1.querySelector('[data-extraction-state="extracted"]')).toBeTruthy();
    expect(mat2.querySelector('[data-extraction-state="unextracted"]')).toBeTruthy();
    expect(mat2.textContent).toContain(RESEARCH_COPY.materialReadyUnextractedBadge);
    expect(mat1.querySelectorAll('[data-extraction-state]')).toHaveLength(1);
    expect(mat2.querySelectorAll('[data-extraction-state]')).toHaveLength(1);
    expect(mat1.textContent).not.toContain("待归类");
    expect(mat2.textContent).not.toContain("待归类");

    expect(document.querySelector("[data-material-filter]")).toBeNull();
  });

  it("answers a global research question without a selection and traces it to the index doc", async () => {
    renderWorkbench();
    await waitForCatalog();

    const panel = assistantPanel();
    expect(document.querySelector("[data-context-scope]")?.textContent).toContain(RESEARCH_COPY.contextGlobal);
    const input = within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: "项目里有哪些待确认问题？" } });
    fireEvent.click(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }));

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/workbench/assistant", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          projectId: "p1",
          intent: "auto",
          message: "项目里有哪些待确认问题？",
          context: { scope: "global", entryId: "00 项目知识索引" },
        }),
      })),
    );
    await waitFor(() => expect(mocks.createDocComment).toHaveBeenCalledTimes(1));
    const [docId, comment] = mocks.createDocComment.mock.calls[0]! as [
      string,
      { content: string; anchorQuote: string },
    ];
    expect(docId).toBe("doc-index");
    expect(comment.anchorQuote).toBe("00 项目知识索引");
    expect(comment.content).toContain("【调研追问助手】");
    expect(await within(panel).findByText("客户希望支持导出（MAT-001）。")).toBeTruthy();
  });

  it("falls back to an existing knowledge doc for global traces when the index doc is absent", async () => {
    const fixture = catalogFixture();
    delete (fixture.tree as { index_doc?: unknown }).index_doc;
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();

    const panel = assistantPanel();
    expect(document.querySelector("[data-context-scope]")?.textContent).toContain(RESEARCH_COPY.contextGlobal);
    expect(panel.textContent).not.toContain(RESEARCH_COPY.assistantTraceUnavailable);
    fireEvent.change(within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel), {
      target: { value: "项目背景是什么？" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }));
    await waitFor(() => expect(mocks.createDocComment).toHaveBeenCalledTimes(1));
    const [docId] = mocks.createDocComment.mock.calls[0]! as [string, { content: string }];
    expect(docId).toBe("doc-bp");
  });

  it("links a focused material to its knowledge entries and opens its evidence from the card anchor", async () => {
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector("[data-context-scope]")?.textContent).toContain(
        RESEARCH_COPY.contextPreview("客户访谈"),
      ),
    );

    const card = await waitFor(() => {
      const node = document.querySelector('[data-entry="BR-001"]') as HTMLElement | null;
      if (!node) throw new Error("linked knowledge card missing");
      return node;
    });
    fireEvent.click(within(card).getByRole("button", { name: RESEARCH_COPY.evidenceDrawerOpen("BR-001") }));
    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(drawer.querySelector('[data-evidence-material="MAT-001"]')).toBeTruthy();
    expect(await within(drawer).findByText("客户希望支持导出。")).toBeTruthy();
  });

  it("orders pending entries first and folds long bodies while keeping card identity visible", async () => {
    const longContent = "超长规则说明需要折叠展示。".repeat(20);
    const fixture = catalogFixture();
    const rules = fixture.knowledge.find((category) => category.key === "business_rule")!;
    rules.entries.push({
      id: "BR-002",
      title: "长规则",
      content: longContent,
      source: "MAT-001",
      related_requirements: [],
      status: "待确认",
      source_material_ids: ["MAT-001"],
      line: 5,
      issues: [],
    });
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-002"]')).toBeTruthy());

    const group = document.querySelector('[data-group="rule"]') as HTMLElement;
    const cards = Array.from(group.querySelectorAll("[data-entry]"));
    expect(cards.map((card) => card.getAttribute("data-entry"))).toEqual(["BR-002", "BR-001"]);

    const card = document.querySelector('[data-entry="BR-002"]') as HTMLElement;
    expect(card.textContent).toContain("长规则");
    expect(card.textContent).toContain(RESEARCH_COPY.knowledgePendingBadge);
    expect(card.querySelector('[data-card-evidence="BR-002"]')?.textContent).toContain(
      "客户访谈 · 客户现场",
    );
    expect(card.textContent).not.toContain("来源：MAT-001");
    expect(within(card).queryByText(longContent)).toBeNull();
    const toggle = card.querySelector('[data-body-toggle="BR-002"]') as HTMLElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(within(card).getByText(longContent)).toBeTruthy();
    expect(
      card.querySelector('[data-body-toggle="BR-002"]')?.getAttribute("aria-expanded"),
    ).toBe("true");
  });

});

describe("ResearchWorkbench assistant knowledge drafts", () => {
  function openPanel() {
    return assistantPanel();
  }

  function clickChip(panel: HTMLElement, key: string) {
    fireEvent.click(panel.querySelector(`[data-agent-chip="${key}"]`) as HTMLElement);
  }

  function addSecondMaterial(fixture: Record<string, unknown>) {
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: "doc-mat-2",
      doc_title: "MAT-002 工单访谈",
      revision: 1,
      material_id: "MAT-002",
      name: "工单访谈",
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-02",
      related_requirements: ["MULT-102"],
      status: "已处理",
      searchable_text: "工单需在 24 小时内响应。",
      issues: [],
    });
  }

  it("previews pending drafts for the focused material and writes one only after confirmation", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "客户希望支持导出。", source: "MAT-001" },
        { category: "open_question", title: "导出格式", content: "导出格式待确认。", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/workbench/assistant", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          projectId: "p1",
          intent: "extract_drafts",
          message: RESEARCH_COPY.chipExtract,
          context: {
            scope: "preview",
            materialIds: ["MAT-001"],
            previewMaterialId: "MAT-001",
            entryId: "MAT-001",
          },
        }),
      })),
    );
    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(2))) {
        throw new Error("draft card missing");
      }
      return node;
    });
    expect(mocks.knowledgeWrites).toHaveLength(0);

    const ruleGroup = draftCard.querySelector('[data-draft-group="business_rule"]') as HTMLElement;
    expect(ruleGroup.textContent).toContain("导出规则");
    expect(ruleGroup.textContent).toContain("客户希望支持导出。");
    expect(ruleGroup.querySelector('[data-draft="BR-002"]')).toBeTruthy();
    expect(within(ruleGroup).getByRole("button", { name: "MAT-001" })).toBeTruthy();
    const oqGroup = draftCard.querySelector('[data-draft-group="open_question"]') as HTMLElement;
    expect(oqGroup.textContent).toContain("导出格式");
    expect(oqGroup.querySelector('[data-draft="OQ-002"]')).toBeTruthy();

    const ruleDraft = ruleGroup.querySelector('[data-draft="BR-002"]') as HTMLElement;
    fireEvent.click(within(ruleDraft).getByRole("button", { name: RESEARCH_COPY.assistantDraftAdopt }));

    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.categoryKey).toBe("business_rule");
    expect(write.docId).toBe("doc-br");
    expect(write.baseRevision).toBe(4);
    expect(write.action).toBe("upsert");
    const entry = write.entry as {
      id: string;
      title: string;
      content: string;
      source: string;
      status: string;
      relatedRequirements: string[];
    };
    expect(entry.id).toBe("BR-002");
    expect(entry.title).toBe("导出规则");
    expect(entry.content).toBe("客户希望支持导出。");
    expect(entry.source).toBe("MAT-001");
    expect(entry.status).toBe("已确认");
    expect(entry.relatedRequirements).toEqual(["MULT-101"]);
    expect(await within(panel).findByText(RESEARCH_COPY.assistantDraftAdopted("BR-002"))).toBeTruthy();
    expect(draftCard.querySelector('[data-draft="BR-002"]')).toBeNull();
    expect(draftCard.querySelector('[data-draft="OQ-002"]')).toBeTruthy();
    expect(mocks.knowledgeWrites).toHaveLength(1);
  });

  it("reads an existing plain-text attachment into the material body before extracting drafts", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[])[0]!.attachments = [
      {
        name: "新人上手操作手册.md",
        url: "/api/attachments/11111111-1111-1111-1111-111111111111/download",
      },
    ];
    (fixture.materials as Record<string, unknown>[])[0]!.searchable_text = "";
    mocks.catalog = fixture;
    mocks.getAttachmentTextContent.mockResolvedValue({
      text: "# 操作手册\n\n门店每周一补货。",
      originalContentType: "text/markdown",
    });
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "每周补货", content: "门店每周一补货。", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");

    await waitFor(() =>
      expect(mocks.getAttachmentTextContent).toHaveBeenCalledWith(
        "11111111-1111-1111-1111-111111111111",
        { workspaceId: "ws-1" },
      ),
    );
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const saved = mocks.updateDoc.mock.calls[0]![0] as { content: string; message?: string };
    expect(saved.content).toContain("## 可检索文本\n\n# 操作手册\n\n门店每周一补货。");
    expect(saved.message).toContain("读入文本附件正文 新人上手操作手册.md");

    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(1))) {
        throw new Error("draft card missing");
      }
      return node;
    });
    expect(draftCard.querySelector('[data-draft="BR-002"]')).toBeTruthy();
  });

  it("merges selected materials, keeps sources in scope, and supports editing and deleting drafts", async () => {
    const base = catalogFixture();
    addSecondMaterial(base);
    mocks.catalog = base;
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "退款时限", content: "签收后 7 天内可退款。", source: "MAT-001" },
        { category: "business_rule", title: "工单响应", content: "工单 24 小时内响应。", source: "MAT-002" },
        { category: "business_rule", title: "越界来源", content: "来源校验回退。", source: "MAT-999" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();
    fireEvent.click(screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel("MAT-001") }));
    fireEvent.click(screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel("MAT-002") }));
    const panel = openPanel();
    clickChip(panel, "extract");

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/workbench/assistant", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          projectId: "p1",
          intent: "extract_drafts",
          message: RESEARCH_COPY.chipExtract,
          context: {
            scope: "selection",
            materialIds: ["MAT-001", "MAT-002"],
            previewMaterialId: "MAT-001",
            entryId: "MAT-001",
          },
        }),
      })),
    );
    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(3))) throw new Error("draft card missing");
      return node;
    });
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect((draftCard.querySelector('[data-draft="BR-002"] [data-draft-source]') as HTMLElement).textContent).toBe("MAT-001");
    expect((draftCard.querySelector('[data-draft="BR-003"] [data-draft-source]') as HTMLElement).textContent).toBe("MAT-002");
    expect((draftCard.querySelector('[data-draft="BR-004"] [data-draft-source]') as HTMLElement).textContent).toBe("MAT-001");

    fireEvent.click(draftCard.querySelector('[data-draft="BR-002"] [data-draft-source]') as HTMLElement);
    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(drawer.querySelector('[data-evidence-material="MAT-001"]')).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: RESEARCH_COPY.evidenceDrawerBack }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle })).toBeNull());

    const first = draftCard.querySelector('[data-draft="BR-002"]') as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: RESEARCH_COPY.assistantDraftEdit }));
    fireEvent.change(within(first).getByLabelText(RESEARCH_COPY.assistantDraftEditTitleLabel), {
      target: { value: "退款时限（修订）" },
    });
    fireEvent.change(within(first).getByLabelText(RESEARCH_COPY.assistantDraftEditContentLabel), {
      target: { value: "签收后 7 天内可申请退款。" },
    });
    fireEvent.click(within(first).getByRole("button", { name: RESEARCH_COPY.assistantDraftSaveEdit }));
    expect(first.textContent).toContain("退款时限（修订）");
    expect(first.textContent).toContain("签收后 7 天内可申请退款。");

    const second = draftCard.querySelector('[data-draft="BR-003"]') as HTMLElement;
    fireEvent.click(within(second).getByRole("button", { name: RESEARCH_COPY.assistantDraftDelete }));
    expect(draftCard.querySelector('[data-draft="BR-003"]')).toBeNull();
    expect(draftCard.querySelector('[data-draft="BR-002"]')).toBeTruthy();
    expect(draftCard.querySelector('[data-draft="BR-004"]')).toBeTruthy();
    expect(mocks.knowledgeWrites).toHaveLength(0);

    fireEvent.click(within(first).getByRole("button", { name: RESEARCH_COPY.assistantDraftAdopt }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const entry = mocks.knowledgeWrites[0]!.entry as { id: string; title: string; content: string; source: string };
    expect(entry.id).toBe("BR-002");
    expect(entry.title).toBe("退款时限（修订）");
    expect(entry.content).toBe("签收后 7 天内可申请退款。");
    expect(entry.source).toBe("MAT-001");
  });

  it("prompts without calling the assistant when nothing is left to extract or text is empty", async () => {
    renderWorkbench();
    await waitForCatalog();
    let panel = openPanel();
    const before = mocks.request.mock.calls.length;
    clickChip(panel, "extract");
    expect(await within(panel).findByText(RESEARCH_COPY.agentFriendlyNoUnextracted)).toBeTruthy();
    expect(mocks.request.mock.calls.length).toBe(before);
    expect(mocks.knowledgeWrites).toHaveLength(0);
    cleanup();

    resetFixtures();
    const emptyCatalog = catalogFixture();
    (emptyCatalog.materials as Record<string, unknown>[])[0]!.searchable_text = "";
    mocks.catalog = emptyCatalog;
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    panel = openPanel();
    const beforeEmptyText = mocks.request.mock.calls.length;
    clickChip(panel, "extract");
    expect(await within(panel).findByText(RESEARCH_COPY.assistantDraftNoSearchableText)).toBeTruthy();
    expect(mocks.request.mock.calls.length).toBe(beforeEmptyText);
    expect(mocks.knowledgeWrites).toHaveLength(0);
    cleanup();

    resetFixtures();
    mocks.catalog = catalogFixture({ materials: [] });
    renderWorkbench();
    await waitForCatalog();
    panel = openPanel();
    const beforeNoMaterials = mocks.request.mock.calls.length;
    const emptyExtractChip = panel.querySelector('[data-agent-chip="extract"]') as HTMLButtonElement;
    expect(emptyExtractChip.disabled).toBe(true);
    expect(emptyExtractChip.getAttribute("title")).toBe(RESEARCH_COPY.agentChipDisabledNoMaterial);
    clickChip(panel, "extract");
    expect(panel.querySelector("[data-agent-notice]")).toBeNull();
    expect(mocks.request.mock.calls.length).toBe(beforeNoMaterials);
  });

  it("guides text-fill when all unextracted materials lack searchable text", async () => {
    const noText = catalogFixture({ knowledge: [] });
    (noText.materials as Record<string, unknown>[])[0]!.status = "待处理";
    (noText.materials as Record<string, unknown>[])[0]!.searchable_text = "";
    mocks.catalog = noText;
    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    const before = mocks.request.mock.calls.length;
    clickChip(panel, "extract");

    expect(await within(panel).findByText(RESEARCH_COPY.assistantDraftNoSearchableText)).toBeTruthy();
    expect(mocks.request.mock.calls.length).toBe(before);
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("shows the unavailable reason without fake drafts when the model is unavailable", async () => {
    mocks.draftsReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");

    expect(
      await within(panel).findByText(`${RESEARCH_COPY.agentUnavailable}服务端未配置模型，助手不可用`),
    ).toBeTruthy();
    expect(panel.querySelector("[data-draft]")).toBeNull();
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("keeps the draft and shows an optimistic-lock hint when confirming hits a 409 conflict", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "客户希望支持导出。", source: "MAT-001" },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/knowledge-entries") {
        throw Object.assign(new Error("revision mismatch"), { status: 409 });
      }
      return baseRequest(path, init);
    });
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");
    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(1))) throw new Error("draft card missing");
      return node;
    });

    const card = draftCard.querySelector('[data-draft="BR-002"]') as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: RESEARCH_COPY.assistantDraftAdopt }));

    expect(
      await within(card).findByText(`${RESEARCH_COPY.assistantDraftConflict}revision mismatch`),
    ).toBeTruthy();
    expect(draftCard.querySelector('[data-draft="BR-002"]')).toBeTruthy();
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("sends all unextracted materials for extraction from the dedicated chip", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[]).push(
      {
        doc_id: "doc-mat-2",
        doc_title: "MAT-002 现场录音",
        revision: 1,
        material_id: "MAT-002",
        name: "现场录音",
        material_type: "音视频",
        source: "现场走访",
        collected_at: "2026-12-02",
        related_requirements: [],
        status: "待处理",
        searchable_text: "现场录音正文",
        issues: [],
      },
      {
        doc_id: "doc-mat-3",
        doc_title: "MAT-003 空白记录",
        revision: 1,
        material_id: "MAT-003",
        name: "空白记录",
        material_type: "访谈纪要",
        source: "客户现场",
        collected_at: "2026-12-02",
        related_requirements: [],
        status: "待处理",
        searchable_text: "空白记录正文",
        issues: [],
      },
    );
    mocks.catalog = fixture;
    mocks.draftsReply = { available: true, entries: [] };
    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    clickChip(panel, "extract");

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/workbench/assistant", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          projectId: "p1",
          intent: "extract_drafts",
          message: RESEARCH_COPY.chipExtract,
          context: {
            scope: "selection",
            materialIds: ["MAT-002", "MAT-003"],
            entryId: "00 项目知识索引",
          },
        }),
      })),
    );
    const emptyCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node) throw new Error("empty draft card missing");
      return node;
    });
    expect(emptyCard.textContent).toContain(RESEARCH_COPY.draftCardEmpty);
  });

  it("migrates persisted legacy drafts into the review queue after remount and clears the old key", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "客户希望支持导出。", source: "MAT-001" },
        { category: "open_question", title: "导出格式", content: "导出格式待确认。", source: "MAT-001" },
      ],
    };
    const first = renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");
    await waitFor(() => {
      const card = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!card?.textContent?.includes(RESEARCH_COPY.draftCardTitle(2))) throw new Error("draft card missing");
    });
    ensureMaterialsZone();
    const materialRow = () => document.querySelector('[data-material="MAT-001"]') as HTMLElement;
    expect(materialRow().textContent).toContain(RESEARCH_COPY.materialDraftPendingBadge);
    expect(materialRow().querySelector('[data-extraction-state="draft-pending"]')).toBeTruthy();
    expect(localStorage.getItem(researchDraftStorageKey("ws-1", "p1"))).toContain("BR-002");
    first.unmount();

    mocks.search = "project=p1&zone=knowledge&filter=all";
    renderWorkbench();
    await waitForCatalog();
    expect(await screen.findByText(RESEARCH_COPY.review.toastLegacyMigrated(2))).toBeTruthy();
    await waitFor(() =>
      expect(localStorage.getItem(researchDraftStorageKey("ws-1", "p1"))).toBeNull(),
    );
    expect(document.querySelector('[data-agent-card="drafts"]')).toBeNull();
    expect(
      mocks.request.mock.calls.filter(([path]) => path === "/api/workbench/assistant"),
    ).toHaveLength(1);

    fireEvent.click(document.querySelector('[data-knowledge-view="review"]') as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(2));
    expect(
      Array.from(document.querySelectorAll("[data-review-card]")).map((card) =>
        card.getAttribute("data-review-kind"),
      ),
    ).toEqual(["new", "new"]);
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("shows a written result state with locatable entry IDs after batch confirm", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "客户希望支持导出。", source: "MAT-001" },
        { category: "open_question", title: "导出格式", content: "导出格式待确认。", source: "MAT-001" },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        const response = await baseRequest(path, init);
        if (path === "/api/workbench/knowledge-entries") {
          const body = JSON.parse(init?.body ?? "{}") as {
            categoryKey?: string;
            entries?: Record<string, unknown>[];
          };
          const catalog = mocks.catalog as {
            knowledge: { key: string; entries: Record<string, unknown>[] }[];
          };
          const category = catalog.knowledge.find((item) => item.key === body.categoryKey);
          for (const entry of body.entries ?? []) {
            category?.entries.push({
              id: entry.id,
              title: entry.title,
              content: entry.content,
              source: entry.source,
              related_requirements: entry.relatedRequirements ?? [],
              status: entry.status,
              line: 3,
              issues: [],
            });
          }
        }
        return response;
      },
    );
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");
    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(2))) {
        throw new Error("draft card missing");
      }
      return node;
    });
    fireEvent.click(within(draftCard).getByRole("button", { name: RESEARCH_COPY.assistantDraftBatchAdopt }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(2));
    const cardAfter = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.querySelector("[data-draft-results]")) throw new Error("draft result state missing");
      return node;
    });
    expect(panel.textContent).toContain(RESEARCH_COPY.assistantDraftBatchAdopted(2));
    expect(cardAfter.textContent).toContain(RESEARCH_COPY.draftCardResultTitle(2, 0));
    expect(cardAfter.textContent).toContain(RESEARCH_COPY.draftCardWrittenPrefix(2));
    expect(cardAfter.textContent).not.toContain(RESEARCH_COPY.draftCardTitle(0));
    expect(cardAfter.textContent).not.toContain(RESEARCH_COPY.draftCardEmpty);
    expect(cardAfter.querySelector("[data-draft]")).toBeNull();
    expect(cardAfter.querySelector('[data-draft-result-entry="BR-002"]')).toBeTruthy();
    expect(cardAfter.querySelector('[data-draft-result-entry="OQ-002"]')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-002"]')).toBeTruthy());
    fireEvent.click(cardAfter.querySelector('[data-draft-result-entry="BR-002"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-entry="BR-002"]')?.getAttribute("data-selected")).toBe(
        "true",
      ),
    );
  });

  it("queues material extraction into the review store without writing entries while draft warnings stay", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "客户希望支持导出。", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    clickChip(panel, "extract");
    await waitFor(() => {
      const card = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!card?.textContent?.includes(RESEARCH_COPY.draftCardTitle(1))) throw new Error("draft card missing");
    });
    const assistantCalls = () =>
      mocks.request.mock.calls.filter(([path]) => path === "/api/workbench/assistant").length;
    const draftsCalls = () =>
      mocks.request.mock.calls.filter(([path]) => path === "/api/workbench/knowledge-drafts").length;
    expect(assistantCalls()).toBe(1);
    expect(draftsCalls()).toBe(0);

    clickChip(panel, "extract");
    await waitFor(() =>
      expect(panel.textContent).toContain(RESEARCH_COPY.draftPendingExisting(1)),
    );
    expect(assistantCalls()).toBe(1);

    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }));
    await waitFor(() => expect(draftsCalls()).toBe(1));
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(document.querySelector("[data-review-card]")!.textContent).toContain("导出规则");
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("derives extraction icons from server extraction without a duplicate pending badge", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[]).push(
      {
        doc_id: "doc-mat-2",
        doc_title: "MAT-002 已提取访谈",
        revision: 1,
        material_id: "MAT-002",
        name: "已提取访谈",
        material_type: "访谈纪要",
        source: "客户现场",
        collected_at: "2026-12-02",
        related_requirements: [],
        status: "待处理",
        extracted: true,
        extracted_entry_ids: ["BR-002"],
        searchable_text: "已提取正文",
        issues: [],
      },
      {
        doc_id: "doc-mat-3",
        doc_title: "MAT-003 现场录音",
        revision: 1,
        material_id: "MAT-003",
        name: "现场录音",
        material_type: "音视频",
        source: "现场走访",
        collected_at: "2026-12-02",
        related_requirements: [],
        status: "待处理",
        searchable_text: "未提取正文",
        issues: [],
      },
    );
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const mat2 = document.querySelector('[data-material="MAT-002"]') as HTMLElement;
    const mat3 = document.querySelector('[data-material="MAT-003"]') as HTMLElement;
    expect(mat2.querySelector('[data-extraction-state="extracted"]')).toBeTruthy();
    expect(mat2.querySelectorAll('[data-extraction-state]')).toHaveLength(1);
    expect(mat2.textContent).toContain(RESEARCH_COPY.materialExtractedBadge);
    expect(mat2.textContent).not.toContain("待归类");
    expect(mat3.querySelector('[data-extraction-state="unextracted"]')).toBeTruthy();
    expect(mat3.querySelectorAll('[data-extraction-state]')).toHaveLength(1);
    expect(mat3.textContent).toContain(RESEARCH_COPY.materialReadyUnextractedBadge);
    expect(mat3.textContent).not.toContain("待归类");

    expect(document.querySelector("[data-material-filter]")).toBeNull();
  });

  it("reconciles a persisted draft already present in the knowledge base as written on reopen", async () => {
    const storageKey = researchDraftStorageKey("ws-1", "p1");
    localStorage.setItem(
      storageKey,
      serializeDraftEntries([
        {
          categoryKey: "business_rule",
          id: "BR-001",
          title: "退款规则",
          content: "7 天内可退款",
          source: "MAT-001",
          relatedRequirements: [],
          status: "待确认",
        },
      ]),
    );
    renderWorkbench();
    await waitForCatalog();
    const card = await waitFor(() => {
      const node = document.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.querySelector("[data-draft-results]")) throw new Error("written result missing");
      return node;
    });
    expect(card.querySelector('[data-draft="BR-001"]')).toBeNull();
    expect(card.querySelector('[data-draft-result-entry="BR-001"]')).toBeTruthy();
    expect(card.textContent).toContain(RESEARCH_COPY.draftCardResultTitle(1, 0));
    expect(card.textContent).not.toContain(RESEARCH_COPY.draftCardTitle(0));
    await waitFor(() => expect(localStorage.getItem(storageKey)).toBeNull());
  });
});

describe("ResearchWorkbench assistant gap questions", () => {
  function openPanel() {
    return assistantPanel();
  }

  function clickChip(panel: HTMLElement, key: string) {
    fireEvent.click(panel.querySelector(`[data-agent-chip="${key}"]`) as HTMLElement);
  }

  function applyOpenQuestionWriteToCatalog(requestBody: Record<string, unknown>) {
    const catalog = mocks.catalog as {
      knowledge: { key: string; entries: Record<string, unknown>[] }[];
    };
    const category = catalog.knowledge.find((item) => item.key === "open_question");
    if (!category) return;
    const entry = requestBody.entry as Record<string, unknown>;
    const existing = category.entries.find((item) => item.id === entry.id);
    const next = {
      ...(existing ?? {}),
      ...entry,
      related_requirements: entry.relatedRequirements ?? [],
    };
    if (existing) Object.assign(existing, next);
    else category.entries.push(next);
  }

  it("generates gap cards, writes a new OQ with an inline answer and updates an existing OQ", async () => {
    mocks.gapReply = {
      available: true,
      questions: [
        {
          title: "退款超期如何处理？",
          content: "补充超期处理",
          gapType: "missing_rule",
          reason: "素材未说明超期",
          sources: ["MAT-001", "BR-001"],
          priority: "high",
          existingOqId: null,
          updateable: false,
        },
        {
          title: "发票规则",
          content: "补充专票规则",
          gapType: "missing_boundary",
          reason: "现有 OQ 未说明专票",
          sources: ["MAT-001", "OQ-001"],
          priority: "low",
          existingOqId: "OQ-001",
          updateable: true,
        },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/knowledge-entries") {
        const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
        mocks.knowledgeWrites.push(body);
        applyOpenQuestionWriteToCatalog(body);
        return { documents: [], entries: [] };
      }
      return baseRequest(path, init);
    });

    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    clickChip(panel, "gap_scan");

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/api/workbench/assistant", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          projectId: "p1",
          intent: "gap_questions",
          message: RESEARCH_COPY.chipGapScan,
          context: { scope: "global", entryId: "00 项目知识索引" },
        }),
      })),
    );
    const gapCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="gaps"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.gapCardTitle(2))) throw new Error("gap card missing");
      return node;
    });
    expect(mocks.knowledgeWrites).toHaveLength(0);

    const firstCard = gapCard.querySelector('[data-gap-question="new:退款超期如何处理？"]') as HTMLElement;
    expect(firstCard).toBeTruthy();
    expect(firstCard.textContent).toContain("退款超期如何处理？");
    expect(firstCard.textContent).toContain(GAP_QUESTION_TYPE_LABELS.missing_rule);
    expect(firstCard.textContent).toContain(GAP_QUESTION_PRIORITY_LABELS.high);
    expect(firstCard.textContent).toContain(RESEARCH_COPY.assistantGapReasonLabel);
    expect(firstCard.textContent).toContain("素材未说明超期");
    expect(firstCard.querySelector('[data-gap-source="MAT-001"]')).toBeTruthy();
    expect(firstCard.querySelector('[data-gap-source="BR-001"]')).toBeTruthy();
    expect(within(firstCard).getByRole("button", { name: RESEARCH_COPY.assistantGapWrite })).toBeTruthy();

    const updateCard = gapCard.querySelector('[data-gap-question="OQ-001:发票规则"]') as HTMLElement;
    expect(updateCard).toBeTruthy();
    expect(updateCard.textContent).toContain("OQ-001");
    expect(within(updateCard).getByRole("button", { name: RESEARCH_COPY.assistantGapUpdate })).toBeTruthy();

    const firstAnswer = firstCard.querySelector("[data-gap-answer]") as HTMLTextAreaElement;
    fireEvent.change(firstAnswer, { target: { value: "客户确认超期不退" } });
    fireEvent.click(within(firstCard).getByRole("button", { name: RESEARCH_COPY.assistantGapWrite }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const createWrite = mocks.knowledgeWrites[0]!;
    expect(createWrite.categoryKey).toBe("open_question");
    expect(createWrite.docId).toBe("doc-oq");
    expect(createWrite.baseRevision).toBe(1);
    expect(createWrite.action).toBe("upsert");
    const createdEntry = createWrite.entry as {
      id: string;
      title: string;
      content: string;
      source: string;
      status: string;
      relatedRequirements: string[];
    };
    expect(createdEntry.id).toBe("OQ-002");
    expect(createdEntry.title).toBe("退款超期如何处理？");
    expect(createdEntry.status).toBe("待确认");
    expect(createdEntry.source).toBe("MAT-001、BR-001");
    expect(createdEntry.content).toContain("补充超期处理");
    expect(createdEntry.content).toContain("现场回答：客户确认超期不退");
    expect(createdEntry.relatedRequirements).toEqual(["MULT-101"]);
    expect(await within(panel).findByText(RESEARCH_COPY.assistantGapWritten("OQ-002"))).toBeTruthy();
    expect(gapCard.querySelector('[data-gap-question="new:退款超期如何处理？"]')).toBeNull();

    const updatedCatalog = mocks.catalog as {
      knowledge: { key: string; entries: { id: string }[] }[];
    };
    await waitFor(() =>
      expect(
        updatedCatalog.knowledge
          .find((category) => category.key === "open_question")
          ?.entries.some((entry) => entry.id === "OQ-002"),
      ).toBe(true),
    );

    const retryUpdateCard = gapCard.querySelector('[data-gap-question="OQ-001:发票规则"]') as HTMLElement;
    const updateAnswer = retryUpdateCard.querySelector("[data-gap-answer]") as HTMLTextAreaElement;
    fireEvent.change(updateAnswer, { target: { value: "专票需财务额外审核" } });
    fireEvent.click(within(retryUpdateCard).getByRole("button", { name: RESEARCH_COPY.assistantGapUpdate }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(2));
    const updateWrite = mocks.knowledgeWrites[1]!;
    expect(updateWrite.categoryKey).toBe("open_question");
    expect(updateWrite.docId).toBe("doc-oq");
    expect(updateWrite.baseRevision).toBe(1);
    expect(updateWrite.action).toBe("upsert");
    expect(updateWrite.entryId).toBe("OQ-001");
    const updatedEntry = updateWrite.entry as {
      id: string;
      title: string;
      content: string;
      source: string;
      status: string;
    };
    expect(updatedEntry.id).toBe("OQ-001");
    expect(updatedEntry.title).toBe("发票规则");
    expect(updatedEntry.status).toBe("待确认");
    expect(updatedEntry.content).toContain("电子发票待确认");
    expect(updatedEntry.content).toContain("补充：补充专票规则");
    expect(updatedEntry.content).toContain("现场回答：专票需财务额外审核");
    expect(updatedEntry.source).toContain("MAT-001");
    expect(updatedEntry.source).toContain("OQ-001");
    expect(await within(panel).findByText(RESEARCH_COPY.assistantGapUpdated("OQ-001"))).toBeTruthy();
  });

  it("shows explicit empty and unavailable gap states without fabricating questions", async () => {
    mocks.gapReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    renderWorkbench();
    await waitForCatalog();
    let panel = openPanel();
    clickChip(panel, "gap_scan");
    expect(
      await within(panel).findByText(`${RESEARCH_COPY.agentUnavailable}服务端未配置模型，助手不可用`),
    ).toBeTruthy();
    expect(panel.querySelector("[data-gap-question]")).toBeNull();
    expect(mocks.knowledgeWrites).toHaveLength(0);
    cleanup();

    resetFixtures();
    mocks.gapReply = { available: true, questions: [] };
    renderWorkbench();
    await waitForCatalog();
    panel = openPanel();
    clickChip(panel, "gap_scan");
    const emptyCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="gaps"]') as HTMLElement | null;
      if (!node) throw new Error("empty gap card missing");
      return node;
    });
    expect(emptyCard.textContent).toContain(RESEARCH_COPY.gapCardEmpty);
    expect(emptyCard.querySelector("[data-gap-question]")).toBeNull();
    cleanup();

    resetFixtures();
    mocks.catalog = catalogFixture({ materials: [] });
    renderWorkbench();
    await waitForCatalog();
    panel = openPanel();
    const emptyGuide = panel.querySelector("[data-agent-empty]") as HTMLElement;
    expect(emptyGuide.textContent).toContain(RESEARCH_COPY.agentEmptyGuide);
    const beforeNoMaterials = mocks.request.mock.calls.length;
    const emptyGapChip = panel.querySelector('[data-agent-chip="gap_scan"]') as HTMLButtonElement;
    expect(emptyGapChip.disabled).toBe(true);
    clickChip(panel, "gap_scan");
    expect(panel.querySelector("[data-agent-notice]")).toBeNull();
    expect(mocks.request.mock.calls.length).toBe(beforeNoMaterials);
    cleanup();

    resetFixtures();
    const emptyTextCatalog = catalogFixture();
    (emptyTextCatalog.materials as Record<string, unknown>[])[0]!.searchable_text = "";
    mocks.catalog = emptyTextCatalog;
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    panel = openPanel();
    const beforeEmptyText = mocks.request.mock.calls.length;
    clickChip(panel, "gap_scan");
    expect(await within(panel).findByText(RESEARCH_COPY.assistantGapNoSearchableText)).toBeTruthy();
    expect(mocks.request.mock.calls.length).toBe(beforeEmptyText);
  });

  it("keeps a pending gap question on 409 conflict and succeeds after refresh retry", async () => {
    mocks.gapReply = {
      available: true,
      questions: [
        {
          title: "退款超期如何处理？",
          content: "补充超期处理",
          gapType: "missing_rule",
          reason: "素材未说明超期",
          sources: ["MAT-001"],
          priority: "high",
          existingOqId: null,
          updateable: false,
        },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    let attempts = 0;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/knowledge-entries") {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("版本已更新"), { status: 409 });
        }
      }
      return baseRequest(path, init);
    });

    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    clickChip(panel, "gap_scan");
    const gapCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="gaps"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.gapCardTitle(1))) throw new Error("gap card missing");
      return node;
    });

    const card = gapCard.querySelector('[data-gap-question="new:退款超期如何处理？"]') as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: RESEARCH_COPY.assistantGapWrite }));
    expect(
      await within(card).findByText(`${RESEARCH_COPY.assistantGapConflict}版本已更新`),
    ).toBeTruthy();
    expect(gapCard.querySelector('[data-gap-question="new:退款超期如何处理？"]')).toBeTruthy();
    expect(mocks.knowledgeWrites).toHaveLength(0);

    const retryCard = gapCard.querySelector('[data-gap-question="new:退款超期如何处理？"]') as HTMLElement;
    fireEvent.click(within(retryCard).getByRole("button", { name: RESEARCH_COPY.assistantGapWrite }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    expect(mocks.knowledgeWrites[0]!.entry).toMatchObject({
      id: "OQ-002",
      status: "待确认",
      source: "MAT-001",
    });
  });
});

describe("ResearchWorkbench assistant structured answers", () => {
  function openPanel() {
    return assistantPanel();
  }

  function applyOpenQuestionWriteToCatalog(requestBody: Record<string, unknown>) {
    const catalog = mocks.catalog as {
      knowledge: { key: string; entries: Record<string, unknown>[] }[];
    };
    const category = catalog.knowledge.find((item) => item.key === "open_question");
    if (!category) return;
    const entry = requestBody.entry as Record<string, unknown>;
    const existing = category.entries.find((item) => item.id === entry.id);
    const next = {
      ...(existing ?? {}),
      ...entry,
      related_requirements: entry.relatedRequirements ?? [],
    };
    if (existing) Object.assign(existing, next);
    else category.entries.push(next);
  }

  function mockKnowledgeWrites() {
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/knowledge-entries") {
        const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
        mocks.knowledgeWrites.push(body);
        applyOpenQuestionWriteToCatalog(body);
        return { documents: [], entries: [] };
      }
      return baseRequest(path, init);
    });
    return baseRequest;
  }

  function ask(panel: HTMLElement, question: string) {
    fireEvent.change(within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel), {
      target: { value: question },
    });
    fireEvent.click(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }));
  }

  it("shows validated citations and opens the cited source in the evidence drawer with highlight", async () => {
    mocks.assistantReply = {
      available: true,
      reply: "签收后 7 天内可退款（BR-001，已确认）。",
      grounded: true,
      citations: [
        { type: "material", id: "MAT-001", title: "客户访谈", quote: "客户希望支持导出。" },
        { type: "knowledge", id: "BR-001", title: "退款规则" },
      ],
      suggestedQuestions: [],
    };
    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "退款规则是什么？");

    const replyBlock = (await waitFor(() => {
      const node = panel.querySelector("[data-assistant-reply]") as HTMLElement | null;
      if (!node?.textContent?.includes("签收后 7 天内可退款")) throw new Error("reply not rendered");
      return node;
    })) as HTMLElement;
    expect(replyBlock.querySelector("[data-assistant-ungrounded]")).toBeNull();
    expect(replyBlock.querySelector("[data-assistant-suggestions]")).toBeNull();
    expect(within(replyBlock).getByText(RESEARCH_COPY.assistantCitationsTitle)).toBeTruthy();
    const knowledgeCitation = replyBlock.querySelector('[data-citation-id="BR-001"]') as HTMLElement;
    const materialCitation = replyBlock.querySelector('[data-citation-id="MAT-001"]') as HTMLElement;
    expect(knowledgeCitation.textContent).toContain("退款规则");
    expect(materialCitation.textContent).toContain("客户访谈");

    fireEvent.click(materialCitation);
    // A material citation jumps to the anchored paragraph in the materials zone
    // instead of opening the drawer, so the deep link is shareable.
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=materials&material=MAT-001&anchor=p-01",
    ));
    expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle })).toBeNull();
    const anchored = await waitFor(() => {
      const node = document.querySelector("[data-anchor-highlight]") as HTMLElement | null;
      if (!node) throw new Error("anchor not highlighted");
      return node;
    });
    expect(anchored.getAttribute("data-anchor")).toBe("p-01");
    expect(anchored.textContent).toContain("客户希望支持导出。");

    const reopened = assistantPanel();
    const citationAgain = reopened.querySelector('[data-citation-id="BR-001"]') as HTMLElement;
    fireEvent.click(citationAgain);
    const entryDrawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(entryDrawer.querySelector('[data-evidence-material="MAT-001"]')).toBeTruthy();
    expect(entryDrawer.querySelector("[data-evidence-entry-content]")?.textContent).toContain("7 天内可退款");
    expect(entryDrawer.querySelectorAll("[data-evidence-highlighted]")).toHaveLength(0);
    expect(within(entryDrawer).getByText(RESEARCH_COPY.evidenceDrawerOpenedNote)).toBeTruthy();
  });

  it("renders a reference card in the evidence drawer and jumps to the anchored paragraph", async () => {
    const fixture = catalogFixture();
    (fixture.knowledge as Array<{ key: string; entries: unknown[] }>)
      .find((category) => category.key === "business_rule")!
      .entries.push({
        id: "BR-002",
        title: "导出规则",
        content: "客户希望支持导出。",
        source: "MAT-001",
        related_requirements: ["MULT-101"],
        status: "已确认",
        source_material_ids: ["MAT-001"],
        line: 4,
        issues: [],
      });
    mocks.catalog = fixture;
    mocks.assistantReply = {
      available: true,
      reply: "客户希望支持导出（BR-002）。",
      grounded: true,
      citations: [{ type: "knowledge", id: "BR-002", title: "导出规则" }],
      suggestedQuestions: [],
    };
    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "导出规则是什么？");

    const citation = (await waitFor(() => {
      const node = document.querySelector('[data-citation-id="BR-002"]') as HTMLElement | null;
      if (!node) throw new Error("citation not rendered");
      return node;
    })) as HTMLElement;
    fireEvent.click(citation);

    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    const card = drawer.querySelector("[data-evidence-ref='MAT-001#p-01']") as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain(`${RESEARCH_COPY.evidence.sourceLabel}客户现场`);
    expect(card.textContent).toContain(`${RESEARCH_COPY.evidence.collectedAtLabel}：2026-12-01`);
    expect(card.textContent).toContain(RESEARCH_COPY.evidence.positionLabel);

    fireEvent.click(card);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=materials&material=MAT-001&anchor=p-01",
    ));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle })).toBeNull(),
    );
    const anchored = await waitFor(() => {
      const node = document.querySelector("[data-anchor-highlight][data-anchor='p-01']") as HTMLElement | null;
      if (!node) throw new Error("anchor not highlighted");
      return node;
    });
    expect(anchored.textContent).toContain("客户希望支持导出。");
  });

  it("shows the ungrounded notice and converts a suggested question into a pending OQ", async () => {
    mocks.assistantReply = {
      available: true,
      reply: "知识库中没有找到关于退货的依据。",
      grounded: false,
      citations: [],
      suggestedQuestions: [
        { question: "退货超期如何处理？", reason: "素材没有说明退货超期" },
        { question: "退货超期如何处理？", reason: "重复" },
      ],
    };
    mockKnowledgeWrites();

    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openPanel();
    ask(panel, "退货怎么办？");

    const replyBlock = (await waitFor(() => {
      const node = panel.querySelector("[data-assistant-reply]") as HTMLElement | null;
      if (!node?.textContent?.includes("知识库中没有找到关于退货的依据")) {
        throw new Error("reply not rendered");
      }
      return node;
    })) as HTMLElement;
    expect(replyBlock.querySelector("[data-assistant-ungrounded]")?.textContent).toContain(
      RESEARCH_COPY.assistantUngroundedNotice,
    );
    expect(replyBlock.querySelector("[data-assistant-citations]")).toBeNull();
    const suggestionCards = replyBlock.querySelectorAll("[data-suggested-question]");
    expect(suggestionCards).toHaveLength(1);
    const card = suggestionCards[0] as HTMLElement;
    expect(card.textContent).toContain("退货超期如何处理？");
    expect(card.textContent).toContain("素材没有说明退货超期");
    expect(within(card).getByRole("button", { name: RESEARCH_COPY.assistantSuggestedConvert })).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: RESEARCH_COPY.assistantSuggestedConvert }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.categoryKey).toBe("open_question");
    expect(write.docId).toBe("doc-oq");
    expect(write.baseRevision).toBe(1);
    expect(write.action).toBe("upsert");
    const entry = write.entry as {
      id: string;
      title: string;
      content: string;
      source: string;
      status: string;
      relatedRequirements: string[];
    };
    expect(entry.id).toBe("OQ-002");
    expect(entry.title).toBe("退货超期如何处理？");
    expect(entry.status).toBe("待确认");
    expect(entry.source).toContain("MAT-001");
    expect(entry.source).toContain("追问：退货怎么办？");
    expect(entry.content).toContain("建议追问原因：素材没有说明退货超期");
    expect(entry.content).toContain("来源问题：退货怎么办？");
    expect(entry.relatedRequirements).toEqual(["MULT-101"]);

    const convertedCard = replyBlock.querySelector(
      '[data-suggested-question="退货超期如何处理？"]',
    ) as HTMLElement;
    expect(
      await within(convertedCard).findByText(RESEARCH_COPY.assistantSuggestedConverted("OQ-002")),
    ).toBeTruthy();
    expect(
      within(convertedCard).queryByRole("button", { name: RESEARCH_COPY.assistantSuggestedConvert }),
    ).toBeNull();
    expect(mocks.knowledgeWrites).toHaveLength(1);
    const catalog = mocks.catalog as { knowledge: { key: string; entries: { id: string }[] }[] };
    await waitFor(() =>
      expect(
        catalog.knowledge
          .find((category) => category.key === "open_question")
          ?.entries.some((item) => item.id === "OQ-002"),
      ).toBe(true),
    );
  });

  it("keeps the suggested question on a 409 conflict and converts it after retry", async () => {
    mocks.assistantReply = {
      available: true,
      reply: "知识库中没有找到相关依据。",
      grounded: false,
      citations: [],
      suggestedQuestions: [{ question: "退款超时如何处理？", reason: "缺少超期规则" }],
    };
    const baseRequest = mockKnowledgeWrites();
    let attempts = 0;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/knowledge-entries") {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("版本已更新"), { status: 409 });
        }
        const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
        mocks.knowledgeWrites.push(body);
        applyOpenQuestionWriteToCatalog(body);
        return { documents: [], entries: [] };
      }
      return baseRequest(path, init);
    });

    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "超期退款怎么办？");

    const card = (await waitFor(() => {
      const node = panel.querySelector('[data-suggested-question="退款超时如何处理？"]') as HTMLElement | null;
      if (!node) throw new Error("suggested question not rendered");
      return node;
    })) as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: RESEARCH_COPY.assistantSuggestedConvert }));
    expect(
      await within(card).findByText(`${RESEARCH_COPY.assistantSuggestedConflict}版本已更新`),
    ).toBeTruthy();
    expect(
      panel.querySelector('[data-suggested-question="退款超时如何处理？"]')?.textContent,
    ).toContain("退款超时如何处理？");
    expect(mocks.knowledgeWrites).toHaveLength(0);

    fireEvent.click(within(card).getByRole("button", { name: RESEARCH_COPY.assistantSuggestedConvert }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    expect(mocks.knowledgeWrites[0]!.entry).toMatchObject({
      id: "OQ-002",
      status: "待确认",
    });
    expect(
      await within(card).findByText(RESEARCH_COPY.assistantSuggestedConverted("OQ-002")),
    ).toBeTruthy();
  });

  it("polls an async agent run for the selected material and renders the reply", async () => {
    const baseRequest = mocks.request.getMockImplementation()!;
    let polls = 0;
    const seen: { path: string; init?: { method?: string; body?: string } }[] = [];
    mocks.request.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        seen.push({ path, init });
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          return { available: false, pending: true, requestId: "req-analysis", retryable: true };
        }
        if (path === "/api/workbench/assistant/requests/req-analysis") {
          polls += 1;
          if (polls === 1) {
            return { available: false, pending: true, requestId: "req-analysis", retryable: true };
          }
          return mocks.assistantReply;
        }
        return baseRequest(path, init);
      },
    );

    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();
    const checkbox = screen
      .getAllByRole("checkbox")
      .find((element) => element.getAttribute("aria-label")?.includes("MAT-001"));
    expect(checkbox).toBeTruthy();
    fireEvent.click(checkbox!);
    await waitFor(() => expect(document.querySelector("[data-selection-count]")).toBeTruthy());
    const panel = openPanel();
    ask(panel, "分析");

    expect(panel.querySelector("[data-agent-loading]")).toBeTruthy();
    const replyBlock = (await waitFor(
      () => {
        const node = panel.querySelector("[data-assistant-reply]") as HTMLElement | null;
        if (!node?.textContent?.includes("客户希望支持导出")) throw new Error("reply not rendered");
        return node;
      },
      { timeout: 3000 },
    )) as HTMLElement;
    expect(replyBlock.textContent).toContain("客户希望支持导出");
    expect(panel.querySelector("[data-agent-loading]")).toBeNull();
    expect(polls).toBe(2);

    const submit = seen.find(
      (call) => call.path === "/api/workbench/assistant" && call.init?.method === "POST",
    );
    const payload = JSON.parse(submit?.init?.body ?? "{}") as {
      message?: string;
      context?: { scope?: string; materialIds?: string[] };
    };
    expect(payload.message).toBe("分析");
    expect(payload.context).toMatchObject({ scope: "selection", materialIds: ["MAT-001"] });
  });

  it("keeps legacy plain-text replies working without structured sections", async () => {
    mocks.assistantReply = { available: true, reply: "旧版纯文本回答。" };
    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "旧问题？");

    const replyBlock = (await waitFor(() => {
      const node = panel.querySelector("[data-assistant-reply]") as HTMLElement | null;
      if (!node?.textContent?.includes("旧版纯文本回答。")) throw new Error("legacy reply not rendered");
      return node;
    })) as HTMLElement;
    expect(replyBlock.querySelector("[data-assistant-ungrounded]")).toBeNull();
    expect(replyBlock.querySelector("[data-assistant-citations]")).toBeNull();
    expect(replyBlock.querySelector("[data-assistant-suggestions]")).toBeNull();
    expect(mocks.createDocComment).toHaveBeenCalledTimes(1);
  });

  it("shows loading, retries a failed natural-language request, and renders compound cards", async () => {
    mocks.assistantReply = {
      available: true,
      intent: "compound",
      reply: "已完成整理与缺口扫描。",
      results: [
        {
          kind: "drafts",
          available: true,
          entries: [
            { category: "business_rule", title: "复合草稿", content: "复合内容", source: "MAT-001" },
          ],
        },
        {
          kind: "gap_questions",
          available: true,
          questions: [
            {
              title: "复合缺口？",
              content: "补充",
              gapType: "missing_rule",
              reason: "原因",
              sources: ["MAT-001"],
              priority: "medium",
              existingOqId: null,
              updateable: false,
            },
          ],
        },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    let attempts = 0;
    let rejectFirst: ((error: Error) => void) | null = null;
    mocks.request.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/assistant") {
        attempts += 1;
        if (attempts === 1) {
          return new Promise((_, reject) => {
            rejectFirst = reject;
          });
        }
      }
      return baseRequest(path, init);
    });

    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "先整理所选素材，再扫描知识缺口");
    await waitFor(() => expect(rejectFirst).not.toBeNull());
    expect(panel.querySelector("[data-agent-loading]")).toBeTruthy();
    rejectFirst!(new Error("网络中断"));

    expect(
      await within(panel).findByText(`${RESEARCH_COPY.agentRequestFailed}网络中断`),
    ).toBeTruthy();
    const retry = panel.querySelector("[data-agent-retry]") as HTMLButtonElement;
    expect(retry).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() => expect(panel.querySelectorAll("[data-agent-card]").length).toBe(2));
    expect(panel.textContent).toContain(RESEARCH_COPY.draftCardTitle(1));
    expect(panel.textContent).toContain(RESEARCH_COPY.gapCardTitle(1));
    expect(attempts).toBe(2);
  });

  it("times out a slow agent request, shows a retryable failure and succeeds on retry", async () => {
    mocks.gapReply = {
      available: true,
      questions: [
        {
          title: "超时后重试的缺口？",
          content: "补充",
          gapType: "missing_rule",
          reason: "原因",
          sources: ["MAT-001"],
          priority: "medium",
          existingOqId: null,
          updateable: false,
        },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    let attempts = 0;
    let aborted = false;
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => {
        if (path === "/api/workbench/assistant") {
          attempts += 1;
          if (attempts === 1) {
            return new Promise((_, reject) => {
              init?.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
              });
            });
          }
        }
        return baseRequest(path, init);
      },
    );

    renderWorkbench({ agentTimeouts: { gap_questions: 20 } });
    await waitForCatalog();
    const panel = openPanel();
    fireEvent.click(panel.querySelector('[data-agent-chip="gap_scan"]') as HTMLElement);
    expect(panel.querySelector("[data-agent-loading]")).toBeTruthy();

    const errorNode = await waitFor(() => {
      const node = panel.querySelector("[data-agent-error]") as HTMLElement | null;
      if (!node) throw new Error("failure card missing");
      return node;
    });
    expect(errorNode.textContent).toContain(RESEARCH_COPY.agentTimeout);
    expect(errorNode.querySelector("[data-agent-retry]")).toBeTruthy();
    expect(errorNode.querySelector("[data-agent-cancel]")).toBeTruthy();
    expect(panel.querySelector("[data-agent-loading]")).toBeNull();
    expect(aborted).toBe(true);
    expect((panel.querySelector('[data-agent-chip="gap_scan"]') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(errorNode.querySelector("[data-agent-retry]") as HTMLButtonElement);
    const gapCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="gaps"]') as HTMLElement | null;
      if (!node) throw new Error("gap card missing after retry");
      return node;
    });
    expect(gapCard.textContent).toContain("超时后重试的缺口？");
    expect(panel.querySelectorAll("[data-agent-error]").length).toBe(0);
    expect(attempts).toBe(2);
  });

  it("cancels an in-flight agent request and allows sending again", async () => {
    const baseRequest = mocks.request.getMockImplementation()!;
    let attempts = 0;
    let aborted = false;
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => {
        if (path === "/api/workbench/assistant") {
          attempts += 1;
          if (attempts === 1) {
            return new Promise((_, reject) => {
              init?.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
              });
            });
          }
        }
        return baseRequest(path, init);
      },
    );

    renderWorkbench({ agentTimeouts: { auto: 5_000 } });
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "这个素材说了什么？");
    await waitFor(() => expect(panel.querySelector("[data-agent-loading]")).toBeTruthy());
    const cancel = panel.querySelector("[data-agent-cancel]") as HTMLButtonElement;
    expect(cancel).toBeTruthy();
    fireEvent.click(cancel);

    await waitFor(() => expect(panel.querySelector("[data-agent-loading]")).toBeNull());
    expect(aborted).toBe(true);
    expect(panel.textContent).toContain(RESEARCH_COPY.agentCanceled);
    expect((panel.querySelector('[data-agent-chip="gap_scan"]') as HTMLButtonElement).disabled).toBe(false);
    expect((panel.querySelector("[data-agent-send]") as HTMLButtonElement).disabled).toBe(true);

    ask(panel, "这个素材说了什么？");
    await waitFor(() => expect(panel.textContent).toContain("客户希望支持导出（MAT-001）。"));
    expect(attempts).toBe(2);
    expect(panel.querySelectorAll("[data-agent-loading]").length).toBe(0);
  });

  it("turns an HTTP 500 response into a retryable failure that can be dismissed", async () => {
    const baseRequest = mocks.request.getMockImplementation()!;
    let attempts = 0;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/assistant") {
        attempts += 1;
        if (attempts === 1) {
          const error = new Error("API error: 500 Internal Server Error") as Error & { status?: number };
          error.status = 500;
          throw error;
        }
      }
      return baseRequest(path, init);
    });

    renderWorkbench();
    await waitForCatalog();
    const panel = openPanel();
    ask(panel, "这个素材说了什么？");
    const errorNode = await waitFor(() => {
      const node = panel.querySelector("[data-agent-error]") as HTMLElement | null;
      if (!node) throw new Error("failure card missing");
      return node;
    });
    expect(errorNode.textContent).toContain(`${RESEARCH_COPY.agentRequestFailed}API error: 500`);
    expect(errorNode.querySelector("[data-agent-retry]")).toBeTruthy();
    expect(errorNode.querySelector("[data-agent-cancel]")).toBeTruthy();

    fireEvent.click(errorNode.querySelector("[data-agent-retry]") as HTMLButtonElement);
    await waitFor(() => expect(panel.textContent).toContain("客户希望支持导出（MAT-001）。"));
    expect(panel.querySelectorAll("[data-agent-error]").length).toBe(0);

    // A new failure can be dismissed with its cancel button.
    attempts = 0;
    ask(panel, "再问一次");
    const secondError = await waitFor(() => {
      const node = panel.querySelector("[data-agent-error]") as HTMLElement | null;
      if (!node) throw new Error("second failure card missing");
      return node;
    });
    fireEvent.click(secondError.querySelector("[data-agent-cancel]") as HTMLButtonElement);
    await waitFor(() => expect(panel.querySelector("[data-agent-error]")).toBeNull());
  });

  it("resolves the context capsule across selection, preview, manual @ reference and removal", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: "doc-mat-2",
      doc_title: "MAT-002 现场录音",
      revision: 1,
      material_id: "MAT-002",
      name: "现场录音",
      material_type: "音视频",
      source: "现场走访",
      collected_at: "2026-12-02",
      related_requirements: [],
      status: "待处理",
      searchable_text: "现场录音正文",
      issues: [],
    });
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();

    const composer = () => document.querySelector("[data-agent-composer]") as HTMLElement;
    const scope = () => document.querySelector("[data-context-scope]")?.textContent ?? "";
    expect(scope()).toContain(RESEARCH_COPY.contextGlobal);

    clickMaterial("MAT-001");
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    await waitFor(() => expect(scope()).toContain(RESEARCH_COPY.contextPreview("客户访谈")));

    ensureMaterialsZone();
    fireEvent.click(screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel("MAT-002") }));
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    await waitFor(() => expect(scope()).toContain(RESEARCH_COPY.contextSelection(1)));
    expect(composer().querySelector('[data-context-material="MAT-002"]')).toBeTruthy();

    fireEvent.click(within(composer()).getByRole("button", { name: RESEARCH_COPY.contextRemove("现场录音") }));
    await waitFor(() => expect(scope()).toContain(RESEARCH_COPY.contextPreview("客户访谈")));

    fireEvent.click(composer().querySelector("[data-context-add]") as HTMLElement);
    fireEvent.click(
      (await screen.findByRole("option", { name: /MAT-002/ })) as HTMLElement,
    );
    await waitFor(() => expect(scope()).toContain(RESEARCH_COPY.contextReference(1)));
    expect(composer().querySelector('[data-context-material="MAT-002"]')).toBeTruthy();

    fireEvent.click(within(composer()).getByRole("button", { name: RESEARCH_COPY.contextRemove("现场录音") }));
    await waitFor(() => expect(scope()).toContain(RESEARCH_COPY.contextPreview("客户访谈")));

    fireEvent.click(within(composer()).getByRole("button", { name: RESEARCH_COPY.contextRemove("客户访谈") }));
    await waitFor(() => expect(scope()).toContain(RESEARCH_COPY.contextGlobal));
  });

  it("moves focus into the evidence drawer, closes with Escape and restores the trigger focus", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    const card = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    const trigger = within(card).getByRole("button", { name: RESEARCH_COPY.evidenceDrawerOpen("BR-001") }) as HTMLElement;
    trigger.focus();
    fireEvent.click(trigger);

    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    const back = within(drawer).getByRole("button", { name: RESEARCH_COPY.evidenceDrawerBack });
    expect(document.activeElement).toBe(back);
    fireEvent.keyDown(drawer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle })).toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByLabelText(RESEARCH_COPY.agentInputLabel)).toBeTruthy();
    expect(document.querySelector('[data-context-scope]')).toBeTruthy();
  });
});

describe("ResearchWorkbench topbar delivery, extraction badges and material multi-select", () => {
  function addMaterial(
    fixture: Record<string, unknown>,
    id: string,
    name: string,
    status: string,
    overrides: Record<string, unknown> = {},
  ) {
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: `doc-${id}`,
      doc_title: `${id} ${name}`,
      revision: 1,
      material_id: id,
      name,
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-18",
      related_requirements: [],
      status,
      searchable_text: `正文 ${id}`,
      issues: [],
      ...overrides,
    });
  }

  function addRuleEntry(
    fixture: Record<string, unknown>,
    id: string,
    sourceMaterialId: string,
    status: string,
  ) {
    const rule = (fixture.knowledge as { key: string; entries: Record<string, unknown>[] }[]).find(
      (category) => category.key === "business_rule",
    )!;
    rule.entries.push({
      id,
      title: `规则 ${id}`,
      content: "规则内容",
      source: sourceMaterialId,
      related_requirements: [],
      status,
      source_material_ids: [sourceMaterialId],
      line: 9,
      issues: [],
    });
  }

  it("opens the shared delivery flow from the topbar + 投递素材 action and archives text and file materials", async () => {
    renderWorkbench();
    await waitForCatalog();

    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    const topButton = within(toolbar).getByRole("button", { name: RESEARCH_COPY.topDeliverOpen });
    const leftButton = document.querySelector("[data-deliver-open]") as HTMLButtonElement;
    expect(topButton.getAttribute("aria-expanded")).toBe("false");
    expect(leftButton.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(topButton);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    expect(topButton.getAttribute("aria-expanded")).toBe("true");
    expect(leftButton.getAttribute("aria-expanded")).toBe("true");

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["a"], "访谈一.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
      expect(created.title).toBe("MAT-002 访谈一");
      expect(created.content).toContain("## 可检索文本\n\n门店每周一补货。");
      expect(created.content).toContain("- [补充附件.png](https://files/补充附件.png)");
    });
    expect(await screen.findByText("已归档 MAT-002，画布已刷新。")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull());
    // Empty auto-extraction lands in the review queue with a batch summary;
    // switch back to materials and reopen delivery from its header trigger.
    await waitFor(() => expect(document.querySelector("[data-review-current-batch]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("knowledgeView=review&extract=MAT-002"),
    );
    await openZoneFromRail("materials");
    expect(document.querySelector("[data-materials-zone]")).toBeTruthy();
    const currentDeliver = document.querySelector("[data-deliver-open]") as HTMLButtonElement;
    expect(currentDeliver).toBeTruthy();
    fireEvent.click(currentDeliver);
    expect(screen.getByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
  });

  it("shows extracted and unextracted icons with token colors and legacy status support", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[])[0]!.status = "待处理";
    addMaterial(fixture, "MAT-002", "现场录音", "待处理");
    addMaterial(fixture, "MAT-003", "历史整理", "已处理");
    addMaterial(fixture, "MAT-004", "废弃引用", "待处理");
    addRuleEntry(fixture, "BR-002", "MAT-004", "已废弃");
    mocks.catalog = fixture;

    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const badgeOf = (materialId: string) =>
      document.querySelector(
        `[data-material="${materialId}"] [data-extraction-state]`,
      ) as HTMLElement | null;

    expect(badgeOf("MAT-001")?.getAttribute("data-extraction-state")).toBe("extracted");
    expect(badgeOf("MAT-001")?.textContent).toContain(RESEARCH_COPY.materialExtractedBadge);
    expect(badgeOf("MAT-001")?.className).toContain("text-success");
    expect(badgeOf("MAT-002")?.getAttribute("data-extraction-state")).toBe("unextracted");
    expect(badgeOf("MAT-002")?.textContent).toContain(RESEARCH_COPY.materialReadyUnextractedBadge);
    expect(badgeOf("MAT-002")?.className).toContain("text-info");
    expect(badgeOf("MAT-003")?.getAttribute("data-extraction-state")).toBe("extracted");
    expect(badgeOf("MAT-004")?.getAttribute("data-extraction-state")).toBe("unextracted");
  });

  it("toggles a material checkbox without changing preview, and previewing keeps the selection", async () => {
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const materialButton = document.querySelector('[data-material="MAT-001"]') as HTMLElement;
    const checkbox = screen.getByRole("checkbox", {
      name: RESEARCH_COPY.materialSelectLabel("MAT-001"),
    });
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    // Entering the materials zone already previews the first material; toggling
    // a checkbox must not change that preview.
    expect(materialButton.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("[data-selection-count]")?.textContent).toContain(
      RESEARCH_COPY.materialSelectionCount(1),
    );
    expect(document.querySelector("[data-selection-count]")?.textContent).toContain(
      RESEARCH_COPY.materialSelectionCount(1),
    );

    fireEvent.click(materialButton);
    await waitFor(() => expect(materialButton.getAttribute("aria-pressed")).toBe("true"));
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector("[data-selection-count]")?.textContent).toContain(
      RESEARCH_COPY.materialSelectionCount(1),
    );
  });

  it("scopes select-all and select-all-unextracted to the visible filtered and searched list", async () => {
    const fixture = catalogFixture();
    addMaterial(fixture, "MAT-002", "现场录音", "待处理", {
      material_type: "音视频",
      source: "现场走访",
    });
    addMaterial(fixture, "MAT-003", "退款规则摘录", "待处理", {
      material_type: "制度文档",
      source: "财务部",
    });
    addRuleEntry(fixture, "BR-002", "MAT-003", "待确认");
    mocks.catalog = fixture;

    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const checkboxFor = (materialId: string) =>
      screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel(materialId) });
    const selectionCount = () =>
      document.querySelector("[data-selection-count]")?.textContent ?? "";

    fireEvent.click(checkboxFor("MAT-003"));
    expect(checkboxFor("MAT-003").getAttribute("aria-checked")).toBe("true");

    const search = screen.getByLabelText(RESEARCH_COPY.navSearch);
    fireEvent.change(search, { target: { value: "现场" } });
    expect(document.querySelector('[data-material="MAT-003"]')).toBeNull();
    expect(selectionCount()).toContain(RESEARCH_COPY.materialSelectionCount(1));

    const selectAll = screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectAll });
    fireEvent.click(selectAll);
    await waitFor(() => expect(selectionCount()).toContain(RESEARCH_COPY.materialSelectionCount(3)));
    expect(checkboxFor("MAT-001").getAttribute("aria-checked")).toBe("true");
    expect(checkboxFor("MAT-002").getAttribute("aria-checked")).toBe("true");

    fireEvent.click(selectAll);
    await waitFor(() => expect(selectionCount()).toContain(RESEARCH_COPY.materialSelectionCount(1)));
    expect(checkboxFor("MAT-001").getAttribute("aria-checked")).toBe("false");
    expect(checkboxFor("MAT-002").getAttribute("aria-checked")).toBe("false");

    fireEvent.change(search, { target: { value: "" } });
    expect(checkboxFor("MAT-003").getAttribute("aria-checked")).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: RESEARCH_COPY.materialSelectAllUnextracted }),
    );
    await waitFor(() => expect(selectionCount()).toContain(RESEARCH_COPY.materialSelectionCount(2)));
    expect(checkboxFor("MAT-002").getAttribute("aria-checked")).toBe("true");
    expect(checkboxFor("MAT-001").getAttribute("aria-checked")).toBe("false");
    expect(checkboxFor("MAT-003").getAttribute("aria-checked")).toBe("true");
  });
});

describe("MULT-108 research deliverable entry", () => {
  it("opens the 调研成稿 / 会议总结 workspace from the left rail without a new nav level", async () => {
    renderWorkbench();
    await waitForCatalog();
    const entry = document.querySelector('[data-zone="deliverables"]') as HTMLElement;
    expect(entry).toBeTruthy();
    expect(entry.textContent).toContain(RESEARCH_COPY.zoneLabels.deliverables);
    fireEvent.click(entry);
    expect(await screen.findByRole("region", { name: RESEARCH_COPY.deliverable.title })).toBeTruthy();
  });
});

describe("ResearchWorkbench structured review, conflict diff and inline actions (MULT-122)", () => {
  function openAgentPanel() {
    return assistantPanel();
  }

  it("shows asset category, review state, source anchor and accessible quick actions; ignore deprecates", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="OQ-001"]')).toBeTruthy());

    const rule = document.querySelector('[data-entry="BR-001"]') as HTMLElement;
    expect(rule.querySelector('[data-asset-category="RULE"]')).toBeTruthy();
    expect(rule.getAttribute("data-review-state")).toBe("confirmed");
    expect(rule.querySelector('[data-source-anchor="BR-001"]')?.textContent).toContain(
      "客户访谈 · 客户现场",
    );
    expect(within(rule).getByRole("button", { name: `${RESEARCH_COPY.knowledgeEditEntry} BR-001` })).toBeTruthy();
    expect(within(rule).getByRole("button", { name: RESEARCH_COPY.unlockAction })).toBeTruthy();

    const oq = document.querySelector('[data-entry="OQ-001"]') as HTMLElement;
    await waitFor(() => expect(oq.getAttribute("data-kind")).toBe("added"));
    expect(oq.querySelector('[data-asset-category="RULE"]')).toBeTruthy();
    expect(oq.getAttribute("data-review-state")).toBe("added");
    expect(oq.querySelector('[data-review-status="conflict"]')).toBeNull();
    expect(oq.querySelector("[data-conflict-block]")).toBeNull();
    expect(oq.querySelector("[data-conflict-diff]")).toBeNull();
    expect(oq.querySelector("[data-conflict-degraded]")).toBeNull();
    expect(oq.querySelector("[data-arbitrate]")).toBeNull();
    expect(within(oq).queryByText(RESEARCH_COPY.conflictArbitrationTitle)).toBeNull();
    expect(within(oq).getByRole("button", { name: `${RESEARCH_COPY.cardConfirmAdopt} OQ-001` })).toBeTruthy();
    expect(within(oq).getByRole("button", { name: `${RESEARCH_COPY.knowledgeEditEntry} OQ-001` })).toBeTruthy();
    expect(within(oq).getByRole("button", { name: `${RESEARCH_COPY.cardIgnore} OQ-001` })).toBeTruthy();

    fireEvent.click(within(oq).getByRole("button", { name: `${RESEARCH_COPY.cardIgnore} OQ-001` }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.action).toBe("deprecate");
    expect(write.entryId).toBe("OQ-001");
    expect(String(write.message)).toContain("忽略调研资产 OQ-001");
    expect(await screen.findByText(RESEARCH_COPY.cardIgnored("OQ-001"))).toBeTruthy();
  });

  it("explains a real conflict without a previous snapshot and keeps confirm/edit/ignore instead of fake diff or arbitration", async () => {
    mocks.changesEntries = {
      "OQ-001": entryChange("conflict"),
    };
    renderWorkbench();
    await waitForCatalog();
    const oq = await waitFor(() => {
      const node = document.querySelector('[data-entry="OQ-001"]') as HTMLElement | null;
      if (!node || node.getAttribute("data-kind") !== "conflict") throw new Error("conflict card missing");
      return node;
    });

    expect(oq.getAttribute("data-review-state")).toBe("conflict");
    expect(oq.querySelector('[data-review-status="conflict"]')?.textContent).toContain(RESEARCH_COPY.conflictBadge);
    expect(oq.querySelector("[data-conflict-block]")).toBeTruthy();
    expect(oq.querySelector("[data-conflict-degraded]")?.textContent).toContain(RESEARCH_COPY.conflictOldMissing);
    expect(oq.querySelector("[data-conflict-diff]")).toBeNull();
    expect(oq.querySelector("[data-conflict-column]")).toBeNull();
    expect(oq.querySelector("[data-arbitrate]")).toBeNull();
    expect(within(oq).queryByRole("button", { name: RESEARCH_COPY.conflictAdoptNew })).toBeNull();
    expect(within(oq).queryByRole("button", { name: RESEARCH_COPY.conflictKeepExisting })).toBeNull();
    expect(within(oq).queryByRole("button", { name: RESEARCH_COPY.conflictMerge })).toBeNull();
    expect(within(oq).getByRole("button", { name: `${RESEARCH_COPY.cardConfirmAdopt} OQ-001` })).toBeTruthy();
    expect(within(oq).getByRole("button", { name: `${RESEARCH_COPY.knowledgeEditEntry} OQ-001` })).toBeTruthy();
    expect(within(oq).getByRole("button", { name: `${RESEARCH_COPY.cardIgnore} OQ-001` })).toBeTruthy();
  });

  it("arbitrates conflict cards with structured decision codes and keeps the legacy action compatible", async () => {
    const conflictChanges = {
      "OQ-001": entryChange("conflict", { previous: OQ_PREVIOUS_SNAPSHOT }),
    };
    mocks.changesEntries = conflictChanges;
    renderWorkbench();
    await waitForCatalog();
    const oq = await waitFor(() => {
      const node = document.querySelector('[data-entry="OQ-001"]') as HTMLElement | null;
      if (!node || node.getAttribute("data-kind") !== "conflict") throw new Error("conflict card missing");
      return node;
    });
    expect(oq.querySelector("[data-conflict-diff]")).toBeTruthy();
    expect(oq.querySelector("[data-conflict-degraded]")).toBeNull();

    fireEvent.click(within(oq).getByRole("button", { name: RESEARCH_COPY.conflictAdoptNew }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const adopt = mocks.knowledgeWrites[0]!;
    expect(adopt.action).toBe("arbitrate");
    expect(adopt.entryId).toBe("OQ-001");
    expect(adopt.decisionCode).toBe("adopt_new");
    expect(adopt.decision).toBe(RESEARCH_COPY.conflictAdoptNew);
    expect((adopt.entry as { id: string; content: string }).id).toBe("OQ-001");
    expect((adopt.entry as { content: string }).content).toBe("电子发票待确认");
    expect(String(adopt.message)).toContain("裁决冲突 OQ-001");

    cleanup();
    resetFixtures();
    mocks.changesEntries = conflictChanges;
    renderWorkbench();
    await waitForCatalog();
    const keepOq = await waitFor(() => {
      const node = document.querySelector('[data-entry="OQ-001"]') as HTMLElement | null;
      if (!node || node.getAttribute("data-kind") !== "conflict") throw new Error("conflict card missing");
      return node;
    });
    fireEvent.click(within(keepOq).getByRole("button", { name: RESEARCH_COPY.conflictKeepExisting }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const keep = mocks.knowledgeWrites[0]!;
    expect(keep.action).toBe("arbitrate");
    expect(keep.decisionCode).toBe("keep_existing");
    expect(keep.decision).toBe(RESEARCH_COPY.conflictKeepExisting);
    expect(keep.entry).toBeUndefined();
  });

  it("uses the previous-version snapshot for the left column of a real conflict and degrades honestly when absent", async () => {
    mocks.changesEntries = {
      "OQ-001": {
        change: "conflict",
        doc_id: "doc-oq",
        revision: 2,
        version_number: 2,
        previous_version: 1,
        changed_fields: ["content"],
        previous: OQ_PREVIOUS_SNAPSHOT,
      },
    };
    renderWorkbench();
    await waitForCatalog();
    const oq = await waitFor(() => {
      const node = document.querySelector('[data-entry="OQ-001"]') as HTMLElement | null;
      if (!node || node.getAttribute("data-kind") !== "conflict") throw new Error("conflict card missing");
      return node;
    });
    expect(oq.querySelector('[data-conflict-column="existing"]')?.textContent).toContain("纸质发票需盖章");
    expect(oq.querySelector('[data-conflict-column="existing"]')?.textContent).toContain("发票旧规则");
    expect(oq.querySelector('[data-conflict-column="incoming"]')?.textContent).toContain("电子发票待确认");
    expect(oq.querySelector("[data-conflict-degraded]")).toBeNull();
    expect(oq.querySelector('[data-arbitrate="adopt_new"]')).toBeTruthy();
    expect(oq.querySelector('[data-arbitrate="keep_existing"]')).toBeTruthy();
  });

  it("shows amber draft conflict diff and arbitrates adopt_new against the existing entry", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        {
          category: "business_rule",
          title: "退款新口径",
          content: "14 天内可退款",
          source: "MAT-001",
          conflictWith: "BR-001",
          conflictReason: "与现行 7 天口径冲突",
        },
        { category: "business_rule", title: "导出规则", content: "支持导出", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openAgentPanel();
    fireEvent.click(panel.querySelector('[data-agent-chip="extract"]') as HTMLElement);
    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(2))) throw new Error("draft card missing");
      return node;
    });
    const conflictDraft = draftCard.querySelector('[data-draft="BR-002"]') as HTMLElement;
    expect(conflictDraft.querySelector('[data-draft-conflict="BR-001"]')).toBeTruthy();
    expect(conflictDraft.querySelector('[data-conflict-column="existing"]')?.textContent).toContain("7 天内可退款");
    expect(conflictDraft.querySelector('[data-conflict-column="incoming"]')?.textContent).toContain("14 天内可退款");
    expect(conflictDraft.textContent).toContain(RESEARCH_COPY.assistantDraftConflictReasonLabel);

    fireEvent.click(within(conflictDraft).getByRole("button", { name: RESEARCH_COPY.conflictAdoptNew }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.categoryKey).toBe("business_rule");
    expect(write.action).toBe("arbitrate");
    expect(write.entryId).toBe("BR-001");
    expect(write.decisionCode).toBe("adopt_new");
    expect(write.decision).toBe(RESEARCH_COPY.conflictAdoptNew);
    expect((write.entry as { title: string; content: string; source: string }).title).toBe("退款新口径");
    expect((write.entry as { content: string }).content).toBe("14 天内可退款");
    expect((write.entry as { source: string }).source).toBe("MAT-001");
    expect(draftCard.querySelector('[data-draft="BR-002"]')).toBeNull();
    expect(await within(panel).findByText(RESEARCH_COPY.assistantDraftConflictResolved("采用新规则", "BR-001"))).toBeTruthy();
  });

  it("batch confirms non-conflicting drafts across categories in one click", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "支持导出", source: "MAT-001" },
        { category: "open_question", title: "导出格式", content: "格式待确认", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const panel = openAgentPanel();
    fireEvent.click(panel.querySelector('[data-agent-chip="extract"]') as HTMLElement);
    const draftCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="drafts"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.draftCardTitle(2))) throw new Error("draft card missing");
      return node;
    });
    expect(mocks.knowledgeWrites).toHaveLength(0);

    fireEvent.click(within(draftCard).getByRole("button", { name: RESEARCH_COPY.assistantDraftBatchAdopt }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(2));
    expect(mocks.knowledgeWrites[0]!.categoryKey).toBe("business_rule");
    expect((mocks.knowledgeWrites[0]!.entries as { id: string }[])[0]!.id).toBe("BR-002");
    expect(mocks.knowledgeWrites[1]!.categoryKey).toBe("open_question");
    expect((mocks.knowledgeWrites[1]!.entries as { id: string }[])[0]!.id).toBe("OQ-002");
    expect(await within(panel).findByText(RESEARCH_COPY.assistantDraftBatchAdopted(2))).toBeTruthy();
    expect(draftCard.querySelector("[data-draft]")).toBeNull();
  });

  it("edits, ignores and batch writes gap questions", async () => {
    mocks.gapReply = {
      available: true,
      questions: [
        {
          title: "退款超期如何处理？",
          content: "补充超期处理",
          gapType: "missing_rule",
          reason: "素材未说明超期",
          sources: ["MAT-001"],
          priority: "high",
          existingOqId: null,
          updateable: false,
        },
        {
          title: "发票规则",
          content: "补充专票规则",
          gapType: "missing_boundary",
          reason: "现有 OQ 未说明专票",
          sources: ["MAT-001"],
          priority: "low",
          existingOqId: "OQ-001",
          updateable: true,
        },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    const panel = openAgentPanel();
    fireEvent.click(panel.querySelector('[data-agent-chip="gap_scan"]') as HTMLElement);
    const gapCard = await waitFor(() => {
      const node = panel.querySelector('[data-agent-card="gaps"]') as HTMLElement | null;
      if (!node?.textContent?.includes(RESEARCH_COPY.gapCardTitle(2))) throw new Error("gap card missing");
      return node;
    });

    const first = gapCard.querySelector('[data-gap-question="new:退款超期如何处理？"]') as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: RESEARCH_COPY.assistantGapEdit }));
    fireEvent.change(within(first).getByLabelText(RESEARCH_COPY.assistantGapEditTitleLabel), {
      target: { value: "退款超期如何处理（修订）？" },
    });
    fireEvent.click(within(first).getByRole("button", { name: RESEARCH_COPY.assistantGapSaveEdit }));
    expect(first.textContent).toContain("退款超期如何处理（修订）？");

    const second = gapCard.querySelector('[data-gap-question="OQ-001:发票规则"]') as HTMLElement;
    fireEvent.click(within(second).getByRole("button", { name: RESEARCH_COPY.assistantGapIgnore }));
    expect(gapCard.querySelector('[data-gap-question="OQ-001:发票规则"]')).toBeNull();

    fireEvent.click(within(gapCard).getByRole("button", { name: RESEARCH_COPY.assistantGapBatchWrite }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0]!;
    expect(write.categoryKey).toBe("open_question");
    expect(write.action).toBe("upsert");
    expect((write.entry as { title: string }).title).toBe("退款超期如何处理（修订）？");
    expect(await within(panel).findByText(RESEARCH_COPY.assistantGapBatchWritten(1))).toBeTruthy();
    expect(gapCard.querySelector("[data-gap-question]")).toBeNull();
  });
});

describe("ResearchWorkbench viewport-bounded layout (MULT-136)", () => {
  it("bounds the workspace height and gives each rail its own scroll container", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const root = document.querySelector("[data-research-workbench]") as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("overflow-hidden");

    const layout = document.querySelector("[data-research-layout]") as HTMLElement;
    expect(layout).toBeTruthy();
    expect(layout.className).toContain("grid");
    expect(layout.className).toContain("min-h-0");
    expect(layout.className).toContain("flex-1");
    expect(layout.className).toContain("grid-cols-1");
    expect(layout.className).toContain("overflow-y-auto");
    expect(layout.className).toContain("lg:overflow-hidden");
    expect(layout.className).toContain("lg:grid-rows-[minmax(0,1fr)]");

    const rail = document.querySelector("[data-zone-rail]") as HTMLElement;
    expect(layout.contains(rail)).toBe(true);
    expect(rail.className).toContain("min-h-0");
    expect(rail.className).toContain("lg:overflow-y-auto");

    const canvas = document.querySelector("[data-knowledge-main]") as HTMLElement;
    expect(layout.contains(canvas)).toBe(true);
    expect(canvas.className).toContain("min-h-0");
    expect(canvas.className).toContain("overflow-hidden");
    const list = document.querySelector("[data-knowledge-list]") as HTMLElement;
    expect(list).toBeTruthy();
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).toContain("min-h-0");
    expect(list.className).toContain("flex-1");
    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    expect(toolbar).toBeTruthy();
    expect(toolbar.contains(list)).toBe(false);

    const aside = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(layout.contains(aside)).toBe(true);
    expect(aside.getAttribute("data-agent-rail")).not.toBeNull();
    expect(aside.className).toContain("relative");
    expect(aside.className).toContain("min-h-0");
    expect(aside.className).toContain("overflow-hidden");
    expect(aside.className).not.toContain("min-h-[420px]");
    expect(aside.className).toContain("lg:h-auto");
    expect(aside.className).toContain("lg:max-h-none");

    const conversation = aside.querySelector("[data-agent-conversation]") as HTMLElement;
    expect(conversation.className).toContain("flex-1");
    expect(conversation.className).toContain("min-h-0");
    expect(conversation.className).toContain("overflow-y-auto");

    const composer = aside.querySelector("[data-agent-composer]") as HTMLElement;
    expect(composer.className).toContain("shrink-0");
    expect(composer.querySelector("[data-context-scope]")).toBeTruthy();
  });

  it("keeps the three-column layout across the 1024-1279px range with a visible Agent entry", async () => {
    renderWorkbench();
    await waitForCatalog();

    const layout = document.querySelector("[data-research-layout]") as HTMLElement;
    expect(layout.className).toContain("lg:grid-cols-[200px_minmax(0,1fr)_300px]");
    expect(layout.className).toContain("xl:grid-cols-[272px_minmax(0,1fr)_360px]");

    const aside = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(aside.classList.contains("hidden")).toBe(false);
    expect(aside.querySelector("[data-agent-composer]")).toBeTruthy();
    expect(aside.querySelector("textarea[data-agent-input]")).toBeTruthy();
    expect(aside.querySelector("[data-agent-send]")).toBeTruthy();
  });

  it("auto-scrolls the conversation to newly arrived turn content", async () => {
    renderWorkbench();
    await waitForCatalog();

    const conversation = document.querySelector("[data-agent-conversation]") as HTMLElement;
    Object.defineProperty(conversation, "scrollHeight", { configurable: true, get: () => 1240 });
    conversation.scrollTop = 0;

    const baseRequest = mocks.request.getMockImplementation()!;
    let releaseAssistant: (value: unknown) => void = () => {};
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/assistant") {
        return await new Promise((resolve) => {
          releaseAssistant = resolve;
        });
      }
      return baseRequest(path, init);
    });

    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.agentInputLabel), {
      target: { value: "这个项目有哪些待确认规则？" },
    });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.agentSend }));

    await waitFor(() => expect(document.querySelector("[data-agent-loading]")).toBeTruthy());
    await waitFor(() => expect(conversation.scrollTop).toBe(1240));

    conversation.scrollTop = 0;
    releaseAssistant({ available: true, reply: "共有 1 条待确认规则。" });

    expect(
      await within(conversation).findByText("共有 1 条待确认规则。"),
    ).toBeTruthy();
    await waitFor(() => expect(conversation.scrollTop).toBe(1240));
  });
});

describe("ResearchWorkbench left rail density (MULT-145)", () => {
  it("constrains the material list to one shrinkable track and moves resting hints to titles", async () => {
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const section = document.querySelector("[data-material-list]") as HTMLElement;
    expect(section.className).toContain("min-w-0");
    expect(section.className).toContain("overflow-hidden");

    const list = section.querySelector("ul") as HTMLElement;
    expect(list.className).toContain("min-w-0");
    expect(list.className).toContain("grid-cols-1");

    const row = list.querySelector("li") as HTMLElement;
    expect(row.className).toContain("min-w-0");

    const materialButton = row.querySelector("[data-material]") as HTMLElement;
    expect(materialButton.className).toContain("min-w-0");
    const titleSpan = materialButton.querySelector(".line-clamp-2") as HTMLElement;
    expect(titleSpan.className).toContain("line-clamp-2");
    expect(titleSpan.className).toContain("break-words");
    expect(titleSpan.className).toContain("min-w-0");

    const toolbar = section.querySelector("[data-material-select-toolbar]") as HTMLElement;
    expect(toolbar).toBeTruthy();
    expect(toolbar.querySelector("p")).toBeNull();
    expect(toolbar.querySelector('[data-select-unextracted]')?.getAttribute("title")).toBe(
      RESEARCH_COPY.materialSelectScopeHint,
    );
    expect(toolbar.querySelector('[data-select-unextracted]')?.textContent).toBe(
      RESEARCH_COPY.materialSelectAllUnextracted,
    );

    const layout = document.querySelector("[data-research-layout]") as HTMLElement;
    expect(layout.className).toContain("lg:grid-cols-[200px_minmax(0,1fr)]");
    expect(layout.className).toContain("xl:grid-cols-[220px_minmax(0,1fr)]");
  });
});

describe("ResearchWorkbench material tree and composer intake (MULT-126)", () => {
  function pushMaterial(
    fixture: Record<string, unknown>,
    id: string,
    name: string,
    type: string,
    status: string,
    overrides: Record<string, unknown> = {},
  ) {
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: `doc-${id}`,
      doc_title: `${id} ${name}`,
      revision: 1,
      material_id: id,
      name,
      material_type: type,
      source: "客户现场",
      collected_at: "2026-12-18",
      related_requirements: [],
      status,
      searchable_text: `正文 ${id}`,
      issues: [],
      ...overrides,
    });
  }

  function syncCatalogOnCreate() {
    const baseCreate = mocks.createDoc.getMockImplementation();
    mocks.createDoc.mockImplementation(async (args: { title: string; content?: string; folderId?: string }) => {
      const doc = await baseCreate!(args as never);
      const match = /^(MAT-\d+)\s+(.*)$/.exec(args.title);
      const materialId = match?.[1] ?? "MAT-002";
      const name = match?.[2] ?? "素材";
      const searchableText = args.content?.split("## 可检索文本\n\n")[1]?.split(/\n\n## |\n*$/)[0]?.trim() ?? "";
      const materialType = /- 素材类型：([^\n]+)/.exec(args.content ?? "")?.[1]?.trim() || "访谈纪要";
      const catalog = mocks.catalog as Record<string, unknown>;
      (catalog.materials as Record<string, unknown>[]).push({
        doc_id: doc.id,
        doc_title: args.title,
        revision: 1,
        material_id: materialId,
        name,
        material_type: materialType,
        source: "随手记",
        collected_at: "2026-12-18",
        related_requirements: [],
        status: "待处理",
        searchable_text: searchableText,
        issues: [],
      });
      return doc;
    });
  }

  it("renders materials as a flat uncategorized list and scopes select-all to visible rows", async () => {
    const fixture = catalogFixture();
    pushMaterial(fixture, "MAT-002", "现场录音", "音视频", "待处理");
    pushMaterial(fixture, "MAT-003", "访谈补充", "访谈纪要", "待处理");
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    expect(document.querySelectorAll("[data-material-group]")).toHaveLength(0);
    const materialIds = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-material]")).map((item) =>
        item.getAttribute("data-material"),
      );
    expect(materialIds()).toEqual(["MAT-001", "MAT-002", "MAT-003"]);
    expect(document.querySelector("[data-material-filter]")).toBeNull();

    const search = screen.getByLabelText(RESEARCH_COPY.navSearch);
    fireEvent.change(search, { target: { value: "录音" } });
    expect(materialIds()).toEqual(["MAT-002"]);

    fireEvent.click(screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectAll }));
    await waitFor(() =>
      expect(document.querySelector("[data-selection-count]")?.textContent).toContain(
        RESEARCH_COPY.materialSelectionCount(1),
      ),
    );
    expect(
      screen
        .getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel("MAT-002") })
        .getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.change(search, { target: { value: "" } });
    expect(materialIds()).toEqual(["MAT-001", "MAT-002", "MAT-003"]);
    expect(
      screen
        .getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel("MAT-001") })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("keeps only matching flat rows under search and shows the empty state", async () => {
    const fixture = catalogFixture();
    pushMaterial(fixture, "MAT-002", "现场录音", "音视频", "待处理");
    pushMaterial(fixture, "MAT-003", "访谈补充", "访谈纪要", "待处理");
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const materialIds = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-material]")).map((item) =>
        item.getAttribute("data-material"),
      );
    const search = screen.getByLabelText(RESEARCH_COPY.navSearch);
    fireEvent.change(search, { target: { value: "录音" } });
    expect(materialIds()).toEqual(["MAT-002"]);
    expect(document.querySelector('[data-material="MAT-002"]')).toBeTruthy();

    fireEvent.change(search, { target: { value: "" } });
    expect(materialIds()).toEqual(["MAT-001", "MAT-002", "MAT-003"]);

    fireEvent.change(search, { target: { value: "不存在" } });
    expect(materialIds()).toEqual([]);
    expect(document.querySelector("[data-materials-empty]")?.textContent).toContain(
      RESEARCH_COPY.searchEmpty("不存在"),
    );
    expect(document.querySelector("[data-clear-material-filters]")).toBeTruthy();
  });

  it("shows the materials cold-start card without a deliver entry or old tree for a zero-material project", async () => {
    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const zone = document.querySelector("[data-materials-zone]") as HTMLElement;
    expect(zone.querySelector("[data-coldstart]")).toBeTruthy();
    expect(zone.querySelector("[data-materials-empty]")).toBeNull();
    expect(document.querySelectorAll("[data-material-group]")).toHaveLength(0);
    expect(document.querySelector("[data-material-filter]")).toBeNull();
    expect(document.querySelector("[data-deliver-open]")).toBeNull();
    // The assistant rail lives only in the knowledge workspace now (hidden mount excluded from roles).
    expect(screen.queryByRole("complementary", { name: RESEARCH_COPY.agentRailTitle })).toBeNull();
  });

  it("opens the delivery dialog prefilled with composer text and clears the composer", async () => {
    renderWorkbench();
    await waitForCatalog();
    const composer = document.querySelector("[data-agent-composer]") as HTMLElement;
    const input = within(composer).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;
    expect(within(composer).queryByRole("button", { name: /添加文件|添加附件/ })).toBeNull();

    fireEvent.change(input, { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(composer).getByRole("button", { name: RESEARCH_COPY.deliverOpen }));

    const dropBox = await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(
      (within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel) as HTMLTextAreaElement).value,
    ).toBe("门店每周一补货。");
    expect(input.value).toBe("");
  });

  it("delivers composer text through the delivery dialog and queues knowledge into the review store", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "每周补货", content: "门店每周一补货。", source: "MAT-002" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    syncCatalogOnCreate();

    const composer = document.querySelector("[data-agent-composer]") as HTMLElement;
    const input = within(composer).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(composer).getByRole("button", { name: RESEARCH_COPY.deliverOpen }));

    const dropBox = await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle });
    expect(
      (within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel) as HTMLTextAreaElement).value,
    ).toBe("门店每周一补货。");
    expect(input.value).toBe("");
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.title).toBe("MAT-002 门店每周一补货");
    expect(created.content).toContain("## 可检索文本\n\n门店每周一补货。");
    await waitFor(() => expect(knowledgeDraftRequestBodies()).toHaveLength(1));
    expect(knowledgeDraftRequestBodies()[0]).toEqual({ projectId: "p1", materialId: "MAT-002" });
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect(document.querySelector("[data-review-card]")!.textContent).toContain("每周补货");
    expect(await screen.findByText(RESEARCH_COPY.review.toastExtracted(1, 1))).toBeTruthy();
    ensureMaterialsZone();
    await waitFor(() => expect(document.querySelector('[data-material="MAT-002"]')).toBeTruthy());
  });
});

describe("ResearchWorkbench delivery overlay", () => {
  function pushCreatedMaterialOnCreate() {
    const baseCreate = mocks.createDoc.getMockImplementation();
    mocks.createDoc.mockImplementation(async (args: { title: string; content?: string; folderId?: string }) => {
      const doc = await baseCreate!(args as never);
      const match = /^(MAT-\d+)\s+(.*)$/.exec(args.title);
      const materials = (mocks.catalog as { materials: Record<string, unknown>[] }).materials;
      materials.push({
        doc_id: doc.id,
        doc_title: args.title,
        revision: 1,
        material_id: match?.[1] ?? "MAT-002",
        name: match?.[2] ?? "素材",
        material_type: "访谈纪要",
        source: "随手记",
        collected_at: "2026-12-19",
        related_requirements: [],
        status: "待处理",
        searchable_text: args.content?.split("## 可检索文本\n\n")[1]?.split(/\n/)[0]?.trim() ?? "",
        issues: [],
      });
      return doc;
    });
  }

  function press(element: Element) {
    fireEvent.pointerDown(element, { pointerType: "mouse", button: 0 });
    fireEvent.mouseDown(element, { button: 0 });
    fireEvent.pointerUp(element, { pointerType: "mouse", button: 0 });
    fireEvent.mouseUp(element, { button: 0 });
    fireEvent.click(element, { button: 0 });
  }

  it("keeps the dialog open when triggers or the backdrop are clicked, and closes via X, cancel and Escape with focus restored", async () => {
    renderWorkbench();
    await waitForCatalog();

    const topButton = document.querySelector("[data-top-deliver]") as HTMLButtonElement;
    const leftButton = document.querySelector("[data-deliver-open]") as HTMLButtonElement;
    expect(topButton).toBeTruthy();
    expect(leftButton).toBeTruthy();
    expect(topButton.getAttribute("aria-haspopup")).toBe("dialog");

    topButton.focus();
    fireEvent.click(topButton);
    await screen.findByRole("dialog", { name: RESEARCH_COPY.dropTitle });
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    expect(topButton.getAttribute("aria-expanded")).toBe("true");
    expect(leftButton.getAttribute("aria-expanded")).toBe("true");

    // A stray click on the toolbar entry (or the other trigger) must not
    // toggle the dialog closed or discard the draft.
    const note = document.getElementById("research-drop-note") as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: "门店每周一补货。" } });
    fireEvent.click(topButton);
    expect(screen.getByRole("dialog", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(note));
    fireEvent.click(leftButton);
    expect(screen.getByRole("dialog", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(note));

    // Clicking the backdrop (where the topbar button sits behind the modal)
    // keeps the dialog and its content.
    press(document.querySelector('[data-slot="dialog-overlay"]')!);
    expect(screen.getByRole("dialog", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    expect((document.getElementById("research-drop-note") as HTMLTextAreaElement).value).toBe(
      "门店每周一补货。",
    );
    expect(topButton.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(topButton));

    leftButton.focus();
    fireEvent.click(leftButton);
    await screen.findByRole("dialog", { name: RESEARCH_COPY.dropTitle });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.materialCancelEdit }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(leftButton));

    topButton.focus();
    fireEvent.click(topButton);
    await screen.findByRole("dialog", { name: RESEARCH_COPY.dropTitle });
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("research-drop-note")));
    fireEvent.keyDown(document.getElementById("research-drop-note")!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(topButton));
    expect(topButton.getAttribute("aria-expanded")).toBe("false");
    expect(leftButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("distinguishes the topbar entry from the dialog submit action by copy and markers", async () => {
    expect(RESEARCH_COPY.dropSend).toBe("确认投递");
    expect(RESEARCH_COPY.dropSend).not.toBe(RESEARCH_COPY.deliverOpen);
    expect(RESEARCH_COPY.topDeliverOpen).toBe("+ 投递素材");

    renderWorkbench();
    await waitForCatalog();
    const topButton = screen.getByRole("button", { name: RESEARCH_COPY.topDeliverOpen });
    expect(topButton.hasAttribute("data-top-deliver")).toBe(true);
    expect(topButton.getAttribute("aria-haspopup")).toBe("dialog");

    fireEvent.click(topButton);
    const dialog = await screen.findByRole("dialog", { name: RESEARCH_COPY.dropTitle });
    const submit = within(dialog).getByRole("button", { name: "确认投递" });
    const cancel = within(dialog).getByRole("button", { name: RESEARCH_COPY.materialCancelEdit });
    expect(submit.hasAttribute("data-deliver-submit")).toBe(true);
    expect(submit.getAttribute("type")).toBe("submit");
    expect(cancel.hasAttribute("data-deliver-cancel")).toBe(true);
  });

  it("closes the dialog immediately, shows the live importing material and finishes after upload", async () => {
    renderWorkbench();
    await waitForCatalog();

    const baseCreate = mocks.createDoc.getMockImplementation()!;
    let releaseCreate: () => void = () => {};
    mocks.createDoc.mockImplementationOnce(async (args: { title: string; content?: string; folderId?: string }) => {
      await new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });
      return baseCreate(args as never);
    });

    fireEvent.click(document.querySelector("[data-top-deliver]")!);
    const form = await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    ensureMaterialsZone();
    const liveMaterial = document.querySelector('[data-material="MAT-002"]') as HTMLElement | null;
    expect(liveMaterial).toBeTruthy();
    expect(liveMaterial?.querySelector('[data-parse-status="导入中"]')).toBeTruthy();

    releaseCreate();
    await waitFor(() =>
      expect(document.querySelector("[data-deliver-status]")?.textContent).toContain(
        RESEARCH_COPY.dropDone("MAT-002"),
      ),
    );
  });

  it("keeps the archive result and extraction progress visible once the new material is located", async () => {
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialOnCreate();

    const baseRequest = mocks.request.getMockImplementation()!;
    let releaseDrafts: (value: unknown) => void = () => {};
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/knowledge-drafts") {
        return await new Promise((resolve) => {
          releaseDrafts = resolve;
        });
      }
      return baseRequest(path, init);
    });

    fireEvent.click(document.querySelector("[data-top-deliver]")!);
    const form = await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(RESEARCH_COPY.dropDone("MAT-002"))).toBeTruthy();
    expect(
      await screen.findByText(RESEARCH_COPY.materialExtractGenerating("MAT-002")),
    ).toBeTruthy();

    const statusBars = document.querySelectorAll("[data-workbench-status]");
    expect(statusBars).toHaveLength(1);
    const statusBar = statusBars[0] as HTMLElement;
    expect(statusBar.getAttribute("role")).toBe("status");
    expect(statusBar.className).toContain("whitespace-nowrap");
    expect(statusBar.className).not.toContain("flex-wrap");
    expect(statusBar.querySelector("[data-deliver-status]")?.textContent).toContain(
      RESEARCH_COPY.dropDone("MAT-002"),
    );
    expect(statusBar.querySelector("[data-extract-status]")).toBeNull();

    const extractStatus = document.querySelector("[data-extract-status]");
    expect(extractStatus?.textContent).toContain(RESEARCH_COPY.materialExtractGenerating("MAT-002"));
    expect(
      document.querySelector('[data-material-detail="MAT-002"]')?.contains(extractStatus ?? null),
    ).toBe(true);

    await waitFor(() => expect(document.querySelector('[data-material="MAT-002"]')).toBeTruthy());
    expect(document.querySelector('[data-material="MAT-002"]')?.getAttribute("aria-pressed")).toBe("true");

    releaseDrafts({ available: true, entries: [] });
    expect(await screen.findByText(RESEARCH_COPY.materialExtractEmpty)).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.dropDone("MAT-002"))).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(document.querySelector("[data-deliver-status-dismiss]") as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector("[data-deliver-status]")).toBeNull());
    expect(screen.getByText(RESEARCH_COPY.materialExtractEmpty)).toBeTruthy();
  });

  it("auto-dismisses the archive status after a few seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderWorkbench();
      await waitForCatalog();
      pushCreatedMaterialOnCreate();

      fireEvent.click(document.querySelector("[data-top-deliver]")!);
      const form = await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle });
      fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), { target: { value: "门店每周一补货。" } });
      fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(await screen.findByText(RESEARCH_COPY.dropDone("MAT-002"))).toBeTruthy();
      expect(document.querySelector("[data-deliver-status]")).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      await waitFor(() => expect(document.querySelector("[data-deliver-status]")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ResearchWorkbench stage-5 canvas noise and toolbar hierarchy (MULT-140)", () => {
  function addRule(
    fixture: Record<string, unknown>,
    entry: { id: string; title: string; content: string; status: string },
  ) {
    const rule = (fixture.knowledge as { key: string; entries: Record<string, unknown>[] }[]).find(
      (category) => category.key === "business_rule",
    )!;
    rule.entries.push({
      ...entry,
      source: "MAT-001",
      related_requirements: [],
      line: 9,
      issues: [],
    });
  }

  it("folds deprecated cards by default, expands them in place and still finds them by search", async () => {
    const fixture = catalogFixture();
    addRule(fixture, { id: "BR-002", title: "待确认规则", content: "待人工确认", status: "待确认" });
    addRule(fixture, { id: "BR-003", title: "废弃旧规则", content: "已停用旧口径", status: "已废弃" });
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    expect(document.querySelector('[data-entry="BR-002"]')).toBeTruthy();
    expect(document.querySelector('[data-entry="BR-003"]')).toBeNull();
    const fold = document.querySelector('[data-deprecated-fold="rule"]') as HTMLButtonElement;
    expect(fold).toBeTruthy();
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(fold.textContent).toContain("已废弃 1 条");
    expect(fold.textContent).toContain(RESEARCH_COPY.deprecatedFoldExpand);
    expect(document.querySelector('[data-filter="all"]')?.textContent).toContain("4");
    expect(document.querySelector('[data-filter="deprecated"]')?.textContent).toContain("1");

    fireEvent.click(fold);
    const expandedCard = await waitFor(() => {
      const node = document.querySelector('[data-entry="BR-003"]') as HTMLElement | null;
      if (!node) throw new Error("deprecated card missing after expand");
      return node;
    });
    expect(expandedCard.getAttribute("data-review-state")).toBe("deprecated");
    expect(within(expandedCard).getByRole("button", { name: "编辑 BR-003" })).toBeTruthy();
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(fold.textContent).toContain(RESEARCH_COPY.deprecatedFoldCollapse);
    fireEvent.click(fold);
    await waitFor(() => expect(document.querySelector('[data-entry="BR-003"]')).toBeNull());

    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.knowledge.filterSearchPlaceholder), {
      target: { value: "废弃旧规则" },
    });
    expect(await waitFor(() => document.querySelector('[data-entry="BR-003"]'))).toBeTruthy();
    expect(document.querySelector('[data-deprecated-fold="rule"]')).toBeNull();

    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.knowledge.filterSearchPlaceholder), {
      target: { value: "" },
    });
    fireEvent.click(document.querySelector('[data-filter="deprecated"]') as HTMLElement);
    expect(await waitFor(() => document.querySelector('[data-entry="BR-003"]'))).toBeTruthy();
    expect(document.querySelector('[data-entry="BR-001"]')).toBeNull();
  });

  it("disables inapplicable chips on a zero-material project and collapses consecutive duplicate notices", async () => {
    const empty = catalogFixture({ materials: [] });
    empty.knowledge = empty.knowledge.map((category) => ({ ...category, entries: [] }));
    mocks.catalog = empty;
    const { unmount } = renderWorkbench();
    await waitForCatalog();

    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    for (const key of ["extract", "gap_scan"]) {
      const chip = panel.querySelector(`[data-agent-chip="${key}"]`) as HTMLButtonElement;
      expect(chip.disabled).toBe(true);
      expect(chip.getAttribute("title")).toBe(RESEARCH_COPY.agentChipDisabledNoMaterial);
      fireEvent.click(chip);
      fireEvent.click(chip);
    }
    expect(panel.querySelectorAll("[data-agent-notice]")).toHaveLength(0);
    unmount();

    resetFixtures();
    const noText = catalogFixture();
    (noText.materials as Record<string, unknown>[])[0]!.searchable_text = "";
    mocks.catalog = noText;
    renderWorkbench();
    await waitForCatalog();
    const nextPanel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    fireEvent.click(nextPanel.querySelector('[data-agent-chip="gap_scan"]') as HTMLElement);
    fireEvent.click(nextPanel.querySelector('[data-agent-chip="gap_scan"]') as HTMLElement);
    await waitFor(() => expect(nextPanel.querySelector("[data-agent-notice]")).toBeTruthy());
    const notices = Array.from(nextPanel.querySelectorAll("[data-agent-notice]"));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.textContent).toContain(RESEARCH_COPY.assistantGapNoSearchableText);
  });

  it("renders graph overview nodes with readable titles, status badges, domain counts and card location", async () => {
    const fixture = catalogFixture();
    addRule(fixture, { id: "BR-002", title: "废弃规则", content: "旧规则", status: "已废弃" });
    mocks.catalog = fixture;
    mocks.changesEntries = {
      "BR-001": entryChange("unchanged"),
      "OQ-001": entryChange("added"),
    };
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.viewGraph }));
    await waitFor(() => expect(document.querySelector("[data-graph-view]")).toBeTruthy());

    const ruleSection = document.querySelector('[data-graph-domain="rule"]') as HTMLElement;
    expect(ruleSection).toBeTruthy();
    expect(ruleSection.textContent).toContain("业务规则");
    expect(ruleSection.textContent).toContain(RESEARCH_COPY.expandedCount(2));
    const confirmedNode = ruleSection.querySelector('[data-graph-node="BR-001"]') as HTMLElement;
    expect(confirmedNode.getAttribute("data-graph-status")).toBe("confirmed");
    expect(confirmedNode.textContent).toContain("退款规则");
    expect(confirmedNode.querySelector('[data-graph-status-badge="confirmed"]')?.textContent).toContain(
      RESEARCH_COPY.lockedBadge,
    );
    expect(confirmedNode.className).not.toContain("truncate");
    const deprecatedNode = ruleSection.querySelector('[data-graph-node="BR-002"]') as HTMLElement;
    expect(deprecatedNode.getAttribute("data-graph-status")).toBe("deprecated");
    expect(deprecatedNode.querySelector('[data-graph-status-badge="deprecated"]')?.textContent).toContain(
      RESEARCH_COPY.knowledgeDeprecatedBadge,
    );

    const oqNode = document.querySelector('[data-graph-node="OQ-001"]') as HTMLElement;
    expect(oqNode.getAttribute("data-graph-status")).toBe("pending");
    expect(oqNode.querySelector('[data-graph-status-badge="pending"]')?.textContent).toContain(
      RESEARCH_COPY.knowledgePendingBadge,
    );
    expect(oqNode.querySelector('[data-graph-change-badge="added"]')?.textContent).toContain(
      RESEARCH_COPY.reviewAdded,
    );

    fireEvent.click(confirmedNode);
    await waitFor(() => expect(document.querySelector("[data-graph-view]")).toBeNull());
    const returnedCard = await waitFor(() => {
      const node = document.querySelector('[data-entry="BR-001"]') as HTMLElement | null;
      if (!node) throw new Error("located card missing");
      return node;
    });
    expect(returnedCard.getAttribute("data-selected")).toBe("true");
  });

  it("keeps only deliver and diff toggle on the toolbar and closes the more menu on escape", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    expect(within(toolbar).getByRole("button", { name: RESEARCH_COPY.topDeliverOpen })).toBeTruthy();
    expect(within(toolbar).getByTitle(RESEARCH_COPY.diffToggleHint)).toBeTruthy();
    expect(within(toolbar).queryByRole("button", { name: RESEARCH_COPY.exportSheet })).toBeNull();
    expect(within(toolbar).queryByRole("button", { name: RESEARCH_COPY.lockAndPush })).toBeNull();
    expect(within(toolbar).queryByRole("menu", { name: RESEARCH_COPY.toolbarMoreLabel })).toBeNull();

    const more = within(toolbar).getByRole("button", { name: RESEARCH_COPY.toolbarMore });
    fireEvent.click(more);
    const menu = await within(toolbar).findByRole("menu", { name: RESEARCH_COPY.toolbarMoreLabel });
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(2);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(within(toolbar).queryByRole("menu", { name: RESEARCH_COPY.toolbarMoreLabel })).toBeNull(),
    );
  });
});

describe("ResearchWorkbench evidence drawer consistency (MULT-141)", () => {
  it("opens a card source anchor without a false highlight, shows entry content and dedupes the material name", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    fireEvent.click(document.querySelector('[data-source-anchor="BR-001"]') as HTMLElement);
    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(drawer.querySelector("[data-evidence-entry-content]")?.textContent).toContain("7 天内可退款");
    expect(drawer.querySelector('[data-evidence-material="MAT-001"]')).toBeTruthy();
    expect(drawer.querySelectorAll("[data-evidence-highlighted]")).toHaveLength(0);
    expect(within(drawer).getByText(RESEARCH_COPY.evidenceDrawerOpenedNote)).toBeTruthy();
    expect(drawer.textContent).not.toContain(RESEARCH_COPY.evidenceDrawerHighlightedNote);
    expect(drawer.textContent?.match(/客户访谈/g) ?? []).toHaveLength(1);
    expect(drawer.textContent).not.toContain("录音时间戳定位");
  });

  it("highlights and labels the hit only when entry content matches the source material text", async () => {
    const fixture = catalogFixture();
    const ruleCategory = (
      fixture.knowledge as Array<{ key: string; entries: Array<Record<string, unknown>> }>
    ).find((category) => category.key === "business_rule")!;
    ruleCategory.entries[0]!.content = "客户希望支持导出";
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    fireEvent.click(document.querySelector('[data-source-anchor="BR-001"]') as HTMLElement);
    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(drawer.querySelectorAll("[data-evidence-highlighted]").length).toBeGreaterThanOrEqual(1);
    expect(drawer.querySelector("[data-evidence-highlight]")?.textContent).toBe("客户希望支持导出");
    expect(within(drawer).getByText(RESEARCH_COPY.evidenceDrawerHighlightedNote)).toBeTruthy();
    expect(drawer.textContent).not.toContain(RESEARCH_COPY.evidenceDrawerOpenedNote);
    expect(drawer.querySelector("[data-evidence-status]")?.getAttribute("data-evidence-status")).toBe(
      "highlighted",
    );
  });
});

describe("ResearchWorkbench material naming and rename (MULT-141)", () => {
  it("accepts an optional title for pasted text and shows it in the material tree", async () => {
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropTitleLabel), {
      target: { value: "门店补货规则" },
    });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "门店每周一补货。" },
    });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.title).toBe("MAT-002 门店补货规则");
    expect(created.content).toContain("## 可检索文本\n\n门店每周一补货。");
    await screen.findByText(RESEARCH_COPY.review.currentBatchEmpty);
    await openZoneFromRail("materials");
    await waitFor(() =>
      expect(document.querySelector('[data-material="MAT-002"]')?.textContent).toContain("门店补货规则"),
    );
    expect(document.querySelector('[data-material="MAT-002"]')?.textContent).not.toContain("未命名素材");
  });

  it("renames a legacy untitled material and syncs the list, source anchor and document title", async () => {
    const fixture = catalogFixture();
    const material = (fixture.materials as Array<Record<string, unknown>>)[0]!;
    material.name = "未命名素材";
    material.doc_title = "MAT-001 未命名素材";
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const treeMaterial = document.querySelector('[data-material="MAT-001"]') as HTMLElement;
    expect(treeMaterial.textContent).not.toContain("未命名素材");
    fireEvent.click(treeMaterial);
    const detail = await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(detail.textContent).not.toContain("未命名素材");
    expect(
      (within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    const baseUpdate = mocks.updateDoc.getMockImplementation()!;
    mocks.updateDoc.mockImplementation(
      async (args: { id: string; baseRevision: number; content?: string; title?: string }) => {
        const result = await baseUpdate(args as never);
        if (args.id === "doc-mat-1") {
          material.name = "客户回访纪要";
          material.doc_title = args.title ?? "MAT-001 客户回访纪要";
        }
        return result;
      },
    );

    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialRename }));
    fireEvent.change(within(detail).getByLabelText(RESEARCH_COPY.materialRenameLabel), {
      target: { value: "客户回访纪要" },
    });
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialRenameSave }));

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const saved = mocks.updateDoc.mock.calls[0]![0] as {
      id: string;
      baseRevision: number;
      title: string;
      content: string;
      message: string;
    };
    expect(saved.id).toBe("doc-mat-1");
    expect(saved.baseRevision).toBe(1);
    expect(saved.title).toBe("MAT-001 客户回访纪要");
    expect(saved.content).toContain("## 可检索文本");
    expect(saved.message).toContain("重命名素材 MAT-001");

    await waitFor(() =>
      expect(document.querySelector('[data-material="MAT-001"]')?.textContent).toContain("客户回访纪要"),
    );
    expect(document.querySelector('[data-material="MAT-001"]')?.textContent).not.toContain("未命名素材");
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-source-anchor="BR-001"]')?.textContent).toContain(
        "客户回访纪要",
      ),
    );
    expect(document.querySelector('[data-source-anchor="BR-001"]')?.textContent).not.toContain("未命名素材");
  });
});

describe("ResearchWorkbench card density and provenance capsule", () => {
  it("renders module bodies as a deduplicated summary plus numbered items and one provenance capsule", async () => {
    const fixture = catalogFixture();
    const terms = (
      fixture.knowledge as Array<{ key: string; entries: unknown[] }>
    ).find((category) => category.key === "business_term")!;
    terms.entries.push({
      id: "MOD-001",
      title: "六大业务模块",
      content:
        "依据技术协议书V4.1第3章，平台包含六个模块：模块1 采购管理、模块2 库存管理、模块3 销售管理、模块4 生产管理、模块5 财务管理、模块6 报表分析。",
      source: "MAT-001",
      related_requirements: [],
      status: "待确认",
      source_material_ids: ["MAT-001"],
      line: 3,
      issues: [],
    });
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    const card = await waitFor(() => {
      const node = document.querySelector('[data-entry="MOD-001"]') as HTMLElement | null;
      if (!node) throw new Error("module card missing");
      return node;
    });

    const summary = card.querySelector("[data-module-summary]") as HTMLElement;
    expect(summary.textContent).toBe("依据技术协议书V4.1第3章，平台包含六个模块");
    expect(summary.textContent).not.toContain("模块1");
    const items = Array.from(card.querySelectorAll("[data-module-item]"));
    expect(items).toHaveLength(6);
    expect(items[0]?.textContent).toContain("采购管理");
    expect(items[0]?.textContent).not.toContain("模块1");
    expect((card.textContent?.match(/采购管理/g) ?? [])).toHaveLength(1);

    const capsule = card.querySelector('[data-source-anchor="MOD-001"]') as HTMLElement;
    expect(capsule).toBe(card.querySelector('[data-card-evidence="MOD-001"]'));
    expect(capsule.textContent).toContain("客户访谈 · 客户现场");
    expect(card.textContent).not.toContain("来源：MAT-001");
    expect(within(card).queryByText(RESEARCH_COPY.cardEvidenceCount(1))).toBeNull();

    fireEvent.click(capsule);
    const drawer = await screen.findByRole("dialog", { name: RESEARCH_COPY.evidenceDrawerTitle });
    expect(drawer.querySelector("[data-evidence-entry-content]")?.textContent).toContain("六个模块");
  });
});


describe("ResearchWorkbench composer redesign (MULT-170)", () => {
  function pushMaterial(
    fixture: Record<string, unknown>,
    id: string,
    name: string,
    overrides: Record<string, unknown> = {},
  ) {
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: `doc-${id}`,
      doc_title: `${id} ${name}`,
      revision: 1,
      material_id: id,
      name,
      material_type: "访谈纪要",
      source: "客户现场",
      collected_at: "2026-12-18",
      related_requirements: [],
      status: "待处理",
      searchable_text: `正文 ${id}`,
      issues: [],
      ...overrides,
    });
  }

  it("renders one composer card with toolbar order, compact agent picker and send state", async () => {
    renderWorkbench();
    await waitForCatalog();
    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    const composer = panel.querySelector("[data-agent-composer]") as HTMLElement;
    expect(composer).toBeTruthy();
    expect(composer.querySelector("[data-context-capsule]")).toBeNull();

    const input = within(composer).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;
    expect(input.placeholder).toBe("向调研助手提问，或输入 @ 引用素材…");

    const toolbar = composer.querySelector("[data-agent-toolbar]") as HTMLElement;
    expect(toolbar.className).toContain("min-w-0");
    expect(toolbar.className).toContain("flex-nowrap");
    expect(toolbar.className).not.toContain("flex-wrap");
    const deliver = toolbar.querySelector("[data-agent-deliver]") as HTMLButtonElement;
    const add = toolbar.querySelector("[data-context-add]") as HTMLButtonElement;
    const scope = toolbar.querySelector("[data-context-scope]") as HTMLButtonElement;
    const send = toolbar.querySelector("[data-agent-send]") as HTMLButtonElement;
    expect(deliver).toBeTruthy();
    expect(add).toBeTruthy();
    expect(scope.getAttribute("data-context-scope")).toBe("global");
    expect(scope.textContent).toContain(RESEARCH_COPY.contextGlobal);
    expect(scope.querySelector(".truncate")).toBeTruthy();
    expect(send.className).toContain("shrink-0");
    expect(toolbar.textContent?.indexOf(RESEARCH_COPY.deliverOpen)).toBeLessThan(
      toolbar.textContent?.indexOf(RESEARCH_COPY.contextGlobal) ?? 0,
    );
    expect(send.disabled).toBe(true);

    const picker = toolbar.querySelector("[data-assistant-picker]") as HTMLElement;
    expect(picker).toBeTruthy();
    expect(picker.getAttribute("data-assistant-compact")).toBe("true");
    expect(picker.querySelector("[data-assistant-avatar]")).toBeTruthy();
    expect(picker.textContent).toContain("Mika");

    fireEvent.change(input, { target: { value: "  这个项目有哪些规则？  " } });
    expect(send.disabled).toBe(false);
    fireEvent.change(input, { target: { value: "   " } });
    expect(send.disabled).toBe(true);

    ensureMaterialsZone();
    fireEvent.click(screen.getByRole("checkbox", { name: RESEARCH_COPY.materialSelectLabel("MAT-001") }));
    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    const composerWithSelection = document.querySelector("[data-agent-composer]") as HTMLElement;
    await waitFor(() =>
      expect(composerWithSelection.querySelector('[data-context-material="MAT-001"]')).toBeTruthy(),
    );
    expect(
      (within(composerWithSelection).getByRole("button", { name: RESEARCH_COPY.agentSend }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(composerWithSelection.querySelector("[data-context-material]")?.textContent).not.toContain("当前上下文");
    fireEvent.click(
      within(composerWithSelection).getByRole("button", { name: RESEARCH_COPY.contextRemove("客户访谈") }),
    );
    await waitFor(() =>
      expect(composerWithSelection.querySelector('[data-context-material="MAT-001"]')).toBeNull(),
    );
    expect(
      (within(composerWithSelection).getByRole("button", { name: RESEARCH_COPY.agentSend }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("opens the @ material picker by button and typing @, filters, navigates with keyboard and toggles references", async () => {
    const fixture = catalogFixture();
    pushMaterial(fixture, "MAT-002", "现场录音", { material_type: "音视频" });
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    const composer = document.querySelector("[data-agent-composer]") as HTMLElement;
    const input = within(composer).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;

    fireEvent.click(composer.querySelector("[data-context-add]") as HTMLElement);
    const popover = await screen.findByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle });
    expect(popover.getAttribute("data-context-add-popover")).not.toBeNull();
    const search = within(popover).getByLabelText(RESEARCH_COPY.contextPickerSearchLabel) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(within(popover).getAllByRole("option")).toHaveLength(2);
    expect(within(popover).getByText(RESEARCH_COPY.contextPickerLimit(0, 10))).toBeTruthy();

    fireEvent.change(search, { target: { value: "现场" } });
    expect(within(popover).getAllByRole("option")).toHaveLength(1);
    expect(within(popover).queryByText(/MAT-001/)).toBeNull();
    fireEvent.change(search, { target: { value: "MAT-001" } });
    expect(within(popover).getByRole("option", { name: /MAT-001/ })).toBeTruthy();

    fireEvent.change(search, { target: { value: "" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    const second = within(popover).getAllByRole("option")[1] as HTMLElement;
    expect(second.className).toContain("bg-muted/50");
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() =>
      expect(composer.querySelector('[data-context-material="MAT-002"]')).toBeTruthy(),
    );
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(composer.querySelector("[data-context-scope]")?.textContent).toContain(
      RESEARCH_COPY.contextReference(1),
    );

    fireEvent.click(second);
    await waitFor(() =>
      expect(composer.querySelector('[data-context-material="MAT-002"]')).toBeNull(),
    );

    fireEvent.change(search, { target: { value: "不存在" } });
    expect(within(popover).getByText(RESEARCH_COPY.contextPickerNoMatch)).toBeTruthy();
    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: "帮我查一下 @" } });
    const reopened = await screen.findByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle });
    expect(reopened).toBeTruthy();
    fireEvent.mouseDown(document.body);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle })).toBeNull(),
    );

    fireEvent.click(composer.querySelector("[data-context-scope]") as HTMLElement);
    expect(await screen.findByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle })).toBeTruthy();
  });

  it("caps manual references at ten materials and shows an empty picker message without materials", async () => {
    const fixture = catalogFixture();
    for (let index = 2; index <= 11; index += 1) {
      pushMaterial(fixture, `MAT-${String(index).padStart(3, "0")}`, `素材${index}`);
    }
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    const composer = document.querySelector("[data-agent-composer]") as HTMLElement;

    fireEvent.click(composer.querySelector("[data-context-add]") as HTMLElement);
    const popover = await screen.findByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle });
    for (let index = 1; index <= 10; index += 1) {
      const id = `MAT-${String(index).padStart(3, "0")}`;
      fireEvent.click(popover.querySelector(`[data-context-option="${id}"]`) as HTMLElement);
      await waitFor(() =>
        expect(composer.querySelector(`[data-context-material="${id}"]`)).toBeTruthy(),
      );
    }
    expect(composer.querySelectorAll("[data-context-material]")).toHaveLength(10);
    expect(within(popover).getByText(RESEARCH_COPY.contextPickerLimit(10, 10))).toBeTruthy();
    expect(within(popover).getByText(RESEARCH_COPY.contextPickerMaxReached(10))).toBeTruthy();
    const eleventh = popover.querySelector('[data-context-option="MAT-011"]') as HTMLElement;
    fireEvent.click(eleventh);
    expect(composer.querySelector('[data-context-material="MAT-011"]')).toBeNull();
    expect(composer.querySelectorAll("[data-context-material]")).toHaveLength(10);

    cleanup();
    resetFixtures();
    mocks.catalog = catalogFixture({ materials: [] });
    renderWorkbench();
    await waitForCatalog();
    const emptyComposer = document.querySelector("[data-agent-composer]") as HTMLElement;
    fireEvent.click(emptyComposer.querySelector("[data-context-add]") as HTMLElement);
    const emptyPopover = await screen.findByRole("dialog", { name: RESEARCH_COPY.contextPickerTitle });
    expect(within(emptyPopover).getByText(RESEARCH_COPY.contextPickerEmpty)).toBeTruthy();
    expect(within(emptyPopover).queryAllByRole("option")).toHaveLength(0);
  });

  it("shows the new empty state with two clickable example prompts", async () => {
    renderWorkbench();
    await waitForCatalog();
    const panel = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    const empty = panel.querySelector("[data-agent-empty]") as HTMLElement;
    expect(empty).toBeTruthy();
    expect(empty.querySelector("[data-agent-empty-icon] svg")).toBeTruthy();
    expect(empty.textContent).toContain(RESEARCH_COPY.agentEmptyTitle);
    expect(empty.textContent).toContain(RESEARCH_COPY.agentEmptyGuide);
    const examples = Array.from(empty.querySelectorAll<HTMLButtonElement>("[data-agent-example]"));
    expect(examples).toHaveLength(2);
    expect(examples[0]?.textContent).toContain(RESEARCH_COPY.agentExampleSummarize);
    expect(examples[1]?.textContent).toContain(RESEARCH_COPY.agentExampleCompare);

    const input = within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel) as HTMLTextAreaElement;
    fireEvent.click(examples[0]!);
    expect(input.value).toBe(RESEARCH_COPY.agentExampleSummarize);
    expect(document.activeElement).toBe(input);
    expect(
      (within(panel).getByRole("button", { name: RESEARCH_COPY.chipExtract }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("disables the deliver button with loading feedback while a delivery is submitting", async () => {
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    const baseCreate = mocks.createDoc.getMockImplementation()!;
    let releaseCreate: () => void = () => {};
    mocks.createDoc.mockImplementationOnce(async (args: { title: string; content?: string; folderId?: string }) => {
      await new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });
      return baseCreate(args as never);
    });

    const composer = document.querySelector("[data-agent-composer]") as HTMLElement;
    fireEvent.click(composer.querySelector("[data-agent-deliver]") as HTMLElement);
    const form = await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "门店每周一补货。" },
    });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => {
      const button = composer.querySelector("[data-agent-deliver]") as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(button.textContent).toContain(RESEARCH_COPY.deliverBusyLabel);
    });
    releaseCreate();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(RESEARCH_COPY.dropDone("MAT-002"))).toBeTruthy();
    await screen.findByText(RESEARCH_COPY.review.currentBatchEmpty);
    const currentComposer = document.querySelector("[data-agent-composer]") as HTMLElement;
    const deliverButton = within(currentComposer).getByRole("button", {
      name: RESEARCH_COPY.deliverOpen,
    }) as HTMLButtonElement;
    expect(deliverButton.disabled).toBe(false);
    expect(deliverButton.getAttribute("aria-busy")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.review.currentBatchMaterial("MAT-002") }));
    await waitFor(() =>
      expect(document.querySelector('[data-material="MAT-002"]')?.getAttribute("aria-pressed")).toBe("true"),
    );
  });
});

describe("ResearchWorkbench layout density (MULT-176)", () => {
  it("drops the fixed table min width, moves the select hint into a card and aggregates the header", async () => {
    renderWorkbench({ selected: null });
    await waitForCatalog();
    clickDomain("output");
    await waitFor(() => expect(document.querySelector('[data-requirement="MULT-101"]')).toBeTruthy());

    const zone = document.querySelector("[data-output-zone]") as HTMLElement;
    expect(zone.className).toContain("@container");
    expect(zone.className).toContain("min-w-0");

    const header = document.querySelector("[data-output-header]") as HTMLElement;
    expect(header).toBeTruthy();
    expect(within(header).getByRole("heading", { name: RESEARCH_COPY.requirementZoneTitle })).toBeTruthy();
    expect(within(header).getByText("1 条 · 候选 1")).toBeTruthy();
    expect(header.querySelector("[data-requirement-count-summary]")?.textContent).toBe("1 条 · 候选 1");
    expect(within(header).getByRole("button", { name: RESEARCH_COPY.newCandidate })).toBeTruthy();
    expect(within(header).getByRole("button", { name: RESEARCH_COPY.topDeliverOpen })).toBeTruthy();
    expect(within(header).getByTitle(RESEARCH_COPY.diffToggleHint)).toBeTruthy();

    const tableWrap = document.querySelector("[data-candidate-table]") as HTMLElement;
    expect(tableWrap.className).toContain("@container");
    expect(tableWrap.className).toContain("overflow-y-auto");
    expect(tableWrap.className).not.toContain("overflow-auto");
    const table = tableWrap.querySelector("table") as HTMLElement;
    expect(table.className).not.toContain("min-w-[760px]");
    expect(table.className).toContain("@3xl:table");
    const row = document.querySelector('[data-requirement="MULT-101"]') as HTMLElement;
    expect(row.className).toContain("flex-wrap");
    expect(row.className).toContain("@3xl:table-row");

    const hint = document.querySelector("[data-candidate-select-hint]") as HTMLElement;
    expect(hint).toBeTruthy();
    expect(hint.textContent).toBe(RESEARCH_COPY.candidateSelectHint);
    expect(hint.className).toContain("rounded-xl");
    expect(hint.className).toContain("border");
    expect(hint.className).toContain("bg-card");
    expect(hint.className).not.toContain("xl:w-[380px]");

    fireEvent.click(within(header).getByRole("button", { name: RESEARCH_COPY.newCandidate }));
    const form = screen.getByRole("form", { name: RESEARCH_COPY.newCandidate });
    expect(form.className).toContain("min-w-0");
  });

  it("stacks the selected detail pane under narrow center columns and keeps trace actions", async () => {
    renderWorkbench();
    await waitForCatalog();
    clickDomain("output");
    const row = await waitFor(() => {
      const node = document.querySelector('[data-requirement="MULT-101"]');
      if (!node) throw new Error("candidate row missing");
      return node as HTMLElement;
    });
    fireEvent.click(row);

    const detail = document.querySelector('[data-requirement-detail="MULT-101"]') as HTMLElement;
    expect(detail).toBeTruthy();
    const pane = detail.parentElement as HTMLElement;
    expect(pane.className).toContain("@4xl:w-[380px]");
    expect(pane.className).toContain("min-w-0");
    expect(document.querySelector("[data-candidate-select-hint]")).toBeNull();
  });

  it("lets the material list scroll internally and wraps material titles to two lines", async () => {
    const fixture = catalogFixture();
    const materials = fixture.materials as Record<string, unknown>[];
    const base = materials[0]!;
    materials.push(
      {
        ...base,
        doc_id: "doc-mat-2",
        doc_title: "MAT-002 现场录音",
        material_id: "MAT-002",
        name: "现场录音",
      },
      {
        ...base,
        doc_id: "doc-mat-3",
        doc_title: "MAT-003 访谈补充",
        material_id: "MAT-003",
        name: "访谈补充",
      },
    );
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const materialScroll = document.querySelector("[data-material-list]") as HTMLElement;
    expect(materialScroll.className).toContain("min-h-0");
    expect(materialScroll.className).toContain("overflow-hidden");

    const material = document.querySelector('[data-material="MAT-001"]') as HTMLElement;
    expect(material.getAttribute("title")).toContain("MAT-001");
    const titleText = material.querySelector(".line-clamp-2") as HTMLElement;
    expect(titleText).toBeTruthy();
    expect(titleText.className).toContain("break-words");
    expect(titleText.className).not.toContain("truncate");
  });
});

describe("ResearchWorkbench knowledge extraction async lifecycle (MULT-174)", () => {
  function mockExtractionTransport(options: {
    requestId: string;
    onPoll: (count: number) => unknown;
    onCancel?: () => void;
  }) {
    const baseRequest = mocks.request.getMockImplementation()!;
    const seen: { path: string; init?: Record<string, unknown> }[] = [];
    let polls = 0;
    mocks.request.mockImplementation(
      async (path: string, init?: Record<string, unknown>) => {
        seen.push({ path, init });
        if (path === "/api/workbench/knowledge-drafts") {
          return {
            available: false,
            pending: true,
            requestId: options.requestId,
            retryable: true,
          };
        }
        if (path === `/api/workbench/assistant/requests/${options.requestId}`) {
          polls += 1;
          return options.onPoll(polls);
        }
        if (path === `/api/workbench/assistant/requests/${options.requestId}/cancel`) {
          options.onCancel?.();
          return { cancelled: true, requestId: options.requestId };
        }
        return baseRequest(path, init);
      },
    );
    return { seen, polls: () => polls };
  }

  function openMaterialOneDetail() {
    clickMaterial("MAT-001");
    return screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
  }

  it("polls an async extraction run until completed and queues the proposals for review", async () => {
    const transport = mockExtractionTransport({
      requestId: "req-mat-001",
      onPoll: (count) =>
        count === 1
          ? { available: false, pending: true, requestId: "req-mat-001", retryable: true }
          : {
              available: true,
              entries: [
                {
                  category: "business_rule",
                  title: "导出规则",
                  content: "客户希望支持导出。",
                  source: "MAT-001",
                },
              ],
            },
    });
    renderWorkbench();
    await waitForCatalog();
    const detail = openMaterialOneDetail();

    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );
    expect(
      await within(detail).findByRole("button", {
        name: RESEARCH_COPY.materialGeneratingDrafts,
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(RESEARCH_COPY.materialExtractGenerating("MAT-001")),
    ).toBeTruthy();
    expect(
      await screen.findByText(RESEARCH_COPY.review.toastExtracted(1, 1), undefined, {
        timeout: 5000,
      }),
    ).toBeTruthy();
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect(transport.polls()).toBe(2);
    const submit = transport.seen.find((call) => call.path === "/api/workbench/knowledge-drafts");
    expect(JSON.parse(String(submit?.init?.body ?? "{}"))).toEqual({
      projectId: "p1",
      materialId: "MAT-001",
    });
    const poll = transport.seen.find(
      (call) => call.path === "/api/workbench/assistant/requests/req-mat-001",
    );
    expect(poll?.init).toEqual(expect.objectContaining({ cache: "no-store" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: RESEARCH_COPY.materialGeneratingDrafts }),
      ).toBeNull(),
    );
    expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1);
  });

  it("shows a readable failure with a retry action for an unavailable extraction", async () => {
    let submits = 0;
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(
      async (path: string, init?: Record<string, unknown>) => {
        if (path === "/api/workbench/knowledge-drafts") {
          submits += 1;
          if (submits === 1) {
            return {
              available: false,
              pending: true,
              requestId: "req-mat-fail",
              retryable: true,
            };
          }
          return { available: true, entries: [] };
        }
        if (path === "/api/workbench/assistant/requests/req-mat-fail") {
          return { available: false, reason: "助手智能体响应超时", retryable: true };
        }
        return baseRequest(path, init);
      },
    );
    renderWorkbench();
    await waitForCatalog();
    const detail = openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );

    const failure = `${RESEARCH_COPY.materialExtractUnavailable}助手智能体响应超时`;
    expect((await screen.findAllByText(failure, undefined, { timeout: 3000 })).length).toBeGreaterThan(0);
    expect(document.querySelector("[data-material-extraction-summary]")?.textContent).toContain(failure);
    expect(
      within(detail).queryByRole("button", { name: RESEARCH_COPY.materialGeneratingDrafts }),
    ).toBeNull();
    const retry = document.querySelector("[data-material-extract-retry]") as HTMLButtonElement;
    fireEvent.click(retry);
    expect((await screen.findAllByText(RESEARCH_COPY.materialExtractEmpty)).length).toBeGreaterThan(0);
    expect(submits).toBe(2);
    expect(mocks.push).toHaveBeenLastCalledWith(expect.stringContaining("knowledgeView=review"));
    expect(document.querySelector("[data-review-current-batch]")?.textContent).toContain(
      RESEARCH_COPY.review.currentBatchEmpty,
    );
  });

  it("cancels the server task and exits loading when the client timeout elapses", async () => {
    let cancelCalls = 0;
    const transport = mockExtractionTransport({
      requestId: "req-mat-timeout",
      onPoll: () => ({ available: false, pending: true, requestId: "req-mat-timeout" }),
      onCancel: () => {
        cancelCalls += 1;
      },
    });
    renderWorkbench({ agentTimeouts: { extract_drafts: 40 } });
    await waitForCatalog();
    const detail = openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );

    expect((await screen.findAllByText("知识提炼超时，请重试")).length).toBeGreaterThan(0);
    await waitFor(() => expect(cancelCalls).toBe(1));
    expect(document.querySelector("[data-material-extract-retry]")).toBeTruthy();
    expect(document.querySelector("[data-material-extraction-retry]")).toBeTruthy();
    expect(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialExtractRetry }),
    ).toBeTruthy();
    expect(
      transport.seen.some(
        (call) => call.path === "/api/workbench/assistant/requests/req-mat-timeout/cancel",
      ),
    ).toBe(true);
  });

  it("lets the user cancel an in-flight extraction and cancels the server request", async () => {
    let cancelCalls = 0;
    const transport = mockExtractionTransport({
      requestId: "req-mat-cancel",
      onPoll: () => ({ available: false, pending: true, requestId: "req-mat-cancel" }),
      onCancel: () => {
        cancelCalls += 1;
      },
    });
    renderWorkbench();
    await waitForCatalog();
    const detail = openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );
    await within(detail).findByRole("button", {
      name: RESEARCH_COPY.materialGeneratingDrafts,
    });

    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialCancelExtract }));
    await waitFor(() => expect(cancelCalls).toBe(1));
    expect((await screen.findAllByText("已取消知识提炼。")).length).toBeGreaterThan(0);
    expect(document.querySelector("[data-material-extraction-summary]")?.textContent).toContain(
      "已取消知识提炼。",
    );
    expect(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    ).toBeTruthy();
    expect(
      transport.seen.some(
        (call) => call.path === "/api/workbench/assistant/requests/req-mat-cancel/cancel",
      ),
    ).toBe(true);
  });

  it("cancels the server request when the page unmounts during extraction", async () => {
    let cancelCalls = 0;
    mockExtractionTransport({
      requestId: "req-mat-unmount",
      onPoll: () => ({ available: false, pending: true, requestId: "req-mat-unmount" }),
      onCancel: () => {
        cancelCalls += 1;
      },
    });
    const view = renderWorkbench();
    await waitForCatalog();
    const detail = openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );
    await within(detail).findByRole("button", {
      name: RESEARCH_COPY.materialGeneratingDrafts,
    });

    view.unmount();
    await waitFor(() => expect(cancelCalls).toBe(1));
  });
});

describe("ResearchWorkbench PDF and original-attachment extraction", () => {
  const PDF_ATTACHMENT_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const PDF_URL = `/api/attachments/${PDF_ATTACHMENT_ID}/download`;

  function attachmentOnlyCatalog() {
    const fixture = catalogFixture();
    const material = (fixture.materials as Record<string, unknown>[])[0]!;
    material.status = "待处理";
    material.searchable_text = "";
    material.attachments = [{ name: "扫描件.pdf", url: PDF_URL }];
    mocks.catalog = fixture;
    mocks.docs.set("doc-mat-1", {
      id: "doc-mat-1",
      title: "MAT-001 客户访谈",
      revision: 1,
      content:
        "- 素材类型：PDF\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：MULT-101\n- 处理状态：待处理\n\n## 可检索文本\n\n## 附件\n\n- [扫描件.pdf](" + PDF_URL + ")\n",
    });
  }

  it("resumes an interrupted parse and reads the PDF text layer into the material body", async () => {
    const fixture = catalogFixture({ knowledge: [] });
    const material = (fixture.materials as Record<string, unknown>[])[0]!;
    material.status = "待处理";
    material.searchable_text = "";
    material.attachments = [{ name: "访谈.pdf", url: PDF_URL }];
    material.parse_status = "解析中";
    material.parse_progress = 50;
    mocks.catalog = fixture;
    mocks.docs.set("doc-mat-1", {
      id: "doc-mat-1",
      title: "MAT-001 客户访谈",
      revision: 1,
      content:
        "- 素材类型：PDF\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：MULT-101\n- 处理状态：待处理\n- 解析状态：解析中\n- 解析进度：50\n\n## 可检索文本\n\n## 附件\n\n- [访谈.pdf](" + PDF_URL + ")\n",
    });
    mocks.attachmentTexts.set(PDF_ATTACHMENT_ID, "PDF 访谈正文：签收后 7 天内可退款。");

    renderWorkbench();
    await waitForCatalog();

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalled());
    const saved = mocks.updateDoc.mock.calls[mocks.updateDoc.mock.calls.length - 1]![0] as { content: string; message?: string };
    expect(saved.content).toContain("PDF 访谈正文：签收后 7 天内可退款。");
    expect(saved.content).toContain("- 解析状态：已解析");
    expect(saved.message).toContain("解析状态：已解析");
    expect(mocks.request).toHaveBeenCalledWith(
      `/api/attachments/${PDF_ATTACHMENT_ID}/text`,
      expect.objectContaining({
        headers: { "X-Workspace-Slug": "", "X-Workspace-ID": "ws-1" },
      }),
    );
  });

  it("auto-reads a PDF attachment on delivery and extracts drafts without manual transcription", async () => {
    const uploadID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    mocks.uploadFile.mockImplementation(async (file: File) => ({
      id: uploadID,
      filename: file.name,
      url: `https://files/${file.name}`,
      markdown_url: `/api/attachments/${uploadID}/download`,
    }));
    mocks.attachmentTexts.set(uploadID, "液压支架 PDF 正文。");
    mocks.draftsReply = {
      available: true,
      entries: [{ category: "business_rule", title: "PDF 规则", content: "液压支架规则。", source: "MAT-002" }],
    };
    renderWorkbench();
    await waitForCatalog();
    pushCreatedMaterialIntoCatalog();
    openDeliverPanel();

    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["%PDF"], "液压支架说明.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const created = mocks.docs.get("doc-created") as { title: string; folderId?: string | null; content: string };
    expect(created.content).toContain("## 可检索文本\n\n液压支架 PDF 正文。");
    expect(created.content).toContain(`- [液压支架说明.pdf](/api/attachments/${uploadID}/download)`);
    await waitFor(() => expect(knowledgeDraftRequestBodies()).toHaveLength(1));
    expect(knowledgeDraftRequestBodies()[0]).toEqual({ projectId: "p1", materialId: "MAT-002" });
    expect(screen.queryByText(RESEARCH_COPY.dropDoneNeedsText("MAT-002"))).toBeNull();
  });

  it("lets an attachment-only scanned PDF call draft extraction instead of blocking", async () => {
    attachmentOnlyCatalog();
    mocks.attachmentTexts.set(PDF_ATTACHMENT_ID, "");
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "扫描件规则", content: "由模型直接解析扫描件。", source: "MAT-001" },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    const extractButton = within(detail).getByRole("button", {
      name: RESEARCH_COPY.materialReextract,
    }) as HTMLButtonElement;
    await waitFor(() => expect(extractButton.disabled).toBe(false));
    fireEvent.click(extractButton);

    await waitFor(() => expect(knowledgeDraftRequestBodies()).toHaveLength(1));
    expect(knowledgeDraftRequestBodies()[0]).toEqual({ projectId: "p1", materialId: "MAT-001" });
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect(document.querySelector("[data-review-card]")!.textContent).toContain("扫描件规则");
    expect(await screen.findByText(RESEARCH_COPY.review.toastExtracted(1, 1))).toBeTruthy();
  });

  it("shows the explicit unavailable reason when the model channel cannot parse the attachment", async () => {
    attachmentOnlyCatalog();
    const reason = "当前模型渠道不支持直接解析该附件，请补录正文后重试";
    mocks.draftsReply = { available: false, reason };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const detail = await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    const extractButton = within(detail).getByRole("button", {
      name: RESEARCH_COPY.materialReextract,
    }) as HTMLButtonElement;
    await waitFor(() => expect(extractButton.disabled).toBe(false));
    fireEvent.click(extractButton);

    const notice = await within(detail).findByRole("alert");
    expect(notice.textContent).toBe(`${RESEARCH_COPY.materialExtractUnavailable}${reason}`);
    expect(knowledgeDraftRequestBodies()).toEqual([{ projectId: "p1", materialId: "MAT-001" }]);
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("keeps the assistant draft chip available for an attachment-only material", async () => {
    attachmentOnlyCatalog();
    mocks.attachmentTexts.set(PDF_ATTACHMENT_ID, "");
    mocks.draftsReply = { available: true, entries: [] };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");

    const panel = assistantPanel();
    const chip = panel.querySelector('[data-agent-chip="extract"]') as HTMLElement;
    fireEvent.click(chip);

    await waitFor(() => expect(extractRequestBodies()).toHaveLength(1));
    expect(extractRequestBodies()[0]?.context?.materialIds).toEqual(["MAT-001"]);
    expect(within(panel).queryByText(RESEARCH_COPY.assistantDraftNoSearchableText)).toBeNull();
  });
});

describe("ResearchWorkbench deep links from the docs workbench", () => {
  it("locates and selects the requested knowledge entry on the research canvas", async () => {
    mocks.search = "?project=p1&entry=BR-001";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-entry="BR-001"]')?.getAttribute("data-selected")).toBe(
        "true",
      ),
    );
    expect(document.querySelector('[data-entry="OQ-001"][data-selected="true"]')).toBeNull();
  });

  it("locates and selects an unresolved OQ entry from the deep link", async () => {
    mocks.search = "?project=p1&entry=OQ-001";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-entry="OQ-001"]')?.getAttribute("data-selected")).toBe(
        "true",
      ),
    );
  });

  it("focuses the category's first entry when the deep link carries only a category key", async () => {
    mocks.search = "?project=p1&category=business_rule";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-entry="BR-001"]')?.getAttribute("data-selected")).toBe(
        "true",
      ),
    );
  });

  it("does not fabricate a card when the deep-linked entry is missing", async () => {
    mocks.search = "?project=p1&entry=BR-999";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    expect(document.querySelector('[data-entry="BR-999"]')).toBeNull();
    expect(document.querySelector('[data-entry="BR-001"][data-selected="true"]')).toBeNull();
  });

  it("opens the output zone for the new-candidate deep link and creates a traced candidate", async () => {
    mocks.search = "?project=p1&zone=output";
    const { onChanged } = renderWorkbench({ selected: null });
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-output-zone]")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.newCandidate }));
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateTitleLabel), {
      target: { value: "文档工作台跳转新建" },
    });
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateDescriptionLabel), {
      target: { value: "从文档工作台跳到需求产出区创建" },
    });
    const createForm = screen.getByRole("form", { name: RESEARCH_COPY.newCandidate });
    fireEvent.click(await within(createForm).findByRole("checkbox", { name: /MAT-001/ }));
    fireEvent.click(within(createForm).getByRole("checkbox", { name: /BR-001/ }));
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));

    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const created = mocks.createIssue.mock.calls[0]![0] as {
      label_ids: string[];
      properties: Record<string, string>;
      description: string;
    };
    expect(created.label_ids).toEqual(["label-req", "label-src-客户"]);
    expect(created.properties["prop-req-type"]).toBe("opt-standard");
    expect(created.properties["prop-start"]).toBe("opt-research");
    expect(created.properties["prop-level"]).toBe("opt-l0");
    expect(created.description).toContain("## 来源追溯");
    expect(created.description).toContain("- 素材：MAT-001");
    expect(created.description).toContain("- 知识条目：BR-001");
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText("已创建 Epic MULT-102")).toBeTruthy();
  });
});

describe("MULT-218 research workbench cross-intent routing to docs", () => {
  function askInPanel(panel: HTMLElement, text: string) {
    fireEvent.change(within(panel).getByLabelText(RESEARCH_COPY.agentInputLabel), {
      target: { value: text },
    });
    fireEvent.click(within(panel).getByRole("button", { name: RESEARCH_COPY.agentSend }));
  }

  function assistantCalls() {
    return mocks.request.mock.calls.filter(([path]) => path === "/api/workbench/assistant");
  }

  it.each([
    ["帮我生成 PRD", "spec-draft", "去文档工作台生成规格"],
    ["签认 G3 门禁", "gate", "去文档工作台处理门禁"],
    ["起草阶段交流材料", "stage-doc", "去文档工作台起草文档"],
  ] as const)(
    "routes %s to the docs workbench without calling the research assistant",
    async (input, kind, action) => {
      renderWorkbench();
      await waitForCatalog();
      const panel = assistantPanel();
      const before = assistantCalls().length;
      askInPanel(panel, input);

      const redirect = await waitFor(() => {
        const node = panel.querySelector('[data-assistant-redirect="docs"]') as HTMLElement | null;
        if (!node) throw new Error("docs redirect missing");
        return node;
      });
      expect(redirect.querySelector("[data-docs-redirect-notice]")?.textContent).toContain(
        "文档工作台",
      );
      expect(
        redirect.querySelector(`[data-docs-route-action="${kind}"]`)?.textContent,
      ).toContain(action);
      expect(assistantCalls()).toHaveLength(before);
      expect(mocks.createDocComment).not.toHaveBeenCalled();
      expect(mocks.knowledgeWrites).toHaveLength(0);

      fireEvent.click(
        redirect.querySelector(`[data-docs-route-action="${kind}"]`) as HTMLElement,
      );
      expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/docs?project=p1&req=MULT-101");
    },
  );

  it("keeps normal research questions answering after a cross-intent redirect", async () => {
    renderWorkbench();
    await waitForCatalog();
    const panel = assistantPanel();
    askInPanel(panel, "签认 G3 门禁");
    await waitFor(() =>
      expect(panel.querySelector('[data-assistant-redirect="docs"]')).toBeTruthy(),
    );

    const before = assistantCalls().length;
    askInPanel(panel, "退款规则是什么？");
    await waitFor(() =>
      expect(panel.querySelector("[data-assistant-reply]")?.textContent).toContain(
        "客户希望支持导出（MAT-001）。",
      ),
    );
    expect(assistantCalls()).toHaveLength(before + 1);
    const lastCall = assistantCalls().at(-1)?.[1] as { method?: string; body?: string } | undefined;
    expect(lastCall?.method).toBe("POST");
    expect(JSON.parse(lastCall?.body ?? "{}")).toMatchObject({
      projectId: "p1",
      intent: "auto",
      message: "退款规则是什么？",
    });
  });

  it("opens the delivery dialog once for the intake hand-off and consumes the intake param", async () => {
    mocks.search = "project=p1&zone=materials&intake=material";
    const first = renderWorkbench({ selected: null });
    await waitForCatalog();
    expect(document.querySelector("[data-materials-zone]")).toBeTruthy();
    expect(await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith(
      "/acme/cockpit/research?project=p1&zone=materials",
    );
    const replaced = mocks.replace.mock.calls[0]?.[0] as string;
    expect(replaced).not.toContain("intake=");
    first.unmount();

    // Reload with the consumed URL: no dialog, still in the materials zone.
    mocks.search = (replaced.split("?")[1] ?? "").replace(/^\?/, "");
    renderWorkbench({ selected: null });
    await waitForCatalog();
    expect(document.querySelector('[data-research-layout]')?.getAttribute("data-zone")).toBe(
      "materials",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();
    expect(mocks.replace).toHaveBeenCalledTimes(1);
  });

  it("lands on the materials zone without opening the dialog for plain zone=materials", async () => {
    mocks.search = "project=p1&zone=materials";
    renderWorkbench({ selected: null });
    await waitForCatalog();
    expect(document.querySelector('[data-research-layout]')?.getAttribute("data-zone")).toBe(
      "materials",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("ignores intake=material outside the materials zone", async () => {
    mocks.search = "project=p1&zone=knowledge&intake=material";
    renderWorkbench({ selected: null });
    await waitForCatalog();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("keeps the evidence deep link from opening the delivery dialog", async () => {
    mocks.search = "project=p1&zone=materials&intake=material&material=MAT-001&anchor=p-01";
    renderWorkbench({ selected: null });
    await waitForCatalog();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("opens intake once when the same session switches from bare materials to intake=material", async () => {
    mocks.search = "?project=p1&zone=materials";
    const { rerenderWith } = renderWorkbench({ selected: null });
    await waitForCatalog();
    expect(document.querySelector("[data-materials-zone]")).toBeTruthy();
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();

    mocks.search = "?project=p1&zone=materials&intake=material";
    rerenderWith();
    expect(await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));
    await waitFor(() => expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull());
    rerenderWith();
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();
  });

  it("focuses pending knowledge for the knowledge deep link", async () => {
    mocks.search = "?project=p1&zone=knowledge";
    renderWorkbench({ selected: null });
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-filter="pending"]')?.getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
  });
});

describe("ResearchWorkbench six research zones", () => {
  it("lands on the overview by default with the zone rail and project counters", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-research-overview]")).toBeTruthy();
    expect(document.querySelector("[data-overview-project]")?.textContent).toBe("项目一");

    const rail = document.querySelector('nav[aria-label="调研区域"]');
    expect(rail).toBeTruthy();
    expect(Array.from(rail!.querySelectorAll("button")).map((button) => button.textContent)).toEqual([
      "概览",
      "1资料1",
      "2知识2",
      "3候选需求1",
      "缺口与追问",
      "交付物0",
    ]);
    expect(rail!.querySelector('[data-zone="overview"]')?.getAttribute("aria-current")).toBe("page");
    // The legacy nav tree only shows on the evidence and knowledge zones.
    expect(document.querySelector('nav[aria-label="调研工作台区域"]')).toBeNull();
    expect(document.body.textContent).not.toContain("新建调研项目");
    expect(document.body.textContent).not.toContain("调研项目列表");
  });

  it("opens the material intake dialog from the overview empty state", async () => {
    mocks.search = "project=p1";
    mocks.catalog = catalogFixture({ materials: [], knowledge: [] });
    renderWorkbench({ candidates: [], selected: null });
    await waitForCatalog();

    expect(document.querySelector("[data-overview-empty]")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: RESEARCH_COPY.overviewPage.emptyAddMaterial }),
    );
    expect(await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
  });

  it("switches zones from the rail and mirrors the zone onto the URL", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();

    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=knowledge",
    );
    expect(document.querySelector("[data-knowledge-main]")).toBeTruthy();

    fireEvent.click(document.querySelector('[data-zone="gaps"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-gap-panel]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/research?project=p1&req=MULT-101&zone=gaps",
    );

    fireEvent.click(document.querySelector('[data-zone="deliverables"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-research-deliverable-spec]")).toBeTruthy());
    expect(document.querySelector("[data-research-deliverable]")).toBeTruthy();

    fireEvent.click(document.querySelector('[data-zone="requirements"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-output-zone]")).toBeTruthy());

    fireEvent.click(document.querySelector('[data-zone="overview"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-research-overview]")).toBeTruthy());
  });

  it("opens the review queue with the pending count from the overview pending counter", async () => {
    mocks.search = "project=p1";
    seedReviewStore([reviewCandidateFixture()], [reviewProposalFixture()]);
    renderWorkbench();
    await waitForCatalog();

    const stat = document.querySelector('[data-overview-stat="pending"]') as HTMLElement;
    expect(stat.textContent).toContain(RESEARCH_COPY.overviewPage.pendingTitle);
    expect(stat.textContent).toContain("1");
    fireEvent.click(stat.querySelector("[data-overview-pending-main]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-knowledge-view="review"]')?.getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("zone=knowledge&knowledgeView=review"),
    );
  });

  it("opens the knowledge canvas with the conflict filter from the overview pending conflict segment", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();

    fireEvent.click(
      document.querySelector('[data-overview-pending-link="conflict"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(document.querySelector('[data-filter="conflict"]')?.getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
  });

  it("shows the overview metrics for the current project only", async () => {
    mocks.search = "project=p1";
    mocks.catalog = catalogFixture({
      knowledge: catalogFixture().knowledge.map((category: Record<string, unknown>) =>
        category.key === "business_rule" ? { ...category, entries: [] } : category,
      ),
    });
    renderWorkbench();
    await waitForCatalog();
    expect(document.querySelector('[data-overview-stat="requirements"]')?.textContent).toContain("1");
    expect(document.querySelector("[data-overview-coverage-bar]")).toBeTruthy();
    expect(document.querySelector('[data-flow-step="materials"]')?.textContent).toContain("1");
  });

  it("shows the knowledge zone empty state with an add-material action when there are no knowledge entries", async () => {
    mocks.search = "project=p1&zone=knowledge&filter=all";
    mocks.catalog = catalogFixture({
      knowledge: catalogFixture().knowledge.map((category: Record<string, unknown>) => ({
        ...category,
        entries: [],
      })),
    });
    renderWorkbench();
    await waitForCatalog();

    // Evidence exists, so the cold-start card must not replace the knowledge empty state.
    expect(document.querySelector("[data-coldstart]")).toBeNull();
    const empty = document.querySelector('[data-zone-empty="knowledge"]') as HTMLElement | null;
    expect(empty).toBeTruthy();
    expect(empty!.textContent).toContain(RESEARCH_COPY.zoneEmpty.knowledge.title);
    fireEvent.click(
      within(empty!).getByRole("button", { name: RESEARCH_COPY.zoneEmpty.knowledge.addMaterial }),
    );
    expect(await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
  });

  it("does not show the materials cold-start card inside the knowledge zone when the project has no materials", async () => {
    mocks.search = "project=p1&zone=knowledge&filter=all";
    mocks.catalog = catalogFixture({ materials: [], knowledge: [] });
    renderWorkbench({ candidates: [], selected: null });
    await waitForCatalog();

    expect(document.querySelector("[data-coldstart]")).toBeNull();
    expect(document.querySelector('[data-zone-empty="knowledge"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain(RESEARCH_COPY.emptyDropTitle);
  });

  it("keeps the materials cold-start card in the materials zone", async () => {
    mocks.search = "project=p1&zone=materials";
    mocks.catalog = catalogFixture({ materials: [], knowledge: [] });
    renderWorkbench({ candidates: [], selected: null });
    await waitForCatalog();

    expect(document.querySelector("[data-coldstart]")).toBeTruthy();
    expect(document.querySelector('[data-zone-empty="knowledge"]')).toBeNull();
  });

  it("shows the requirements zone empty state with actions and keeps the new-epic entry", async () => {
    mocks.search = "project=p1&zone=requirements";
    renderWorkbench({ candidates: [], selected: null });
    await waitForCatalog();

    const zone = document.querySelector("[data-output-zone]") as HTMLElement;
    expect(zone).toBeTruthy();
    expect(within(zone).getByRole("button", { name: RESEARCH_COPY.newCandidate })).toBeTruthy();
    const empty = zone.querySelector('[data-zone-empty="requirements"]') as HTMLElement;
    expect(empty).toBeTruthy();
    expect(empty.textContent).toContain(RESEARCH_COPY.zoneEmpty.requirements.title);

    fireEvent.click(
      within(empty).getByRole("button", { name: RESEARCH_COPY.zoneEmpty.requirements.addMaterial }),
    );
    expect(await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverClose }));

    fireEvent.click(
      within(document.querySelector('[data-zone-empty="requirements"]') as HTMLElement).getByRole(
        "button",
        { name: RESEARCH_COPY.zoneEmpty.requirements.goKnowledge },
      ),
    );
    await waitFor(() => expect(document.querySelector("[data-knowledge-main]")).toBeTruthy());
    expect(document.querySelector("[data-research-layout]")?.getAttribute("data-zone")).toBe("knowledge");
  });

  it("keeps the knowledge zone empty state action to add a knowledge entry when a category is selected", async () => {
    mocks.search = "project=p1&zone=knowledge&filter=all";
    mocks.catalog = catalogFixture({
      knowledge: catalogFixture().knowledge.map((category: Record<string, unknown>) => ({
        ...category,
        entries: [],
      })),
    });
    renderWorkbench();
    await waitForCatalog();

    fireEvent.change(document.querySelector('select[aria-label="全部类别"]') as HTMLElement, {
      target: { value: "business_rule" },
    });
    const empty = document.querySelector('[data-zone-empty="knowledge"]') as HTMLElement;
    expect(empty).toBeTruthy();
    expect(within(empty).getByRole("button", { name: RESEARCH_COPY.addEntry })).toBeTruthy();
  });
});

describe("ResearchWorkbench knowledge layer (LLM wiki)", () => {
  function wikiCatalog() {
    const base = catalogFixture();
    const processEntry = {
      id: "BP-003",
      title: "订单审核",
      content: "客服在 30 分钟内完成审核并回复客户。",
      source: "MAT-001",
      related_requirements: [],
      status: "待确认",
      secondary_type: "系统",
      flow_stage: "AS-IS",
      key_points: ["线索 30 分钟未跟进自动回收"],
      details: "审核入口在 [[退款规则]]。",
      evidence_refs: ["MAT-001#p-01"],
      owner: "王敏",
      updated_at: "2026-12-20T00:00:00Z",
      change_log: [{ at: "2026-12-20T00:00:00Z", actor: "xuhaibo", action: "新增", summary: "全部字段" }],
      line: 3,
      issues: [],
    };
    return {
      ...base,
      knowledge: base.knowledge.map((category: Record<string, unknown>) =>
        category.key === "business_process"
          ? { ...category, entries: [processEntry] }
          : category,
      ),
    };
  }

  beforeEach(() => {
    mocks.docs.set("doc-bp", {
      id: "doc-bp",
      title: "业务流程",
      revision: 1,
      content: "# 业务流程\n\n### BP-003 订单审核\n- 标题：订单审核\n- 内容：客服在 30 分钟内完成审核并回复客户。\n- 来源：MAT-001\n- 关联需求：无\n- 状态：待确认\n",
    });
  });

  it("selects the page from ?page=BP-003 and renders its detail", async () => {
    mocks.search = "?project=p1&zone=knowledge&page=BP-003";
    mocks.catalog = wikiCatalog();
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-knowledge-page="BP-003"]')).toBeTruthy());
    const article = document.querySelector('[data-knowledge-page="BP-003"]') as HTMLElement;
    expect(article.textContent).toContain("订单审核");
    expect(article.querySelector('[data-secondary-type="系统"]')).toBeTruthy();
    expect(article.querySelector('[data-flow-stage="AS-IS"]')).toBeTruthy();
    expect(article.textContent).toContain("线索 30 分钟未跟进自动回收");
    expect(article.textContent).toContain("王敏");
    expect(article.textContent).toContain("2026-12-20T00:00:00Z · xuhaibo · 新增 · 全部字段");
    // Directory lists the six categories and the page's flow stage group.
    const directory = screen.getByRole("navigation", { name: RESEARCH_COPY.knowledge.directoryLabel });
    expect(directory.querySelectorAll("[data-directory-category]")).toHaveLength(6);
    expect(directory.querySelector('[data-directory-page="BP-003"]')).toBeTruthy();
  });

  it("migrates legacy drafts into pending proposals shown as AI suggestions on the page", async () => {
    const storageKey = researchDraftStorageKey("ws-1", "p1");
    localStorage.setItem(
      storageKey,
      serializeDraftEntries([
        {
          categoryKey: "business_rule",
          id: "BR-002",
          title: "退款新口径",
          content: "14 天内可退款",
          source: "MAT-001",
          relatedRequirements: [],
          status: "待确认",
          conflictWith: "BR-001",
        },
      ]),
    );
    mocks.search = "?project=p1&zone=knowledge&page=BR-001";
    mocks.catalog = wikiCatalog();
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy());
    expect(await screen.findByText(RESEARCH_COPY.review.toastLegacyMigrated(1))).toBeTruthy();
    expect(localStorage.getItem(storageKey)).toBeNull();
    const article = document.querySelector('[data-knowledge-page="BR-001"]') as HTMLElement;
    const suggestions = within(article).getByRole("region", {
      name: RESEARCH_COPY.knowledge.aiSuggestionsTitle,
    });
    expect(suggestions.textContent).toContain("退款新口径");
    expect(suggestions.textContent).toContain("14 天内可退款");
    expect(suggestions.textContent).not.toContain(RESEARCH_COPY.knowledge.aiSuggestionsEmpty);
    expect(suggestions.querySelector("[data-knowledge-go-review]")).toBeTruthy();

    // A page with no pending proposal keeps the empty copy.
    fireEvent.click(document.querySelector('[data-directory-page="BP-003"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-knowledge-page="BP-003"]')).toBeTruthy());
    const other = document.querySelector('[data-knowledge-page="BP-003"]') as HTMLElement;
    expect(
      within(other).getByRole("region", { name: RESEARCH_COPY.knowledge.aiSuggestionsTitle }).textContent,
    ).toContain(RESEARCH_COPY.knowledge.aiSuggestionsEmpty);

    // The page suggestion links into the review queue, where the migrated proposal waits.
    fireEvent.click(document.querySelector('[data-directory-page="BR-001"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy());
    fireEvent.click(document.querySelector("[data-knowledge-go-review]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-knowledge-view="review"]')?.getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(document.querySelector("[data-review-card]")!.getAttribute("data-review-kind")).toBe("conflict");
  });

  it("shows a notice instead of a fabricated page when ?page= points at a missing entry", async () => {
    mocks.search = "?project=p1&zone=knowledge&page=BP-999";
    mocks.catalog = wikiCatalog();
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(screen.getByText(RESEARCH_COPY.knowledge.missingPageCleared("BP-999"))).toBeTruthy(),
    );
    expect(document.querySelector('[data-knowledge-page="BP-999"]')).toBeNull();
  });

  it("opens the index, quality, review and conflict views from ?knowledgeView= and switches views with URL params", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=index";
    mocks.catalog = wikiCatalog();
    const { props } = renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-index-category="business_process"]')).toBeTruthy(),
    );
    expect(screen.getByRole("region", { name: RESEARCH_COPY.knowledge.indexTitle })).toBeTruthy();

    // Switch to the quality view: pushes ?knowledgeView=lint.
    fireEvent.click(document.querySelector('[data-knowledge-view="lint"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-lint-group]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(expect.stringContaining("knowledgeView=lint"));

    // Switch to the review queue: pushes ?knowledgeView=review and shows the empty queue.
    fireEvent.click(document.querySelector('[data-knowledge-view="review"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-review-queue]")).toBeTruthy());
    expect(document.querySelector("[data-review-empty]")).toBeTruthy();
    expect(mocks.push).toHaveBeenLastCalledWith(expect.stringContaining("knowledgeView=review"));

    // Switch to conflict arbitration: pushes ?knowledgeView=conflict and shows its empty state.
    fireEvent.click(document.querySelector('[data-knowledge-view="conflict"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-conflict-arbitration-empty]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(expect.stringContaining("knowledgeView=conflict"));
    expect(props.wsId).toBe("ws-1");
  });

  it("moves focus to the arbitration buttons or the evidence field from the quality view", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=lint";
    const base = wikiCatalog();
    mocks.catalog = {
      ...base,
      knowledge: base.knowledge.map((category: Record<string, unknown>) =>
        category.key === "open_question"
          ? {
              ...category,
              entries: (category.entries as Record<string, unknown>[]).map((item) => ({ ...item, source: "" })),
            }
          : category,
      ),
    };
    mocks.changesEntries = {
      "BR-001": {
        change: "conflict",
        doc_id: "doc-br",
        revision: 2,
        version_number: 2,
        previous_version: 1,
        changed_fields: ["content"],
      },
    };
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-lint-group="conflict"]')).toBeTruthy());
    const conflict = document.querySelector('[data-lint-group="conflict"]') as HTMLElement;
    fireEvent.click(conflict.querySelector("button") as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-arbitrate-group]")).toBeTruthy());
    expect(document.activeElement).toBe(document.querySelector("[data-arbitrate-group] button"));

    fireEvent.click(document.querySelector('[data-knowledge-view="lint"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-lint-group="noEvidence"]')).toBeTruthy());
    const noEvidence = document.querySelector('[data-lint-group="noEvidence"]') as HTMLElement;
    fireEvent.click(noEvidence.querySelector("button") as HTMLElement);
    await waitFor(() => expect(document.querySelector("#research-entry-evidence-refs")).toBeTruthy());
    expect(document.activeElement).toBe(document.querySelector("#research-entry-evidence-refs"));
  });

  it("writes the wiki fields from the entry editor and confirms pages as a human", async () => {
    mocks.search = "?project=p1&zone=knowledge&page=BP-003";
    mocks.catalog = wikiCatalog();
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-knowledge-page="BP-003"]')).toBeTruthy());

    // Confirm the page: the write action is confirm with the entry id.
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.knowledge.confirm }));
    await waitFor(() => expect(mocks.knowledgeWrites.length).toBeGreaterThan(0));
    expect(mocks.knowledgeWrites[0]).toMatchObject({
      action: "confirm",
      entryId: "BP-003",
      categoryKey: "business_process",
    });

    // Edit opens the editor with the wiki fields and submits them.
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entryEditTitle }));
    await waitFor(() => expect(document.querySelector("#research-entry-secondary-type")).toBeTruthy());
    fireEvent.change(document.querySelector("#research-entry-owner") as HTMLElement, {
      target: { value: "李雷" },
    });
    fireEvent.change(document.querySelector("#research-entry-key-points") as HTMLElement, {
      target: { value: "要点一\n要点二" },
    });
    fireEvent.change(document.querySelector("#research-entry-details") as HTMLElement, {
      target: { value: "详见 [[订单审核]]" },
    });
    fireEvent.change(document.querySelector("#research-entry-evidence-refs") as HTMLElement, {
      target: { value: "MAT-002#p-03" },
    });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entrySave }));
    await waitFor(() =>
      expect(mocks.knowledgeWrites.some((write: Record<string, unknown>) => (write as { action?: string }).action === "upsert")).toBe(true),
    );
    const upsert = mocks.knowledgeWrites.find(
      (write: Record<string, unknown>) => (write as { action?: string }).action === "upsert",
    ) as { entry: Record<string, unknown> };
    expect(upsert.entry).toMatchObject({
      secondaryType: "系统",
      flowStage: "AS-IS",
      keyPoints: ["要点一", "要点二"],
      details: "详见 [[订单审核]]",
      evidenceRefs: ["MAT-002#p-03"],
      owner: "李雷",
    });
  });

  it("rejects an invalid evidence reference in the editor before writing", async () => {
    mocks.search = "?project=p1&zone=knowledge&page=BP-003";
    mocks.catalog = wikiCatalog();
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-knowledge-page="BP-003"]')).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entryEditTitle }));
    await waitFor(() => expect(document.querySelector("#research-entry-evidence-refs")).toBeTruthy());
    fireEvent.change(document.querySelector("#research-entry-evidence-refs") as HTMLElement, {
      target: { value: "not-a-ref" },
    });
    const before = mocks.knowledgeWrites.length;
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.entrySave }));
    await waitFor(() =>
      expect(screen.getByText(RESEARCH_COPY.knowledge.evidenceInvalid("not-a-ref"))).toBeTruthy(),
    );
    expect(mocks.knowledgeWrites.length).toBe(before);
  });
});

describe("ResearchWorkbench review queue wiring (slice B/C)", () => {
  function updateProposal(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
    return reviewProposalFixture({
      id: "CP-001",
      kind: "update",
      target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", title: "退款规则" },
      proposed: {
        title: "退款规则",
        content: "14 天内可退款",
        keyPoints: [],
        details: "",
        evidenceRefs: ["MAT-001#p-01"],
      },
      ...overrides,
    });
  }

  function conflictReviewProposal(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
    return updateProposal({
      id: "CP-003",
      kind: "conflict",
      fingerprint: "pfp-003",
      conflict: {
        existing: { entryId: "BR-001", title: "退款规则", content: "7 天内可退款", evidenceRefs: ["MAT-001#p-01"] },
        incoming: { title: "退款规则", content: "14 天内可退款", evidenceRefs: ["MAT-001#p-01"] },
        reason: "新来源与现行页面口径不一致",
      },
      ...overrides,
    });
  }

  function reviewCard(id: string) {
    return waitFor(() => {
      const node = document.querySelector(`[data-review-card="${id}"]`) as HTMLElement | null;
      if (!node) throw new Error(`review card ${id} missing`);
      return node;
    });
  }

  function storedReview(projectId = "p1") {
    const state = mocks.reviewStates.get(projectId);
    if (!state) return null;
    return state.store as unknown as {
      proposals: ChangeProposal[];
      records: Array<{
        proposalId: string;
        action: string;
        entryId: string;
        note: string;
        followUpEntryId?: string;
      }>;
      decidedFingerprints: string[];
    };
  }

  it("accepts a pending update proposal, writes the entry and records the decision", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [updateProposal()]);
    renderWorkbench();
    await waitForCatalog();
    const card = await reviewCard("CP-001");
    fireEvent.click(card.querySelector('[data-review-action="accept"]') as HTMLElement);

    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const write = mocks.knowledgeWrites[0] as {
      action: string;
      categoryKey: string;
      docId: string;
      baseRevision: number;
      entry: Record<string, unknown>;
    };
    expect(write.action).toBe("upsert");
    expect(write.categoryKey).toBe("business_rule");
    expect(write.docId).toBe("doc-br");
    expect(write.baseRevision).toBe(4);
    expect(write.entry).toMatchObject({
      id: "BR-001",
      title: "退款规则",
      content: "14 天内可退款",
      status: "已确认",
    });
    expect(await screen.findByText(RESEARCH_COPY.review.toastAccepted("CP-001"))).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-review-card="CP-001"]')).toBeNull());
    const stored = storedReview()!;
    expect(stored.records).toHaveLength(1);
    expect(stored.records[0]).toMatchObject({ proposalId: "CP-001", action: "accepted", entryId: "BR-001" });
  });

  it("blocks accepting a confirmed page until the reviewer ticks the reconfirmation box", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [updateProposal({ requiresReconfirm: true })]);
    renderWorkbench();
    await waitForCatalog();
    const card = await reviewCard("CP-001");
    const accept = card.querySelector('[data-review-action="accept"]') as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    expect(card.querySelector("[data-review-reconfirm-box]")).toBeTruthy();
    fireEvent.click(accept);
    expect(mocks.knowledgeWrites).toHaveLength(0);

    fireEvent.click(card.querySelector("[data-review-reconfirm-check]") as HTMLElement);
    await waitFor(() =>
      expect((card.querySelector('[data-review-action="accept"]') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(card.querySelector('[data-review-action="accept"]') as HTMLElement);
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    expect(mocks.knowledgeWrites[0]).toMatchObject({ action: "upsert", confirmOverwrite: true });
  });

  it("rejects a proposal without writing to the server and keeps the record", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [updateProposal()]);
    renderWorkbench();
    await waitForCatalog();
    const card = await reviewCard("CP-001");
    fireEvent.click(card.querySelector('[data-review-action="reject"]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-review-note="reject"]')).toBeTruthy());
    fireEvent.change(card.querySelector('[data-review-note="reject"]') as HTMLElement, {
      target: { value: "证据不足" },
    });
    const confirm = Array.from(card.querySelectorAll("button")).find(
      (button) =>
        button.textContent === RESEARCH_COPY.review.rejectConfirm && !button.hasAttribute("data-review-action"),
    ) as HTMLElement;
    fireEvent.click(confirm);

    await waitFor(() => expect(document.querySelector('[data-review-card="CP-001"]')).toBeNull());
    expect(mocks.knowledgeWrites).toHaveLength(0);
    const stored = storedReview()!;
    expect(stored.records).toHaveLength(1);
    expect(stored.records[0]).toMatchObject({ proposalId: "CP-001", action: "rejected", note: "证据不足" });
  });

  it("marks a proposal as conflicted through the server action", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [updateProposal()]);
    renderWorkbench();
    await waitForCatalog();
    const card = await reviewCard("CP-001");
    fireEvent.click(card.querySelector('[data-review-action="mark-conflict"]') as HTMLElement);
    const note = await waitFor(() => {
      const node = card.querySelector('[data-review-note="conflict"]') as HTMLTextAreaElement | null;
      if (!node) throw new Error("conflict note missing");
      return node;
    });
    const submit = () =>
      Array.from(card.querySelectorAll("button")).find(
        (button) => button.textContent === RESEARCH_COPY.review.markConflict && !button.hasAttribute("data-review-action"),
      ) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    fireEvent.change(note, { target: { value: "新来源与现行结论不一致" } });
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());

    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    expect(mocks.knowledgeWrites[0]).toMatchObject({
      action: "mark_conflict",
      categoryKey: "business_rule",
      docId: "doc-br",
      entryId: "BR-001",
      baseRevision: 4,
      decision: "新来源与现行结论不一致",
    });
    expect(await screen.findByText(RESEARCH_COPY.review.toastMarkedConflict("BR-001"))).toBeTruthy();
    const stored = storedReview()!;
    expect(stored.records[0]).toMatchObject({ proposalId: "CP-001", action: "marked_conflict", entryId: "BR-001" });
  });

  it("arbitrates a conflict by deferring to the customer and opens a pending OQ entry", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=conflict&page=BR-001";
    seedReviewStore([reviewCandidateFixture()], [conflictReviewProposal()]);
    renderWorkbench();
    await waitForCatalog();
    const group = await waitFor(() => {
      const node = document.querySelector("[data-conflict-arbitration]") as HTMLElement | null;
      if (!node) throw new Error("arbitration panel missing");
      return node;
    });
    expect(group.querySelector("[data-arbitrate-reason]")?.textContent).toContain(
      "新来源与现行页面口径不一致",
    );
    fireEvent.click(group.querySelector('[data-arbitrate-option="defer_customer"] input') as HTMLElement);
    fireEvent.change(group.querySelector("[data-arbitrate-note]") as HTMLElement, {
      target: { value: "等客户确认退款口径" },
    });
    fireEvent.click(group.querySelector("[data-arbitrate-submit]") as HTMLElement);

    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(2));
    expect(mocks.knowledgeWrites[0]).toMatchObject({
      action: "arbitrate",
      decisionCode: "defer_customer",
      decision: "待客户确认",
      entryId: "BR-001",
      docId: "doc-br",
      baseRevision: 4,
    });
    const oqWrite = mocks.knowledgeWrites[1] as {
      action: string;
      categoryKey: string;
      docId: string;
      entry: Record<string, unknown>;
    };
    expect(oqWrite.action).toBe("upsert");
    expect(oqWrite.categoryKey).toBe("open_question");
    expect(oqWrite.docId).toBe("doc-oq");
    expect(oqWrite.entry).toMatchObject({ id: "OQ-002", status: "待确认" });
    expect(String(oqWrite.entry.title)).toContain("待客户确认");
    expect(
      await screen.findByText(
        `${RESEARCH_COPY.review.toastArbitrated("BR-001")}，${RESEARCH_COPY.review.toastDeferCreated("OQ-002")}`,
      ),
    ).toBeTruthy();
    const stored = storedReview()!;
    expect(stored.records[0]).toMatchObject({
      proposalId: "CP-003",
      action: "arbitrated",
      entryId: "BR-001",
      note: "等客户确认退款口径",
    });
    // defer_customer keeps the conflict open: the proposal fingerprint is not decided.
    expect(stored.decidedFingerprints).not.toContain("pfp-003");
  });

  it("skips already-decided candidates when the same material is extracted again", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    const draft = {
      category: "business_rule",
      title: "导出规则",
      content: "客户希望支持导出。",
      source: "MAT-001",
      quote: "客户希望支持导出。",
      confidence: "高",
    };
    const decidedFingerprint = candidateFingerprint({
      materialId: "MAT-002",
      anchor: "p-01",
      category: "business_rule",
      title: "导出规则",
      content: "客户希望支持导出。",
    });
    mocks.reviewStates.set("p1", {
      revision: 1,
      store: { ...emptyReviewStore(), decidedFingerprints: [decidedFingerprint] },
      updatedAt: "2026-12-20T00:00:00Z",
      updatedBy: "当前用户",
    });
    mocks.draftsReply = { available: true, entries: [draft] };
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();
    const dropBox = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(dropBox).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "客户希望支持导出。" },
    });
    pushCreatedMaterialIntoCatalog();
    fireEvent.click(within(dropBox).getByRole("button", { name: RESEARCH_COPY.dropSend }));
    await waitFor(() => expect(knowledgeDraftRequestBodies()).toHaveLength(1));
    expect(await screen.findByText(RESEARCH_COPY.review.toastExtractedNone)).toBeTruthy();
    expect(document.querySelectorAll("[data-review-card]")).toHaveLength(0);
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("keeps the review queue isolated per project", async () => {
    mocks.search = "?project=p2&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [updateProposal()]);
    renderWorkbench({ project: { ...PROJECT, id: "p2" } });
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-review-queue]")).toBeTruthy());
    expect(document.querySelector('[data-review-card="CP-001"]')).toBeNull();
    expect(document.querySelector("[data-review-empty]")).toBeTruthy();
  });
  it("keeps the proposal pending and asks for a refresh when accepting hits a revision conflict", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [updateProposal()]);
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/projects/p1/research-review/decisions") {
        throw Object.assign(new Error("revision mismatch"), { status: 409 });
      }
      return baseRequest(path, init);
    });
    renderWorkbench();
    await waitForCatalog();
    const card = await reviewCard("CP-001");
    fireEvent.click(card.querySelector('[data-review-action="accept"]') as HTMLElement);
    expect(
      await screen.findByText(`${RESEARCH_COPY.review.writeFailed}${RESEARCH_COPY.review.refreshRetry}`),
    ).toBeTruthy();
    expect(document.querySelector('[data-review-card="CP-001"]')).toBeTruthy();
    const stored = storedReview()!;
    expect(stored.records).toHaveLength(0);
    expect(stored.proposals[0]).toMatchObject({ id: "CP-001", status: "待审核" });
  });

});


describe("VTX-352 gaps and requirement spec wiring", () => {
  function confirmedCandidate(
    id: string,
    state: string,
    overrides: Partial<WorkbenchRequirement> = {},
  ): WorkbenchRequirement {
    return {
      ...CANDIDATE,
      id,
      issueId: `issue-${id}`,
      properties: { "prop-req-state": state },
      ...overrides,
    } as WorkbenchRequirement;
  }

  it("renders the gap panel with derived gaps in the gaps zone", async () => {
    mocks.search = "project=p1&zone=gaps";
    mocks.changesEntries = {
      "OQ-001": {
        change: "conflict",
        doc_id: "doc-oq",
        revision: 2,
        version_number: 2,
        previous_version: 1,
        changed_fields: [],
        conflict: true,
        conflict_reason: "两种口径不一致",
      },
    };
    renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-gap-panel]")).toBeTruthy();
    await waitFor(() =>
      expect(
        (document.querySelector('[data-gap-section="conflict"]') as HTMLElement).textContent,
      ).toContain("发票规则"),
    );
    const conflict = document.querySelector('[data-gap-section="conflict"]') as HTMLElement;
    expect(conflict.textContent).toContain("两种口径不一致");
    const customer = document.querySelector('[data-gap-section="customer"]') as HTMLElement;
    expect(customer.textContent).toContain("发票规则");
    expect(document.querySelector('[data-gap-section="missing"]')).toBeTruthy();
    expect(document.querySelector("[data-zone-placeholder]")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("后续任务接入");
  });

  it("opens the spec generate dialog and jumps to the docs scenario with pending markers", async () => {
    mocks.search = "project=p1&zone=deliverables";
    renderWorkbench({
      projectRequirements: [
        confirmedCandidate("MULT-101", "opt-state-confirmed"),
        confirmedCandidate("MULT-102", "opt-state-scheduled", { title: "门店调拨" }),
        confirmedCandidate("MULT-103", "opt-state-pending"),
      ],
    });
    await waitForCatalog();

    expect(document.querySelector("[data-research-deliverable-spec]")).toBeTruthy();
    expect(document.querySelector("[data-spec-confirmed-count]")?.textContent).toContain(
      "已确认 2 条 / 项目需求 3 条",
    );
    const generate = document.querySelector("[data-spec-generate]") as HTMLButtonElement;
    expect(generate.disabled).toBe(false);
    fireEvent.click(generate);
    expect(document.querySelector("[data-spec-gen-dialog]")).toBeTruthy();
    expect(mocks.push).not.toHaveBeenCalled();

    const pendingRow = document.querySelector(
      '[data-spec-scope-item="MULT-103"]',
    ) as HTMLElement;
    expect(pendingRow.hasAttribute("data-spec-scope-pending")).toBe(true);
    fireEvent.click(
      within(pendingRow).getByRole("checkbox", { name: "MULT-103 导出门店报表" }),
    );
    fireEvent.change(document.querySelector("[data-spec-template-select]") as HTMLSelectElement, {
      target: { value: "standard" },
    });
    fireEvent.click(document.querySelector("[data-spec-gen-confirm]") as HTMLElement);
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/docs?project=p1&req=MULT-101&scenario=prd&reqs=MULT-101%2CMULT-102%2CMULT-103&reqPending=MULT-103",
    );
  });

  it("counts PRD docs alongside research deliverables in the deliverables badge", async () => {
    mocks.search = "project=p1";
    mocks.catalog = catalogFixture({
      stage_docs: [
        {
          doc_id: "doc-prd-1",
          doc_title: "PRD - 支持门店退换货",
          revision: 2,
          category: "PRD",
          project: "项目一",
          related_requirements: ["MULT-101"],
          version_note: "待审 · v2",
          source_knowledge_ids: [],
          issues: [],
        },
        {
          doc_id: "doc-report-1",
          doc_title: "调研成稿 - 项目一",
          revision: 1,
          category: "调研成稿",
          project: "项目一",
          related_requirements: [],
          version_note: "AI 草稿 · v1",
          source_knowledge_ids: [],
          issues: [],
        },
      ],
    });
    renderWorkbench();
    await waitForCatalog();

    const rail = document.querySelector('nav[aria-label="调研区域"]') as HTMLElement;
    const deliverables = rail.querySelector('[data-zone="deliverables"]') as HTMLElement;
    expect(deliverables.textContent).toContain("交付物2");
  });

  it("clears the gap selection when switching Multica projects", async () => {
    mocks.search = "project=p1&zone=gaps";
    const view = renderWorkbench();
    await waitForCatalog();

    const checkbox = document.querySelector('[data-gap-check="GAP-Q-OQ-001"]') as HTMLElement;
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(
        document.querySelector('[data-gap-check="GAP-Q-OQ-001"]')?.getAttribute("aria-checked"),
      ).toBe("true"),
    );

    view.rerender(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
          })
        }
      >
        <ResearchWorkbench {...view.props} project={{ ...PROJECT, id: "p2", title: "项目二" }} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-gap-check="GAP-Q-OQ-001"]')?.getAttribute("aria-checked"),
      ).not.toBe("true"),
    );
  });
});

describe("ResearchWorkbench knowledge layout (VTX-435)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function narrowMatchMedia() {
    return vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  }

  it("N1: renders a single fixed nav layer with toolbar, directory column and list", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const main = document.querySelector("[data-knowledge-main]") as HTMLElement;
    expect(main).toBeTruthy();
    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    expect(toolbar).toBeTruthy();
    expect(toolbar.querySelectorAll("[data-knowledge-view]")).toHaveLength(5);
    expect(toolbar.querySelectorAll("[data-filter]")).toHaveLength(8);
    expect(within(toolbar).getByText(RESEARCH_COPY.canvasAll)).toBeTruthy();
    expect(within(toolbar).getByText(RESEARCH_COPY.scopeAll)).toBeTruthy();

    const directoryCol = document.querySelector("[data-knowledge-directory-col]") as HTMLElement;
    expect(directoryCol).toBeTruthy();
    expect(
      within(directoryCol).getByRole("navigation", { name: RESEARCH_COPY.knowledge.directoryLabel }),
    ).toBeTruthy();

    const list = document.querySelector("[data-knowledge-list]") as HTMLElement;
    expect(list).toBeTruthy();
    expect(within(list).getByText("退款规则")).toBeTruthy();
    expect(list.querySelector('[data-entry="BR-001"]')).toBeTruthy();
    expect(toolbar.contains(list)).toBe(false);
    expect(list.contains(toolbar)).toBe(false);
  });

  it("N2: shows the assistant rail with no detail when no knowledge page is selected", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    expect(document.querySelector("[data-knowledge-page]")).toBeNull();
    expect(document.querySelector("[data-right-tab]")).toBeNull();
    const aside = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(aside.querySelector("[data-agent-conversation]")).toBeTruthy();
  });

  it("N3: selects a knowledge page from the directory into the right rail without displacing the list", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    fireEvent.click(document.querySelector('[data-directory-page="BR-001"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy(),
    );
    const page = document.querySelector('[data-knowledge-page="BR-001"]') as HTMLElement;
    const aside = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(aside.contains(page)).toBe(true);
    expect(document.querySelector("[data-knowledge-detail]")?.contains(page)).toBe(true);
    expect(document.querySelector("[data-knowledge-list]")?.contains(page)).toBe(false);
    expect(
      document.querySelector('[data-right-tab="detail"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      document.querySelector('[data-right-tab="assistant"]')?.getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("N4: switches the right rail between the knowledge detail and the assistant without losing the conversation", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-directory-page="BR-001"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy(),
    );

    fireEvent.click(document.querySelector('[data-right-tab="assistant"]') as HTMLElement);
    await waitFor(() =>
      expect((document.querySelector("[data-knowledge-detail]") as HTMLElement).hidden).toBe(true),
    );
    const assistantPanel = document.querySelector("[data-assistant-panel]") as HTMLElement;
    expect(assistantPanel.hidden).toBe(false);
    expect(assistantPanel.querySelector("[data-agent-conversation]")).toBeTruthy();

    fireEvent.click(document.querySelector('[data-right-tab="detail"]') as HTMLElement);
    await waitFor(() =>
      expect((document.querySelector("[data-knowledge-detail]") as HTMLElement).hidden).toBe(false),
    );
    expect((document.querySelector("[data-assistant-panel]") as HTMLElement).hidden).toBe(true);
  });

  it("N5: opens the detail tab for the ?page= deep link", async () => {
    mocks.search = "?project=p1&zone=knowledge&page=BR-001";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy(),
    );
    expect(
      document.querySelector('[data-right-tab="detail"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    const aside = screen.getByRole("complementary", { name: RESEARCH_COPY.agentRailTitle });
    expect(aside.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy();
  });

  it("N6: keeps the nav mounted and resets the list scroll on view or filter changes", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    const nav = document.querySelector("[data-knowledge-nav]") as HTMLElement;
    const list = document.querySelector("[data-knowledge-list]") as HTMLElement;
    const directoryCol = document.querySelector("[data-knowledge-directory-col]") as HTMLElement;
    list.scrollTop = 200;
    directoryCol.scrollTop = 120;

    fireEvent.click(document.querySelector('[data-knowledge-view="review"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-review-queue]")).toBeTruthy());
    fireEvent.click(document.querySelector('[data-knowledge-view="pages"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-knowledge-list]")).toBeTruthy());
    expect(document.querySelector("[data-knowledge-nav]")).toBe(nav);

    const listAgain = document.querySelector("[data-knowledge-list]") as HTMLElement;
    listAgain.scrollTop = 200;
    fireEvent.click(document.querySelector('[data-filter="pending"]') as HTMLElement);
    await waitFor(() => expect(listAgain.scrollTop).toBe(0));
    expect(directoryCol.scrollTop).toBe(120);
  });

  it("N7: shares the nav across all five views and hides page-only chrome outside pages", async () => {
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-entry=\"BR-001\"]")).toBeTruthy());

    const expectations: Array<[string, string]> = [
      ["index", "[data-index-category]"],
      ["lint", "[data-lint-group]"],
      ["review", "[data-review-queue]"],
      ["conflict", "[data-conflict-arbitration-empty]"],
    ];
    for (const [view, selector] of expectations) {
      fireEvent.click(document.querySelector(`[data-knowledge-view="${view}"]`) as HTMLElement);
      await waitFor(() => expect(document.querySelector(selector)).toBeTruthy());
      expect(document.querySelector("[data-knowledge-toolbar]")).toBeTruthy();
      expect(document.querySelector("[data-knowledge-directory-col]")).toBeTruthy();
      expect(document.querySelector("[data-filter]")).toBeNull();
    }
    fireEvent.click(document.querySelector('[data-knowledge-view="pages"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-knowledge-list]")).toBeTruthy());
    expect(document.querySelectorAll("[data-filter]")).toHaveLength(8);
  });

  it("N8: degrades the directory and detail to drawers below 1440px", async () => {
    vi.stubGlobal("matchMedia", narrowMatchMedia());
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-entry="BR-001"]')).toBeTruthy());

    expect(document.querySelector("[data-knowledge-directory-col]")).toBeNull();
    const toggle = document.querySelector("[data-dir-toggle]") as HTMLElement;
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(document.querySelector("[data-dir-drawer]")).toBeTruthy(),
    );
    const drawer = document.querySelector("[data-dir-drawer]") as HTMLElement;
    expect(
      within(drawer).getByRole("navigation", { name: RESEARCH_COPY.knowledge.directoryLabel }),
    ).toBeTruthy();

    fireEvent.click(within(drawer).getByText("退款规则").closest("button") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector("[data-detail-drawer]")).toBeTruthy(),
    );
    expect(document.querySelector("[data-knowledge-directory-col]")).toBeNull();
    const detailDrawer = document.querySelector("[data-detail-drawer]") as HTMLElement;
    expect(detailDrawer.querySelector('[data-knowledge-page="BR-001"]')).toBeTruthy();
    expect(document.querySelector("[data-right-tab]")).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(document.querySelector("[data-detail-drawer]")).toBeNull(),
    );
    expect(mocks.push).toHaveBeenLastCalledWith(expect.stringContaining("page=BR-001"));
  });

  it("N9: keeps the directory filter empty state and clear action inside the directory column", async () => {
    renderWorkbench();
    await waitForCatalog();
    const directoryCol = document.querySelector("[data-knowledge-directory-col]") as HTMLElement;
    const search = directoryCol.querySelector('input[type="search"]') as HTMLInputElement;
    fireEvent.change(search, { target: { value: "不存在的关键词" } });
    await waitFor(() =>
      expect(within(directoryCol).getByText(RESEARCH_COPY.knowledge.filterEmpty)).toBeTruthy(),
    );
    fireEvent.click(
      within(directoryCol).getByRole("button", { name: RESEARCH_COPY.knowledge.filterClear }),
    );
    await waitFor(() =>
      expect(directoryCol.querySelectorAll("[data-directory-category]")).toHaveLength(6),
    );
  });
});

describe("ResearchWorkbench MULT-250 information architecture", () => {
  it("renders the materials zone as the primary view with list, detail and linked knowledge", async () => {
    mocks.search = "project=p1&zone=materials";
    renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-materials-zone]")).toBeTruthy();
    expect(document.querySelector("[data-material-list]")).toBeTruthy();
    expect(document.querySelector("[data-knowledge-main]")).toBeNull();
    expect(screen.queryByRole("navigation", { name: RESEARCH_COPY.zonesLabel })).toBeNull();
    expect(document.querySelector("[data-material-list] [data-material]")).toBeTruthy();
    expect(document.querySelector('[data-material-detail="MAT-001"]')).toBeTruthy();
    expect(document.querySelector('[data-linked-entry="BR-001"]')).toBeTruthy();
    expect(document.querySelector("[data-coldstart]")).toBeNull();
  });

  it("opens the intake dialog only when intake=material is present", async () => {
    mocks.search = "project=p1&zone=materials&intake=material";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("#research-deliver-panel")).toBeTruthy());
  });

  it("shows the knowledge zone with grouped status and AI change filters instead of the legacy mix", async () => {
    mocks.search = "project=p1&zone=knowledge&filter=all";
    renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-knowledge-main]")).toBeTruthy();
    expect(document.querySelector("[data-materials-zone]")).toBeNull();
    const toolbar = document.querySelector("[data-knowledge-toolbar]") as HTMLElement;
    const statusGroup = toolbar.querySelector('[role="group"][aria-label="页面状态"]') as HTMLElement;
    const changeGroup = toolbar.querySelector('[role="group"][aria-label="AI 变更"]') as HTMLElement;
    expect(statusGroup).toBeTruthy();
    expect(changeGroup).toBeTruthy();
    expect(statusGroup.querySelectorAll("[data-filter]")).toHaveLength(5);
    expect(changeGroup.querySelectorAll("[data-filter]")).toHaveLength(3);
    expect(toolbar.querySelector('[data-filter="locked"]')).toBeNull();
    expect(statusGroup.querySelector('[data-filter="pending"]')?.textContent).toContain("1");
    expect(statusGroup.querySelector('[data-filter="confirmed"]')?.textContent).toContain("1");
    expect(changeGroup.querySelector('[data-filter="all"]')?.textContent).toContain("2");

    fireEvent.click(statusGroup.querySelector('[data-filter="pending"]') as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-directory-page="OQ-001"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-directory-page="BR-001"]')).toBeNull();
    expect(mocks.push).toHaveBeenCalledWith(expect.stringContaining("filter=pending"));
  });

  it("maps legacy filter=locked to 已确认 and selects the page with detail feedback", async () => {
    mocks.search = "project=p1&zone=knowledge&filter=locked";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-directory-page="BR-001"]')).toBeTruthy(),
    );
    expect(document.querySelector('[data-directory-page="OQ-001"]')).toBeNull();
    const confirmed = document.querySelector('[data-filter="confirmed"][data-filter-group="status"]');
    expect(confirmed?.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(document.querySelector('[data-directory-page="BR-001"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-selected="true"]')).toBeTruthy());
    expect(document.querySelector("[data-knowledge-detail]")).toBeTruthy();
  });

  it("names the requirements zone 候选需求 and offers the management hand-off", async () => {
    mocks.search = "project=p1&zone=requirements";
    renderWorkbench();
    await waitForCatalog();
    expect(document.querySelector('[data-zone="requirements"]')?.textContent).toContain("候选需求");
    expect(
      document.querySelector('[data-zone="requirements"] [data-zone-step="3"]'),
    ).toBeTruthy();
    expect(document.querySelector("[data-requirements-zone-hint]")).toBeTruthy();
    const jump = document.querySelector("[data-open-requirements-management]") as HTMLElement;
    expect(jump).toBeTruthy();
    fireEvent.click(jump);
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit/requirements");
  });
});

describe("MULT-262 candidate destination and docs scope handoff", () => {
  function useLinearWorkflow(options: { todoHandler?: string | null } = {}) {
    const todoHandler = options.todoHandler === undefined ? "agent" : options.todoHandler;
    mocks.workflows = [
      {
        id: "wf-1",
        is_default: false,
        steps: [
          { status_key: "backlog" },
          {
            status_key: "todo",
            ...(todoHandler === null ? {} : { handler: { type: todoHandler } }),
          },
          { status_key: "in_progress" },
          { status_key: "done" },
        ],
      },
    ];
  }

  async function openCreateForm(
    overrides: Parameters<typeof renderWorkbench>[0] = {},
    titleValue = "新建 Epic 需求",
  ) {
    const rendered = renderWorkbench(overrides);
    await waitForCatalog();
    await openZoneFromRail("requirements");
    await waitFor(() => expect(document.querySelector('[data-requirement="MULT-101"]')).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.newCandidate }));
    if (titleValue) {
      fireEvent.change(screen.getByLabelText(RESEARCH_COPY.candidateTitleLabel), {
        target: { value: titleValue },
      });
    }
    return rendered;
  }

  async function waitForCreatedResult() {
    return waitFor(() => {
      const node = document.querySelector("[data-created-result]") as HTMLElement | null;
      if (!node) throw new Error("created result missing");
      return node;
    });
  }

  function backlogCandidate(): WorkbenchRequirement {
    return {
      ...CANDIDATE,
      id: "MULT-201",
      issueId: "issue-backlog",
      statusKey: "backlog",
      status: "候选池",
    };
  }

  it("shows the destination selector with a backlog default and submits the chosen todo status", async () => {
    useLinearWorkflow();
    await openCreateForm({ selected: null }, "进入流水线的新 Epic");

    const destination = document.querySelector('[data-candidate-destination="backlog"]') as HTMLElement;
    expect(destination).toBeTruthy();
    const select = screen.getByLabelText(RESEARCH_COPY.candidateDestinationLabel) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toEqual(["backlog", "todo"]);
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      RESEARCH_COPY.candidateDestinationBacklogLabel,
      RESEARCH_COPY.candidateDestinationTodoLabel,
    ]);
    expect(screen.getByText(RESEARCH_COPY.candidateDestinationBacklogHint)).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.candidateDestinationHint)).toBeTruthy();

    fireEvent.change(select, { target: { value: "todo" } });
    expect(document.querySelector('[data-candidate-destination="todo"]')).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.candidateDestinationTodoHint)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));
    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const created = mocks.createIssue.mock.calls[0]![0] as {
      status: string;
      title: string;
    };
    expect(created.status).toBe("todo");
    expect(created.title).toBe("进入流水线的新 Epic");

    const result = await waitForCreatedResult();
    expect(within(result).getByText("已创建 Epic MULT-102")).toBeTruthy();
    expect(result.textContent).toContain("去向：待办（已进入流水线）");
    expect(result.querySelector("[data-created-enter-pipeline]")).toBeNull();
  });

  it("keeps the backlog default, opens the docs scope deep link and promotes backlog to todo", async () => {
    useLinearWorkflow();
    const { onChanged } = await openCreateForm({ selected: null });

    expect(document.querySelector('[data-candidate-destination="backlog"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));
    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const created = mocks.createIssue.mock.calls[0]![0] as { status: string };
    expect(created.status).toBe("backlog");

    const result = await waitForCreatedResult();
    expect(result.textContent).toContain("去向：候选池（未进入流水线）");
    fireEvent.click(result.querySelector("[data-created-go-docs]") as HTMLElement);
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/acme/cockpit/docs?project=p1&req=MULT-102&docsView=review",
    );

    const promote = result.querySelector("[data-created-enter-pipeline]") as HTMLElement;
    expect(promote).toBeTruthy();
    fireEvent.click(promote);
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({ id: "issue-new", status: "todo" }),
    );
    expect(onChanged).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(
        (document.querySelector("[data-created-result]") as HTMLElement).textContent,
      ).toContain("去向：待办（已进入流水线）"),
    );
    expect(document.querySelector("[data-created-enter-pipeline]")).toBeNull();
    expect(await screen.findByText(RESEARCH_COPY.candidateEnterPipelineDone)).toBeTruthy();
  });

  it("shows a fixed destination without a selector when the workflow lacks todo", async () => {
    mocks.workflows = [
      {
        id: "wf-1",
        is_default: false,
        steps: [{ status_key: "backlog" }, { status_key: "in_progress" }, { status_key: "done" }],
      },
    ];
    await openCreateForm({ selected: null });

    expect(document.querySelector('[data-candidate-destination="backlog"]')).toBeTruthy();
    expect(
      screen.getByText(
        RESEARCH_COPY.candidateDestinationFixed(RESEARCH_COPY.candidateDestinationBacklogLabel),
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText(RESEARCH_COPY.candidateDestinationLabel)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));
    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const created = mocks.createIssue.mock.calls[0]![0] as { status: string };
    expect(created.status).toBe("backlog");
    const result = await waitForCreatedResult();
    expect(result.querySelector("[data-created-enter-pipeline]")).toBeNull();
  });

  it("offers the pipeline entry on a selected backlog epic and reports the notice", async () => {
    useLinearWorkflow();
    const row = backlogCandidate();
    const { onChanged } = renderWorkbench({ candidates: [row], selected: row });
    await waitForCatalog();
    await openZoneFromRail("requirements");

    const promote = await waitFor(() => {
      const node = document.querySelector("[data-selected-enter-pipeline]") as HTMLElement | null;
      if (!node) throw new Error("selected pipeline entry missing");
      return node;
    });
    fireEvent.click(promote);
    await waitFor(() =>
      expect(mocks.updateIssue).toHaveBeenCalledWith({ id: "issue-backlog", status: "todo" }),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(RESEARCH_COPY.candidateEnterPipelineDone)).toBeTruthy();
  });

  it("hides the pipeline entry for a selected epic when the workflow lacks todo", async () => {
    mocks.workflows = [
      {
        id: "wf-1",
        is_default: false,
        steps: [{ status_key: "backlog" }, { status_key: "in_progress" }, { status_key: "done" }],
      },
    ];
    const row = backlogCandidate();
    renderWorkbench({ candidates: [row], selected: row });
    await waitForCatalog();
    await openZoneFromRail("requirements");
    await waitFor(() => expect(document.querySelector('[data-requirement="MULT-201"]')).toBeTruthy());
    expect(document.querySelector("[data-selected-enter-pipeline]")).toBeNull();
  });

  it("disables the pipeline entry while a promotion request is in flight", async () => {
    useLinearWorkflow();
    let resolveUpdate: ((value: { id: string }) => void) | null = null;
    mocks.updateIssue.mockImplementation(
      () =>
        new Promise<{ id: string }>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const row = backlogCandidate();
    const { onChanged } = renderWorkbench({ candidates: [row], selected: row });
    await waitForCatalog();
    await openZoneFromRail("requirements");

    const promote = (await waitFor(() => {
      const node = document.querySelector("[data-selected-enter-pipeline]") as HTMLButtonElement | null;
      if (!node) throw new Error("selected pipeline entry missing");
      return node;
    })) as HTMLButtonElement;
    fireEvent.click(promote);
    await waitFor(() => expect(mocks.updateIssue).toHaveBeenCalledTimes(1));
    expect(promote.disabled).toBe(true);
    fireEvent.click(promote);
    expect(mocks.updateIssue).toHaveBeenCalledTimes(1);
    expect(promote.textContent).toContain(RESEARCH_COPY.candidateEnterPipelineBusy);

    await act(async () => {
      resolveUpdate?.({ id: "issue-backlog" });
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("surfaces promotion failures and keeps the result status unchanged", async () => {
    useLinearWorkflow();
    const { onChanged } = await openCreateForm({ selected: null });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));
    await waitFor(() => expect(mocks.createIssue).toHaveBeenCalledTimes(1));
    const result = await waitForCreatedResult();

    mocks.updateIssue.mockRejectedValue(new Error("无权限"));
    const promote = result.querySelector("[data-created-enter-pipeline]") as HTMLButtonElement;
    fireEvent.click(promote);
    await waitFor(() =>
      expect(
        screen.getByText(`${RESEARCH_COPY.candidateEnterPipelineFailed}无权限`),
      ).toBeTruthy(),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(
      (document.querySelector("[data-created-result]") as HTMLElement).textContent,
    ).toContain("去向：候选池（未进入流水线）");
    const promoted = document.querySelector(
      "[data-created-enter-pipeline]",
    ) as HTMLButtonElement | null;
    expect(promoted).toBeTruthy();
    expect(promoted?.disabled).toBe(false);
  });

  it("surfaces creation failures without showing a result bar", async () => {
    useLinearWorkflow();
    mocks.createIssue.mockRejectedValue(new Error("无权限"));
    await openCreateForm({ selected: null });

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.candidateCreate }));
    await waitFor(() =>
      expect(
        screen.getByText(`${RESEARCH_COPY.candidateCreateFailed}无权限`),
      ).toBeTruthy(),
    );
    expect(document.querySelector("[data-created-result]")).toBeNull();
    expect(screen.getByRole("form", { name: RESEARCH_COPY.newCandidate })).toBeTruthy();
  });
});

describe("MULT-257 coverage degradation and gap placeholder cleanup", () => {
  it("renders GapPanel with 0 / 21 coverage and no placeholder for an empty project catalog", async () => {
    const base = catalogFixture();
    mocks.catalog = catalogFixture({
      materials: [],
      knowledge: (base.knowledge as Array<Record<string, unknown>>).map((category) => ({
        ...category,
        entries: [],
      })),
      stage_docs: [],
    });
    mocks.search = "project=p1&zone=gaps";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-gap-panel]")).toBeTruthy());

    expect(document.querySelector("[data-zone-placeholder]")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("后续任务接入");
    expect(document.querySelector("[data-gap-coverage]")?.textContent).toContain("0 / 21 项（0%）");
    expect(
      document.querySelectorAll('[data-gap-section="missing"] [data-gap-item]'),
    ).toHaveLength(21);
    expect(document.querySelector("[data-gap-coverage-pending]")).toBeNull();
  });

  it("shows 待提炼 in the overview and the pending coverage notice in GapPanel while materials are unrefined", async () => {
    const base = catalogFixture();
    mocks.catalog = catalogFixture({
      materials: [
        {
          ...(base.materials[0] as Record<string, unknown>),
          status: "待处理",
          extracted: false,
          parse_status: "已解析",
          searchable_text: "客户访谈正文，尚未提炼。",
        },
      ],
    });
    mocks.search = "project=p1&zone=overview";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector('[data-overview-stat="coverage"]')).toBeTruthy(),
    );

    const card = document.querySelector('[data-overview-stat="coverage"]') as HTMLElement;
    expect(card.getAttribute("data-coverage-state")).toBe("pending");
    expect(card.querySelector("[data-overview-coverage-value]")?.textContent).toBe("待提炼");
    expect(card.querySelector("[data-overview-coverage-value]")?.textContent).not.toContain("%");
    expect((card.querySelector("[data-overview-coverage-bar]") as HTMLElement).style.width).toBe("0%");
    expect(card.querySelector("[data-overview-coverage-pending]")).toBeTruthy();

    await openZoneFromRail("gaps");
    await waitFor(() =>
      expect(document.querySelector("[data-gap-coverage-pending]")).toBeTruthy(),
    );
    const pending = document.querySelector("[data-gap-coverage-pending]") as HTMLElement;
    expect(pending.textContent).toContain("仍有 1 份素材未完成提炼");
    expect(pending.textContent).toContain("待提炼 1");
    expect(
      document.querySelector('[data-gap-coverage] [data-gap-coverage-degraded="true"]'),
    ).toBeTruthy();
    expect(document.querySelector("[data-zone-placeholder]")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("后续任务接入");
  });
});

describe("ResearchWorkbench server review persistence (MULT-267)", () => {
  function legacyStoreSeed() {
    const key = researchReviewStorageKey("ws-1", "p1");
    localStorage.setItem(
      key,
      serializeReviewStore({
        ...emptyReviewStore(),
        candidates: [reviewCandidateFixture()],
        proposals: [reviewProposalFixture()],
        counters: { candidate: 1, proposal: 1, record: 0 },
      }),
    );
    return key;
  }

  it("shows a one-time banner for legacy localStorage review data and imports it into the server store", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    const key = legacyStoreSeed();
    renderWorkbench();
    await waitForCatalog();
    const banner = await waitFor(() => {
      const node = document.querySelector("[data-legacy-review-banner]") as HTMLElement | null;
      if (!node) throw new Error("legacy banner missing");
      return node;
    });
    expect(banner.textContent).toContain("1 条候选 · 1 条提案 · 0 条记录");
    // Not silently imported: the server queue stays empty until the person acts.
    expect(document.querySelector("[data-review-empty]")).toBeTruthy();
    expect(mocks.reviewStates.get("p1")).toBeUndefined();

    fireEvent.click(banner.querySelector("[data-legacy-import]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('[data-review-card="CP-001"]')).toBeTruthy(),
    );
    expect(localStorage.getItem(key)).toBeNull();
    expect(document.querySelector("[data-legacy-review-banner]")).toBeNull();
    expect(mocks.reviewStates.get("p1")?.store.proposals[0]).toMatchObject({
      id: "CP-001",
      status: "待审核",
    });
  });

  it("requires a second confirmation before ignoring and deleting legacy review data", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    const key = legacyStoreSeed();
    renderWorkbench();
    await waitForCatalog();
    const banner = await waitFor(() => {
      const node = document.querySelector("[data-legacy-review-banner]") as HTMLElement | null;
      if (!node) throw new Error("legacy banner missing");
      return node;
    });
    fireEvent.click(banner.querySelector("[data-legacy-ignore]") as HTMLElement);
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(banner.querySelector("[data-legacy-ignore]")?.textContent).toBe(
      RESEARCH_COPY.review.legacyIgnoreConfirm,
    );
    fireEvent.click(banner.querySelector("[data-legacy-ignore]") as HTMLElement);
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
    expect(document.querySelector("[data-legacy-review-banner]")).toBeNull();
    expect(mocks.reviewStates.get("p1")).toBeUndefined();
  });

  it("keeps the proposal pending and asks for refresh when another device advanced the review revision", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [reviewProposalFixture()]);
    renderWorkbench();
    await waitForCatalog();
    const card = await waitFor(() => {
      const node = document.querySelector('[data-review-card="CP-001"]') as HTMLElement | null;
      if (!node) throw new Error("review card missing");
      return node;
    });
    const state = mocks.reviewStates.get("p1")!;
    mocks.reviewStates.set("p1", { ...state, revision: state.revision + 1 });
    fireEvent.click(card.querySelector('[data-review-action="accept"]') as HTMLElement);
    expect(
      await screen.findByText(`${RESEARCH_COPY.review.writeFailed}${RESEARCH_COPY.review.refreshRetry}`),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('[data-review-card="CP-001"]')).toBeTruthy(),
    );
    expect(mocks.reviewStates.get("p1")?.store.records).toHaveLength(0);
    expect(mocks.reviewStates.get("p1")?.store.proposals[0]).toMatchObject({
      id: "CP-001",
      status: "待审核",
    });
    expect(mocks.knowledgeWrites).toHaveLength(0);
  });

  it("retries an extraction once with the refreshed revision after a queue conflict", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        { category: "business_rule", title: "导出规则", content: "客户希望支持导出。", source: "MAT-001" },
      ],
    };
    const baseRequest = mocks.request.getMockImplementation()!;
    let conflicts = 0;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/projects/p1/research-review/extractions" && conflicts === 0) {
        conflicts += 1;
        const current = mocks.reviewStates.get("p1") ?? {
          revision: 0,
          store: emptyReviewStore(),
          updatedAt: "",
          updatedBy: "",
        };
        mocks.reviewStates.set("p1", { ...current, revision: current.revision + 1 });
        throw Object.assign(new Error("审核队列已被更新，请刷新后重试"), { status: 409 });
      }
      return baseRequest(path, init);
    });
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }));
    await waitFor(() => expect(conflicts).toBe(1));
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(document.querySelector("[data-review-card]")!.textContent).toContain("导出规则");
    expect(mocks.reviewStates.get("p1")?.store.proposals).toHaveLength(1);
  });
});

describe("ResearchWorkbench MULT-267 review fixes", () => {
  function pendingUpdateProposal(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
    return reviewProposalFixture({
      id: "CP-001",
      kind: "update",
      target: { kind: "update", categoryKey: "business_rule", entryId: "BR-001", title: "退款规则" },
      proposed: {
        title: "退款规则",
        content: "14 天内可退款",
        keyPoints: [],
        details: "",
        evidenceRefs: ["MAT-001#p-01"],
      },
      ...overrides,
    });
  }

  function conflictProposalFix(overrides: Partial<ChangeProposal> = {}): ChangeProposal {
    return pendingUpdateProposal({
      id: "CP-003",
      kind: "conflict",
      fingerprint: "pfp-003",
      conflict: {
        existing: {
          entryId: "BR-001",
          title: "退款规则",
          content: "7 天内可退款",
          evidenceRefs: ["MAT-001#p-01"],
        },
        incoming: {
          title: "退款规则",
          content: "14 天内可退款",
          evidenceRefs: ["MAT-001#p-01"],
        },
        reason: "新来源与现行页面口径不一致",
      },
      ...overrides,
    });
  }

  it("does not call the decision endpoint until the overwrite confirmation is ticked", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore(
      [reviewCandidateFixture()],
      [pendingUpdateProposal({ requiresReconfirm: true })],
    );
    renderWorkbench();
    await waitForCatalog();
    const card = await waitFor(() => {
      const node = document.querySelector('[data-review-card="CP-001"]') as HTMLElement | null;
      if (!node) throw new Error("card missing");
      return node;
    });
    const accept = card.querySelector('[data-review-action="accept"]') as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    fireEvent.click(accept);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      mocks.request.mock.calls.some(
        ([path]) => path === "/api/projects/p1/research-review/decisions",
      ),
    ).toBe(false);
    expect(mocks.reviewStates.get("p1")?.store.proposals[0]?.status).toBe("待审核");

    fireEvent.click(card.querySelector("[data-review-reconfirm-check]") as HTMLElement);
    await waitFor(() => expect(accept.disabled).toBe(false));
    fireEvent.click(accept);
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    expect(mocks.knowledgeWrites[0]).toMatchObject({ action: "upsert", confirmOverwrite: true });
  });

  it("refreshes the document revision after a 409 and succeeds on retry", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    seedReviewStore([reviewCandidateFixture()], [pendingUpdateProposal()]);
    const baseRequest = mocks.request.getMockImplementation()!;
    let decisionCalls = 0;
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/projects/p1/research-review/decisions") {
        decisionCalls += 1;
        if (decisionCalls === 1) {
          const doc = mocks.docs.get("doc-br")!;
          mocks.docs.set("doc-br", { ...doc, revision: doc.revision + 1 });
          throw Object.assign(new Error("revision mismatch"), {
            status: 409,
            body: { code: "revision_conflict", current_revision: 5 },
          });
        }
      }
      return baseRequest(path, init);
    });
    renderWorkbench();
    await waitForCatalog();
    const card = await waitFor(() => {
      const node = document.querySelector('[data-review-card="CP-001"]') as HTMLElement | null;
      if (!node) throw new Error("card missing");
      return node;
    });
    fireEvent.click(card.querySelector('[data-review-action="accept"]') as HTMLElement);
    expect(
      await screen.findByText(`${RESEARCH_COPY.review.writeFailed}${RESEARCH_COPY.review.refreshRetry}`),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.filter(([path]) => path === "/api/projects/p1/research-review")
          .length,
      ).toBeGreaterThanOrEqual(2),
    );
    expect(document.querySelector('[data-review-card="CP-001"]')).toBeTruthy();
    expect(mocks.knowledgeWrites).toHaveLength(0);

    const retryCard = document.querySelector('[data-review-card="CP-001"]') as HTMLElement;
    fireEvent.click(retryCard.querySelector('[data-review-action="accept"]') as HTMLElement);
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    expect(decisionCalls).toBe(2);
    expect(mocks.knowledgeWrites[0]).toMatchObject({
      action: "upsert",
      docId: "doc-br",
      baseRevision: 5,
    });
    expect(await screen.findByText(RESEARCH_COPY.review.toastAccepted("CP-001"))).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-review-card="CP-001"]')).toBeNull());
  });

  it("aborts defer_customer without committing when the open question target is unavailable", async () => {
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=conflict&page=BR-001";
    seedReviewStore([reviewCandidateFixture()], [conflictProposalFix()]);
    const baseCatalog = mocks.catalog!;
    mocks.catalog = {
      ...baseCatalog,
      knowledge: (baseCatalog.knowledge as { key: string }[]).filter(
        (category) => category.key !== "open_question",
      ),
    };
    renderWorkbench();
    await waitForCatalog();
    const group = await waitFor(() => {
      const node = document.querySelector("[data-conflict-arbitration]") as HTMLElement | null;
      if (!node) throw new Error("arbitration panel missing");
      return node;
    });
    fireEvent.click(group.querySelector('[data-arbitrate-option="defer_customer"] input') as HTMLElement);
    fireEvent.change(group.querySelector("[data-arbitrate-note]") as HTMLElement, {
      target: { value: "等客户确认退款口径" },
    });
    fireEvent.click(group.querySelector("[data-arbitrate-submit]") as HTMLElement);
    expect(
      await screen.findByText(
        `${RESEARCH_COPY.review.arbitrateFailed}${RESEARCH_COPY.review.toastDeferFailed("待确认问题")}`,
      ),
    ).toBeTruthy();
    expect(
      mocks.request.mock.calls.some(
        ([path]) => path === "/api/projects/p1/research-review/decisions",
      ),
    ).toBe(false);
    expect(mocks.knowledgeWrites).toHaveLength(0);
    expect(mocks.reviewStates.get("p1")?.store.proposals[0]?.status).toBe("待审核");
    expect(mocks.reviewStates.get("p1")?.store.records).toHaveLength(0);
  });
});

describe("MULT-268 overview prototype alignment and gap outline", () => {
  it("shows the project meta, top actions and opens the review queue", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-overview-project]")?.textContent).toBe("项目一");
    await waitFor(() =>
      expect(document.querySelector("[data-overview-lead]")?.textContent).toBe("张敏"),
    );
    const review = document.querySelector('[data-overview-action="review"]') as HTMLElement;
    expect(review.textContent).toBe(RESEARCH_COPY.overviewPage.actionReview(0));
    fireEvent.click(review);
    await waitFor(() =>
      expect(document.querySelector('[data-knowledge-view="review"]')).toBeTruthy(),
    );
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("zone=knowledge&knowledgeView=review"),
    );
  });

  it("opens the material intake dialog from the overview import action", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();
    fireEvent.click(document.querySelector('[data-overview-action="import"]') as HTMLElement);
    expect(await screen.findByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeTruthy();
  });

  it("enters the gaps outline view from an overview outline group", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();
    const group = document.querySelector('[data-outline-group="role_org"]') as HTMLElement;
    expect(group).toBeTruthy();
    fireEvent.click(group);
    await waitFor(() => expect(document.querySelector("[data-gap-outline]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("zone=gaps&gapView=outline"),
    );
  });

  it("starts from the outline empty path, shows 7 groups / 21 items and returns to the list", async () => {
    mocks.search = "project=p1";
    mocks.catalog = catalogFixture({ materials: [], knowledge: [] });
    renderWorkbench({ candidates: [], selected: null });
    await waitForCatalog();

    expect(document.querySelector("[data-overview-empty]")).toBeTruthy();
    fireEvent.click(document.querySelector('[data-empty-path="outline"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-gap-panel]")).toBeTruthy());
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("zone=gaps&gapView=outline"),
    );

    const outline = document.querySelector("[data-gap-outline]") as HTMLElement;
    expect(outline).toBeTruthy();
    expect(outline.querySelectorAll("[data-gap-outline-group]")).toHaveLength(7);
    expect(outline.querySelectorAll("[data-gap-outline-item]")).toHaveLength(21);
    expect(outline.querySelector('[data-gap-outline-item][data-covered="false"]')).toBeTruthy();

    fireEvent.click(document.querySelector("[data-gap-outline-back]") as HTMLElement);
    await waitFor(() => expect(document.querySelector("[data-gap-outline]")).toBeNull());
    const lastUrl = mocks.push.mock.calls.at(-1)?.[0] as string;
    expect(lastUrl).toContain("zone=gaps");
    expect(lastUrl).not.toContain("gapView");
  });

  it("focuses the customer gap section when jumping from the pending card", async () => {
    mocks.search = "project=p1";
    renderWorkbench();
    await waitForCatalog();
    fireEvent.click(
      document.querySelector('[data-overview-pending-link="customer"]') as HTMLElement,
    );
    await waitFor(() => expect(document.querySelector("[data-gap-panel]")).toBeTruthy());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-gap-section="customer"] h3'),
      ),
    );
  });

  it("restores the gaps outline view from gapView=outline", async () => {
    mocks.search = "project=p1&zone=gaps&gapView=outline";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-gap-outline]")).toBeTruthy());
    expect(document.querySelectorAll("[data-gap-outline-group]")).toHaveLength(7);
  });

  it("falls back to the gaps list for an unknown gapView value", async () => {
    mocks.search = "project=p1&zone=gaps&gapView=bogus";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-gap-panel]")).toBeTruthy());
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
  });
});

describe("MULT-268 review follow-ups", () => {
  it("reports an ensure failure and keeps the import dialog closed", async () => {
    mocks.search = "project=p1";
    mocks.request.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.endsWith("/knowledge-base")) {
        if (init?.method === "POST") throw new Error("无法初始化目录");
        return catalogFixture({ exists: false, materials: [], knowledge: [] });
      }
      if (path.endsWith("/knowledge-base/changes")) return { project_id: "p1", entries: {} };
      throw new Error(`unexpected request ${path}`);
    });
    renderWorkbench({ candidates: [], selected: null });
    await waitFor(() =>
      expect(document.body.textContent ?? "").toContain(RESEARCH_COPY.loadKnowledgeBaseFailed),
    );
    expect(screen.queryByRole("form", { name: RESEARCH_COPY.dropTitle })).toBeNull();
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
  });

  it("clears gapView from the URL when opening a gap entry from the gaps outline", async () => {
    mocks.search = "project=p1&zone=gaps&gapView=outline";
    mocks.changesEntries = {
      "OQ-001": entryChange("conflict", { previous: OQ_PREVIOUS_SNAPSHOT }),
    };
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-gap-outline]")).toBeTruthy());
    const entryRef = await waitFor(() => {
      const node = document.querySelector('[data-gap-ref="OQ-001"]') as HTMLElement | null;
      if (!node) throw new Error("gap entry ref missing");
      return node;
    });
    fireEvent.click(entryRef);
    await waitFor(() =>
      expect(document.querySelector("[data-research-layout]")?.getAttribute("data-zone")).toBe(
        "knowledge",
      ),
    );
    const lastUrl = mocks.push.mock.calls.at(-1)?.[0] as string;
    expect(lastUrl).toContain("zone=knowledge");
    expect(lastUrl).not.toContain("gapView");
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
  });

  it("clears gapView from the URL when leaving gaps outline via the zone rail", async () => {
    mocks.search = "project=p1&zone=gaps&gapView=outline";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector("[data-gap-outline]")).toBeTruthy());

    await openZoneFromRail("knowledge");
    const lastUrl = mocks.push.mock.calls.at(-1)?.[0] as string;
    expect(lastUrl).toContain("zone=knowledge");
    expect(lastUrl).not.toContain("gapView");
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
  });

  it("falls back to the gaps list when gapView=outline arrives on a non-gaps zone", async () => {
    mocks.search = "project=p1&zone=knowledge&gapView=outline";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() =>
      expect(document.querySelector("[data-research-layout]")?.getAttribute("data-zone")).toBe(
        "knowledge",
      ),
    );
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
    const cleanupUrl = mocks.push.mock.calls.at(-1)?.[0] as string;
    expect(cleanupUrl).toContain("zone=knowledge");
    expect(cleanupUrl).not.toContain("gapView");

    await openZoneFromRail("gaps");
    await waitFor(() => expect(document.querySelector("[data-gap-panel]")).toBeTruthy());
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
  });

  it("recomputes pending, todos, activity and lead after switching projects", async () => {
    mocks.search = "project=p1";
    seedReviewStore([reviewCandidateFixture()], [reviewProposalFixture()]);
    const { rerenderWith } = renderWorkbench();
    await waitForCatalog();

    expect(document.querySelector("[data-overview-project]")?.textContent).toBe("项目一");
    await waitFor(() =>
      expect(document.querySelector("[data-overview-lead]")?.textContent).toBe("张敏"),
    );
    expect(document.querySelector("[data-overview-pending-total]")?.textContent).toBe("2");
    expect(document.querySelector('[data-overview-todo="review"]')).toBeTruthy();
    expect(document.querySelector('[data-overview-todo="gaps"]')?.textContent).toContain(
      "1 个待客户确认问题",
    );

    const base = catalogFixture();
    mocks.catalog = catalogFixture({
      project_id: "p2",
      project_name: "项目二",
      materials: [base.materials[0]],
      knowledge: (base.knowledge as Array<Record<string, unknown>>).map((category) => ({
        ...category,
        entries: [],
      })),
    });
    mocks.members = [
      { project_id: "p2", user_id: "u2", name: "李静", email: "lj@example.com", avatar_url: null },
    ];
    mocks.changesEntries = {};
    rerenderWith({ project: { ...PROJECT, id: "p2", title: "项目二", lead_id: "u2" }, candidates: [], selected: null });

    await waitFor(() =>
      expect(document.querySelector("[data-overview-project]")?.textContent).toBe("项目二"),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-overview-lead]")?.textContent).toBe("李静"),
    );
    expect(document.querySelector("[data-overview-pending-total]")?.textContent).toBe("0");
    expect(document.querySelector('[data-overview-todo="review"]')).toBeNull();
    expect(document.querySelector('[data-overview-todo="gaps"]')?.textContent).toContain(
      "0 个待客户确认问题",
    );
    expect(document.querySelector("[data-overview-activity]")?.textContent).toContain(
      RESEARCH_COPY.overviewPage.activityEmpty,
    );

  });
});

describe("ResearchWorkbench media material states", () => {
  it("renders the prototype drop hint and accepts dropped files into the delivery dialog", async () => {
    renderWorkbench();
    await waitForCatalog();
    ensureMaterialsZone();

    const hint = document.querySelector("[data-material-drop-hint]") as HTMLElement;
    expect(hint.textContent).toBe(RESEARCH_COPY.dropHint);
    expect(RESEARCH_COPY.dropHint).toContain("图片 / 音频");
    expect(RESEARCH_COPY.emptyDropHint).toContain("图片 / 音频");

    const zone = document.querySelector("[data-materials-zone]") as HTMLElement;
    const dropped = new File(["png"], "拣货看板截图.png", { type: "image/png" });
    fireEvent.dragOver(zone, { dataTransfer: { types: ["Files"] } });
    fireEvent.drop(zone, { dataTransfer: { files: [dropped] } });

    const dialog = await screen.findByRole("dialog", { name: RESEARCH_COPY.dropTitle });
    expect(within(dialog).getByText("拣货看板截图.png")).toBeTruthy();
  });

  it("shows image and audio specific parsing copy in the material detail", async () => {
    const fixture = catalogFixture({ knowledge: [] });
    const image = (fixture.materials as Record<string, unknown>[])[0]!;
    image.doc_id = null;
    image.parse_status = "解析中";
    image.parse_progress = 60;
    image.attachments = [{ name: "拣货看板截图.png", url: "https://files/拣货看板截图.png" }];
    mocks.catalog = fixture;
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const detail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(within(detail).getByText(RESEARCH_COPY.evidence.parsingImage)).toBeTruthy();
    expect(within(detail).getByText(RESEARCH_COPY.evidence.parsingImageEstimate)).toBeTruthy();

    cleanup();
    const audioFixture = catalogFixture({ knowledge: [] });
    const audio = (audioFixture.materials as Record<string, unknown>[])[0]!;
    audio.doc_id = null;
    audio.parse_status = "解析中";
    audio.attachments = [{ name: "访谈录音-04.m4a", url: "https://files/访谈录音-04.m4a" }];
    mocks.catalog = audioFixture;
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const audioDetail = screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(within(audioDetail).getByText(RESEARCH_COPY.evidence.parsingAudio)).toBeTruthy();
  });

  it("does not recover a freshly imported material while its upload is still active", async () => {
    let releaseUpload: (value: unknown) => void = () => {};
    mocks.uploadFile.mockImplementation(
      (file: File) =>
        new Promise((resolve) => {
          releaseUpload = (value) => resolve(value);
          void file;
        }),
    );
    renderWorkbench();
    await waitForCatalog();
    const baseKnowledgeRequests = mocks.request.mock.calls.filter(
      ([path]) => String(path).endsWith("/knowledge-base"),
    ).length;
    openDeliverPanel();

    const form = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "拣货看板截图记录。" },
    });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["png"], "拣货看板截图.png", { type: "image/png" })] },
    });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledTimes(1));
    ensureMaterialsZone();
    await waitFor(() =>
      expect(document.querySelector('[data-material="MAT-002"] [data-parse-status="导入中"]')).toBeTruthy(),
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(
      mocks.request.mock.calls.filter(([path]) => String(path).endsWith("/knowledge-base")).length,
    ).toBe(baseKnowledgeRequests);

    releaseUpload({
      id: "att-image",
      filename: "拣货看板截图.png",
      url: "/api/attachments/att-image/download",
    });
    await waitFor(() =>
      expect(
        mocks.updateDoc.mock.calls.some((call) =>
          String((call[0] as { content?: string })?.content ?? "").includes("- 解析状态：已解析"),
        ),
      ).toBe(true),
    );
    expect(
      mocks.updateDoc.mock.calls.some((call) =>
        String((call[0] as { content?: string })?.content ?? "").includes("导入中断"),
      ),
    ).toBe(false);
  });

  it("shows image parsing copy for a freshly imported material while OCR is pending", async () => {
    mocks.uploadFile.mockImplementation(async (file: File) => ({
      id: "att-image",
      filename: file.name,
      url: "/api/attachments/att-image/download",
    }));
    const baseRequest = mocks.request.getMockImplementation()!;
    let extractStarted = false;
    let releaseExtract: (value: unknown) => void = () => {};
    mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/attachments/att-image/text") {
        extractStarted = true;
        return await new Promise((resolve) => {
          releaseExtract = resolve;
        });
      }
      return baseRequest(path, init);
    });
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const form = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "拣货看板截图记录。" },
    });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["png"], "拣货看板截图.png", { type: "image/png" })] },
    });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    ensureMaterialsZone();
    const liveMaterial = await waitFor(() => {
      const node = document.querySelector('[data-material="MAT-002"]') as HTMLElement | null;
      if (!node) throw new Error("live material not shown");
      return node;
    });
    fireEvent.click(liveMaterial);
    const detail = await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    await waitFor(() => expect(within(detail).getByText(RESEARCH_COPY.evidence.parsingImage)).toBeTruthy());
    expect(within(detail).getByText(RESEARCH_COPY.evidence.parsingImageEstimate)).toBeTruthy();
    expect(within(detail).queryByText(RESEARCH_COPY.evidence.parsingDocument)).toBeNull();

    await waitFor(() => expect(extractStarted).toBe(true));
    releaseExtract({ text: "拣货看板\n待拣 12 单" });
    await waitFor(() =>
      expect(
        mocks.updateDoc.mock.calls.some((call) =>
          String((call[0] as { content?: string })?.content ?? "").includes("- 解析状态：已解析"),
        ),
      ).toBe(true),
    );
  });

  it("removes the placeholder and reports failure when creating the material doc fails", async () => {
    mocks.createDoc.mockRejectedValueOnce(new Error("创建失败"));
    renderWorkbench();
    await waitForCatalog();
    openDeliverPanel();

    const form = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "门店每周一补货。" },
    });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.querySelector("[data-deliver-status]")?.textContent).toContain(
        RESEARCH_COPY.dropFailed,
      ),
    );
    ensureMaterialsZone();
    expect(document.querySelector('[data-material="MAT-002"]')).toBeNull();
  });

  it("cancels an in-flight audio import from the detail panel and removes the fresh material", async () => {
    mocks.uploadFile.mockImplementation(
      (_file: File, _options?: unknown, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          const fail = () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (signal?.aborted) fail();
          else signal?.addEventListener("abort", fail, { once: true });
        }),
    );
    renderWorkbench();
    await waitForCatalog();
    const baseKnowledgeRequests = mocks.request.mock.calls.filter(
      ([path]) => String(path).endsWith("/knowledge-base"),
    ).length;
    openDeliverPanel();

    const form = screen.getByRole("form", { name: RESEARCH_COPY.dropTitle });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.dropNoteLabel), {
      target: { value: "现场录音访谈。" },
    });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.materialUpload), {
      target: { files: [new File(["audio"], "访谈录音-04.m4a", { type: "audio/mp4" })] },
    });
    fireEvent.click(within(form).getByRole("button", { name: RESEARCH_COPY.dropSend }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    ensureMaterialsZone();
    const liveMaterial = await waitFor(() => {
      const node = document.querySelector('[data-material="MAT-002"]') as HTMLElement | null;
      if (!node) throw new Error("live material not shown");
      return node;
    });
    fireEvent.click(liveMaterial);
    const detail = await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
    expect(within(detail).getByText(RESEARCH_COPY.evidence.importingProgress(0))).toBeTruthy();
    const cancel = within(detail).getByRole("button", { name: RESEARCH_COPY.evidence.cancelImport });
    fireEvent.click(cancel);

    await waitFor(() => expect(mocks.deleteDoc).toHaveBeenCalledWith("doc-created"));
    await waitFor(() => expect(document.querySelector('[data-material="MAT-002"]')).toBeNull());
    expect(mocks.request.mock.calls.filter(([path]) => String(path).endsWith("/knowledge-base")).length).toBeGreaterThanOrEqual(
      baseKnowledgeRequests,
    );
  });
});


describe("ResearchWorkbench extraction batches and navigation (MULT-285)", () => {
  function materialOneDetail() {
    return screen.getByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
  }

  it("jumps to the review queue with a batch summary when a re-extract yields no new entries", async () => {
    mocks.draftsReply = { available: true, entries: [] };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const detail = materialOneDetail();
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }));

    const strip = await waitFor(() => {
      const node = document.querySelector("[data-review-current-batch]") as HTMLElement | null;
      if (!node) throw new Error("batch strip missing");
      return node;
    });
    expect(strip.textContent).toContain(RESEARCH_COPY.review.currentBatchTitle("客户访谈"));
    expect(strip.textContent).toContain(RESEARCH_COPY.review.currentBatchStats(0, 0, 0));
    expect(strip.textContent).toContain(RESEARCH_COPY.review.currentBatchEmpty);
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("zone=knowledge&knowledgeView=review&extract=MAT-001"),
    );
  });

  it("counts skipped duplicates and still lands on the review queue with the batch summary", async () => {
    mocks.draftsReply = {
      available: true,
      entries: [
        {
          category: "business_rule",
          title: "导出规则",
          content: "客户希望支持导出。",
          source: "MAT-001",
          quote: "客户希望支持导出。",
          confidence: "高",
        },
      ],
    };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    fireEvent.click(
      within(materialOneDetail()).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(document.querySelector("[data-review-current-batch]")?.textContent).toContain(
      RESEARCH_COPY.review.currentBatchStats(1, 1, 0),
    );

    await openZoneFromRail("materials");
    clickMaterial("MAT-001");
    fireEvent.click(
      within(materialOneDetail()).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-review-current-batch]")?.textContent).toContain(
        RESEARCH_COPY.review.currentBatchStats(0, 0, 1),
      ),
    );
    expect(document.querySelector("[data-review-current-batch]")?.textContent).toContain(
      RESEARCH_COPY.review.currentBatchEmpty,
    );
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.stringContaining("zone=knowledge&knowledgeView=review&extract=MAT-001"),
    );

    await openZoneFromRail("materials");
    clickMaterial("MAT-001");
    const summary = document.querySelector("[data-material-extraction-summary]") as HTMLElement;
    expect(summary).toBeTruthy();
    expect(summary.textContent).toContain(RESEARCH_COPY.materialExtractionStats(0, 0, 1));
    fireEvent.click(summary.querySelector("[data-material-open-review]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector("[data-review-current-batch]")?.textContent).toContain(
        RESEARCH_COPY.review.currentBatchStats(0, 0, 1),
      ),
    );
  });

  it("restores the persisted latest extraction batch from an extract deep link", async () => {
    seedReviewStore([reviewCandidateFixture()], [reviewProposalFixture()]);
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review&extract=MAT-001";
    renderWorkbench();
    await waitForCatalog();
    const strip = await waitFor(() => {
      const node = document.querySelector("[data-review-current-batch]") as HTMLElement | null;
      if (!node) throw new Error("batch strip missing");
      return node;
    });
    expect(strip.textContent).toContain(RESEARCH_COPY.review.currentBatchStats(1, 1, 0));
    expect(document.querySelector('[data-review-card="CP-001"] [data-review-batch-badge]')).toBeTruthy();
    expect(document.querySelector("[data-review-batch-filter]")).toBeTruthy();
  });

  it("shows no batch strip when the deep link has no extract param", async () => {
    seedReviewStore([reviewCandidateFixture()], [reviewProposalFixture()]);
    mocks.search = "?project=p1&zone=knowledge&knowledgeView=review";
    renderWorkbench();
    await waitForCatalog();
    await waitFor(() => expect(document.querySelector('[data-review-card="CP-001"]')).toBeTruthy());
    expect(document.querySelector("[data-review-current-batch]")).toBeNull();
  });

  it("keeps failure feedback and a retry entry on the material detail", async () => {
    mocks.draftsReply = { available: false, reason: "服务端未配置模型，助手不可用" };
    renderWorkbench();
    await waitForCatalog();
    clickMaterial("MAT-001");
    const detail = materialOneDetail();
    fireEvent.click(within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }));
    await waitFor(() =>
      expect(document.querySelector("[data-material-extraction-summary]")).toBeTruthy(),
    );
    expect(document.querySelectorAll("[data-review-current-batch]")).toHaveLength(0);
    expect(document.querySelector("[data-research-layout]")?.getAttribute("data-zone")).toBe(
      "materials",
    );
    const summary = document.querySelector("[data-material-extraction-summary]") as HTMLElement;
    expect(summary.textContent).toContain(RESEARCH_COPY.materialExtractUnavailable);
    expect(summary.querySelector("[data-material-extraction-retry]")).toBeTruthy();
    expect(document.querySelector("[data-material-extract-retry]")).toBeTruthy();
  });
});

describe("ResearchWorkbench material extraction failure persistence and retry (MULT-251)", () => {
  const storageKey = () => researchExtractionStorageKey("ws-1", "p1");

  async function openMaterialOneDetail() {
    await waitForCatalog();
    ensureMaterialsZone();
    fireEvent.click(document.querySelector('[data-material="MAT-001"]') as HTMLElement);
    return await screen.findByRole("region", { name: RESEARCH_COPY.materialDetailTitle });
  }

  it("persists a retryable failure on the material row across reload and clears it after a successful manual retry", async () => {
    mocks.draftsReply = { available: false, reason: "助手暂时不可用", retryable: true };
    const first = renderWorkbench({ extractionRetryDelaysMs: [] });
    const detail = await openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );

    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-material="MAT-001"] [data-extraction-state="extraction-failed-retryable"]',
        ),
      ).toBeTruthy(),
    );
    expect(parseExtractionStore(localStorage.getItem(storageKey())).materials["MAT-001"]).toMatchObject({
      phase: "failed",
      retryable: true,
      reason: "助手暂时不可用",
    });
    expect(detail.querySelector('[data-extraction-state="extraction-failed-retryable"]')).toBeTruthy();
    expect(detail.querySelector("[data-extract-reason]")?.textContent).toContain("助手暂时不可用");

    const rowButton = document.querySelector('[data-material="MAT-001"]') as HTMLElement;
    const rowRetry = document.querySelector(
      `[data-material-extract-retry="MAT-001"]`,
    ) as HTMLButtonElement;
    expect(rowRetry).toBeTruthy();
    expect(rowButton.contains(rowRetry)).toBe(false);
    expect(rowButton.parentElement?.contains(rowRetry)).toBe(true);

    first.unmount();
    const second = renderWorkbench({ extractionRetryDelaysMs: [] });
    await waitForCatalog();
    ensureMaterialsZone();
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-material="MAT-001"] [data-extraction-state="extraction-failed-retryable"]',
        ),
      ).toBeTruthy(),
    );
    const retryAfterReload = document.querySelector(
      '[data-material-extract-retry="MAT-001"]',
    ) as HTMLButtonElement;
    expect(retryAfterReload).toBeTruthy();
    expect(retryAfterReload.disabled).toBe(false);

    mocks.draftsReply = {
      available: true,
      entries: [
        {
          category: "business_rule",
          title: "导出规则",
          content: "客户希望支持导出。",
          source: "MAT-001",
          quote: "客户希望支持导出。",
        },
      ],
    };
    const rowPressedBeforeRetry = document
      .querySelector('[data-material="MAT-001"]')
      ?.getAttribute("aria-pressed");
    fireEvent.click(retryAfterReload);
    expect(
      document.querySelector('[data-material="MAT-001"]')?.getAttribute("aria-pressed"),
    ).toBe(rowPressedBeforeRetry);

    expect(
      await screen.findByText(RESEARCH_COPY.review.toastExtracted(1, 1)),
    ).toBeTruthy();
    await waitFor(() => expect(document.querySelectorAll("[data-review-card]")).toHaveLength(1));
    expect(parseExtractionStore(localStorage.getItem(storageKey())).materials["MAT-001"]).toBeUndefined();
    second.unmount();
  });

  it("auto-retries a retryable failure three times with backoff, then stops while keeping manual retry", async () => {
    let submits = 0;
    const fixture = catalogFixture();
    const mat1 = (fixture.materials as Record<string, unknown>[])[0]!;
    mat1.status = "待处理";
    mat1.extracted = false;
    mocks.catalog = fixture;
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: Record<string, unknown>) => {
      if (path === "/api/workbench/knowledge-drafts") {
        submits += 1;
        return { available: false, reason: "助手暂时不可用", retryable: true };
      }
      return baseRequest(path, init);
    });
    renderWorkbench({ extractionRetryDelaysMs: [10, 10, 10] });
    const detail = await openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );

    await waitFor(() => expect(submits).toBe(4), { timeout: 3000 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(submits).toBe(4);

    await waitFor(() => {
      const record = parseExtractionStore(localStorage.getItem(storageKey())).materials["MAT-001"];
      expect(record).toMatchObject({
        phase: "failed",
        retryable: true,
        autoRetries: 3,
        nextRetryAt: null,
      });
    });
    expect(
      document.querySelector('[data-material="MAT-001"] [data-extraction-state="extraction-failed-retryable"]'),
    ).toBeTruthy();
    expect(detail.querySelector('[data-extract-auto-retry="3/3"]')?.textContent).toContain(
      RESEARCH_COPY.materialExtractAutoRetryExhausted(3),
    );
    const manualRetry = detail.querySelector(
      '[data-material-extract-retry="MAT-001"]',
    ) as HTMLButtonElement;
    expect(manualRetry).toBeTruthy();
    expect(manualRetry.disabled).toBe(false);
    expect(within(detail).getByRole("button", { name: RESEARCH_COPY.materialExtractRetry })).toBeTruthy();
  });

  it("does not auto-retry manual failures and renders the manual state with a hint", async () => {
    let submits = 0;
    const fixture = catalogFixture();
    const mat1 = (fixture.materials as Record<string, unknown>[])[0]!;
    mat1.status = "待处理";
    mat1.extracted = false;
    mocks.catalog = fixture;
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (path: string, init?: Record<string, unknown>) => {
      if (path === "/api/workbench/knowledge-drafts") {
        submits += 1;
        return { available: false, reason: "服务端未配置模型，助手不可用", retryable: false };
      }
      return baseRequest(path, init);
    });
    renderWorkbench({ extractionRetryDelaysMs: [10, 10, 10] });
    const detail = await openMaterialOneDetail();
    fireEvent.click(
      within(detail).getByRole("button", { name: RESEARCH_COPY.materialReextract }),
    );

    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-material="MAT-001"] [data-extraction-state="extraction-failed-manual"]',
        ),
      ).toBeTruthy(),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(submits).toBe(1);
    expect(
      detail.querySelector('[data-extraction-state="extraction-failed-manual"]')?.getAttribute(
        "data-extraction-failure",
      ),
    ).toBe("manual");
    expect(detail.querySelector("[data-extraction-manual-hint]")?.textContent).toBe(
      RESEARCH_COPY.materialExtractManualHints.modelUnconfigured,
    );
    expect(parseExtractionStore(localStorage.getItem(storageKey())).materials["MAT-001"]).toMatchObject({
      phase: "failed",
      retryable: false,
      nextRetryAt: null,
    });
  });

  it("reconciles an interrupted extracting record into a retryable failure on load", async () => {
    const now = new Date();
    localStorage.setItem(
      storageKey(),
      serializeExtractionStore(
        recordExtractionStart(emptyExtractionStore(), "MAT-001", {
          now,
          trigger: "manual",
        }),
      ),
    );
    renderWorkbench({ extractionRetryDelaysMs: [] });
    await waitForCatalog();
    ensureMaterialsZone();
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-material="MAT-001"] [data-extraction-state="extraction-failed-retryable"]',
        ),
      ).toBeTruthy(),
    );
    expect(parseExtractionStore(localStorage.getItem(storageKey())).materials["MAT-001"]).toMatchObject({
      phase: "failed",
      retryable: true,
      reason: RESEARCH_COPY.materialExtractInterrupted,
      nextRetryAt: null,
    });
    expect(document.querySelector('[data-material-extract-retry="MAT-001"]')).toBeTruthy();
  });

  it("shows refinement counts on the overview and in the knowledge zone and jumps back to materials", async () => {
    const fixture = catalogFixture();
    (fixture.materials as Record<string, unknown>[]).push({
      doc_id: "doc-mat-2",
      doc_title: "MAT-002 现场录音",
      revision: 1,
      material_id: "MAT-002",
      name: "现场录音",
      material_type: "音视频",
      source: "现场走访",
      collected_at: "2026-12-02",
      related_requirements: [],
      status: "待处理",
      searchable_text: "待整理录音",
      issues: [],
    });
    mocks.catalog = fixture;
    mocks.search = "project=p1&zone=overview";
    renderWorkbench();
    await waitForCatalog();

    const overviewNotice = await waitFor(() => {
      const node = document.querySelector("[data-overview-refinement]") as HTMLElement | null;
      expect(node).toBeTruthy();
      return node!;
    });
    expect(overviewNotice.textContent).toContain(RESEARCH_COPY.refinementNotice.overviewTitle(1));
    expect(overviewNotice.querySelector("[data-overview-refinement-unextracted]")?.textContent).toContain("1");

    fireEvent.click(document.querySelector('[data-zone="knowledge"]') as HTMLElement);
    const knowledgeNotice = await waitFor(() => {
      const node = document.querySelector("[data-knowledge-refinement-notice]") as HTMLElement | null;
      expect(node).toBeTruthy();
      return node!;
    });
    expect(knowledgeNotice.textContent).toContain(RESEARCH_COPY.refinementNotice.knowledgeTitle(1, 0));
    fireEvent.click(knowledgeNotice.querySelector("[data-knowledge-refinement-go]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector("[data-research-layout]")?.getAttribute("data-zone")).toBe(
        "materials",
      ),
    );
  });
});
