// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { RunFacts } from "./contract";
import { projectCollabGraph } from "./projection";
import { createDefaultFlow } from "./template";
import { withScopeGate } from "./scope";
import { initialWorkbenchState, type WorkbenchState } from "./workbench-state";
import { CollabWorkbench } from "./workbench";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";
import { analysisBriefFromSources, EMPTY_ANALYSIS_BRIEF } from "./analysis-brief";
import type { ResearchBrief } from "./research-brief";

vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

const directory: WorkbenchDirectory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
    { id: "a-design", name: "Designer-A" },
  ],
  members: [{ id: "u1", name: "张三" }],
  squads: [
    {
      id: "sq-a",
      name: "需求小队",
      leaderId: "a-lead",
      members: [
        { kind: "agent", id: "a-prd", role: "PRD" },
        { kind: "agent", id: "a-design", role: "交互设计" },
      ],
    },
  ],
};

const SPEC_MARKDOWN = `## 核心需求规格清单

### REQ-001 采购单多级金额路由审批
- 来源痛点：痛点 02 · 缺乏多级双签
- 优先级：P0
- 研发映射进度：100%
- 评审状态：已对齐
#### 业务规则与前置条件
- 金额超过 5 万元进入二级审批
#### 业务验收标准
- 金额跨级时按最高金额路径路由

### REQ-002 供应商黑名单与资质自动校验
**来源**：痛点 01 资质审核滞后
**优先级**：P0
**状态**：待澄清
**业务规则**：
- 黑名单命中直接阻断
**验收标准**：
- 校验响应 ≤ 800ms
`;

const RESEARCH: ResearchBrief = {
  painPoints: [
    { id: "p1", title: "资质审核滞后", priority: "P0", impacts: [], source: null },
    { id: "p2", title: "缺乏多级双签", priority: "P0", impacts: [], source: null },
    { id: "p3", title: "异常库存报警", priority: "P1", impacts: [], source: null },
  ],
  flowNodes: [],
  questions: [
    { id: "Q1", text: "黑名单校验是否需要对接外部工商 API？", blocking: true, priority: "P0", suggestion: null, source: null },
  ],
};

function configWithHandlers(scope = false) {
  const flow = createDefaultFlow({
    member: { kind: "member", id: "u1" },
    prd: { kind: "agent", id: "a-prd" },
    designer: { kind: "agent", id: "a-design" },
  });
  return scope ? withScopeGate(flow) : flow;
}

function facts(): RunFacts {
  return {
    currentStep: "prd",
    approvedGates: ["materials"],
    acceptedSteps: ["research"],
    tasks: [],
    returns: [],
    artifacts: [
      { step: "prd", title: "PRD 草案", docId: "d-prd", kind: "prd" },
      { step: "prd", title: "UED 草案", docId: "d-ued", kind: "ued" },
    ],
  };
}

function snapshot(scope = false, runFacts: RunFacts = facts()): WorkbenchSnapshot {
  return {
    config: configWithHandlers(scope),
    squad: {
      roles: {
        leader: { kind: "agent", id: "a-lead" },
        prd: { kind: "agent", id: "a-prd" },
        designer: { kind: "agent", id: "a-design" },
        member: { kind: "member", id: "u1" },
      },
      squad: { kind: "squad", id: "sq-a" },
      humanInSquad: true,
      unbound: [],
    },
    squadLeaders: { "sq-a": "a-lead" },
    facts: runFacts,
    handoffs: [],
    taskLinks: {},
    docHref: (docId) => (docId ? `/doc/${docId}` : null),
  };
}

function stateFor(stepId: string, scope = false): WorkbenchState {
  return {
    ...initialWorkbenchState({
      config: configWithHandlers(scope),
      position: { currentStep: "prd", approvedGates: ["materials"] },
      rootIssueId: "root-uuid",
      rootIssueKey: "MULT-40",
    }),
    selection: { kind: "step", id: stepId },
  };
}

function renderAnalysis(extra: {
  stepId?: string;
  scope?: boolean;
  analysis?: ReturnType<typeof analysisBriefFromSources>;
  prd?: { id: string; title: string; href: string } | null;
  ued?: { id: string; title: string; href: string } | null;
  onAdoptComment?: () => Promise<"updated" | "unchanged">;
  comments?: { id: string; author: string; at: string | null; text: string }[];
} = {}) {
  const source = snapshot(extra.scope ?? false);
  const state = stateFor(extra.stepId ?? "prd", extra.scope ?? false);
  return renderToStaticMarkup(
    <CollabWorkbench
      state={state}
      graph={projectCollabGraph(source)}
      snapshot={source}
      directory={directory}
      comments={
        extra.comments ?? [
          { id: "c1", author: "研发Lead", at: "10:40", text: "黑名单校验建议异步补充规则。" },
        ]
      }
      dispatch={() => {}}
      research={RESEARCH}
      analysis={extra.analysis ?? analysisBriefFromSources({ prdContent: SPEC_MARKDOWN })}
      prd={extra.prd === undefined ? { id: "d-prd", title: "采购 PRD", href: "/doc/d-prd" } : extra.prd}
      ued={
        extra.ued === undefined
          ? { id: "d-ued", title: "采购 UED 交互稿", href: "/doc/d-ued" }
          : extra.ued
      }
      onAdoptComment={extra.onAdoptComment}
    />,
  );
}

describe("AnalysisWorkspace", () => {
  it("renders the parsed spec, selected item detail and adopt actions for the product step", () => {
    const markup = renderAnalysis({ onAdoptComment: async () => "updated" });
    expect(markup).toContain("结构化需求规格书");
    expect(markup).toContain("REQ-001");
    expect(markup).toContain("采购单多级金额路由审批");
    expect(markup).toContain("业务规则与前置条件");
    expect(markup).toContain("金额超过 5 万元进入二级审批");
    expect(markup).toContain("业务验收标准");
    expect(markup).toContain("打开关联 PRD 文档");
    expect(markup).toContain("采购 PRD");
    expect(markup).toContain("调研输入与规格大纲");
    expect(markup).toContain("协同评审");
    expect(markup).toContain("采纳并写入 PRD");
    expect(markup).toContain("采纳并写入 UED");
    expect(markup).toContain("采纳并写入 Issue");
    expect(markup).toContain("UI 交互线框图与 UED 协同稿");
    expect(markup).toContain("打开关联 UED 文档");
    expect(markup).toContain("采购 UED 交互稿");
    expect(markup).toContain("1 个调研痛点未被需求覆盖");
    expect(markup).toContain("黑名单校验建议异步补充规则。");
  });

  it("omits adopt actions when no writer is supplied and explains the missing PRD", () => {
    const readOnly = renderAnalysis();
    expect(readOnly).not.toContain("采纳并写入");
    const withoutPrd = renderAnalysis({ prd: null, onAdoptComment: async () => "updated" });
    expect(withoutPrd).toContain("采纳并写入 Issue");
    expect(withoutPrd).not.toContain("采纳并写入 PRD");
    expect(withoutPrd).toContain("未关联 PRD 文档，只能写入需求 Issue。");
    expect(withoutPrd).toContain("未关联 PRD 文档");
  });

  it("shows the UED wireframe slot timing when the UED is not registered yet", () => {
    const markup = renderAnalysis({ ued: null });
    expect(markup).toContain("UI 交互线框图与 UED 协同稿");
    expect(markup).toContain("未关联 UED 文档");
    expect(markup).toContain("「交互草案」在「材料确认」通过后触发");
    expect(markup).not.toContain("采纳并写入 UED");
  });

  it("shows an honest empty state when no REQ items are parsed", () => {
    const markup = renderAnalysis({ analysis: EMPTY_ANALYSIS_BRIEF });
    expect(markup).toContain("还没有结构化的需求规格");
    expect(markup).not.toContain("<table");
    expect(markup).not.toContain("采购单多级金额路由审批");
    expect(markup).not.toContain("追溯缺口");
  });

  it("shows the gate form and readiness checklist for the scope gate", () => {
    const markup = renderAnalysis({ scope: true });
    expect(markup).toContain("规格与范围门禁");
    expect(markup).toContain("门禁就绪清单");
    expect(markup).toContain("还有 1 条需求待澄清");
  });

  it("lists missing product artifacts in the checklist", () => {
    const source = snapshot(false, {
      currentStep: "prd",
      approvedGates: ["materials"],
      acceptedSteps: [],
      tasks: [],
      returns: [],
      artifacts: [],
    });
    const scoped = snapshot(true, source.facts);
    const markup = renderToStaticMarkup(
      <CollabWorkbench
        state={stateFor("prd", true)}
        graph={projectCollabGraph(scoped)}
        snapshot={scoped}
        directory={directory}
        comments={[]}
        dispatch={() => {}}
        research={RESEARCH}
        analysis={analysisBriefFromSources({ prdContent: SPEC_MARKDOWN })}
      />,
    );
    expect(markup).toContain("还没有在根需求项登记 PRD 产物（挂在「PRD 草案」步骤下）");
    expect(markup).toContain("还没有在根需求项登记 UED 产物（挂在「PRD 草案」步骤下）");
  });

  it("leaves the research station and other steps on their own workspaces", () => {
    const researchMarkup = renderAnalysis({ stepId: "research" });
    expect(researchMarkup).toContain("调研素材投喂箱");
    expect(researchMarkup).not.toContain("结构化需求规格书");

    const generalMarkup = renderAnalysis({ stepId: "ui_draft" });
    expect(generalMarkup).not.toContain("结构化需求规格书");
  });

  it("opens the shared analysis workspace for the UED design station", () => {
    const base = configWithHandlers();
    const config = {
      ...base,
      steps: base.steps.map((step) =>
        step.id === "ui_draft" ? { ...step, title: "UED 设计" } : step,
      ),
    };
    const source = { ...snapshot(), config };
    const state: WorkbenchState = {
      ...initialWorkbenchState({
        config,
        position: { currentStep: "prd", approvedGates: ["materials"] },
        rootIssueId: "root-uuid",
        rootIssueKey: "MULT-40",
      }),
      selection: { kind: "step", id: "ui_draft" },
    };
    const markup = renderToStaticMarkup(
      <CollabWorkbench
        state={state}
        graph={projectCollabGraph(source)}
        snapshot={source}
        directory={directory}
        comments={[]}
        dispatch={() => {}}
        research={RESEARCH}
        analysis={analysisBriefFromSources({ prdContent: SPEC_MARKDOWN })}
        prd={{ id: "d-prd", title: "采购 PRD", href: "/doc/d-prd" }}
        ued={{ id: "d-ued", title: "采购 UED 交互稿", href: "/doc/d-ued" }}
      />,
    );
    expect(markup).toContain("结构化需求规格书");
    expect(markup).toContain("UI 交互线框图与 UED 协同稿");
    expect(markup).toContain("打开关联 UED 文档");
    expect(markup).toContain("采购 UED 交互稿");
  });

  it("folds adjacent analysis stations into one chain card with phase tabs", () => {
    const base = configWithHandlers();
    const config = {
      ...base,
      steps: [
        base.steps[0]!,
        { ...base.steps[1]!, id: "station_2", title: "产品分析", order: 2 },
        { ...base.steps[1]!, id: "station_3", title: "PRD 定稿", order: 3 },
        { ...base.steps[2]!, id: "station_4", title: "UED 设计", order: 4 },
        { ...base.steps[2]!, id: "station_5", title: "架构与契约", order: 5 },
      ],
      gates: [],
    };
    const source = { ...snapshot(), config };
    const state: WorkbenchState = {
      ...initialWorkbenchState({
        config,
        position: { currentStep: "station_2", approvedGates: [] },
        rootIssueId: "root-uuid",
        rootIssueKey: "MULT-40",
      }),
      selection: { kind: "step", id: "station_2" },
    };
    const markup = renderToStaticMarkup(
      <CollabWorkbench
        state={state}
        graph={projectCollabGraph(source)}
        snapshot={source}
        directory={directory}
        comments={[]}
        dispatch={() => {}}
        research={RESEARCH}
        analysis={analysisBriefFromSources({ prdContent: SPEC_MARKDOWN })}
      />,
    );
    expect(markup).toContain("第 2 步，需求分析");
    expect(markup).not.toContain("第 3 步，PRD 定稿");
    expect(markup).not.toContain("第 4 步，UED 设计");
    expect(markup).toContain("第 3 步，架构与契约");
    expect(markup).not.toContain("第 5 步，架构与契约");
    expect(markup).toContain("需求分析阶段");
  });
});
