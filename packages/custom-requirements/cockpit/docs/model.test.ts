// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  ANALYSIS_ARTIFACT_CONFIGS,
  analysisSourceRefs,
  appendStageDocSourceKnowledgeIds,
  artifactRegistrationComment,
  buildStageDocContent,
  candidateInitialStatus,
  categoryDocForWriteback,
  categoryForEntry,
  docsCatalogSummary,
  filterStageDocs,
  hasKnowledgeEntry,
  isOpenQuestion,
  knowledgeLinkedToRequirement,
  mergeKnowledgeSource,
  nextEntryIdForCategory,
  nextGateForStatus,
  nextKnowledgeId,
  openQuestions,
  parseDocsCatalog,
  stageCategoryCounts,
  stageDocById,
  stageDocForRequirement,
  stageDocMatchesRequirement,
  stageDocsForCategory,
  splitIdList,
  uedSlotsFromContent,
  upsertKnowledgeEntry,
  withStageDocSourceKnowledgeRef,
  type DocsCatalog,
} from "./model";
import { chainStageOfRequirement, nextAnalysisGateOf } from "../../stage-chain/model";

const RAW_CATALOG = {
  project_id: "p1",
  project_name: "项目一",
  root_folder_title: "项目知识库",
  exists: true,
  tree: {
    root_folder: { id: "folder-root", title: "项目知识库", exists: true },
    project_folder: { id: "folder-project", title: "项目一", parent_id: "folder-root" },
    folders: {
      materials: { id: "folder-materials", title: "01 原始素材" },
      knowledge: { id: "folder-knowledge", title: "02 业务知识" },
      stages: { id: "folder-stages", title: "03 阶段文档" },
      archive: { id: "folder-archive", title: "04 复盘归档" },
    },
    index_doc: { id: "doc-index", title: "项目知识库索引", revision: 4, folder_id: "folder-project" },
  },
  materials: [
    { doc_id: "doc-mat", doc_title: "M-001 访谈", material_id: "M-001", name: "访谈纪要" },
  ],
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
          line: 3,
          source_material_ids: ["M-001"],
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
          related_requirements: [],
          status: "待确认",
        },
        {
          id: "OQ-002",
          title: "退款时效？",
          content: "已确认 7 天",
          source: "需求：REQ-0241",
          status: "已确认",
        },
        {
          id: "OQ-003",
          title: "旧问题",
          content: "已作废",
          source: "",
          status: "已废弃",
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
    },
    {
      doc_id: "doc-prd-old",
      doc_title: "REQ-0241 PRD 旧版",
      revision: 1,
      category: "PRD",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "v1",
    },
  ],
  archive_docs: [],
  validation_issues: [{ scope: "knowledge", doc_id: "doc-oq", entry_id: "OQ-001", message: "缺少来源" }],
};

describe("parseDocsCatalog", () => {
  it("parses the knowledge-base catalog including stage docs and validation issues", () => {
    const catalog = parseDocsCatalog(RAW_CATALOG)!;
    expect(catalog).not.toBeNull();
    expect(catalog.projectId).toBe("p1");
    expect(catalog.projectName).toBe("项目一");
    expect(catalog.exists).toBe(true);
    expect(catalog.tree.folders.stages).toEqual({
      id: "folder-stages",
      title: "03 阶段文档",
      parentId: null,
      exists: true,
    });
    expect(catalog.tree.indexDoc).toEqual({
      id: "doc-index",
      title: "项目知识库索引",
      revision: 4,
      folderId: "folder-project",
    });
    expect(catalog.materials).toHaveLength(1);
    expect(catalog.knowledge.map((category) => category.prefix)).toEqual(["BIZ", "OQ"]);
    expect(catalog.knowledge[0]?.entries[0]).toMatchObject({
      id: "BIZ-001",
      title: "门店补货流程",
      relatedRequirements: ["REQ-0241"],
      sourceMaterialIds: ["M-001"],
    });
    expect(catalog.stageDocs).toHaveLength(3);
    expect(catalog.stageDocs[0]).toMatchObject({
      docId: "doc-prd",
      docTitle: "REQ-0241 PRD",
      revision: 2,
      category: "PRD",
      relatedRequirements: ["REQ-0241"],
      versionNote: "v2",
      sourceKnowledgeIds: ["BIZ-001"],
    });
    expect(catalog.validationIssues).toEqual([
      { scope: "knowledge", docId: "doc-oq", docTitle: null, entryId: "OQ-001", message: "缺少来源" },
    ]);
  });

  it("fills defaults and drops malformed rows", () => {
    expect(parseDocsCatalog(null)).toBeNull();
    expect(parseDocsCatalog([])).toBeNull();
    expect(parseDocsCatalog("nope")).toBeNull();

    const catalog = parseDocsCatalog({
      exists: "yes",
      knowledge: [{ key: "biz", entries: [{ title: "缺少 ID" }, { id: "BIZ-001", title: "有效" }] }],
      stage_docs: [{ doc_title: "" }, { doc_id: "doc-x", doc_title: "X", revision: "bad" }],
    })!;
    expect(catalog.exists).toBe(false);
    expect(catalog.tree.folders.stages.title).toBe("03 阶段文档");
    expect(catalog.tree.folders.stages.exists).toBe(false);
    expect(catalog.knowledge).toHaveLength(1);
    expect(catalog.knowledge[0]?.entries.map((entry) => entry.id)).toEqual(["BIZ-001"]);
    expect(catalog.stageDocs).toEqual([
      {
        docId: "doc-x",
        docTitle: "X",
        revision: null,
        category: "",
        project: "",
        relatedRequirements: [],
        versionNote: "",
        sourceKnowledgeIds: [],
        parentRequirement: "",
        splitItem: "",
        issues: [],
      },
    ]);
  });
});

describe("stage doc helpers", () => {
  const catalog = parseDocsCatalog(RAW_CATALOG)!;

  it("filters and matches stage docs by category and requirement", () => {
    expect(stageDocMatchesRequirement(catalog.stageDocs[0]!, "req-0241")).toBe(true);
    expect(stageDocMatchesRequirement(catalog.stageDocs[0]!, "REQ-0999")).toBe(false);
    expect(stageDocsForCategory(catalog.stageDocs, "PRD")).toHaveLength(2);
    expect(filterStageDocs(catalog.stageDocs, "全部")).toHaveLength(3);
    expect(filterStageDocs(catalog.stageDocs, "UED").map((doc) => doc.docId)).toEqual(["doc-ued"]);
    expect(stageDocForRequirement(catalog.stageDocs, "REQ-0241", "PRD")?.docId).toBe("doc-prd");
    expect(stageDocById(catalog.stageDocs, "doc-ued")?.docTitle).toBe("REQ-0241 UED");
    expect(stageDocById(catalog.stageDocs, null)).toBeNull();
  });

  it("does not match a requirement identifier that is only a prefix of another", () => {
    const doc = {
      ...catalog.stageDocs[0]!,
      docId: "doc-prefix",
      docTitle: "PRD - REQ-024 另一需求",
      relatedRequirements: [],
    };
    expect(stageDocMatchesRequirement(doc, "REQ-024")).toBe(true);
    expect(stageDocMatchesRequirement(doc, "REQ-0241")).toBe(false);
    expect(stageDocForRequirement([doc], "REQ-0241", "PRD")).toBeNull();
  });

  it("writes and parses parent L0 / split item backlinks in the stage doc header", () => {
    const content = buildStageDocContent({
      title: "PRD - REQ-0242 子需求",
      project: "项目一",
      relatedRequirements: ["REQ-0242"],
      parentRequirement: "REQ-0241",
      splitItem: "REQ-0242",
      category: "PRD",
      versionNote: "v1",
      sourceKnowledgeIds: [],
      body: "正文",
    });
    expect(content).toContain("- 关联需求：REQ-0242");
    expect(content).toContain("- 父需求：REQ-0241");
    expect(content).toContain("- 拆分项：REQ-0242");
    const parsed = parseDocsCatalog({
      project_id: "p1",
      project_name: "项目一",
      exists: true,
      stage_docs: [
        {
          doc_id: "doc-l1",
          doc_title: "PRD - REQ-0242 子需求",
          revision: 1,
          category: "PRD",
          project: "项目一",
          related_requirements: ["REQ-0242"],
          version_note: "v1",
          source_knowledge_ids: [],
          parent_requirement: "REQ-0241",
          split_item: "REQ-0242",
        },
      ],
    })!;
    expect(parsed.stageDocs[0]?.parentRequirement).toBe("REQ-0241");
    expect(parsed.stageDocs[0]?.splitItem).toBe("REQ-0242");
  });

  it("counts stage docs per category with all eight categories present", () => {
    const counts = stageCategoryCounts(catalog.stageDocs);
    expect(counts).toHaveLength(8);
    expect(counts.find((entry) => entry.category === "PRD")?.count).toBe(2);
    expect(counts.find((entry) => entry.category === "UED")?.count).toBe(1);
    expect(counts.find((entry) => entry.category === "交付与培训")?.count).toBe(0);
    expect(counts.find((entry) => entry.category === "其他")?.count).toBe(0);
  });

  it("accepts 交付与培训 in stage doc creation and filtering", () => {
    const content = buildStageDocContent({
      title: "用户操作手册 - 项目一",
      project: "项目一",
      relatedRequirements: ["REQ-0241"],
      category: "交付与培训",
      versionNote: "v1",
      sourceKnowledgeIds: ["BIZ-001"],
      body: "## 操作步骤",
    });
    expect(content).toContain("- 文档类型：交付与培训");
    const trainingDoc = {
      ...catalog.stageDocs[0]!,
      docId: "doc-training",
      docTitle: "用户操作手册 - 项目一",
      category: "交付与培训",
    };
    expect(stageDocsForCategory([...catalog.stageDocs, trainingDoc], "交付与培训")).toHaveLength(1);
    expect(
      filterStageDocs([...catalog.stageDocs, trainingDoc], "交付与培训").map((doc) => doc.docId),
    ).toEqual(["doc-training"]);
  });

  it("builds the stage doc metadata header and body", () => {
    const content = buildStageDocContent({
      title: "REQ-0241 PRD",
      project: "项目一",
      relatedRequirements: ["REQ-0241", " REQ-0241 ", "REQ-0239"],
      category: "PRD",
      versionNote: "",
      sourceKnowledgeIds: ["BIZ-001"],
      body: "### REQ-001 登录\n- 验收标准：可登录",
    });
    expect(content.split("\n").slice(0, 8)).toEqual([
      "- 项目：项目一",
      "- 关联需求：REQ-0241、REQ-0239",
      "- 文档类型：PRD",
      "- 状态/版本说明：v1",
      "- 来源知识条目：BIZ-001",
      "",
      "## 正文",
      "",
    ]);
    expect(content).toContain("### REQ-001 登录");
    expect(
      buildStageDocContent({
        title: "T",
        project: "P",
        relatedRequirements: [],
        category: "其他",
        versionNote: "v3",
        sourceKnowledgeIds: [],
      }),
    ).toContain("- 关联需求：无");
  });

  it("appends knowledge references without dropping existing ones", () => {
    const base = buildStageDocContent({
      title: "REQ-0241 PRD",
      project: "项目一",
      relatedRequirements: ["REQ-0241"],
      category: "PRD",
      versionNote: "v1",
      sourceKnowledgeIds: ["BIZ-001"],
      body: "正文内容",
    });
    const next = withStageDocSourceKnowledgeRef(base, "OQ-002");
    expect(next).toContain("- 来源知识条目：BIZ-001、OQ-002");
    expect(next).toContain("正文内容");
    expect(appendStageDocSourceKnowledgeIds(next, ["OQ-002", "BIZ-001"])).toBe(next);
    expect(appendStageDocSourceKnowledgeIds(base, [])).toContain("- 来源知识条目：BIZ-001");
    expect(appendStageDocSourceKnowledgeIds("# 无头部字段", ["BIZ-002"])).toContain("- 来源知识条目：BIZ-002");
  });
});

describe("analysis artifact registration", () => {
  it("formats a pipeline:artifact comment readable by ReadFlowMarkers", () => {
    expect(artifactRegistrationComment("prd", { id: "doc-prd", title: "REQ-0241 PRD" })).toBe(
      "/note\n<!-- pipeline:artifact stage=station_3 kind=prd -->\n\nPRD：[REQ-0241 PRD](mention://doc/doc-prd)",
    );
    expect(artifactRegistrationComment("ued", { id: "doc-ued", title: "" })).toContain(
      "UED：[UED](mention://doc/doc-ued)",
    );
    expect(ANALYSIS_ARTIFACT_CONFIGS.map((config) => config.kind)).toEqual([
      "prd",
      "ued",
      "contract",
      "architecture",
    ]);
  });
});

describe("knowledge entry conventions", () => {
  const catalog = parseDocsCatalog(RAW_CATALOG)!;

  it("recognises open questions and sorts pending ones first", () => {
    expect(isOpenQuestion({ id: "OQ-001" })).toBe(true);
    expect(isOpenQuestion({ id: "BIZ-001" })).toBe(false);
    expect(openQuestions(catalog).map((entry) => entry.id)).toEqual(["OQ-001", "OQ-002"]);
  });

  it("computes catalog summary counts", () => {
    expect(docsCatalogSummary(catalog)).toEqual({
      stageDocs: 3,
      knowledgeEntries: 4,
      openQuestions: 2,
      pendingOpenQuestions: 1,
    });
    expect(docsCatalogSummary(null)).toEqual({
      stageDocs: 0,
      knowledgeEntries: 0,
      openQuestions: 0,
      pendingOpenQuestions: 0,
    });
  });

  it("finds categories by entry and prefix, and entries linked to a requirement", () => {
    expect(categoryForEntry(catalog, "OQ-002")?.key).toBe("oq");
    expect(categoryForEntry(catalog, "BIZ-999")?.key).toBe("biz");
    expect(categoryForEntry(catalog, "UNKNOWN-001")).toBeNull();
    expect(knowledgeLinkedToRequirement(catalog, "REQ-0241").map((entry) => entry.id)).toEqual([
      "BIZ-001",
      "OQ-001",
      "OQ-002",
    ]);
    expect(knowledgeLinkedToRequirement(catalog, "REQ-0000")).toEqual([]);
  });

  it("allocates the next ID from the category prefix", () => {
    expect(nextKnowledgeId("OQ", ["OQ-001", "OQ-003", "BIZ-010"])).toBe("OQ-004");
    expect(nextKnowledgeId("biz", [])).toBe("BIZ-001");
    expect(nextEntryIdForCategory(catalog, catalog.knowledge[1]!)).toBe("OQ-004");
    expect(categoryDocForWriteback(catalog.knowledge[0]!)?.id).toBe("doc-biz");
  });

  it("upserts an entry block while preserving surrounding prose", () => {
    const initial = "# 业务流程知识\n\n说明文字。\n\n### BIZ-001 旧标题\n- 标题：旧标题\n- 内容：旧内容\n- 来源：素材：M-001\n- 关联需求：REQ-0241\n- 状态：待确认\n\n尾注。\n";
    const updated = upsertKnowledgeEntry(initial, {
      id: "BIZ-001",
      title: "新标题",
      content: "新内容",
      source: "素材：M-001；需求：REQ-0241",
      relatedRequirements: ["REQ-0241", "REQ-0239"],
      status: "待确认",
    });
    expect(hasKnowledgeEntry(updated, "BIZ-001")).toBe(true);
    expect(updated).toContain("说明文字。");
    expect(updated).toContain("尾注。");
    expect(updated).not.toContain("旧标题");
    expect(updated).toContain("### BIZ-001 新标题");
    expect(updated).toContain("- 内容：新内容");
    expect(updated).toContain("- 来源：素材：M-001；需求：REQ-0241");
    expect(updated).toContain("- 关联需求：REQ-0241、REQ-0239");
    expect(updated.match(/### BIZ-001/g)).toHaveLength(1);

    const appended = upsertKnowledgeEntry(initial, {
      id: "BIZ-002",
      title: "新增条目",
      content: "内容",
      source: "",
      relatedRequirements: [],
      status: "待确认",
    });
    expect(appended).toContain("### BIZ-002 新增条目");
    expect(appended).toContain("- 关联需求：无");
    expect(hasKnowledgeEntry(appended, "BIZ-002")).toBe(true);
    expect(hasKnowledgeEntry("### BIZ-0020 别的", "BIZ-002")).toBe(false);
    expect(upsertKnowledgeEntry("", {
      id: "OQ-001",
      title: "问题",
      content: "内容",
      source: "",
      relatedRequirements: [],
      status: "待确认",
    }).startsWith("### OQ-001 问题")).toBe(true);
  });

  it("merges source links without dropping existing ones", () => {
    expect(
      mergeKnowledgeSource("素材：M-001；业务流程知识", [
        "需求：REQ-0241",
        "PRD：[REQ-0241 PRD](mention://doc/doc-prd)",
      ]),
    ).toBe(
      "素材：M-001；业务流程知识；需求：REQ-0241；PRD：[REQ-0241 PRD](mention://doc/doc-prd)",
    );
    expect(mergeKnowledgeSource("", ["需求：REQ-0241"])).toBe("需求：REQ-0241");
    expect(mergeKnowledgeSource("素材：M-001", ["素材：M-001"])).toBe("素材：M-001");
  });

  it("builds analysis source refs and parses UED slots", () => {
    expect(analysisSourceRefs("REQ-0241", null)).toEqual(["需求：REQ-0241"]);
    expect(analysisSourceRefs("REQ-0241", { id: "doc-prd", title: "PRD" })).toEqual([
      "需求：REQ-0241",
      "PRD：[PRD](mention://doc/doc-prd)",
    ]);
    expect(
      uedSlotsFromContent(
        "- 项目：项目一\n## 正文\n### REQ-001 登录\n- 说明\n## 列表页\n- 筛选\n- 分页\n## 详情页\n**待补充**\n",
      ),
    ).toEqual([
      { heading: "列表页", items: ["筛选", "分页"] },
      { heading: "详情页", items: ["**待补充**"] },
    ]);
    expect(uedSlotsFromContent("## 正文\n只写正文")).toEqual([]);
  });

  it("splits requirement id lists and picks candidate status", () => {
    expect(splitIdList("REQ-0241、REQ-0239, REQ-0001 ")).toEqual([
      "REQ-0241",
      "REQ-0239",
      "REQ-0001",
    ]);
    expect(candidateInitialStatus(["station_1", "station_2"])).toBe("station_1");
    expect(candidateInitialStatus(["todo", "review"])).toBe("todo");
    expect(candidateInitialStatus(["started_2", "started_3", "prd"])).toBe("todo");
    expect(candidateInitialStatus(["started_2", "started_3", "prd"], true)).toBe("backlog");
    expect(candidateInitialStatus([])).toBe("backlog");
  });

  it("maps workflow status columns to the next G2–G5 gate from the shared chain stage", () => {
    // MULT-261: status alone no longer invents a gate; without evidence the
    // deprecated helper conservatively returns null.
    expect(nextGateForStatus("station_1")).toBeNull();
    expect(nextGateForStatus("gate_5")).toBeNull();
    expect(nextGateForStatus(undefined)).toBeNull();

    const nextGateOf = (
      statusKey: string,
      approvedGates: readonly string[],
    ) => nextAnalysisGateOf(chainStageOfRequirement({ statusKey, specStatus: "draft", approvedGates }));
    expect(nextGateOf("station_1", [])).toBe("gate_2");
    expect(nextGateOf("station_2", [])).toBe("gate_2");
    expect(nextGateOf("gate_2", ["gate_2"])).toBe("gate_3");
    expect(nextGateOf("station_3", ["gate_2"])).toBe("gate_3");
    expect(nextGateOf("gate_3", ["gate_2", "gate_3"])).toBe("gate_4");
    expect(nextGateOf("station_4", ["gate_2", "gate_3"])).toBe("gate_4");
    expect(nextGateOf("gate_4", ["gate_2", "gate_3", "gate_4"])).toBe("gate_5");
    expect(nextGateOf("station_5", ["gate_2", "gate_3", "gate_4"])).toBe("gate_5");
    expect(nextGateOf("gate_5", ["gate_2", "gate_3", "gate_4"])).toBe("gate_5");
    expect(nextGateOf("gate_5", ["gate_2", "gate_3", "gate_4", "gate_5"])).toBeNull();
  });
});

// Keeps the fixture typed against the parser output.
const typed: DocsCatalog = parseDocsCatalog(RAW_CATALOG)!;
void typed;
