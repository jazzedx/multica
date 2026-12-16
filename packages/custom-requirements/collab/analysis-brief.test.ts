// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  analysisBriefFromSources,
  analysisGateChecklist,
  filterSpecItems,
  isAnalysisStep,
  parseSpecItems,
  specFilterCounts,
  specOutlineCounts,
  specTraceability,
  triggerPointFor,
} from "./analysis-brief";
import { createDefaultFlow } from "./template";
import { withScopeGate } from "./scope";
import type { FlowConfig, FlowStep } from "./contract";
import type { ResearchBrief } from "./research-brief";

function step(patch: Partial<FlowStep>): FlowStep {
  return {
    id: "custom",
    order: 1,
    title: "自定义步骤",
    summary: "",
    handler: null,
    role: null,
    expectedOutputs: [],
    assistants: [],
    ...patch,
  };
}

const SAMPLE_SPEC = `## 核心需求规格清单

### REQ-001 采购单多级金额路由审批
- 来源痛点：痛点 02 · 缺乏多级双签
- 优先级：P0
- 研发映射进度：100%
- 评审状态：已对齐
#### 业务规则与前置条件
- 金额超过 5 万元进入二级审批
- 审批人离职时转交上级

#### 业务验收标准
- 金额跨级时按最高金额路径路由
- 无审批人时给出明确提示

### REQ-002 供应商黑名单与资质自动校验
**来源**：痛点 01 资质审核滞后
**优先级**：P0
**状态**：待澄清
**业务规则**：
- 新建采购单必须校验供应商资质与黑名单
- 黑名单命中直接阻断
**验收标准**：
- 校验响应 ≤ 800ms

## 风险与非功能约束
- 这一条不属于 REQ-002 的验收标准
`;

describe("isAnalysisStep", () => {
  it("recognizes the product drafting step and the seeded analysis columns", () => {
    const flow = createDefaultFlow();
    expect(isAnalysisStep(flow.steps[1]!)).toBe(true); // PRD 草案
    expect(isAnalysisStep(flow.steps[0]!)).toBe(false); // 客户调研
    expect(isAnalysisStep(step({ id: "station_2", title: "产品分析" }))).toBe(true);
    expect(isAnalysisStep(step({ id: "station_3", title: "PRD 定稿" }))).toBe(true);
    expect(isAnalysisStep(step({ id: "station_4", title: "UED 设计" }))).toBe(true);
    expect(isAnalysisStep(step({ id: "custom", title: "UED 设计" }))).toBe(true);
    expect(isAnalysisStep(step({ id: "prd", title: "需求定稿" }))).toBe(true);
    expect(isAnalysisStep(step({ id: "custom", title: "需求分析" }))).toBe(true);
    expect(isAnalysisStep(step({ id: "arch", title: "架构设计" }))).toBe(false);
  });
});

describe("triggerPointFor", () => {
  it("finds the gate that releases PRD 定稿 and UED 设计 in the nine-station flow", () => {
    const config: FlowConfig = {
      steps: [
        step({ id: "station_1", order: 1, title: "需求调研" }),
        step({ id: "station_2", order: 2, title: "产品分析" }),
        step({ id: "station_3", order: 3, title: "PRD 定稿" }),
        step({ id: "station_4", order: 4, title: "UED 设计" }),
        step({ id: "station_5", order: 5, title: "架构与契约" }),
      ],
      gates: [
        { id: "gate_1", title: "G1 材料确认", summary: "", afterStep: "station_1", unlocks: ["station_2", "station_3", "station_4", "station_5"] },
        { id: "gate_2", title: "G2 范围确认", summary: "", afterStep: "station_2", unlocks: ["station_3", "station_4", "station_5"] },
        { id: "gate_3", title: "G3 PRD 确认", summary: "", afterStep: "station_3", unlocks: ["station_4", "station_5"] },
      ],
    };
    expect(triggerPointFor(config, /PRD/i)).toEqual({ stepTitle: "PRD 定稿", gateTitle: "G2 范围确认" });
    expect(triggerPointFor(config, /UED|交互/i)).toEqual({ stepTitle: "UED 设计", gateTitle: "G3 PRD 确认" });
    expect(triggerPointFor(config, /架构/)).toEqual({
      stepTitle: "架构与契约",
      gateTitle: "G3 PRD 确认",
    });
    expect(triggerPointFor(config, /发布复盘/)).toBeNull();
  });
});

describe("parseSpecItems", () => {
  it("parses REQ blocks, metadata, rules and acceptance criteria", () => {
    const items = parseSpecItems(SAMPLE_SPEC);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "REQ-001",
      title: "采购单多级金额路由审批",
      priority: "P0",
      source: "痛点 02 · 缺乏多级双签",
      mappingPercent: 100,
      status: "aligned",
      businessRules: ["金额超过 5 万元进入二级审批", "审批人离职时转交上级"],
      acceptanceCriteria: ["金额跨级时按最高金额路径路由", "无审批人时给出明确提示"],
    });
    expect(items[1]).toMatchObject({
      id: "REQ-002",
      title: "供应商黑名单与资质自动校验",
      priority: "P0",
      source: "痛点 01 资质审核滞后",
      mappingPercent: null,
      status: "clarifying",
      businessRules: ["新建采购单必须校验供应商资质与黑名单", "黑名单命中直接阻断"],
      acceptanceCriteria: ["校验响应 ≤ 800ms"],
    });
  });

  it("stops an item at a peer heading so later sections do not leak in", () => {
    const [item] = parseSpecItems(SAMPLE_SPEC);
    expect(item!.acceptanceCriteria).not.toContain("这一条不属于 REQ-002 的验收标准");
  });

  it("derives status when the spec states none", () => {
    const [complete] = parseSpecItems(
      "### REQ-010 完整条目\n#### 业务规则\n- 规则一\n#### 验收标准\n- 验收一",
    );
    expect(complete!.status).toBe("review");
    const [incomplete] = parseSpecItems("### REQ-011 缺验收\n#### 业务规则\n- 规则一");
    expect(incomplete!.status).toBe("draft");
  });

  it("normalises ids, keeps the first duplicate and returns empty without REQ blocks", () => {
    const items = parseSpecItems(
      "### req-001 小写编号\n- 优先级：P1\n### REQ-001 重复编号\n- 优先级：P2",
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "REQ-001", priority: "P1" });
    expect(parseSpecItems("## 背景\n普通正文")).toEqual([]);
    expect(parseSpecItems(null)).toEqual([]);
    expect(parseSpecItems("")).toEqual([]);
  });
});

describe("analysisBriefFromSources", () => {
  it("prefers the PRD document and falls back to the requirement body", () => {
    expect(
      analysisBriefFromSources({ prdContent: SAMPLE_SPEC, issueDescription: "### REQ-003 正文条目" }).items.map(
        (item) => item.id,
      ),
    ).toEqual(["REQ-001", "REQ-002"]);
    expect(
      analysisBriefFromSources({ prdContent: "## PRD\n暂无条目", issueDescription: "### REQ-003 正文条目" }).items.map(
        (item) => item.id,
      ),
    ).toEqual(["REQ-003"]);
    expect(analysisBriefFromSources({}).items).toEqual([]);
  });
});

describe("filters, outline and traceability", () => {
  const items = parseSpecItems(SAMPLE_SPEC);

  it("counts and filters items", () => {
    expect(specFilterCounts(items)).toEqual({ all: 2, p0: 2, clarifying: 1 });
    expect(filterSpecItems(items, "all").map((item) => item.id)).toEqual(["REQ-001", "REQ-002"]);
    expect(filterSpecItems(items, "clarifying").map((item) => item.id)).toEqual(["REQ-002"]);
    expect(specOutlineCounts(items)).toEqual({
      items: 2,
      clarifying: 1,
      missingRules: 0,
      missingAcceptance: 0,
      missingSource: 0,
    });
  });

  it("reports unsourced items and uncovered research pain points", () => {
    const research: Pick<ResearchBrief, "painPoints"> = {
      painPoints: [
        { id: "p1", title: "资质审核滞后", priority: "P0", impacts: [], source: null },
        { id: "p2", title: "缺乏多级双签", priority: "P0", impacts: [], source: null },
        { id: "p3", title: "异常库存报警", priority: "P1", impacts: [], source: null },
      ],
    };
    const report = specTraceability(
      [...items, { ...items[0]!, id: "REQ-009", source: null }],
      research,
    );
    expect(report.unsourced.map((item) => item.id)).toEqual(["REQ-009"]);
    expect(report.uncoveredPainPoints.map((point) => point.id)).toEqual(["p3"]);
  });
});

describe("analysisGateChecklist", () => {
  const config = withScopeGate(
    createDefaultFlow({
      prd: { kind: "agent", id: "a-prd" },
      designer: { kind: "agent", id: "a-design" },
    }),
  );
  const items = parseSpecItems(SAMPLE_SPEC);

  it("lists missing product artifacts and spec gaps for the scope gate", () => {
    const problems = analysisGateChecklist({ config, gateId: "scope", artifacts: [], items });
    expect(problems).toContain("还没有在根需求项登记 PRD 产物（挂在「PRD 草案」步骤下）");
    expect(problems).toContain("还没有在根需求项登记 UED 产物（挂在「PRD 草案」步骤下）");
    expect(problems).toContain("还有 1 条需求待澄清");
    expect(problems).not.toContain("还有 0 条需求待澄清");
  });

  it("keeps only item gaps for a non-scope gate and skips item gaps when nothing parsed", () => {
    expect(analysisGateChecklist({ config, gateId: "materials", artifacts: [], items })).toEqual([
      "还有 1 条需求待澄清",
    ]);
    expect(analysisGateChecklist({ config, gateId: "scope", artifacts: [], items: [] })).toEqual([
      "还没有在根需求项登记 PRD 产物（挂在「PRD 草案」步骤下）",
      "还没有在根需求项登记 UED 产物（挂在「PRD 草案」步骤下）",
    ]);
  });
});
