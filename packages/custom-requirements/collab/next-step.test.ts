import { describe, expect, it } from "vitest";
import { buildNextStepGuide, type NextStepInput } from "./next-step";
import type { StageBadgeStatus, StageViewId, StageViewState } from "./stage-view";

function stage(
  id: StageViewId,
  order: number,
  title: string,
  status: StageBadgeStatus,
  handlerLabel = "Mika",
): StageViewState {
  return {
    id,
    order,
    title,
    expected: [],
    stepIds: [`step_${order}`],
    gateIds: [],
    handler: { kind: "agent", label: handlerLabel, handler: null },
    status,
    statusLabel:
      status === "done"
        ? "完成"
        : status === "in_progress"
          ? "进行中"
          : status === "pending_review"
            ? "待审核"
            : status === "returned"
              ? "已打回"
              : "未开始",
  };
}

function stages(overrides: Partial<StageViewState> & { id: StageViewId }): StageViewState[] {
  const base: StageViewState[] = [
    stage("analysis", 1, "需求分析/拆分", "done", "Mika"),
    stage("design", 2, "开发方案设计", "in_progress", "Architect（智能体）"),
    stage("develop", 3, "开发", "not_started", "Engineer（智能体）"),
    stage("test", 4, "业务测试", "not_started", "Tester（智能体）"),
    stage("review", 5, "人工审核", "not_started", "张三（人员）"),
    stage("release", 6, "打回或者合并上线", "not_started", "Releaser（智能体）"),
    stage("retro", 7, "复盘", "not_started", "Archivist（智能体）"),
  ];
  return base.map((entry) => (entry.id === overrides.id ? { ...entry, ...overrides } : entry));
}

function input(patch: Partial<NextStepInput> = {}): NextStepInput {
  const viewStages = patch.viewStages ?? stages({ id: "design" });
  return {
    viewStages,
    currentViewId: "design",
    hasAnalysis: true,
    analysisConfirmed: true,
    handedOff: true,
    handoffBusy: false,
    handoffBlocked: false,
    handoffTargetLabel: "Architect（智能体）",
    requirement: { identifier: "MULT-167", title: "文档工作台太抽象" },
    reviewProductCount: 3,
    reviewSubmitter: "Tester（智能体）",
    reviewStageCount: 4,
    canAnalyze: true,
    ...patch,
  };
}

describe("buildNextStepGuide", () => {
  it("需求分析阶段未产出时引导让 Mika 分析并禁用不可用状态", () => {
    const viewStages = stages({ id: "analysis", status: "in_progress" });
    const guide = buildNextStepGuide(
      input({ viewStages, currentViewId: "analysis", hasAnalysis: false, analysisConfirmed: false, handedOff: false }),
    );
    expect(guide?.stageId).toBe("analysis");
    expect(guide?.action).toEqual({ label: "让 Mika 分析需求", kind: "analyze" });
    expect(guide?.guidance).toContain("Mika");
    expect(guide?.owner).toBe("Mika");

    const disabled = buildNextStepGuide(
      input({
        viewStages,
        currentViewId: "analysis",
        hasAnalysis: false,
        analysisConfirmed: false,
        handedOff: false,
        canAnalyze: false,
      }),
    );
    expect(disabled?.action.disabled).toBe(true);
  });

  it("已有分析结果未确认时引导查看分析结果，已确认未交接时引导交给小队", () => {
    const viewStages = stages({ id: "analysis", status: "in_progress" });
    const review = buildNextStepGuide(
      input({ viewStages, currentViewId: "analysis", hasAnalysis: true, analysisConfirmed: false, handedOff: false }),
    );
    expect(review?.action).toEqual({ label: "查看分析结果", kind: "view-analysis" });
    expect(review?.guidance).toContain("确认");

    const handoff = buildNextStepGuide(
      input({
        viewStages,
        currentViewId: "analysis",
        hasAnalysis: true,
        analysisConfirmed: true,
        handedOff: false,
        handoffBlocked: true,
      }),
    );
    expect(handoff?.action.kind).toBe("handoff");
    expect(handoff?.action.label).toBe("交给小队");
    expect(handoff?.action.disabled).toBe(true);
    expect(handoff?.guidance).toContain("Architect（智能体）");

    const handedOff = buildNextStepGuide(
      input({ viewStages, currentViewId: "analysis", hasAnalysis: true, analysisConfirmed: true, handedOff: true }),
    );
    expect(handedOff?.action).toEqual({ label: "查看分析结果", kind: "view-analysis" });
  });

  it("流程未启动时仍指向第一步，不伪造已进行的阶段", () => {
    const viewStages = stages({ id: "analysis", status: "not_started" }).map((entry) => ({
      ...entry,
      status: "not_started" as const,
    }));
    const guide = buildNextStepGuide(
      input({ viewStages, currentViewId: null, hasAnalysis: false, analysisConfirmed: false, handedOff: false }),
    );
    expect(guide?.stageId).toBe("analysis");
    expect(guide?.action.kind).toBe("analyze");
    expect(guide?.guidance).toContain("还没正式开始");
  });

  it("人工审核阶段说明审核对象、提交人、产物数量并给出开始人工审核入口", () => {
    const viewStages = stages({ id: "review", status: "pending_review" });
    const guide = buildNextStepGuide(
      input({
        viewStages,
        currentViewId: "review",
        requirement: { identifier: "MULT-167", title: "文档工作台太抽象" },
        reviewProductCount: 3,
        reviewSubmitter: "Tester（智能体）",
      }),
    );
    expect(guide?.stageId).toBe("review");
    expect(guide?.action).toEqual({ label: "开始人工审核", kind: "start-review" });
    expect(guide?.owner).toBe("张三（人员）");
    expect(guide?.guidance).toContain("MULT-167");
    expect(guide?.guidance).toContain("文档工作台太抽象");
    expect(guide?.guidance).toContain("Tester（智能体）");
    expect(guide?.guidance).toContain("3 项产物");
  });

  it("审核通过或处于其他阶段时给出查看阶段产物的入口", () => {
    const reviewDone = buildNextStepGuide(
      input({ viewStages: stages({ id: "review", status: "done" }), currentViewId: "review" }),
    );
    expect(reviewDone?.action).toEqual({ label: "查看阶段产物", kind: "view-products" });
    expect(reviewDone?.guidance).toContain("审核已通过");

    const develop = buildNextStepGuide(input());
    expect(develop?.stageId).toBe("design");
    expect(develop?.action).toEqual({ label: "查看阶段产物", kind: "view-products" });
    expect(develop?.guidance).toContain("Architect（智能体）");

    const allDone = buildNextStepGuide(
      input({
        viewStages: stages({ id: "retro", status: "done" }).map((entry) => ({ ...entry, status: "done" as const })),
        currentViewId: null,
      }),
    );
    expect(allDone?.stageId).toBe("retro");
    expect(allDone?.guidance).toContain("全部阶段已完成");
    expect(allDone?.action.kind).toBe("view-products");
  });
});
