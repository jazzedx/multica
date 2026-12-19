import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  buildAnalysisPackage,
  parseAnalysisDecision,
} from "./analysis-model";
import {
  buildEvidenceWritebackDraft,
  buildEvidenceView,
  buildOqAnswerDraft,
  buildOqDecisionComment,
  evidenceAgentQuestion,
  findLockedSameTitleEntry,
} from "./evidence-model";
import {
  categoryForEntry,
  categoryDocForWriteback,
  renderKnowledgeEntry,
  upsertKnowledgeEntry,
  type DocsCatalog,
  type DocsKnowledgeEntry,
} from "./model";

function entry(overrides: Partial<DocsKnowledgeEntry> & { id: string; title: string }): DocsKnowledgeEntry {
  return {
    content: "内容",
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    source: "素材：M-001",
    relatedRequirements: ["REQ-0241"],
    status: "待确认",
    sourceDocIds: [],
    sourceMaterialIds: [],
    line: 1,
    issues: [],
    ...overrides,
  };
}

function catalog(entries: DocsKnowledgeEntry[]): DocsCatalog {
  const docs = entries.filter((item) => !item.id.startsWith("OQ-"));
  const oqs = entries.filter((item) => item.id.startsWith("OQ-"));
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: "root", title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: "project", title: "项目一", parentId: "root", exists: true },
      folders: {
        materials: { id: "materials", title: "01 原始素材", parentId: "project", exists: true },
        knowledge: { id: "knowledge", title: "02 业务知识", parentId: "project", exists: true },
        stages: { id: "stages", title: "03 阶段文档", parentId: "project", exists: true },
        archive: { id: "archive", title: "04 复盘归档", parentId: "project", exists: true },
      },
      indexDoc: null,
    },
    materials: [],
    knowledge: [
      {
        key: "br",
        title: "业务规则",
        prefix: "BR",
        documents: docs.length > 0 ? [{ id: "doc-br", title: "业务规则", revision: 2, folderId: null }] : [],
        entries: docs,
      },
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: oqs.length > 0 ? [{ id: "doc-oq", title: "待确认问题", revision: 1, folderId: null }] : [],
        entries: oqs,
      },
    ],
    stageDocs: [],
    archiveDocs: [],
    validationIssues: [],
  };
}

function requirementRow(): WorkbenchRequirement {
  return {
    id: "REQ-0241",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: "issue-REQ-0241",
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "",
  };
}

const description = [
  "支持导出。",
  "",
  "## 来源追溯",
  "",
  "- 来源：客户",
  "- 知识条目：BR-001、BR-002、BR-003、BR-004、OQ-001、OQ-002",
].join("\n");

function buildFixture() {
  const data = catalog([
    entry({ id: "BR-001", title: "已确认规则", content: "确认内容", status: "已确认" }),
    entry({ id: "BR-002", title: "待确认规则", content: "待确认内容", status: "待确认" }),
    entry({ id: "BR-003", title: "已废弃规则", content: "废弃内容", status: "已废弃" }),
    entry({ id: "OQ-001", title: "支付方式？", content: "待业务确认", status: "待确认" }),
    entry({ id: "OQ-002", title: "已关闭问题", content: "已确认", status: "已确认" }),
  ]);
  const comments = [
    {
      content: [
        "/note",
        "<!-- analysis:decision requirement=REQ-0241 -->",
        "- 范围：消息已读同步",
        "- 排除项：无",
        "- OQ-001：延后｜责任人：李四｜说明：下期处理",
      ].join("\n"),
      created_at: "2026-12-16T00:00:00Z",
    },
  ];
  const pkg = buildAnalysisPackage({
    requirementId: "REQ-0241",
    requirementTitle: "跨端消息已读同步",
    issueId: "issue-REQ-0241",
    description,
    catalog: data,
    comments,
  });
  return { data, comments, pkg };
}

describe("evidence view model", () => {
  it("groups confirmed, pending and open question evidence from the analysis package only", () => {
    const { data, pkg } = buildFixture();
    const stale = [
      {
        artifactKind: "prd" as const,
        artifactDocId: "doc-prd",
        artifactLabel: "PRD",
        upstreamKind: "ued",
        upstreamLabel: "UED",
        upstreamDocId: "doc-ued",
        recordedDocId: "doc-ued",
        recordedRevision: 1,
        currentDocId: "doc-ued",
        currentRevision: 2,
        reason: "上游 UED revision 1→2",
      },
    ];
    const view = buildEvidenceView({ pkg, catalog: data, stale });

    expect(view.requirementId).toBe("REQ-0241");
    expect(view.confirmed.map((item) => item.id)).toEqual(["BR-001"]);
    expect(view.pending.map((item) => item.id)).toEqual(["BR-002"]);
    expect(view.pending.map((item) => item.id)).not.toContain("BR-001");
    expect(view.pending.map((item) => item.id)).not.toContain("BR-003");
    expect(view.openQuestions.map((item) => item.id)).toEqual(["OQ-001"]);
    expect(view.openQuestions[0]?.title).toBe("支付方式？");
    expect(view.openQuestions[0]?.disposition).toEqual({
      id: "OQ-001",
      decision: "延后",
      owner: "李四",
      note: "下期处理",
    });
    expect(view.confirmed[0]?.source).toBe("素材：M-001");
    expect(view.confirmed[0]?.categoryKey).toBe("br");
    expect(view.stale).toEqual(stale);
  });

  it("returns empty groups for a requirement with no evidence", () => {
    const data = catalog([]);
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "空需求",
      issueId: "issue-empty",
      description: "",
      catalog: data,
      comments: [],
    });
    const view = buildEvidenceView({ pkg, catalog: data });
    expect(view.confirmed).toEqual([]);
    expect(view.pending).toEqual([]);
    expect(view.openQuestions).toEqual([]);
    expect(view.stale).toEqual([]);
  });

  it("blocks same-title 已确认/已废弃 entries but ignores pending or self", () => {
    const data = catalog([
      entry({ id: "BR-001", title: "超期 30 天禁用", status: "待确认" }),
      entry({ id: "BR-002", title: "超期30天禁用", status: "已确认" }),
      entry({ id: "BR-003", title: "其他规则", status: "已废弃" }),
    ]);
    expect(findLockedSameTitleEntry(data, "BR-001", "超期 30 天禁用")?.id).toBe("BR-002");
    expect(findLockedSameTitleEntry(data, "BR-001", "超期30天禁用")?.id).toBe("BR-002");
    expect(findLockedSameTitleEntry(data, "BR-002", "超期 30 天禁用")).toBeNull();
    expect(findLockedSameTitleEntry(data, "BR-003", "超期 30 天禁用")).toBeNull();
    expect(findLockedSameTitleEntry(data, "BR-001", "全新规则")).toBeNull();
  });

  it("builds confirm/edit writeback drafts preserving source and writing through upsertKnowledgeEntry", () => {
    const current = entry({
      id: "BR-005",
      title: "超期 30 天禁用",
      content: "旧内容",
      source: "素材：M-001",
      relatedRequirements: ["REQ-0241"],
      status: "待确认",
    });
    const confirmed = buildEvidenceWritebackDraft(current, { status: "已确认" }, "REQ-0241");
    expect(confirmed).toEqual({
      id: "BR-005",
      title: "超期 30 天禁用",
      content: "旧内容",
      source: "素材：M-001；需求：REQ-0241",
      relatedRequirements: ["REQ-0241"],
      status: "已确认",
    });
    const existingDoc = [
      "# 业务规则",
      "",
      renderKnowledgeEntry({
        id: "BR-004",
        title: "另一规则",
        content: "保留",
        source: "素材：M-001",
        relatedRequirements: ["REQ-0241"],
        status: "已确认",
      }),
      "",
      renderKnowledgeEntry({
        id: "BR-005",
        title: "超期 30 天禁用",
        content: "旧内容",
        source: "素材：M-001",
        relatedRequirements: ["REQ-0241"],
        status: "待确认",
      }),
      "",
    ].join("\n");
    const nextContent = upsertKnowledgeEntry(existingDoc, confirmed);
    expect(nextContent).toContain("### BR-004 另一规则");
    expect(nextContent).toContain("### BR-005 超期 30 天禁用");
    expect(nextContent).toContain("- 内容：旧内容");
    expect(nextContent).toContain("- 状态：已确认");
    expect(nextContent).toContain("- 来源：素材：M-001；需求：REQ-0241");

    const edited = buildEvidenceWritebackDraft(
      current,
      { content: "新内容", status: "待确认" },
      "REQ-0241",
    );
    expect(edited.content).toBe("新内容");
    expect(edited.status).toBe("待确认");
    expect(edited.title).toBe("超期 30 天禁用");
  });

  it("records an OQ disposition without clobbering existing scope, exclusions or other dispositions", () => {
    const { data, pkg } = buildFixture();
    const deferred = buildOqDecisionComment({
      requirementId: "REQ-0241",
      decision: pkg.scope,
      id: "OQ-001",
      choice: "关闭",
      note: "已回答：支持微信支付",
    });
    const parsed = parseAnalysisDecision(
      [{ content: deferred, created_at: "2026-12-17T00:00:00Z" }],
      description,
    );
    expect(parsed.scope).toEqual(["消息已读同步"]);
    expect(parsed.exclusionsRecorded).toBe(true);
    expect(parsed.dispositions["OQ-001"]).toEqual({
      id: "OQ-001",
      decision: "关闭",
      owner: "李四",
      note: "已回答：支持微信支付",
    });
    expect(
      parseAnalysisDecision(
        [
          { content: "/note\n<!-- analysis:decision requirement=REQ-0241 -->\n- BR-002：豁免｜责任人：张三", created_at: "2026-12-15T00:00:00Z" },
          { content: deferred, created_at: "2026-12-17T00:00:00Z" },
        ],
        description,
      ).dispositions["BR-002"],
    ).toEqual({ id: "BR-002", decision: "豁免", owner: "张三", note: "" });
    expect(data.knowledge.length).toBeGreaterThan(0);
  });

  it("builds answered OQ writeback with status 已确认 and the answer appended", () => {
    const current = entry({
      id: "OQ-001",
      title: "支付方式？",
      content: "待业务确认",
      source: "需求：REQ-0241",
      status: "待确认",
    });
    const draft = buildOqAnswerDraft(current, "支持微信与支付宝");
    expect(draft).toEqual({
      id: "OQ-001",
      title: "支付方式？",
      content: "待业务确认\n\n回答：支持微信与支付宝",
      source: "需求：REQ-0241",
      relatedRequirements: ["REQ-0241"],
      status: "已确认",
    });
    const category = categoryForEntry(catalog([current]), "OQ-001");
    expect(categoryDocForWriteback(category!)?.id).toBe("doc-oq");
  });

  it("builds an Agent prompt from the entry without fabricating a reply", () => {
    const prompt = evidenceAgentQuestion(
      {
        id: "BR-005",
        title: "超期 30 天禁用",
        content: "超期超过 30 天禁止申请",
        status: "待确认",
      },
      "REQ-0241",
    );
    expect(prompt).toContain("BR-005");
    expect(prompt).toContain("超期 30 天禁用");
    expect(prompt).toContain("超期超过 30 天禁止申请");
    expect(prompt).toContain("REQ-0241");
    expect(requirementRow().id).toBe("REQ-0241");
  });
});
