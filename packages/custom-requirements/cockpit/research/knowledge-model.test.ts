import { describe, expect, it } from "vitest";
import type {
  EntryChangeInfo,
  KnowledgeBaseCategory,
  KnowledgeBaseEntry,
  ProjectKnowledgeBase,
} from "./model";
import {
  LINT_STALE_DAYS,
  buildBacklinkIndex,
  buildKnowledgeIndex,
  buildPageCatalog,
  computeKnowledgeLint,
  filterKnowledgePages,
  knowledgeChangeCounts,
  knowledgeStatus,
  knowledgeStatusCounts,
  matchesKnowledgeFilter,
  lintDaysSince,
  pageState,
  parseEntryEvidence,
  parseWikiLinks,
  resolveWikiLink,
  validFlowStage,
  validSecondaryType,
} from "./knowledge-model";
import { parseKnowledgeBase } from "./model";

function entry(overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: "BP-001",
    title: "订单审核",
    content: "客服在 30 分钟内完成审核并回复客户。",
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    arbitration: "",
    arbitratedAt: "",
    confirmedBy: "",
    confirmedAt: "",
    confirmedRevision: 0,
    secondaryType: "",
    flowStage: "",
    keyPoints: [],
    details: "",
    evidenceRefs: [],
    owner: "",
    updatedAt: "",
    changeLog: [],
    source: "MAT-001",
    relatedRequirements: [],
    status: "待确认",
    sourceDocIds: [],
    sourceMaterialIds: [],
    line: 0,
    issues: [],
    ...overrides,
  };
}

function category(key: string, title: string, entries: KnowledgeBaseEntry[]): KnowledgeBaseCategory {
  return { key, title, prefix: key.slice(0, 2).toUpperCase(), documents: [], entries };
}

function catalog(categories: KnowledgeBaseCategory[]): ProjectKnowledgeBase {
  return {
    projectId: "project-1",
    projectName: "支付中台",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: null, title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: null, title: "支付中台 (project-1)", parentId: null, exists: true },
      folders: {
        materials: { id: null, title: "01 原始素材", parentId: null, exists: true },
        knowledge: { id: null, title: "02 业务知识", parentId: null, exists: true },
        stages: { id: null, title: "03 阶段文档", parentId: null, exists: true },
        archive: { id: null, title: "04 复盘归档", parentId: null, exists: true },
      },
      indexDoc: null,
    },
    materials: [],
    knowledge: categories,
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  };
}

function change(overrides: Partial<EntryChangeInfo> = {}): EntryChangeInfo {
  return {
    change: "unchanged",
    docId: "doc-1",
    revision: 1,
    versionNumber: 1,
    previousVersion: 0,
    changedFields: [],
    ...overrides,
  };
}

describe("pageState", () => {
  it("maps the entry status to the four display states", () => {
    expect(pageState(entry({ status: "待确认" }))).toBe("待核实");
    expect(pageState(entry({ status: "已确认" }))).toBe("已确认");
    expect(pageState(entry({ status: "已废弃" }))).toBe("已废弃");
    expect(pageState(entry({ status: "待确认" }), change({ change: "conflict" }))).toBe("有冲突");
  });

  it("orders 已废弃 over 有冲突 over 已确认 over 待核实", () => {
    expect(
      pageState(entry({ status: "已废弃" }), change({ change: "conflict", conflict: true })),
    ).toBe("已废弃");
    expect(
      pageState(entry({ status: "已确认" }), change({ change: "conflict", conflict: true })),
    ).toBe("有冲突");
    expect(pageState(entry({ status: "已确认" }), change({ conflict: true }))).toBe("有冲突");
  });

  it("drops 有冲突 once the entry is arbitrated", () => {
    expect(
      pageState(entry({ status: "已确认", arbitration: "采用新规则" }), change({ change: "conflict" })),
    ).toBe("已确认");
    expect(
      pageState(entry({ status: "待确认", arbitration: "采用新规则" }), change({ change: "conflict" })),
    ).toBe("待核实");
  });

  it("keeps 有冲突 while the arbitration is deferred to the customer", () => {
    expect(
      pageState(entry({ status: "待确认", arbitration: "待客户确认" }), change({ conflict: true })),
    ).toBe("有冲突");
    expect(
      pageState(entry({ status: "已确认", arbitration: "待客户确认" }), change({ conflict: true })),
    ).toBe("有冲突");
    // Without the server conflict signal a deferred arbitration is just the
    // underlying status.
    expect(pageState(entry({ status: "已确认", arbitration: "待客户确认" }))).toBe("已确认");
    expect(pageState(entry({ status: "待确认", arbitration: "待客户确认" }))).toBe("待核实");
  });
});

describe("secondary type and flow stage validation", () => {
  it("accepts only the category's secondary types", () => {
    expect(validSecondaryType("business_process", "")).toBe(true);
    expect(validSecondaryType("business_process", "系统")).toBe(true);
    expect(validSecondaryType("business_process", "数据对象")).toBe(true);
    expect(validSecondaryType("business_process", "风险")).toBe(false);
    expect(validSecondaryType("pain_goal", "风险")).toBe(true);
    expect(validSecondaryType("pain_goal", "系统")).toBe(false);
    expect(validSecondaryType("business_rule", "系统")).toBe(false);
    expect(validSecondaryType("business_process", "流程")).toBe(false);
  });

  it("accepts flow stages only on business-process pages", () => {
    expect(validFlowStage("business_process", "")).toBe(true);
    expect(validFlowStage("business_process", "AS-IS")).toBe(true);
    expect(validFlowStage("business_process", "to-be")).toBe(true);
    expect(validFlowStage("business_process", "as-is")).toBe(true);
    expect(validFlowStage("business_process", "CURRENT")).toBe(false);
    expect(validFlowStage("pain_goal", "AS-IS")).toBe(false);
    expect(validFlowStage("business_rule", "TO-BE")).toBe(false);
  });
});

describe("parseWikiLinks", () => {
  it("parses inline links with Chinese punctuation and colons", () => {
    const links = parseWikiLinks("审核入口在 [[客服工作台]]，超时由 [[规则：异常处理]] 兜底。");
    expect(links.map((link) => link.title)).toEqual(["客服工作台", "规则：异常处理"]);
    expect(links[0]!.index).toBe(6);
    expect(links[0]!.length).toBe("[[客服工作台]]".length);
  });

  it("ignores empty, unclosed and over-long links", () => {
    expect(parseWikiLinks("[[]] 无内容")).toEqual([]);
    expect(parseWikiLinks("[[未闭合")).toEqual([]);
    expect(parseWikiLinks(`[[${"字".repeat(81)}]]`)).toEqual([]);
    expect(parseWikiLinks(`[[${"字".repeat(80)}]]`)).toHaveLength(1);
  });

  it("does not match across lines and handles multiple links", () => {
    expect(parseWikiLinks("[[第一行\n第二行]]")).toEqual([]);
    const links = parseWikiLinks("[[A]] 与 [[B]] 与 [[ A ]]");
    expect(links.map((link) => link.title)).toEqual(["A", "B", "A"]);
  });
});

describe("resolveWikiLink and buildBacklinkIndex", () => {
  const pages = buildPageCatalog(
    catalog([
      category("business_process", "业务流程", [
        entry({ id: "BP-001", title: "订单审核", details: "入口在 [[客服工作台]]，超时由 [[异常处理规则]] 兜底" }),
        entry({ id: "BP-002", title: "订单审核" }),
      ]),
      category("business_rule", "业务规则", [
        entry({ id: "BR-001", title: "客服工作台", content: "引用 [[订单审核]]" }),
        entry({ id: "BR-002", title: "废弃页", status: "已废弃" }),
      ]),
    ]),
  );

  it("resolves exact title matches and picks the smallest id on duplicates", () => {
    const target = resolveWikiLink({ title: "订单审核", index: 0, length: 8, raw: "[[订单审核]]" }, pages);
    expect(target?.id).toBe("BP-001");
  });

  it("normalizes width / spacing / case and never matches deprecated pages", () => {
    expect(resolveWikiLink({ title: " 订单审核 ", index: 0, length: 1, raw: "" }, pages)?.id).toBe("BP-001");
    expect(resolveWikiLink({ title: "废弃页", index: 0, length: 1, raw: "" }, pages)).toBeNull();
    expect(resolveWikiLink({ title: "不存在的页", index: 0, length: 1, raw: "" }, pages)).toBeNull();
  });

  it("groups backlinks by target with a 24-character snippet", () => {
    const backlinks = buildBacklinkIndex(pages);
    const forOrder = backlinks.get("BP-001") ?? [];
    expect(forOrder).toHaveLength(1);
    expect(forOrder[0]!.sourceId).toBe("BR-001");
    expect(forOrder[0]!.snippet).toBe("引用 [[订单审核]]");
    expect(backlinks.get("BR-001")?.map((item) => item.sourceId)).toEqual(["BP-001"]);
    expect(backlinks.get("BR-002")).toBeUndefined();
  });

  it("truncates long snippets around the link", () => {
    const text = `${"前".repeat(40)}[[客服工作台]]${"后".repeat(40)}`;
    const pagesWithLongText = buildPageCatalog(
      catalog([
        category("business_process", "业务流程", [entry({ id: "BP-009", title: "长文", details: text })]),
        category("business_rule", "业务规则", [entry({ id: "BR-009", title: "客服工作台" })]),
      ]),
    );
    const snippet = buildBacklinkIndex(pagesWithLongText).get("BR-009")?.[0]?.snippet ?? "";
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("[[客服工作台]]");
    expect(snippet.length).toBe(2 + 24 + "[[客服工作台]]".length + 24);
  });

  it("returns an empty index when no page links anywhere", () => {
    const isolated = buildPageCatalog(
      catalog([category("business_rule", "业务规则", [entry({ id: "BR-001", title: "孤页", content: "无链接" })])]),
    );
    expect(buildBacklinkIndex(isolated).size).toBe(0);
  });
});

describe("parseEntryEvidence", () => {
  it("keeps valid refs, reports invalid ones and falls back to source material ids", () => {
    const parsed = parseEntryEvidence(
      entry({
        evidenceRefs: ["MAT-001#p-09", "MAT-002＃p-03", "bad-ref", "MAT-001#p-09"],
        source: "MAT-001 访谈",
      }),
    );
    expect(parsed.refs).toEqual([
      { materialId: "MAT-001", anchor: "p-09" },
      { materialId: "MAT-002", anchor: "p-03" },
    ]);
    expect(parsed.invalid).toEqual(["bad-ref"]);
    expect(parsed.materialFallback).toEqual(["MAT-001"]);
  });

  it("has no fallback when the source names no material", () => {
    const parsed = parseEntryEvidence(entry({ evidenceRefs: [], source: "访谈记录" }));
    expect(parsed.refs).toEqual([]);
    expect(parsed.materialFallback).toEqual([]);
  });
});

describe("filterKnowledgePages", () => {
  const pages = buildPageCatalog(
    catalog([
      category("business_process", "业务流程", [
        entry({ id: "BP-001", title: "订单审核", secondaryType: "系统", flowStage: "AS-IS", keyPoints: ["30 分钟 SLA"] }),
        entry({ id: "BP-002", title: "订单履约", secondaryType: "数据对象", flowStage: "TO-BE", details: "目标流程" }),
      ]),
      category("business_rule", "业务规则", [entry({ id: "BR-001", title: "退款规则", status: "已确认" })]),
    ]),
  );

  it("searches title, key points, details and id case-insensitively", () => {
    expect(filterKnowledgePages(pages, { search: "sla" }).map((page) => page.id)).toEqual(["BP-001"]);
    expect(filterKnowledgePages(pages, { search: "订单" }).map((page) => page.id)).toEqual(["BP-001", "BP-002"]);
    expect(filterKnowledgePages(pages, { search: "目标流程" }).map((page) => page.id)).toEqual(["BP-002"]);
    expect(filterKnowledgePages(pages, { search: "br-001" }).map((page) => page.id)).toEqual(["BR-001"]);
  });

  it("filters by category, secondary type, flow stage and state", () => {
    expect(filterKnowledgePages(pages, { categoryKey: "business_rule" }).map((page) => page.id)).toEqual(["BR-001"]);
    expect(filterKnowledgePages(pages, { secondaryType: "数据对象" }).map((page) => page.id)).toEqual(["BP-002"]);
    expect(filterKnowledgePages(pages, { flowStage: "as-is" }).map((page) => page.id)).toEqual(["BP-001"]);
    expect(filterKnowledgePages(pages, { status: "confirmed" }).map((page) => page.id)).toEqual(["BR-001"]);
    expect(
      filterKnowledgePages(pages, { categoryKey: "business_process", secondaryType: "系统", flowStage: "AS-IS" }).map(
        (page) => page.id,
      ),
    ).toEqual(["BP-001"]);
    expect(filterKnowledgePages(pages, { search: "不存在" })).toEqual([]);
  });

  it("uses the change signal for the state filter", () => {
    expect(
      filterKnowledgePages(pages, { status: "conflict" }, { "BP-001": change({ change: "conflict" }) }).map(
        (page) => page.id,
      ),
    ).toEqual(["BP-001"]);
  });
});

describe("buildKnowledgeIndex", () => {
  it("always returns the six categories in order and marks empty ones", () => {
    const sections = buildKnowledgeIndex(
      catalog([
        category("business_rule", "业务规则", [entry({ id: "BR-001", title: "退款规则" })]),
        category("business_process", "业务流程", []),
      ]),
    );
    expect(sections.map((section) => section.categoryKey)).toEqual([
      "business_process",
      "business_rule",
      "business_term",
      "role_responsibility",
      "pain_goal",
      "open_question",
    ]);
    const byKey = Object.fromEntries(sections.map((section) => [section.categoryKey, section]));
    expect(byKey.business_process!.empty).toBe(true);
    expect(byKey.business_rule!.pages.map((page) => page.id)).toEqual(["BR-001"]);
    expect(byKey.business_rule!.empty).toBe(false);
    expect(byKey.business_rule!.categoryTitle).toBe("业务规则");
  });
});

describe("lintDaysSince", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  it("prefers updatedAt, falls back to confirmedAt and returns null when invalid", () => {
    expect(lintDaysSince(entry({ updatedAt: "2026-12-10T12:00:00Z", confirmedAt: "2026-12-24T12:00:00Z" }), now)).toBe(14);
    expect(lintDaysSince(entry({ updatedAt: "", confirmedAt: "2026-12-09T12:00:00Z" }), now)).toBe(15);
    expect(lintDaysSince(entry({ updatedAt: "不是时间", confirmedAt: "也不对" }), now)).toBeNull();
    expect(lintDaysSince(entry({ updatedAt: "", confirmedAt: "" }), now)).toBeNull();
  });
});

describe("computeKnowledgeLint", () => {
  const now = new Date("2026-12-24T12:00:00Z");

  it("reports pages with no evidence, conflicts, orphans and stale pending pages", () => {
    const catalogData = catalog([
      category("business_process", "业务流程", [
        entry({
          id: "BP-001",
          title: "有证据已确认",
          evidenceRefs: ["MAT-001#p-09"],
          status: "已确认",
          updatedAt: "2026-11-01T00:00:00Z",
        }),
        entry({
          id: "BP-002",
          title: "无证据且孤页",
          source: "访谈记录",
          details: "引用 [[有证据已确认]]",
          updatedAt: "2026-12-01T00:00:00Z",
        }),
      ]),
      category("business_rule", "业务规则", [
        entry({
          id: "BR-001",
          title: "被引用页",
          evidenceRefs: ["MAT-001#p-01"],
          source: "MAT-001",
          updatedAt: "2026-12-24T11:00:00Z",
        }),
        entry({
          id: "BR-002",
          title: "冲突页",
          evidenceRefs: ["MAT-001#p-02"],
          source: "MAT-002",
          status: "已确认",
          updatedAt: "2026-12-24T11:00:00Z",
        }),
        entry({
          id: "BR-003",
          title: "废弃页",
          source: "访谈记录",
          status: "已废弃",
        }),
      ]),
    ]);
    const result = computeKnowledgeLint(catalogData, { projectId: "project-1", entries: { "BR-002": change({ change: "conflict" }) } }, now);

    expect(result.noEvidence.map((item) => item.entryId)).toEqual(["BP-002"]);
    expect(result.conflict.map((item) => item.entryId)).toEqual(["BR-002"]);
    // BP-002 links to BP-001 (which meanwhile links nowhere), so BP-001 has a
    // backlink; BR-001 and BR-002 have neither outgoing nor incoming links.
    expect(result.orphan.map((item) => item.entryId)).toEqual(["BR-001", "BR-002"]);
    expect(result.stale.map((item) => item.entryId)).toEqual(["BP-002"]);
    expect(result.stale[0]!.days).toBe(23);
    expect(result.noEvidence).toHaveLength(result.noEvidence.length);
  });

  it("treats exactly 14 days as fresh and 15 days as stale", () => {
    const build = (updatedAt: string) =>
      catalog([
        category("business_rule", "业务规则", [
          entry({ id: "BR-001", title: "页", evidenceRefs: ["MAT-001#p-01"], updatedAt, details: "[[BR-001]]" }),
        ]),
      ]);
    const fresh = computeKnowledgeLint(build("2026-12-10T12:00:00Z"), null, now);
    expect(fresh.stale).toEqual([]);
    const stale = computeKnowledgeLint(build("2026-12-09T12:00:00Z"), null, now);
    expect(stale.stale.map((item) => item.entryId)).toEqual(["BR-001"]);
    expect(LINT_STALE_DAYS).toBe(14);
  });

  it("skips stale detection when a pending page has no usable timestamp", () => {
    const result = computeKnowledgeLint(
      catalog([
        category("business_rule", "业务规则", [
          entry({ id: "BR-001", title: "页", source: "访谈记录", updatedAt: "", confirmedAt: "" }),
        ]),
      ]),
      null,
      now,
    );
    expect(result.stale).toEqual([]);
    expect(result.noEvidence.map((item) => item.entryId)).toEqual(["BR-001"]);
  });

  it("excludes deprecated pages from every group and stays empty for a null catalog", () => {
    const result = computeKnowledgeLint(
      catalog([
        category("business_rule", "业务规则", [
          entry({ id: "BR-001", title: "废弃", status: "已废弃", source: "访谈记录", updatedAt: "2026-01-01T00:00:00Z" }),
        ]),
      ]),
      null,
      now,
    );
    expect(result).toEqual({ noEvidence: [], conflict: [], orphan: [], stale: [] });
    expect(computeKnowledgeLint(null, null, now)).toEqual({ noEvidence: [], conflict: [], orphan: [], stale: [] });
  });

  it("treats an intact source material id as evidence, not a no-evidence finding", () => {
    const result = computeKnowledgeLint(
      catalog([
        category("business_rule", "业务规则", [
          entry({ id: "BR-001", title: "页", source: "MAT-009", updatedAt: "2026-12-24T11:00:00Z", details: "[[BR-001]]" }),
        ]),
      ]),
      null,
      now,
    );
    expect(result.noEvidence).toEqual([]);
  });
});

describe("parseKnowledgeBase round trip of the new entry fields", () => {
  it("reads the new keys and tolerates servers that omit them", () => {
    const parsed = parseKnowledgeBase({
      project_id: "p1",
      project_name: "支付中台",
      exists: true,
      knowledge: [
        {
          key: "business_process",
          title: "业务流程",
          prefix: "BP",
          entries: [
            {
              id: "BP-001",
              title: "订单审核",
              content: "内容",
              secondary_type: "系统",
              flow_stage: "AS-IS",
              key_points: ["甲", "乙"],
              details: "第一行\n第二行",
              evidence_refs: ["MAT-001#p-09"],
              owner: "王敏",
              updated_at: "2026-12-24T12:40:00Z",
              change_log: [
                { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容" },
                { bad: true },
              ],
              status: "待确认",
            },
            { id: "BP-002", title: "旧条目", content: "内容", status: "待确认" },
          ],
        },
      ],
    });
    const entries = parsed?.knowledge[0]?.entries ?? [];
    expect(entries[0]).toMatchObject({
      secondaryType: "系统",
      flowStage: "AS-IS",
      keyPoints: ["甲", "乙"],
      details: "第一行\n第二行",
      evidenceRefs: ["MAT-001#p-09"],
      owner: "王敏",
      updatedAt: "2026-12-24T12:40:00Z",
    });
    expect(entries[0]!.changeLog).toEqual([
      { at: "2026-12-24T12:40:00Z", actor: "xuhaibo", action: "修改", summary: "内容" },
    ]);
    expect(entries[1]).toMatchObject({
      secondaryType: "",
      flowStage: "",
      keyPoints: [],
      details: "",
      evidenceRefs: [],
      owner: "",
      updatedAt: "",
      changeLog: [],
    });
  });
});


describe("knowledge status and AI change filter model", () => {
  const catalogFixture = catalog([
    category("business_rule", "业务规则", [
      entry({ id: "BR-001", status: "待确认", source: "MAT-001" }),
      entry({ id: "BR-002", status: "已确认", source: "MAT-001" }),
      entry({ id: "BR-003", status: "待确认", source: "MAT-001" }),
      entry({ id: "BR-004", status: "已废弃", source: "MAT-001" }),
    ]),
  ]);
  const pages = buildPageCatalog(catalogFixture);
  const changes = {
    "BR-001": change({ change: "added" }),
    "BR-002": change({ change: "revised" }),
    "BR-003": change({ change: "conflict" }),
    "BR-004": change({ change: "added" }),
  };

  it("maps pageState() to one status vocabulary", () => {
    expect(knowledgeStatus(pages[0]!.entry, changes["BR-001"])).toBe("pending");
    expect(knowledgeStatus(pages[1]!.entry, changes["BR-002"])).toBe("confirmed");
    expect(knowledgeStatus(pages[2]!.entry, changes["BR-003"])).toBe("conflict");
    expect(knowledgeStatus(pages[3]!.entry, changes["BR-004"])).toBe("deprecated");
  });

  it("treats status and change as orthogonal dimensions", () => {
    expect(matchesKnowledgeFilter(pages[0]!.entry, changes["BR-001"], { status: "pending", change: "added" })).toBe(true);
    expect(matchesKnowledgeFilter(pages[0]!.entry, changes["BR-001"], { status: "pending", change: "revised" })).toBe(false);
    expect(matchesKnowledgeFilter(pages[1]!.entry, changes["BR-002"], { status: "confirmed", change: "revised" })).toBe(true);
    // Deprecated pages are excluded from the change facet.
    expect(matchesKnowledgeFilter(pages[3]!.entry, changes["BR-004"], { status: "all", change: "added" })).toBe(false);
  });

  it("counts statuses exclusively so they sum to all", () => {
    const counts = knowledgeStatusCounts(pages, changes);
    expect(counts).toEqual({ all: 4, pending: 1, confirmed: 1, conflict: 1, deprecated: 1 });
    expect(counts.pending + counts.confirmed + counts.conflict + counts.deprecated).toBe(counts.all);
  });

  it("counts AI changes over live pages only", () => {
    expect(knowledgeChangeCounts(pages, changes)).toEqual({ all: 3, added: 1, revised: 1 });
  });

  it("filters pages through the same predicate as the counts", () => {
    const visible = filterKnowledgePages(pages, { status: "pending", change: "added" }, changes);
    expect(visible.map((page) => page.id)).toEqual(["BR-001"]);
    const renamed = filterKnowledgePages(pages, { search: "BR-002", status: "confirmed" }, changes);
    expect(renamed.map((page) => page.id)).toEqual(["BR-002"]);
  });
});
