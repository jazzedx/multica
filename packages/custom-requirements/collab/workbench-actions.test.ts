import { describe, expect, it } from "vitest";
import { createDefaultFlow } from "./template";
import { withScopeGate } from "./scope";
import { projectCollabGraph } from "./projection";
import { flowFromWorkflow } from "./workflow";
import { primaryActionFor, type PrimaryActionInput } from "./workbench-actions";
import type { FlowConfig, RunFacts, RunTaskFact } from "./contract";
import type { Gatekeeper } from "./materials";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

const directory: WorkbenchDirectory = {
  agents: [
    { id: "a-prd", name: "PM-A" },
    { id: "a-design", name: "Designer-A" },
  ],
  members: [{ id: "u1", name: "张三", userId: "user-u1" }],
  squads: [],
};

function snapshotOf(config: FlowConfig, facts: Partial<RunFacts> = {}): WorkbenchSnapshot {
  return {
    config,
    squad: { roles: {}, squad: null, humanInSquad: false, unbound: [] },
    squadLeaders: {},
    facts: {
      currentStep: "research",
      approvedGates: [],
      acceptedSteps: [],
      tasks: [],
      returns: [],
      artifacts: [],
      ...facts,
    },
    handoffs: [],
    taskLinks: {},
    docHref: () => null,
  };
}

function taskOf(runStatus: NonNullable<RunTaskFact["run"]>["status"]): RunTaskFact {
  return {
    record: {
      dispatch_key: "prd.agent-a-prd.enter",
      parent_issue_id: "root-uuid",
      child_issue_id: "child-1",
      source_step: "prd",
      target: { kind: "agent", id: "a-prd" },
      stage: 1,
      start_mode: "now",
      status: "created",
    },
    title: "PRD 草案 · MULT-40",
    issueStatus: "in_progress",
    issueCategory: null,
    run: { task_id: "t1", status: runStatus },
    dispatchedBy: null,
  };
}

function inputOf(
  config: FlowConfig,
  facts: Partial<RunFacts> = {},
  overrides: Partial<PrimaryActionInput> = {},
): PrimaryActionInput {
  const snapshot = snapshotOf(config, facts);
  return {
    config,
    graph: projectCollabGraph(snapshot),
    snapshot,
    directory,
    currentStepId: facts.currentStep ?? null,
    approvedGates: facts.approvedGates ?? [],
    busyKey: null,
    lockedSteps: [],
    hasDraft: false,
    gatekeeper: null,
    ...overrides,
  };
}

const agents = {
  prd: { kind: "agent" as const, id: "a-prd" },
  designer: { kind: "agent" as const, id: "a-design" },
};

const gatekeeper: Gatekeeper = { memberId: "u1", name: "张三", origin: "lead" };

describe("primaryActionFor", () => {
  it("当前步骤有等待确认的门禁时，给出通过和退回操作并显示把关人", () => {
    const action = primaryActionFor(
      inputOf(
        createDefaultFlow({ ...agents, member: { kind: "member", id: "u1" } }),
        { currentStep: "research" },
        { gatekeeper },
      ),
    );
    expect(action?.tag).toBe("现在需要你处理");
    expect(action?.gateId).toBe("materials");
    expect(action?.who).toContain("张三");
    expect(action?.what).toBe("通过并进入下一步，或退回修改");
    expect(action?.heading).toBe("第 1 步 · 客户调研");
    expect(action?.focusId).toBe("research");
    expect(action?.buttons.map((button) => button.key)).toEqual(["approve", "return"]);
    expect(action?.buttons.every((button) => !button.disabled)).toBe(true);
  });

  it("门禁在前置步骤交出结果前不开放，先让用户启动步骤", () => {
    const action = primaryActionFor(
      inputOf(createDefaultFlow(agents), { currentStep: "research" }),
    );
    expect(action?.gateId).toBeNull();
    expect(action?.tag).toBe("当前步骤");
    expect(action?.what).toBe("先配置执行者，再启动本步骤");
  });

  it("范围门禁缺少 PRD 或 UED 时禁用通过，但仍可退回修改", () => {
    const config = withScopeGate(createDefaultFlow(agents));
    const action = primaryActionFor(
      inputOf(
        config,
        { currentStep: "prd", approvedGates: ["materials"], tasks: [taskOf("completed")] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(action?.gateId).toBe("scope");
    expect(action?.blockedHint).toContain("PRD");
    expect(action?.buttons.find((button) => button.key === "approve")?.disabled).toBe(true);
    expect(action?.buttons.find((button) => button.key === "return")?.disabled).toBe(false);
  });

  it("步骤没有执行者时先配置执行者", () => {
    const action = primaryActionFor(
      inputOf(
        createDefaultFlow(),
        { currentStep: "prd", approvedGates: ["materials"] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(action?.tag).toBe("当前步骤");
    expect(action?.who).toBe("未配置执行者");
    expect(action?.what).toBe("先配置执行者，再启动本步骤");
    expect(action?.buttons).toMatchObject([{ key: "configure", label: "配置执行者", disabled: false }]);
  });

  it("执行者已配置且已解锁时给出启动步骤，未解锁时说明缺少哪道门禁", () => {
    const ready = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(ready?.who).toContain("PM-A");
    expect(ready?.what).toBe("启动本步骤并派发给执行者");
    expect(ready?.buttons).toMatchObject([{ key: "start", label: "启动步骤", disabled: false }]);

    const locked = primaryActionFor(
      inputOf(createDefaultFlow(agents), { currentStep: "prd" }, { approvedGates: [] }),
    );
    expect(locked?.buttons[0]?.disabled).toBe(true);
    expect(locked?.blockedHint).toContain("材料确认");
  });

  it("应用修改未确认、步骤锁定时禁用启动并说明原因", () => {
    const draft = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"] },
        { approvedGates: ["materials"], hasDraft: true },
      ),
    );
    expect(draft?.blockedHint).toBe("请先应用或取消当前的配置修改。");
    expect(draft?.buttons[0]?.disabled).toBe(true);

    const locked = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"] },
        { approvedGates: ["materials"], lockedSteps: ["prd"] },
      ),
    );
    expect(locked?.blockedHint).toContain("上次派发结果不明确");
    expect(locked?.buttons[0]?.disabled).toBe(true);
  });

  it("运行中或排队中只显示状态，不重复给启动按钮", () => {
    const running = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], tasks: [taskOf("running")] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(running?.tag).toBe("正在执行");
    expect(running?.who).toContain("PM-A");
    expect(running?.what).toBe("正在执行，完成后需要人工验收");
    expect(running?.buttons).toEqual([]);

    const queued = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], tasks: [taskOf("queued")] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(queued?.what).toBe("已排队，等待开始执行");
    expect(queued?.buttons).toEqual([]);
  });

  it("运行失败时给出重新派发，运行结束后等待验收", () => {
    const failed = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], tasks: [taskOf("failed")] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(failed?.tag).toBe("运行失败");
    expect(failed?.buttons).toMatchObject([{ key: "start", label: "重新派发", disabled: false }]);

    const waiting = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], tasks: [taskOf("completed")] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(waiting?.tag).toBe("等待验收确认");
    expect(waiting?.buttons).toMatchObject([{ key: "accept", label: "验收本步骤", disabled: false }]);
  });

  it("步骤已验收后指向下一个待启动步骤，全部完成后才报告流程完成", () => {
    const next = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], acceptedSteps: ["prd"] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(next?.tag).toBe("下一步待启动");
    expect(next?.heading).toBe("第 3 步 · 交互草案");
    expect(next?.who).toContain("Designer-A");
    expect(next?.what).toBe("上一步已完成，启动本步骤继续流程");
    expect(next?.buttons).toMatchObject([{ key: "start", label: "启动步骤", disabled: false }]);

    const done = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        {
          currentStep: "ui_draft",
          approvedGates: ["materials"],
          acceptedSteps: ["prd", "ui_draft"],
        },
        { approvedGates: ["materials"] },
      ),
    );
    expect(done?.tag).toBe("流程已完成");
    expect(done?.heading).toBe("全部步骤已完成");
    expect(done?.buttons).toEqual([]);
  });

  it("流程尚未开始时直接指向第 1 步，关闭的 Issue 不提供启动", () => {
    const flow = createDefaultFlow({
      member: { kind: "member", id: "u1" },
      prd: agents.prd,
      designer: agents.designer,
    });
    const fresh = primaryActionFor(
      inputOf(flow, { currentStep: null }, { currentStepId: null, approvedGates: [] }),
    );
    expect(fresh?.tag).toBe("流程待启动");
    expect(fresh?.heading).toBe("第 1 步 · 客户调研");
    expect(fresh?.who).toContain("张三");
    expect(fresh?.what).toBe("流程尚未开始，启动本步骤开始执行");
    expect(fresh?.buttons).toMatchObject([{ key: "start", label: "启动步骤", disabled: false }]);

    expect(
      primaryActionFor(
        inputOf(flow, { currentStep: null }, { currentStepId: null, approvedGates: [], canStart: false }),
      ),
    ).toBeNull();

    const stale = primaryActionFor(
      inputOf(flow, { currentStep: "legacy_step" }, { currentStepId: "legacy_step", approvedGates: [] }),
    );
    expect(stale?.tag).toBe("流程待启动");
    expect(stale?.heading).toBe("第 1 步 · 客户调研");
  });

  it("折叠分析工位后，后续步骤标题使用连续的卡片序号", () => {
    const base = createDefaultFlow({
      member: { kind: "member", id: "u1" },
      prd: agents.prd,
      designer: agents.designer,
    });
    const station = (source: FlowConfig["steps"][number], id: string, title: string, order: number) => ({
      ...source,
      id,
      title,
      order,
    });
    const config: FlowConfig = {
      ...base,
      steps: [
        station(base.steps[0]!, "station_1", "需求调研", 1),
        station(base.steps[1]!, "station_2", "产品分析", 2),
        station(base.steps[1]!, "station_3", "PRD 定稿", 3),
        station(base.steps[2]!, "station_4", "UED 设计", 4),
        station(base.steps[2]!, "station_5", "架构与契约", 5),
      ],
      gates: [],
    };
    const action = primaryActionFor(inputOf(config, { currentStep: "station_5" }));
    expect(action?.heading).toBe("第 3 步 · 架构与契约");
  });

  it("派发中对应按钮显示忙碌状态", () => {
    const action = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"] },
        { approvedGates: ["materials"], busyKey: "dispatch:prd" },
      ),
    );
    expect(action?.buttons[0]).toMatchObject({ busy: true, disabled: true, busyLabel: "派发中…" });
  });

  it("八阶段流水线站在人工审核时给出通过和退回门禁操作", () => {
    const names = {
      stage_1: "需求澄清/拆分(UED按需)",
      stage_2: "开发方案设计",
      stage_3: "开发/单元测试",
      stage_4: "业务测试",
      stage_5: "产物汇总（测试截图/修改文件清单/遗留问题）",
      stage_6: "人工审核",
      stage_7: "合并/上线",
      stage_8: "复盘(知识沉淀)",
    };
    const workflow = {
      id: "wf-unified",
      workspace_id: "ws-1",
      name: "统一研发流水线",
      description: "",
      is_default: false,
      owner_id: "user-1",
      steps: [1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({
        status_key: `stage_${number}`,
        handler:
          number === 6
            ? { type: "member", id: "user-u1" }
            : { type: "agent", id: `a-${number}` },
        instructions: `${names[`stage_${number}` as keyof typeof names]}说明`,
      })),
      project_ids: ["p1"],
      created_at: "2026-12-19T00:00:00Z",
      updated_at: "2026-12-19T00:00:00Z",
    };
    const config = flowFromWorkflow(workflow as never, names).config;
    const action = primaryActionFor(
      inputOf(config, { currentStep: "stage_6" }, { gatekeeper }),
    );
    expect(action).toMatchObject({
      heading: "第 6 步 · 人工审核",
      stepId: "stage_6",
      gateId: "stage_6_review",
      buttons: [
        { key: "approve", label: "通过并进入下一步" },
        { key: "return", label: "退回修改" },
      ],
    });
  });
});
