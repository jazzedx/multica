import { describe, expect, it } from "vitest";
import {
  LIGHTWEIGHT_DESIGN_TEMPLATE,
  REQUIRED_NFRS,
  analysisGateAllowed,
  channelWorkflowName,
  g2SplitProblems,
  lightweightDesignProblems,
  planGateSync,
  selectChannel,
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
