import { describe, expect, it } from "vitest";
import { defaultFlow } from "./config";
import {
  buildDispatchCommand,
  chatContext,
  initialWorkbenchState,
  panelFor,
  workbenchReducer,
  type WorkbenchAction,
  type WorkbenchEffect,
  type WorkbenchState,
} from "./workbench-state";
import type { CollabFlowConfig, CollabSelection } from "./types";

const directory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
  ],
  members: [
    { id: "u1", name: "张三" },
    { id: "u2", name: "李四" },
  ],
  squads: [{ id: "sq-a", name: "需求小队", leaderId: "a-lead", members: [{ kind: "agent" as const, id: "a-prd", role: "PRD" }] }],
};

function config(): CollabFlowConfig {
  return defaultFlow(directory);
}

function run(state: WorkbenchState, ...actions: WorkbenchAction[]) {
  let current = state;
  const effects: WorkbenchEffect[] = [];
  for (const action of actions) {
    const next = workbenchReducer(current, action);
    current = next.state;
    effects.push(...next.effects);
  }
  return { state: current, effects };
}

function start(state: WorkbenchState, stepId = "research") {
  return workbenchReducer(state, { type: "start_step", stepId });
}

describe("选择与联动", () => {
  it("默认选中当前步骤", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    expect(state.selection).toEqual({ kind: "step", id: "prd" });
  });

  it("没有当前步骤时没有选中项", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: null, rootIssueId: "MULT-40" });
    expect(state.selection).toBeNull();
  });

  it("右侧面板随选中对象切换", () => {
    expect(panelFor({ kind: "step", id: "prd" }, config())).toBe("step_config");
    expect(panelFor({ kind: "step", id: "materials" }, config())).toBe("gate_form");
    expect(panelFor({ kind: "artifact", id: "art-1" }, config())).toBe("artifact");
    expect(panelFor({ kind: "task", id: "c1" }, config())).toBe("task");
    expect(panelFor({ kind: "actor", id: "actor:leader:sq-a" }, config())).toBe("actor");
    expect(panelFor(null, config())).toBe("overview");
  });

  it("聊天上下文跟着选中对象走", () => {
    const flow = config();
    flow.steps[0]!.handler = { kind: "member", id: "u1", name: "张三" };
    expect(chatContext({ kind: "step", id: "research" }, flow)).toBe("① 客户调研 · 张三");
    expect(chatContext({ kind: "step", id: "materials" }, flow)).toBe("② 材料确认");
    expect(chatContext(null, flow)).toBeNull();
  });
});

describe("修改配置不触发执行", () => {
  it("改执行者、改启动方式、应用草稿都不产生任何副作用", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "research", rootIssueId: "MULT-40" });
    const { state: next, effects } = run(
      state,
      { type: "edit_handler", stepId: "research", kind: "member", id: "u2", name: "李四", startMode: "todo" },
      { type: "apply_draft" },
    );
    expect(effects).toEqual([]);
    expect(next.config.steps[0]!.handler?.id).toBe("u2");
    expect(next.draft).toBeNull();
  });

  it("保存配置只产生保存，不产生派发", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "research", rootIssueId: "MULT-40" });
    const { effects } = run(
      state,
      { type: "edit_handler", stepId: "research", kind: "member", id: "u2", name: "李四", startMode: "todo" },
      { type: "apply_draft" },
      { type: "save_config" },
    );
    expect(effects).toEqual([{ type: "save_config", config: expect.any(Object) }]);
  });

  it("取消草稿后配置保持原样", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "research", rootIssueId: "MULT-40" });
    const { state: next } = run(
      state,
      { type: "edit_handler", stepId: "research", kind: "member", id: "u2", name: "李四", startMode: "todo" },
      { type: "cancel_draft" },
    );
    expect(next.config.steps[0]!.handler).toBeNull();
    expect(next.draft).toBeNull();
  });

  it("有未保存草稿时不能启动步骤", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "research", rootIssueId: "MULT-40" });
    const edited = run(state, { type: "edit_handler", stepId: "research", kind: "member", id: "u2", name: "李四", startMode: "todo" }).state;
    const next = start(edited);
    expect(next.effects).toEqual([]);
    expect(next.state.notice?.tone).toBe("error");
  });

  it("门禁步骤没有执行者，不能启动也不能配置", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "materials", rootIssueId: "MULT-40" });
    expect(start(state, "materials").effects).toEqual([]);
    const edit = workbenchReducer(state, { type: "edit_handler", stepId: "materials", kind: "agent", id: "a-prd", name: "PM-A", startMode: "todo" });
    expect(edit.state.draft).toBeNull();
  });
});

describe("启动与派发", () => {
  function ready(): WorkbenchState {
    const state = initialWorkbenchState({ config: config(), currentStepId: "research", rootIssueId: "MULT-40" });
    return run(
      state,
      { type: "edit_handler", stepId: "research", kind: "member", id: "u1", name: "张三", startMode: "todo" },
      { type: "apply_draft" },
    ).state;
  }

  it("启动产生一条派发命令，字段与派发契约一致", () => {
    const next = start(ready());
    expect(next.effects).toHaveLength(1);
    const effect = next.effects[0];
    expect(effect?.type).toBe("dispatch");
    if (effect?.type !== "dispatch") throw new Error("expected dispatch");
    expect(effect.command).toMatchObject({
      parent_issue_id: "MULT-40",
      source_step: "research",
      target: { kind: "member", id: "u1" },
      stage: 1,
      start_mode: "todo",
    });
    expect(effect.command.dispatch_key).toBe("MULT-40:research:0");
    expect(effect.command.title).toContain("客户调研");
    expect(effect.command.instructions.length).toBeGreaterThan(0);
    expect(next.state.busyKey).toBe("dispatch:research");
  });

  it("派发进行中再次点击不会产生第二条命令", () => {
    const first = start(ready());
    const again = workbenchReducer(first.state, { type: "start_step", stepId: "research" });
    expect(again.effects).toEqual([]);
  });

  it("执行者未配置时拒绝启动并说明原因", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "research", rootIssueId: "MULT-40" });
    const next = start(state);
    expect(next.effects).toEqual([]);
    expect(next.state.notice?.tone).toBe("error");
  });

  it("被拒绝的派发显示为失败，不显示成功", () => {
    const first = start(ready());
    const settled = workbenchReducer(first.state, {
      type: "dispatch_settled",
      stepId: "research",
      result: { accepted: false, dispatch_key: "MULT-40:research:0", code: "rejected", message: "无权分配该成员" },
    });
    expect(settled.state.notice?.tone).toBe("error");
    expect(settled.state.notice?.text).toContain("无权分配该成员");
    expect(settled.state.busyKey).toBeNull();
  });

  it("被拒绝后重试沿用同一个 dispatch_key", () => {
    const first = start(ready());
    const settled = workbenchReducer(first.state, {
      type: "dispatch_settled",
      stepId: "research",
      result: { accepted: false, dispatch_key: "MULT-40:research:0", code: "rejected", message: "x" },
    });
    const retry = start(settled.state);
    const effect = retry.effects[0];
    expect(effect?.type === "dispatch" && effect.command.dispatch_key).toBe("MULT-40:research:0");
  });

  it("受理后只提示已受理，并且下一次派发换新的 key", () => {
    const first = start(ready());
    const settled = workbenchReducer(first.state, {
      type: "dispatch_settled",
      stepId: "research",
      result: { accepted: true, dispatch_key: "MULT-40:research:0", child_issue_id: null },
    });
    expect(settled.state.notice?.tone).toBe("success");
    expect(settled.state.notice?.text).toContain("已受理");
    const again = start(settled.state);
    const effect = again.effects[0];
    expect(effect?.type === "dispatch" && effect.command.dispatch_key).toBe("MULT-40:research:1");
  });

  it("结果不明确时锁定该步骤，不再自动重试", () => {
    const first = start(ready());
    const settled = workbenchReducer(first.state, {
      type: "dispatch_settled",
      stepId: "research",
      result: { accepted: false, dispatch_key: "MULT-40:research:0", code: "uncertain", message: "请求超时" },
    });
    expect(settled.state.notice?.tone).toBe("error");
    expect(settled.state.lockedSteps).toEqual(["research"]);
    expect(start(settled.state).effects).toEqual([]);
  });

  it("门禁退回后重新派发上游步骤会换新的 key", () => {
    const first = start(ready());
    const accepted = workbenchReducer(first.state, {
      type: "dispatch_settled",
      stepId: "research",
      result: { accepted: true, dispatch_key: "MULT-40:research:0", child_issue_id: null },
    });
    const returned = run(
      accepted.state,
      { type: "set_gate_note", text: "缺少访谈纪要" },
      { type: "decide_gate", stepId: "materials", decision: "return" },
      { type: "gate_settled", stepId: "materials", ok: true, error: null },
    ).state;
    const effect = start(returned).effects[0];
    expect(effect?.type === "dispatch" && effect.command.dispatch_key).toBe("MULT-40:research:1");
  });

  it("buildDispatchCommand 总是带上预期产物", () => {
    const command = buildDispatchCommand({
      rootIssueId: "issue-uuid",
      rootIssueKey: "MULT-40",
      step: config().steps[2]!,
      order: 3,
      attempt: 0,
      briefTitle: "导出报表 调研简报",
    });
    expect(command.expected_outputs).toEqual(["PRD 草案"]);
    expect(command.stage).toBe(3);
    expect(command.parent_issue_id).toBe("issue-uuid");
    expect(command.instructions).toContain("导出报表 调研简报");
  });
});

describe("门禁表单", () => {
  it("退回必须填写原因", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "materials", rootIssueId: "MULT-40" });
    const next = workbenchReducer(state, { type: "decide_gate", stepId: "materials", decision: "return" });
    expect(next.effects).toEqual([]);
    expect(next.state.notice?.tone).toBe("error");
  });

  it("通过不需要原因，并产生一条门禁决定", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "materials", rootIssueId: "MULT-40" });
    const next = workbenchReducer(state, { type: "decide_gate", stepId: "materials", decision: "approve" });
    expect(next.effects).toEqual([{ type: "decide_gate", stepId: "materials", decision: "approve", note: "" }]);
    expect(next.state.busyKey).toBe("gate:materials");
  });

  it("门禁提交失败后恢复可提交并显示错误", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "materials", rootIssueId: "MULT-40" });
    const next = run(
      state,
      { type: "decide_gate", stepId: "materials", decision: "approve" },
      { type: "gate_settled", stepId: "materials", ok: false, error: "网络错误" },
    ).state;
    expect(next.busyKey).toBeNull();
    expect(next.notice?.text).toContain("网络错误");
  });
});

describe("聊天", () => {
  it("空消息不发送", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const next = workbenchReducer(state, { type: "send_chat" });
    expect(next.effects).toEqual([]);
  });

  it("发送时带上选中对象的上下文，发送中不重复发送", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const typed = workbenchReducer(state, { type: "set_chat_text", text: "范围是否包含导出？" }).state;
    const sent = workbenchReducer(typed, { type: "send_chat" });
    expect(sent.effects).toEqual([
      { type: "send_chat", text: "范围是否包含导出？", context: "③ PRD 草案" },
    ]);
    expect(sent.state.chatText).toBe("");
    expect(workbenchReducer(sent.state, { type: "send_chat" }).effects).toEqual([]);
  });

  it("发送失败时把原文放回输入框", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const typed = workbenchReducer(state, { type: "set_chat_text", text: "范围是否包含导出？" }).state;
    const sent = workbenchReducer(typed, { type: "send_chat" });
    const failed = workbenchReducer(sent.state, { type: "chat_settled", ok: false, error: "发送失败", text: "范围是否包含导出？" });
    expect(failed.state.chatText).toBe("范围是否包含导出？");
    expect(failed.state.notice?.tone).toBe("error");
  });
});

describe("其他界面状态", () => {
  it("展开与收起小队、切换密度、关闭提示", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const open = workbenchReducer(state, { type: "toggle_squad", squadId: "sq-a" }).state;
    expect(open.expandedSquads).toEqual(["sq-a"]);
    expect(workbenchReducer(open, { type: "toggle_squad", squadId: "sq-a" }).state.expandedSquads).toEqual([]);
    expect(workbenchReducer(state, { type: "set_density", density: "detail" }).state.density).toBe("detail");
    const noticed = workbenchReducer(state, { type: "dismiss_notice" });
    expect(noticed.state.notice).toBeNull();
  });

  it("选中节点时清除当前提示", () => {
    const state = initialWorkbenchState({ config: config(), currentStepId: "prd", rootIssueId: "MULT-40" });
    const failed = workbenchReducer(state, { type: "decide_gate", stepId: "materials", decision: "return" }).state;
    expect(failed.notice).not.toBeNull();
    const selected: CollabSelection = { kind: "artifact", id: "art-1" };
    expect(workbenchReducer(failed, { type: "select", selection: selected }).state.notice).toBeNull();
  });
});
