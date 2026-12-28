import { describe, expect, it } from "vitest";
import {
  LIGHTWEIGHT_DESIGN_TEMPLATE,
  REQUIRED_NFRS,
  analysisGateAllowed,
  channelWorkflowName,
  g2SplitProblems,
  lightweightDesignProblems,
  listTextValues,
  parseSplitChildrenResult,
  parseSplitSuggestions,
  planGateSync,
  selectChannel,
  splitDraftFromSuggestions,
  splitDraftIssues,
  splitDraftPayload,
  splitDraftProblems,
  splitProblems,
} from "./split-model";

const validChildren = [
  {
    title: "按审批状态筛选并导出订单",
    level: "L1",
    independentAcceptance: true,
    independentDelivery: true,
    affectedQualityAttributes: ["性能效率", "信息安全性"],
  },
  {
    title: "导出结果分页下载",
    level: "L1",
    independentAcceptance: true,
    independentDelivery: true,
    affectedQualityAttributes: ["易用性"],
  },
];

describe("L0→L1 split rules", () => {
  it("validates a vertical INVEST split with inherited NFR attributes", () => {
    const input = {
      rootLevel: "L0",
      scope: "订单导出支持按审批状态筛选",
      exclusions: ["不包含财务对账导出"],
      nfrs: [...REQUIRED_NFRS],
      children: validChildren,
    };
    expect(splitProblems(input)).toEqual([]);
    expect(g2SplitProblems(input, { splitListConfirmed: true, investChecked: true })).toEqual([]);
  });

  it("rejects technical layer splits and missing signoff items", () => {
    const problems = g2SplitProblems(
      {
        rootLevel: "L0",
        scope: "订单导出",
        exclusions: [],
        nfrs: ["功能性"],
        children: [
          {
            title: "订单导出后端接口",
            level: "L1",
            independentAcceptance: true,
            independentDelivery: false,
            technicalLayer: "后端",
          },
        ],
      },
      {},
    );
    const joined = problems.join("|");
    for (const want of ["排除项", "NFR", "INVEST", "技术层", "签认拆分清单", "受影响质量属性"]) {
      expect(joined).toContain(want);
    }
  });
});

describe("MULT-159 split suggestions, editable G2 drafts and batch create payload", () => {
  it("parses assistant split suggestions and drops unusable entries", () => {
    const suggestions = parseSplitSuggestions([
      {
        title: " 按审批状态筛选并导出订单 ",
        level: "L1",
        scope: "按审批状态筛选并导出一页订单",
        exclusions: ["不包含对账导出", " "],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: ["性能效率", "性能效率", "信息安全性"],
        sources: ["MAT-001", "BR-001"],
        investNote: "可独立验收、可独立交付",
      },
      { title: "  ", level: "L1" },
      {
        title: "导出结果分页下载",
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: ["易用性"],
        sources: ["BR-001"],
      },
      "bad",
    ]);
    expect(suggestions).toHaveLength(2);
    expect(suggestions[0]).toEqual({
      title: "按审批状态筛选并导出订单",
      level: "L1",
      scope: "按审批状态筛选并导出一页订单",
      exclusions: ["不包含对账导出"],
      independentAcceptance: true,
      independentDelivery: true,
      affectedQualityAttributes: ["性能效率", "信息安全性"],
      sources: ["MAT-001", "BR-001"],
      investNote: "可独立验收、可独立交付",
    });
    expect(suggestions[1]?.level).toBe("L1");
  });

  it("keeps the optional Feature label of a split suggestion for the split artifact", () => {
    const suggestions = parseSplitSuggestions([
      { title: "阶段进度入口", level: "L1", feature: " 工作过程可视化 " },
      { title: "待介入标签", featureTitle: "人工介入高亮" },
      { title: "对比表", level: "L1" },
    ]);
    expect(suggestions.map((item) => item.feature)).toEqual([
      "工作过程可视化",
      "人工介入高亮",
      undefined,
    ]);
  });

  it("keeps optional acceptance of split suggestions and omits blank values", () => {
    const suggestions = parseSplitSuggestions([
      { title: "对比表", acceptance: " 展示推荐理由 " },
      { title: "标签" },
      { title: "空口径", acceptance: "  " },
    ]);
    expect(suggestions[0]?.acceptance).toBe("展示推荐理由");
    expect("acceptance" in (suggestions[1] ?? {})).toBe(false);
    expect("acceptance" in (suggestions[2] ?? {})).toBe(false);
  });

  it("builds editable drafts and validates them with the shared split rules", () => {
    const drafts = splitDraftFromSuggestions([
      {
        title: "按审批状态筛选并导出订单",
        level: "L1",
        scope: "按审批状态筛选导出",
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: ["性能效率", "信息安全性"],
        sources: ["MAT-001", "BR-001"],
      },
      {
        title: "导出结果分页下载",
        level: "L1",
        scope: "导出文件分页下载",
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: ["易用性"],
        sources: ["BR-001"],
      },
    ]);
    expect(splitDraftProblems(["列表导出"], ["导入"], drafts)).toEqual([]);
    expect(splitDraftPayload(drafts)).toEqual([
      {
        title: "按审批状态筛选并导出订单",
        level: "L1",
        scope: "按审批状态筛选导出",
        exclusions: [],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: ["性能效率", "信息安全性"],
        sources: ["MAT-001", "BR-001"],
      },
      {
        title: "导出结果分页下载",
        level: "L1",
        scope: "导出文件分页下载",
        exclusions: [],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: ["易用性"],
        sources: ["BR-001"],
      },
    ]);
    const broken = drafts.map((child, index) =>
      index === 0
        ? { ...child, sources: [], technicalLayer: "后端" }
        : { ...child, title: drafts[0]!.title, affectedQualityAttributes: [] },
    );
    const problems = splitDraftProblems(["列表导出"], ["导入"], broken).join("|");
    for (const want of ["禁止按技术层拆分", "缺少可追溯来源", "重复标题", "受影响质量属性"]) {
      expect(problems).toContain(want);
    }
    expect(splitDraftProblems([], [], [])).toEqual(["拆分清单至少需要 1 个 L1 子项"]);
  });

  it("splits list text inputs and dedupes values", () => {
    expect(listTextValues("性能效率、信息安全性, 易用性\n性能效率")).toEqual([
      "性能效率",
      "信息安全性",
      "易用性",
    ]);
  });

  it("parses the batch create response and rejects malformed shapes", () => {
    expect(
      parseSplitChildrenResult({
        issueId: "issue-1",
        created: [{ id: "c1", title: "L1 A", status: "gate_2" }],
        existing: [{ id: "e1", title: "L1 B", status: "backlog" }, { title: "no id" }],
        problems: [],
      }),
    ).toEqual({
      issueId: "issue-1",
      created: [{ id: "c1", title: "L1 A", status: "gate_2" }],
      existing: [{ id: "e1", title: "L1 B", status: "backlog" }],
    });
    expect(parseSplitChildrenResult(null)).toBeNull();
    expect(parseSplitChildrenResult({ created: [] })).toBeNull();
  });
});

describe("channel selection and gate status sync", () => {
  it("selects lightweight by type or label", () => {
    expect(selectChannel("轻量", [])).toBe("lightweight");
    expect(selectChannel("标准", ["轻量"])).toBe("lightweight");
    expect(selectChannel("标准", ["需求"])).toBe("standard");
    expect(channelWorkflowName("lightweight")).toBe("轻量研发通道");
  });

  it("lightweight keeps only merged gate_4 and skips G2/G5", () => {
    expect(analysisGateAllowed("轻量", "gate_2")).toBe(false);
    expect(analysisGateAllowed("轻量", "gate_4")).toBe(true);
    expect(analysisGateAllowed("轻量", "gate_5")).toBe(false);
    expect(planGateSync("轻量", "gate_4", { id: "root" }, [{ id: "l1", level: "L1" }])).toEqual([
      { id: "root", status: "station_7" },
      { id: "l1", status: "station_7" },
    ]);
  });

  it("standard gates advance root/L1 and G5 hands L1 to station_6", () => {
    expect(planGateSync("标准", "gate_3", { id: "root" }, [{ id: "l1", level: "L1" }, { id: "l2", level: "L2" }])).toEqual([
      { id: "root", status: "gate_3" },
      { id: "l1", status: "gate_3" },
    ]);
    expect(planGateSync("标准", "gate_5", { id: "root" }, [{ id: "l1", level: "L1" }])).toEqual([
      { id: "root", status: "gate_5" },
      { id: "l1", status: "station_6" },
    ]);
  });

  it("checks the merged lightweight design template", () => {
    expect(LIGHTWEIGHT_DESIGN_TEMPLATE).toContain("关键状态");
    expect(LIGHTWEIGHT_DESIGN_TEMPLATE).toContain("契约字段");
    const filled = LIGHTWEIGHT_DESIGN_TEMPLATE.replace(
      "- 契约字段：\n  - 字段名 | 控件类型 | 校验约束 | 来源知识条目",
      "- 契约字段：\n  - 导出范围 | 下拉选择 | 必填；选项：全部、已审批",
    );
    expect(lightweightDesignProblems(filled)).toEqual([]);
    expect(lightweightDesignProblems("## REQ-001 列表导出\n- 验收标准：无").length).toBeGreaterThan(0);
  });
});

describe("MULT-239 structured split draft issues", () => {
  const manualChild = {
    title: "按状态筛选导出订单",
    scope: "已审批订单筛选与导出",
    exclusions: ["不加定时任务"],
    affectedQualityAttributes: ["性能效率"],
    sources: ["MAT-001"],
    independentAcceptance: true,
    independentDelivery: true,
  };

  it("accepts a manually added L1 with a selected source", () => {
    expect(splitDraftIssues(["列表导出"], ["导入"], [manualChild])).toEqual([]);
    expect(splitDraftProblems(["列表导出"], ["导入"], [manualChild])).toEqual([]);
  });

  it("points an empty source issue at the child's source picker", () => {
    const issues = splitDraftIssues(["列表导出"], ["导入"], [{ ...manualChild, sources: [] }]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "sources_missing",
      childIndex: 0,
      field: "sources",
      target: "split-child-0-sources",
    });
    expect(issues[0]?.message).toBe("L1「按状态筛选导出订单」缺少可追溯来源（素材/知识条目 ID）");
    expect(splitDraftProblems(["列表导出"], ["导入"], [{ ...manualChild, sources: [] }])).toEqual([
      issues[0]?.message,
    ]);
  });

  it("locates title, INVEST, technical-layer and attribute issues per child", () => {
    const issues = splitDraftIssues(
      [],
      [],
      [
        {
          ...manualChild,
          title: "",
        },
        {
          ...manualChild,
          title: "前端导出组件",
          affectedQualityAttributes: [],
          independentAcceptance: false,
        },
      ],
    );
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain("scope_missing");
    expect(codes).toContain("exclusions_missing");
    expect(codes).toContain("title_empty");
    expect(codes).toContain("technical_layer");
    expect(codes).toContain("attributes_missing");
    expect(codes).toContain("invest_failed");
    const technical = issues.find((issue) => issue.code === "technical_layer");
    expect(technical).toMatchObject({ childIndex: 1, field: "scope", target: "split-child-1-scope" });
  });
});
