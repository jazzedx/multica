import { describe, expect, it } from "vitest";
import { createDefaultFlow } from "./template";
import { withScopeGate } from "./scope";
import { projectCollabGraph } from "./projection";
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
      inputOf(createDefaultFlow(agents), { currentStep: "research" }, { gatekeeper }),
    );
    expect(action?.tag).toBe("现在需要你处理");
    expect(action?.gateId).toBe("materials");
    expect(action?.detail).toContain("张三");
    expect(action?.buttons.map((button) => button.key)).toEqual(["approve", "return"]);
    expect(action?.buttons.every((button) => !button.disabled)).toBe(true);
  });

  it("范围门禁缺少 PRD 或 UED 时禁用通过，但仍可退回修改", () => {
    const config = withScopeGate(createDefaultFlow(agents));
    const action = primaryActionFor(
      inputOf(
        config,
        { currentStep: "prd", approvedGates: ["materials"] },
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
    expect(action?.detail).toBe("还没有配置执行者，配置后才能启动。");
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
    expect(ready?.detail).toContain("PM-A");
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
    expect(running?.detail).toContain("PM-A");
    expect(running?.buttons).toEqual([]);

    const queued = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], tasks: [taskOf("queued")] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(queued?.detail).toContain("已排队");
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

  it("步骤已验收后只显示完成状态，没有当前步骤时没有主操作", () => {
    const completed = primaryActionFor(
      inputOf(
        createDefaultFlow(agents),
        { currentStep: "prd", approvedGates: ["materials"], acceptedSteps: ["prd"] },
        { approvedGates: ["materials"] },
      ),
    );
    expect(completed?.tag).toBe("步骤已完成");
    expect(completed?.buttons).toEqual([]);
    expect(primaryActionFor(inputOf(createDefaultFlow(agents), { currentStep: null }, { currentStepId: null }))).toBeNull();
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
});
