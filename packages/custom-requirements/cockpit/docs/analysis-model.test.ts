// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  analysisChatComment,
  analysisDecisionComment,
  analysisSessionComment,
  analysisSessionTurns,
  analysisSplitComment,
  analysisSplitDraftComment,
  buildAnalysisPackage,
  buildG2Draft,
  buildSplitSourceOptions,
  g2PrecheckProblems,
  hasAnalysisSession,
  hasAnalysisSplitConfirmation,
  parseAnalysisAssistantReply,
  parseAnalysisDecision,
  parseLatestAnalysisSplitDraft,
  parseLatestSplitSuggestions,
  splitSuggestionsComment,
} from "./analysis-model";
import { parseDocsCatalog } from "./model";

const CATALOG = parseDocsCatalog({
  project_id: "p1",
  project_name: "项目一",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库" },
    project_folder: { id: "f-project", title: "项目一" },
    folders: {
      materials: { id: "f-materials", title: "01 原始素材" },
      knowledge: { id: "f-knowledge", title: "02 业务知识" },
      stages: { id: "f-stages", title: "03 阶段文档" },
      archive: { id: "f-archive", title: "04 复盘归档" },
    },
  },
  materials: [
    { doc_id: "doc-mat", doc_title: "MAT-001 访谈纪要", material_id: "MAT-001", name: "访谈纪要" },
  ],
  knowledge: [
    {
      key: "br",
      title: "业务规则",
      prefix: "BR",
      documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
      entries: [
        {
          id: "BR-001",
          title: "超期退货规则",
          content: "超期 30 天禁用",
          related_requirements: ["REQ-0241"],
          status: "待确认",
        },
        {
          id: "BR-002",
          title: "已确认规则",
          content: "已确认内容",
          related_requirements: ["REQ-0241"],
          status: "已确认",
        },
      ],
    },
    {
      key: "oq",
      title: "待确认问题",
      prefix: "OQ",
      documents: [{ id: "doc-oq", title: "待确认问题", revision: 1 }],
      entries: [
        {
          id: "OQ-001",
          title: "支付方式？",
          content: "待确认",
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
      source_knowledge_ids: ["BR-001"],
    },
  ],
})!;

const DESCRIPTION = [
  "支持导出列表。",
  "",
  "## 来源追溯",
  "",
  "- 来源：客户",
  "- 素材：MAT-001",
  "- 知识条目：BR-001、BR-002、OQ-001",
  "- 阶段文档：[REQ-0241 PRD](mention://doc/doc-prd)",
  "- 外部反馈：客户希望本周上线",
].join("\n");

describe("analysis package assembly", () => {
  it("assembles source trace, resolved references, open questions and gaps", () => {
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [],
    });
    expect(pkg.trace.present).toBe(true);
    expect(pkg.materials).toEqual([
      {
        id: "MAT-001",
        name: "访谈纪要",
        docId: "doc-mat",
        docTitle: "MAT-001 访谈纪要",
        found: true,
      },
    ]);
    expect(pkg.knowledge.map((entry) => [entry.id, entry.status])).toEqual([
      ["BR-001", "待确认"],
      ["BR-002", "已确认"],
    ]);
    expect(pkg.openQuestions.map((entry) => entry.id)).toEqual(["OQ-001"]);
    expect(pkg.stageDocs.map((doc) => [doc.docId, doc.matchedBy])).toEqual([["doc-prd", "trace"]]);
    expect(pkg.gaps.map((gap) => gap.kind)).toEqual([
      "unconfirmed_knowledge",
      "unresolved_oq",
      "missing_scope",
      "missing_exclusions",
    ]);
  });

  it("flags missing trace and unknown referenced assets", () => {
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description:
        "## 来源追溯\n\n- 来源：内部\n- 素材：MAT-999\n- 知识条目：BR-999、OQ-999\n- 阶段文档：不存在的文档",
      catalog: CATALOG,
      comments: [],
    });
    expect(pkg.gaps.map((gap) => gap.kind)).toEqual([
      "unknown_material",
      "unknown_knowledge",
      "unknown_knowledge",
      "unconfirmed_knowledge",
      "unresolved_oq",
      "unknown_stage_doc",
      "missing_scope",
      "missing_exclusions",
    ]);
    const missing = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: "没有来源追溯",
      catalog: CATALOG,
      comments: [],
    });
    expect(missing.gaps[0]?.kind).toBe("missing_trace");
  });

  it("parses scope sections and decision comments with later comments winning", () => {
    const description = `${DESCRIPTION}\n\n## 范围\n\n- 列表导出\n\n## 排除项\n\n- 无`;
    const first = parseAnalysisDecision([], description);
    expect(first.scope).toEqual(["列表导出"]);
    expect(first.exclusions).toEqual([]);
    expect(first.exclusionsRecorded).toBe(true);

    const comment = analysisDecisionComment({
      requirementId: "REQ-0241",
      scope: ["列表导出", "批量导出"],
      exclusions: ["导入"],
      dispositions: [
        { id: "BR-001", decision: "豁免", owner: "张三", note: "后续确认" },
        { id: "OQ-001", decision: "延后", owner: "李四", note: "" },
      ],
    });
    expect(comment).toContain("<!-- analysis:decision requirement=REQ-0241 -->");
    expect(comment).toContain("- 范围：列表导出、批量导出");
    expect(comment).toContain("- 排除项：导入");
    const merged = parseAnalysisDecision(
      [{ content: comment, created_at: "2026-12-17T00:00:00Z" }],
      description,
    );
    expect(merged.scope).toEqual(["列表导出", "批量导出"]);
    expect(merged.exclusions).toEqual(["导入"]);
    expect(merged.dispositions["BR-001"]).toEqual({
      id: "BR-001",
      decision: "豁免",
      owner: "张三",
      note: "后续确认",
    });
    expect(merged.dispositions["OQ-001"]?.decision).toBe("延后");
  });

  it("builds G2 precheck problems and clears them with recorded decisions", () => {
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [],
    });
    expect(g2PrecheckProblems(pkg)).toEqual([
      "范围确认预检：缺少范围说明",
      "范围确认预检：缺少排除项说明",
      "范围确认预检：待确认知识 BR-001 尚未有结论或显式豁免",
      "范围确认预检：OQ-001 尚未有处理结论或显式豁免",
    ]);

    const decision = analysisDecisionComment({
      requirementId: "REQ-0241",
      scope: ["列表导出"],
      exclusions: [],
      exclusionsExplicit: true,
      dispositions: [
        { id: "BR-001", decision: "豁免", owner: "张三", note: "" },
        { id: "OQ-001", decision: "关闭", owner: "李四", note: "已确认" },
      ],
    });
    const resolved = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [{ content: decision, created_at: "2026-12-17T00:00:00Z" }],
    });
    expect(g2PrecheckProblems(resolved)).toEqual([]);
    expect(resolved.gaps).toEqual([]);
  });

  it("builds drafts from package scope, existing dispositions and assistant suggestions", () => {
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [],
    });
    const draft = buildG2Draft(pkg, {
      scopeDraft: ["AI 范围"],
      exclusionDraft: ["AI 排除"],
      oqSuggestions: [{ id: "OQ-001", decision: "转需求", owner: "王五" }],
      knowledgeSuggestions: [],
    });
    expect(draft.scope).toEqual(["AI 范围"]);
    expect(draft.exclusions).toEqual(["AI 排除"]);
    expect(draft.oqDrafts).toEqual([
      { id: "OQ-001", decision: "转需求", owner: "王五", note: "" },
    ]);
    expect(draft.knowledgeDrafts).toEqual([
      { id: "BR-001", decision: "", owner: "", note: "" },
    ]);
  });
});

describe("analysis session comments and assistant reply parsing", () => {
  it("parses assistant split suggestions and server split problems", () => {
    const parsed = parseAnalysisAssistantReply({
      available: true,
      reply: "建议拆成两个 L1。",
      splitSuggestions: [
        {
          title: "按审批状态筛选并导出订单",
          level: "L1",
          scope: "按状态筛选导出",
          independentAcceptance: true,
          independentDelivery: true,
          affectedQualityAttributes: ["性能效率"],
          sources: ["MAT-001", "BR-001"],
          investNote: "可独立验收、可独立交付",
        },
        {
          title: "导出结果分页下载",
          level: "L1",
          scope: "分页下载导出文件",
          independentAcceptance: true,
          independentDelivery: true,
          affectedQualityAttributes: ["易用性"],
          sources: ["BR-002"],
        },
      ],
      splitProblems: ["拆分建议：L1「旧建议」缺少可追溯来源"],
    });
    expect(parsed.available).toBe(true);
    if (!parsed.available) return;
    expect(parsed.suggestions.splitSuggestions?.map((entry) => entry.title)).toEqual([
      "按审批状态筛选并导出订单",
      "导出结果分页下载",
    ]);
    expect(parsed.suggestions.splitSuggestions?.[0]?.sources).toEqual(["MAT-001", "BR-001"]);
    expect(parsed.suggestions.splitSuggestions?.[0]?.investNote).toBe("可独立验收、可独立交付");
    expect(parsed.suggestions.splitProblems).toEqual([
      "拆分建议：L1「旧建议」缺少可追溯来源",
    ]);
  });

  it("writes and detects the confirmed split package marker", () => {
    const comment = analysisSplitComment("REQ-0241", {
      scope: ["列表导出"],
      exclusions: ["导入"],
      children: [
        {
          title: "按审批状态筛选并导出订单",
          scope: "按状态筛选导出",
          exclusions: [],
          affectedQualityAttributes: ["性能效率"],
          sources: ["MAT-001", "BR-001"],
          independentAcceptance: true,
          independentDelivery: true,
        },
      ],
    });
    expect(comment).toContain("<!-- analysis:split requirement=REQ-0241 confirmed=true -->");
    expect(comment).toContain("INVEST 检查结果：通过");
    expect(comment).toContain("NFR 六项：功能性、性能效率、兼容性、易用性、可靠性、信息安全性");
    expect(comment).toContain("受影响质量属性：性能效率");
    expect(comment).toContain("按审批状态筛选并导出订单");
    expect(comment).toContain("来源：MAT-001、BR-001");
    const comments = [{ content: comment, created_at: "2026-12-19T00:00:00Z" }];
    expect(hasAnalysisSplitConfirmation(comments, "REQ-0241")).toBe(true);
    expect(hasAnalysisSplitConfirmation(comments, "REQ-9999")).toBe(false);
    expect(hasAnalysisSplitConfirmation([{ content: "普通评论", created_at: "2026-12-19T00:00:00Z" }], "REQ-0241")).toBe(false);
  });

  it("writes and reads session markers and turns", () => {
    const init = analysisSessionComment("REQ-0241");
    expect(init).toContain("<!-- analysis:session requirement=REQ-0241 -->");
    const user = analysisChatComment("REQ-0241", "user", "范围是否包含导出？");
    const assistant = analysisChatComment("REQ-0241", "assistant", "只覆盖列表导出。");
    expect(user).toContain("role=user");
    expect(assistant).toContain("role=assistant");
    const comments = [
      { content: init, created_at: "2026-12-17T00:00:00Z" },
      { content: user, created_at: "2026-12-17T00:01:00Z" },
      { content: assistant, created_at: "2026-12-17T00:02:00Z" },
      { content: "普通评论", created_at: "2026-12-17T00:03:00Z" },
    ];
    expect(hasAnalysisSession(comments, "REQ-0241")).toBe(true);
    expect(hasAnalysisSession(comments, "REQ-0000")).toBe(false);
    expect(analysisSessionTurns(comments, "REQ-0241")).toEqual([
      { role: "user", text: "范围是否包含导出？" },
      { role: "assistant", text: "只覆盖列表导出。" },
    ]);
  });

  it("links a turn across the user comment and assistant reply by turn/requestId/agent markers", () => {
    const user = analysisChatComment("REQ-0241", "user", "请拆分需求", { turn: "turn-abc" });
    const assistant = analysisChatComment("REQ-0241", "assistant", "已拆分", {
      turn: "turn-abc",
      requestId: "req-9",
      agentId: "agent-7",
    });
    expect(assistant).toContain("turn=turn-abc");
    expect(assistant).toContain("requestId=req-9");
    expect(assistant).toContain("agent=agent-7");
    const turns = analysisSessionTurns(
      [
        { content: user, created_at: "2026-12-17T00:01:00Z" },
        { content: assistant, created_at: "2026-12-17T00:02:00Z" },
      ],
      "REQ-0241",
    );
    expect(turns).toEqual([
      { role: "user", text: "请拆分需求", turn: "turn-abc" },
      {
        role: "assistant",
        text: "已拆分",
        turn: "turn-abc",
        requestId: "req-9",
        agentId: "agent-7",
      },
    ]);
  });

  it("keeps retryable/requestId on structured unavailable replies", () => {
    expect(
      parseAnalysisAssistantReply({
        available: false,
        reason: "助手提交超时，请稍后重试",
        retryable: true,
        requestId: "req-timeout",
      }),
    ).toEqual({
      available: false,
      reason: "助手提交超时，请稍后重试",
      retryable: true,
      requestId: "req-timeout",
    });
  });

  it("parses available replies with suggestions and rejects unusable ones", () => {
    const parsed = parseAnalysisAssistantReply({
      available: true,
      reply: "建议范围如下。",
      scopeDraft: ["列表导出", " "],
      exclusionDraft: ["导入"],
      oqSuggestions: [
        { id: "OQ-001", decision: "关闭", owner: "张三" },
        { id: "", decision: "关闭", owner: "" },
      ],
      knowledgeSuggestions: [
        {
          id: "BR-003",
          categoryKey: "business_rule",
          title: "新规则",
          content: "超期 30 天禁止申请",
          source: "素材：MAT-001",
          relatedRequirements: ["REQ-0241"],
          kind: "new",
          conflict: true,
          conflictReason: "与已确认规则矛盾",
        },
        { id: "", title: "", content: "" },
      ],
    });
    expect(parsed).toEqual({
      available: true,
      reply: "建议范围如下。",
      suggestions: {
        scopeDraft: ["列表导出"],
        exclusionDraft: ["导入"],
        oqSuggestions: [{ id: "OQ-001", decision: "关闭", owner: "张三" }],
        knowledgeSuggestions: [
          {
            id: "BR-003",
            categoryKey: "business_rule",
            title: "新规则",
            content: "超期 30 天禁止申请",
            source: "素材：MAT-001",
            relatedRequirements: ["REQ-0241"],
            kind: "new",
            conflict: true,
            conflictReason: "与已确认规则矛盾",
          },
        ],
      },
    });
    expect(parseAnalysisAssistantReply({ available: false, reason: "助手暂时不可用" })).toEqual({
      available: false,
      reason: "助手暂时不可用",
    });
    expect(parseAnalysisAssistantReply({ available: true, reply: "  " })).toEqual({
      available: false,
      reason: "助手返回的内容无法识别",
    });
  });
});

describe("MULT-108 research deliverable citations in the analysis package", () => {
  it("includes requirement-linked 调研成稿/会议纪要 stage docs as background citations with revision", () => {
    const catalog = {
      ...CATALOG!,
      stageDocs: [
        ...CATALOG!.stageDocs,
        {
          docId: "doc-research-report",
          docTitle: "调研成稿 - 项目一",
          revision: 3,
          category: "调研成稿",
          project: "项目一",
          relatedRequirements: ["REQ-0241"],
          versionNote: "待审 · v1",
          sourceKnowledgeIds: ["BR-001"],
          issues: [],
        },
        {
          docId: "doc-meeting",
          docTitle: "会议纪要 - 项目一",
          revision: 1,
          category: "会议纪要",
          project: "项目一",
          relatedRequirements: ["REQ-0241"],
          versionNote: "AI 草稿 · v1",
          sourceKnowledgeIds: [],
          issues: [],
        },
      ],
    };
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog,
      comments: [],
    });
    const refs = pkg.stageDocs.filter((doc) => doc.matchedBy === "requirement");
    expect(refs.some((doc) => doc.docId === "doc-research-report" && doc.category === "调研成稿" && doc.revision === 3)).toBe(true);
    expect(refs.some((doc) => doc.docId === "doc-meeting" && doc.category === "会议纪要" && doc.revision === 1)).toBe(true);
  });
});

describe("MULT-239 split source options and draft snapshots", () => {
  it("builds deduped selectable source options from real materials and knowledge", () => {
    const pkg = buildAnalysisPackage({
      requirementId: "REQ-0241",
      requirementTitle: "导出需求",
      issueId: "issue-1",
      description: DESCRIPTION,
      catalog: CATALOG,
      comments: [],
    });
    const options = buildSplitSourceOptions(pkg, CATALOG);
    const ids = options.map((option) => option.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(options.find((option) => option.id === "MAT-001")).toMatchObject({
      kind: "material",
      label: "MAT-001 访谈纪要",
    });
    expect(options.find((option) => option.id === "BR-001")).toMatchObject({
      kind: "knowledge",
      label: "BR-001 超期退货规则",
      status: "待确认",
    });
    expect(options.some((option) => option.id === "OQ-001")).toBe(true);
    expect(options.some((option) => option.id === "BR-999")).toBe(false);
  });

  it("round-trips draft and confirmed snapshots with latest-wins priority", () => {
    const children = [
      {
        title: "手动拆分项",
        scope: "按状态筛选",
        exclusions: ["导出全部"],
        affectedQualityAttributes: ["性能效率"],
        sources: ["MAT-001", "BR-002"],
        independentAcceptance: true,
        independentDelivery: true,
      },
    ];
    const draft = analysisSplitDraftComment("REQ-0241", {
      state: "draft",
      scope: ["列表导出"],
      exclusions: ["导入"],
      children,
    });
    expect(draft).toContain("<!-- analysis:split-draft requirement=REQ-0241 state=draft -->");
    expect(
      parseLatestAnalysisSplitDraft(
        [{ content: draft, created_at: "2026-12-22T10:00:00Z" }],
        "REQ-0241",
      ),
    ).toEqual({ state: "draft", scope: ["列表导出"], exclusions: ["导入"], children });

    const confirmed = analysisSplitDraftComment("REQ-0241", {
      state: "confirmed",
      scope: ["列表导出"],
      exclusions: ["导入"],
      children,
    });
    const otherRequirement = analysisSplitDraftComment("REQ-9999", {
      state: "draft",
      scope: [],
      exclusions: [],
      children: [],
    });
    const latest = parseLatestAnalysisSplitDraft(
      [
        { content: otherRequirement, created_at: "2026-12-22T12:00:00Z" },
        { content: confirmed, created_at: "2026-12-22T11:00:00Z" },
        { content: draft, created_at: "2026-12-22T10:00:00Z" },
      ],
      "REQ-0241",
    );
    expect(latest).toMatchObject({ state: "confirmed", children });
  });

  it("ignores malformed draft comments instead of throwing", () => {
    const bad = "/note\n<!-- analysis:split-draft requirement=REQ-0241 state=draft -->\n{not json";
    const malformedChild =
      "/note\n<!-- analysis:split-draft requirement=REQ-0241 state=draft -->\n" +
      JSON.stringify({ scope: [], exclusions: [], children: [{ title: "" }] });
    expect(
      parseLatestAnalysisSplitDraft(
        [
          { content: bad, created_at: "2026-12-22T10:00:00Z" },
          { content: malformedChild, created_at: "2026-12-22T11:00:00Z" },
        ],
        "REQ-0241",
      ),
    ).toBeNull();
  });

  it("keeps the Feature field in draft snapshots and recovers children from a confirmed split record", () => {
    const children = [
      {
        title: "阶段进度入口",
        feature: "工作过程可视化",
        scope: "任务阶段进度入口",
        exclusions: [],
        affectedQualityAttributes: ["功能性"],
        sources: ["MAT-001", "BIZ-001"],
        independentAcceptance: true,
        independentDelivery: true,
      },
    ];
    const draft = analysisSplitDraftComment("REQ-0241", {
      state: "draft",
      scope: [],
      exclusions: [],
      children,
    });
    expect(
      parseLatestAnalysisSplitDraft(
        [{ content: draft, created_at: "2026-12-22T10:00:00Z" }],
        "REQ-0241",
      )?.children[0]?.feature,
    ).toBe("工作过程可视化");

    const confirmed = analysisSplitComment("REQ-0241", {
      scope: ["列表导出"],
      exclusions: ["导入"],
      children,
    });
    expect(confirmed).toContain("分组：工作过程可视化");
    const recovered = parseLatestAnalysisSplitDraft(
      [{ content: confirmed, created_at: "2026-12-22T11:00:00Z" }],
      "REQ-0241",
    );
    expect(recovered).toMatchObject({
      state: "confirmed",
      scope: ["列表导出"],
      exclusions: ["导入"],
    });
    expect(recovered?.children).toEqual([
      {
        title: "阶段进度入口",
        feature: "工作过程可视化",
        scope: "任务阶段进度入口",
        exclusions: [],
        affectedQualityAttributes: ["功能性"],
        sources: ["MAT-001", "BIZ-001"],
        independentAcceptance: false,
        independentDelivery: false,
      },
    ]);
  });

  it("parses confirmed split records whose scope contains full-width parentheses or semicolons", () => {
    const content = [
      "/note",
      "<!-- analysis:split requirement=REQ-0241 confirmed=true -->",
      "",
      "L0→L1 拆分清单已由人工确认：",
      "",
      "- 范围：导出列表（含筛选）；仅当前项目",
      "- 排除项：无",
      "- L1 子项：",
      "  - 阶段进度入口（分组：工作过程可视化；范围：导出列表（含筛选）；仅当前项目；受影响质量属性：功能性、易用性；来源：MAT-001、BIZ-001）",
      "  - 日志按需展开（范围：日志（按需）展开；来源：MAT-001）",
    ].join("\n");
    const recovered = parseLatestAnalysisSplitDraft(
      [{ content, created_at: "2026-12-22T12:00:00Z" }],
      "REQ-0241",
    );
    expect(recovered).toMatchObject({
      state: "confirmed",
      scope: ["导出列表（含筛选）；仅当前项目"],
    });
    expect(recovered?.children).toEqual([
      {
        title: "阶段进度入口",
        feature: "工作过程可视化",
        scope: "导出列表（含筛选）；仅当前项目",
        exclusions: [],
        affectedQualityAttributes: ["功能性", "易用性"],
        sources: ["MAT-001", "BIZ-001"],
        independentAcceptance: false,
        independentDelivery: false,
      },
      {
        title: "日志按需展开",
        scope: "日志（按需）展开",
        exclusions: [],
        affectedQualityAttributes: [],
        sources: ["MAT-001"],
        independentAcceptance: false,
        independentDelivery: false,
      },
    ]);
  });

  it("keeps optional acceptance in draft snapshots but not in the confirmation record", () => {
    const children = [
      {
        title: "阶段进度入口",
        scope: "任务阶段进度入口",
        exclusions: [],
        affectedQualityAttributes: ["功能性"],
        sources: ["MAT-001"],
        independentAcceptance: true,
        independentDelivery: true,
        acceptance: "阶段进度入口可见并可展开",
      },
    ];
    const draft = analysisSplitDraftComment("REQ-0241", {
      state: "draft",
      scope: [],
      exclusions: [],
      children,
    });
    expect(
      parseLatestAnalysisSplitDraft(
        [{ content: draft, created_at: "2026-12-22T10:00:00Z" }],
        "REQ-0241",
      )?.children[0]?.acceptance,
    ).toBe("阶段进度入口可见并可展开");

    const confirmed = analysisSplitComment("REQ-0241", {
      scope: [],
      exclusions: [],
      children,
    });
    expect(confirmed).not.toContain("阶段进度入口可见并可展开");
    const parsed = parseLatestAnalysisSplitDraft(
      [{ content: confirmed, created_at: "2026-12-22T11:00:00Z" }],
      "REQ-0241",
    );
    expect(parsed?.children[0]?.acceptance).toBeUndefined();
  });
});

describe("MULT-290 source trace mention matching and split suggestion recovery", () => {
  const MENTION_CATALOG = parseDocsCatalog({
    project_id: "p1",
    project_name: "项目一",
    exists: true,
    tree: {
      root_folder: { id: "f-root", title: "项目知识库" },
      project_folder: { id: "f-project", title: "项目一" },
      folders: {
        materials: { id: "f-materials", title: "01 原始素材" },
        knowledge: { id: "f-knowledge", title: "02 业务知识" },
        stages: { id: "f-stages", title: "03 阶段文档" },
        archive: { id: "f-archive", title: "04 复盘归档" },
      },
    },
    materials: [
      {
        doc_id: "86aa9464-7527-42bc-8c3a-5f183f7eea89",
        doc_title: "MAT-003 互联网调研",
        material_id: "MAT-003",
        name: "互联网调研",
      },
    ],
    knowledge: [],
    stage_docs: [],
  })!;

  it("resolves the MULT-284 mention-wrapped material reference without manual edits", () => {
    const description = [
      "支持需求拆分。",
      "",
      "## 来源追溯",
      "",
      "- 来源：内部",
      "- 素材：MAT-003（[MAT-003 互联网调研：AI 原生研发全链路与 FDE 控制台对标](mention://doc/86aa9464-7527-42bc-8c3a-5f183f7eea89)）",
    ].join("\n");
    const pkg = buildAnalysisPackage({
      requirementId: "MULT-284",
      requirementTitle: "需求拆分",
      issueId: "issue-1",
      description,
      catalog: MENTION_CATALOG,
      comments: [],
    });
    expect(pkg.materials).toEqual([
      {
        id: "MAT-003",
        name: "互联网调研",
        docId: "86aa9464-7527-42bc-8c3a-5f183f7eea89",
        docTitle: "MAT-003 互联网调研",
        found: true,
      },
    ]);
    expect(pkg.gaps.some((gap) => gap.kind === "unknown_material")).toBe(false);
    const options = buildSplitSourceOptions(pkg, MENTION_CATALOG);
    expect(options.some((option) => option.id === "MAT-003")).toBe(true);
  });

  it("falls back to the mention docId when only a doc link is given", () => {
    const pkg = buildAnalysisPackage({
      requirementId: "MULT-284",
      requirementTitle: "需求拆分",
      issueId: "issue-1",
      description:
        "## 来源追溯\n\n- 素材：[互联网调研](mention://doc/86aa9464-7527-42bc-8c3a-5f183f7eea89)",
      catalog: MENTION_CATALOG,
      comments: [],
    });
    expect(pkg.materials[0]).toMatchObject({ id: "MAT-003", found: true });
    expect(pkg.gaps.some((gap) => gap.kind === "unknown_material")).toBe(false);
  });

  it("restores the latest persisted split suggestions and skips corrupt records", () => {
    const marker = splitSuggestionsComment("REQ-0241", "task-1", {
      splitSuggestions: [
        {
          title: "阶段进度入口",
          level: "L1",
          scope: "任务阶段进度入口",
          exclusions: [],
          independentAcceptance: true,
          independentDelivery: true,
          affectedQualityAttributes: ["功能性"],
          sources: ["MAT-003"],
        },
      ],
      splitProblems: ["拆分建议：L1「旧建议」缺少可追溯来源"],
    });
    expect(marker).toContain(
      "<!-- analysis:split-suggestions requirement=REQ-0241 version=1 sourceTask=task-1 -->",
    );
    const parsed = parseLatestSplitSuggestions(
      [
        {
          content: splitSuggestionsComment("REQ-0999", "task-0", {
            splitSuggestions: [],
            splitProblems: ["其他需求的问题"],
          }),
          created_at: "2026-12-27T10:00:00Z",
        },
        { content: marker, created_at: "2026-12-27T10:01:00Z" },
        {
          content:
            "/note\n<!-- analysis:split-suggestions requirement=REQ-0241 version=1 sourceTask=task-2 -->\n{not json",
          created_at: "2026-12-27T10:02:00Z",
        },
      ],
      "REQ-0241",
    );
    expect(parsed?.splitSuggestions.map((entry) => entry.title)).toEqual(["阶段进度入口"]);
    expect(parsed?.splitSuggestions[0]?.sources).toEqual(["MAT-003"]);
    expect(parsed?.splitProblems).toEqual(["拆分建议：L1「旧建议」缺少可追溯来源"]);

    const latest = parseLatestSplitSuggestions(
      [
        { content: marker, created_at: "2026-12-27T10:01:00Z" },
        {
          content: splitSuggestionsComment("REQ-0241", "task-3", {
            splitSuggestions: [],
            splitProblems: ["拆分建议：L1「新建议」引用了分析包中不存在的来源：MAT-999"],
          }),
          created_at: "2026-12-27T10:03:00Z",
        },
      ],
      "REQ-0241",
    );
    expect(latest?.splitSuggestions).toEqual([]);
    expect(latest?.splitProblems).toEqual([
      "拆分建议：L1「新建议」引用了分析包中不存在的来源：MAT-999",
    ]);
  });
});
