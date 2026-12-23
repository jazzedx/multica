import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseDocsCatalog } from "./model";
import {
  AUTO_DRAFT_RHYTHMS,
  autoDraftRhythm,
  buildAutoDraftContent,
  buildAutoDraftTitle,
  draftBoxCandidates,
  draftBoxEntriesFromDetails,
  refreshWorkshopDocContent,
  stageDocWorkshopStatus,
} from "./draft-model";
import { parseWorkshopDocMeta } from "./workshop-model";

const ROWS: WorkbenchRequirement[] = [
  {
    id: "REQ-0241",
    title: "跨端消息已读同步",
    group: "human",
    statusKey: "station_3",
    status: "PRD 定稿",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 1,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: "issue-1",
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "/acme/requirements/collab/issue-1",
  },
];

function catalog(prdRevision = 2, statusNote = "AI 草稿 · v1") {
  return parseDocsCatalog({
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
      index_doc: null,
    },
    materials: [],
    knowledge: [
      {
        key: "rule",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 1 }],
        entries: [
          {
            id: "BR-001",
            title: "补货上限",
            content: "单次补货不超过 100 件",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
          },
        ],
      },
    ],
    stage_docs: [
      {
        doc_id: "doc-prd",
        doc_title: "REQ-0241 PRD",
        revision: prdRevision,
        category: "PRD",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v2",
        source_knowledge_ids: ["BR-001"],
      },
      {
        doc_id: "doc-weekly-draft",
        doc_title: "阶段进展周报 - 项目一 - 第 12 周",
        revision: 1,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: statusNote,
        source_knowledge_ids: ["BR-001"],
      },
      {
        doc_id: "doc-final",
        doc_title: "阶段进展周报 - 项目一 - 已定稿",
        revision: 2,
        category: "阶段交流材料",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "已定稿 · v2",
        source_knowledge_ids: [],
      },
    ],
    archive_docs: [],
    validation_issues: [],
  })!;
}

describe("MULT-107 rhythmic auto-drafting and draft box", () => {
  it("builds weekly and milestone drafts as AI 草稿 only, without auto-finalize fields", () => {
    expect(AUTO_DRAFT_RHYTHMS.map((entry) => entry.key)).toEqual(["weekly", "milestone"]);
    expect(autoDraftRhythm("weekly").rhythm).toBe("每周");
    expect(buildAutoDraftTitle("项目一", "weekly", "第 12 周")).toBe(
      "阶段进展周报 - 项目一 - 第 12 周",
    );
    expect(buildAutoDraftTitle("项目一", "milestone", "")).toBe(
      "阶段汇报 - 项目一 - 本期",
    );

    const draft = buildAutoDraftContent({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      rhythmKey: "weekly",
      periodLabel: "第 12 周",
      body: "## 一、阶段概览\n- 进展（来源：BR-001）\n- 状态：待确认",
    });
    const meta = parseWorkshopDocMeta(draft.content);
    expect(meta.status).toBe("AI 草稿");
    expect(meta.template).toBe("阶段进展周报 / 里程碑汇报");
    expect(meta.category).toBe("阶段交流材料");
    expect(meta.generationMethod).toBe("按节奏起草（人工点击触发，不自动发送/定稿）");
    expect(meta.draftRhythm).toBe("每周 · 第 12 周");
    expect(meta.relatedRequirements).toEqual(["REQ-0241"]);
    expect(meta.basisStageDocs).toContain("doc-prd@2");
    expect(meta.requirementStatuses).toEqual(["REQ-0241=PRD 定稿"]);
    expect(draft.content).toContain("- 文档状态：AI 草稿");
    expect(draft.content).not.toContain("已定稿");
    expect(draft.rhythm.key).toBe("weekly");
  });

  it("lists only AI 草稿 / 待审 workshop docs in the draft box and detects staleness", () => {
    const summary = catalog().stageDocs.find((doc) => doc.docId === "doc-weekly-draft")!;
    expect(stageDocWorkshopStatus(summary)).toBe("AI 草稿");
    expect(catalog().archiveDocs).toEqual([]);
    expect(draftBoxCandidates(catalog()).map((doc) => doc.docId)).toEqual([
      "doc-weekly-draft",
    ]);
    expect(
      draftBoxCandidates(catalog(2, "待审 · v1")).map((doc) => doc.docId),
    ).toEqual(["doc-weekly-draft"]);

    const draft = buildAutoDraftContent({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      rhythmKey: "milestone",
      periodLabel: "M2",
      body: "## 一、阶段概览\n- 进展（来源：BR-001）",
    });
    const current = draftBoxEntriesFromDetails({
      details: [{ docId: "doc-weekly-draft", content: draft.content }],
      catalog: catalog(),
      requirements: ROWS,
    });
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ status: "AI 草稿", stale: false });

    const staleCatalog = catalog(3);
    const stale = draftBoxEntriesFromDetails({
      details: [{ docId: "doc-weekly-draft", content: draft.content }],
      catalog: staleCatalog,
      requirements: [{ ...ROWS[0]!, status: "已发布" }],
    });
    expect(stale).toHaveLength(1);
    expect(stale[0]!.stale).toBe(true);
    expect(stale[0]!.staleReasons.join(" ")).toContain("doc-prd@2 → @3");
    expect(stale[0]!.staleReasons.join(" ")).toContain("关联需求状态已变化");
  });

  it("refreshes a stale draft from the latest facts while preserving status and header fields", () => {
    const draft = buildAutoDraftContent({
      projectName: "项目一",
      catalog: catalog(),
      requirements: ROWS,
      rhythmKey: "weekly",
      periodLabel: "第 12 周",
      body: "## 一、阶段概览\n- 旧进展（来源：BR-001）",
    });
    const existing = draft.content.replace("- 文档状态：AI 草稿", "- 文档状态：待审");
    const refreshed = refreshWorkshopDocContent({
      existingContent: existing,
      docId: "doc-weekly-draft",
      projectName: "项目一",
      catalog: catalog(3),
      requirements: [{ ...ROWS[0]!, status: "已发布" }],
      body: "## 一、阶段概览\n- 新进展（来源：BR-001）",
    });
    const meta = parseWorkshopDocMeta(refreshed.nextContent);
    expect(meta.status).toBe("待审");
    expect(meta.category).toBe("阶段交流材料");
    expect(meta.basisStageDocs).toContain("doc-prd@3");
    expect(meta.basisStageDocs).not.toContain("doc-weekly-draft@1");
    expect(meta.requirementStatuses).toEqual(["REQ-0241=已发布"]);
    expect(meta.body).toContain("新进展");
    expect(meta.body).not.toContain("旧进展");
    expect(refreshed.diff.some((line) => line.kind === "add")).toBe(true);
    expect(refreshed.diff.some((line) => line.kind === "remove")).toBe(true);
  });
});
