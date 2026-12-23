import { describe, expect, it } from "vitest";
import type { AdapterDispatchResult } from "../dispatch/adapter";
import { setStepHandler } from "./config";
import { stepEntryCommand } from "./dispatch";
import type { DispatchCommand, FlowConfig } from "./contract";
import { createDefaultFlow } from "./template";
import { withScopeGate } from "./scope";
import {
  chainLabel,
  chatContext,
  initialWorkbenchState,
  panelFor,
  stepDispatchCommand,
  workbenchReducer,
  type WorkbenchAction,
  type WorkbenchEffect,
  type WorkbenchState,
} from "./workbench-state";

function config(): FlowConfig {
  return createDefaultFlow({
    member: { kind: "member", id: "u1" },
    prd: { kind: "agent", id: "a-prd" },
    designer: { kind: "agent", id: "a-design" },
  });
}

function start(input: Partial<Parameters<typeof initialWorkbenchState>[0]> = {}): WorkbenchState {
  return initialWorkbenchState({ config: config(), rootIssueId: "root-uuid", rootIssueKey: "MULT-40", ...input });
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

const CREATED: AdapterDispatchResult = {
  status: "created",
  record: {
    dispatch_key: "research.member-u1.enter",
    parent_issue_id: "root-uuid",
    child_issue_id: "child-1",
    source_step: "research",
    target: { kind: "member" as const, id: "u1" },
    stage: 1,
    start_mode: "now" as const,
    status: "created" as const,
  },
};

const dispatchOf = (effects: WorkbenchEffect[]) =>
  effects.find((effect): effect is Extract<WorkbenchEffect, { type: "dispatch" }> => effect.type === "dispatch");

describe("选择与联动", () => {
  it("默认选中当前步骤，没有当前步骤时没有选中项", () => {
    expect(start({ position: { currentStep: "prd", approvedGates: [] } }).selection).toEqual({ kind: "step", id: "prd" });
    expect(start().selection).toBeNull();
  });

  it("右侧面板随选中对象切换", () => {
    expect(panelFor({ kind: "step", id: "prd" }, config())).toBe("step_config");
    expect(panelFor({ kind: "step", id: "materials" }, config())).toBe("gate_form");
    expect(panelFor({ kind: "leader", id: "a-lead" }, config())).toBe("actor");
    expect(panelFor({ kind: "artifact", id: "artifact:research:d-1" }, config())).toBe("artifact");
    expect(panelFor({ kind: "task", id: "k" }, config())).toBe("task");
    expect(panelFor(null, config())).toBe("overview");
  });

  it("主链标签按工位编号，门禁折进所属工位", () => {
    expect(chainLabel(config(), "research")).toBe("① 客户调研");
    expect(chainLabel(config(), "materials")).toBe("① 客户调研 · 材料确认");
    expect(chainLabel(config(), "prd")).toBe("② PRD 草案");
    expect(chainLabel(config(), "ui_draft")).toBe("③ 交互草案");
  });

  it("折叠后的分析工位与后续工位共用同一套卡片序号", () => {
    const flow = config();
    const station = (source: FlowConfig["steps"][number], id: string, title: string, order: number) => ({
      ...source,
      id,
      title,
      order,
    });
    const folded: FlowConfig = {
      ...flow,
      steps: [
        station(flow.steps[0]!, "station_1", "需求调研", 1),
        station(flow.steps[1]!, "station_2", "产品分析", 2),
        station(flow.steps[1]!, "station_3", "PRD 定稿", 3),
        station(flow.steps[2]!, "station_4", "UED 设计", 4),
        station(flow.steps[2]!, "station_5", "架构与契约", 5),
      ],
      gates: [],
    };
    expect(chainLabel(folded, "station_2")).toBe("② 产品分析");
    expect(chainLabel(folded, "station_3")).toBe("② PRD 定稿");
    expect(chainLabel(folded, "station_4")).toBe("② UED 设计");
    expect(chainLabel(folded, "station_5")).toBe("③ 架构与契约");
  });

  it("聊天上下文引用选中的节点", () => {
    expect(chatContext({ kind: "step", id: "prd" }, config())).toBe("② PRD 草案");
    expect(chatContext({ kind: "leader", id: "a-lead" }, config())).toBe("Leader");
    expect(chatContext(null, config())).toBeNull();
  });
});

describe("修改配置只写回工作流，不派发", () => {
  it("修改执行者只把新 Handler 写回工作流，原 Handler 一并带上去回退", () => {
    const edited = run(
      start(),
      { type: "edit_handler", stepId: "prd", kind: "agent", id: "a-design", startMode: "backlog" },
    );
    expect(edited.effects).toEqual([]);
    const applied = run(edited.state, { type: "apply_draft" });
    expect(applied.effects).toEqual([
      {
        type: "save_handler",
        stepId: "prd",
        handler: { kind: "agent", id: "a-design" },
        previous: { kind: "agent", id: "a-prd" },
      },
    ]);
    expect(applied.state.busyKey).toBe("handler:prd");
    expect(applied.state.config.steps.find((step) => step.id === "prd")?.handler).toEqual({ kind: "agent", id: "a-design" });
  });

  it("选择原来的 Handler 不写回", () => {
    const base = start();
    const edited = run(base, {
      type: "edit_handler",
      stepId: "prd",
      kind: "agent",
      id: "a-prd",
      startMode: "now",
    });
    expect(run(edited.state, { type: "apply_draft" }).effects).toEqual([]);
  });

  it("写回失败时回退到原来的 Handler", () => {
    const applied = run(
      run(start(), { type: "edit_handler", stepId: "prd", kind: "agent", id: "a-design", startMode: "now" }).state,
      { type: "apply_draft" },
    );
    const settled = run(applied.state, {
      type: "handler_settled",
      stepId: "prd",
      ok: false,
      error: "无权限",
      previous: { kind: "agent", id: "a-prd" },
    });
    expect(settled.state.config.steps.find((step) => step.id === "prd")?.handler).toEqual({ kind: "agent", id: "a-prd" });
    expect(settled.state.notice?.tone).toBe("error");
  });

  it("写回成功后提示已持久化", () => {
    const applied = run(
      run(start(), { type: "edit_handler", stepId: "prd", kind: "agent", id: "a-design", startMode: "now" }).state,
      { type: "apply_draft" },
    );
    const settled = run(applied.state, {
      type: "handler_settled",
      stepId: "prd",
      ok: true,
      error: null,
      previous: { kind: "agent", id: "a-prd" },
    });
    expect(settled.state.notice?.tone).toBe("success");
    expect(settled.state.busyKey).toBeNull();
  });

  it("服务端配置变化时同步，不改动本地无关状态", () => {
    const base = start();
    const next = {
      ...base.config,
      steps: base.config.steps.map((step) =>
        step.id === "prd" ? { ...step, handler: { kind: "squad" as const, id: "sq-1" } } : step,
      ),
    };
    const { state } = run(base, { type: "sync_config", config: next });
    expect(state.config.steps.find((step) => step.id === "prd")?.handler).toEqual({
      kind: "squad",
      id: "sq-1",
    });
  });

  it("没有选中执行者时不写回", () => {
    const edited = run(start(), { type: "edit_handler", stepId: "prd", kind: "agent", id: "", startMode: "now" });
    const applied = run(edited.state, { type: "apply_draft" });
    expect(applied.effects).toEqual([]);
    expect(applied.state.notice?.tone).toBe("error");
    expect(applied.state.draft).not.toBeNull();
  });

  it("切换启动方式不产生任何副作用", () => {
    const { state, effects } = run(start(), { type: "set_start_mode", stepId: "prd", startMode: "backlog" });
    expect(effects).toEqual([]);
    expect(state.startModes.prd).toBe("backlog");
  });

  it("取消修改保留原配置", () => {
    const base = start();
    const { state } = run(
      base,
      { type: "edit_handler", stepId: "prd", kind: "agent", id: "a-design", startMode: "now" },
      { type: "cancel_draft" },
    );
    expect(state.config).toBe(base.config);
  });
});

describe("启动步骤", () => {
  it("生成契约的派发命令，首次使用契约的进入步骤 key", () => {
    const { effects } = run(start(), { type: "start_step", stepId: "research" });
    const command = dispatchOf(effects)?.command;
    expect(command).not.toBeUndefined();
    expect(command).toMatchObject({
      parent_issue_id: "root-uuid",
      source_step: "research",
      target: { kind: "member", id: "u1" },
      stage: 1,
      start_mode: "now",
      dispatch_key: "research.member-u1.enter",
      expected_outputs: ["调研纪要", "原始材料"],
    });
    expect(command?.instructions.inputs).not.toBe("");
    expect(command?.instructions.scope).not.toBe("");
    expect(command?.instructions.acceptance).toContain("调研纪要");
  });

  it("首次派发的命令与契约的 stepEntryCommand 一致", () => {
    const entry = stepEntryCommand(config(), "prd", { parentIssueId: "root-uuid", instructions: { inputs: "a", scope: "b", constraints: "", acceptance: "c" } });
    const command = stepDispatchCommand({ config: config(), stepId: "prd", startMode: "now", rootIssueId: "root-uuid", briefTitle: null, attempt: 0 });
    expect(command?.dispatch_key).toBe(entry?.dispatch_key);
    expect(command?.target).toEqual(entry?.target);
  });

  it("产品步骤的派发说明带上 PRD/UED 登记契约", () => {
    const prd = stepDispatchCommand({ config: config(), stepId: "prd", startMode: "now", rootIssueId: "root-uuid", briefTitle: null, attempt: 0 });
    expect(prd?.instructions.constraints).toContain("<!-- pipeline:artifact stage=prd kind=prd -->");
    expect(prd?.instructions.constraints).toContain("<!-- pipeline:artifact stage=prd kind=ued -->");
    expect(prd?.instructions.constraints).toContain("挂在根需求项");

    const research = stepDispatchCommand({ config: config(), stepId: "research", startMode: "now", rootIssueId: "root-uuid", briefTitle: null, attempt: 0 });
    expect(research?.instructions.constraints).toBe("");
  });

  it("门禁未通过时不向被锁定的步骤派发", () => {
    const { state, effects } = run(start(), { type: "start_step", stepId: "prd" });
    expect(effects).toEqual([]);
    expect(state.notice?.tone).toBe("error");
    expect(state.notice?.text).toContain("材料确认");
    const unlocked = start({ position: { currentStep: "research", approvedGates: ["materials"] } });
    expect(dispatchOf(run(unlocked, { type: "start_step", stepId: "prd" }).effects)).not.toBeUndefined();
  });

  it("范围门禁通过前不向交互草案派发", () => {
    const scoped = withScopeGate(config());
    const locked = initialWorkbenchState({
      config: scoped,
      rootIssueId: "root-uuid",
      position: { currentStep: "prd", approvedGates: ["materials"] },
    });
    const blocked = run(locked, { type: "start_step", stepId: "ui_draft" });
    expect(blocked.effects).toEqual([]);
    expect(blocked.state.notice?.text).toContain("范围确认");

    const approved = initialWorkbenchState({
      config: scoped,
      rootIssueId: "root-uuid",
      position: { currentStep: "prd", approvedGates: ["materials", "scope"] },
    });
    expect(dispatchOf(run(approved, { type: "start_step", stepId: "ui_draft" }).effects)).not.toBeUndefined();
  });

  it("需求项已离开的步骤不能直接回到，需走退回", () => {
    const passed = start({ position: { currentStep: "prd", approvedGates: ["materials"] } });
    const { state, effects } = run(passed, { type: "start_step", stepId: "research" });
    expect(effects).toEqual([]);
    expect(state.notice?.text).toContain("PRD 草案");
  });

  it("没有执行者、有未应用修改或正在忙碌时不派发", () => {
    const bare = setStepHandler(config(), "research", null);
    expect(run(start({ config: bare }), { type: "start_step", stepId: "research" }).effects).toEqual([]);
    const drafted = run(start(), { type: "edit_handler", stepId: "research", kind: "member", id: "u2", startMode: "now" }).state;
    expect(run(drafted, { type: "start_step", stepId: "research" }).effects).toEqual([]);
    const busy = run(start(), { type: "start_step", stepId: "research" }).state;
    expect(run(busy, { type: "start_step", stepId: "ui_draft" }).effects).toEqual([]);
  });

  it("启动方式进入命令：backlog 只建待命任务", () => {
    const unlocked = start({ position: { currentStep: "prd", approvedGates: ["materials"] } });
    const { effects } = run(unlocked, { type: "set_start_mode", stepId: "ui_draft", startMode: "backlog" }, { type: "start_step", stepId: "ui_draft" });
    expect(dispatchOf(effects)?.command.start_mode).toBe("backlog");
  });
});

describe("派发结果如实显示", () => {
  it("适配器拒绝时显示失败原因，不显示成功", () => {
    const busy = run(start(), { type: "start_step", stepId: "research" }).state;
    const { state } = run(busy, {
      type: "dispatch_settled",
      stepId: "research",
      result: { status: "rejected", error: { code: "permission_denied", message: "没有权限执行该派发" } },
    });
    expect(state.notice).toEqual({ tone: "error", text: "派发失败：没有权限执行该派发" });
    expect(state.busyKey).toBeNull();
    expect(state.lockedSteps).toEqual([]);
    // A definite refusal created nothing, so the same intent can be sent again.
    expect(dispatchOf(run(state, { type: "start_step", stepId: "research" }).effects)?.command.dispatch_key).toBe("research.member-u1.enter");
  });

  it("只有适配器返回已创建或已受理时才显示成功", () => {
    const busy = run(start(), { type: "start_step", stepId: "research" }).state;
    const created = run(busy, { type: "dispatch_settled", stepId: "research", result: CREATED }).state;
    expect(created.notice?.tone).toBe("success");
    expect(created.notice?.text).toContain("子任务已创建");
  });

  it("已创建后的再次派发换用新的 dispatch_key", () => {
    const busy = run(start(), { type: "start_step", stepId: "research" }).state;
    const created = run(busy, { type: "dispatch_settled", stepId: "research", result: CREATED }).state;
    const again = dispatchOf(run(created, { type: "start_step", stepId: "research" }).effects)?.command;
    expect(again?.dispatch_key).toBe("research.member-u1.retry1");
  });

  it("结果不明确时锁定步骤，不再盲目重试", () => {
    const busy = run(start(), { type: "start_step", stepId: "research" }).state;
    const unknown = run(busy, { type: "dispatch_settled", stepId: "research", result: { status: "unknown" as const, record: { ...CREATED.record, child_issue_id: null, status: "unknown" as const } } });
    expect(unknown.state.notice?.tone).toBe("error");
    expect(unknown.state.lockedSteps).toEqual(["research"]);
    expect(run(unknown.state, { type: "start_step", stepId: "research" }).effects).toEqual([]);
  });

  it("契约以 outcome_unknown 拒绝时同样锁定步骤", () => {
    const busy = run(start(), { type: "start_step", stepId: "research" }).state;
    const { state } = run(busy, {
      type: "dispatch_settled",
      stepId: "research",
      result: { status: "rejected", error: { code: "outcome_unknown", message: "请先对账", existing: CREATED.record } },
    });
    expect(state.lockedSteps).toEqual(["research"]);
  });
});

describe("门禁、验收与对话", () => {
  it("退回修改时必须填写原因，通过时不需要", () => {
    const state = start();
    expect(run(state, { type: "decide_gate", gateId: "materials", decision: "return" }).effects).toEqual([]);
    const approved = run(state, { type: "decide_gate", gateId: "materials", decision: "approve" });
    expect(approved.effects).toEqual([{ type: "decide_gate", gateId: "materials", decision: "approve", note: "" }]);
    const noted = run(state, { type: "set_gate_note", text: " 纪要缺少访谈对象 " }, { type: "decide_gate", gateId: "materials", decision: "return" });
    expect(noted.effects).toEqual([{ type: "decide_gate", gateId: "materials", decision: "return", note: "纪要缺少访谈对象" }]);
  });

  it("门禁写入失败时显示失败，成功后清空备注", () => {
    const deciding = run(start(), { type: "decide_gate", gateId: "materials", decision: "approve" }).state;
    const failed = run(deciding, { type: "gate_settled", gateId: "materials", ok: false, error: "无权限" }).state;
    expect(failed.notice?.tone).toBe("error");
    expect(failed.busyKey).toBeNull();
    const ok = run({ ...deciding, gateNote: "备注" }, { type: "gate_settled", gateId: "materials", ok: true, error: null }).state;
    expect(ok.gateNote).toBe("");
  });

  it("退回后按重新派发的结果给出提示", () => {
    const deciding = run(start(), { type: "set_gate_note", text: "纪要不全" }, { type: "decide_gate", gateId: "materials", decision: "return" }).state;
    const dispatched = run(deciding, {
      type: "gate_settled",
      gateId: "materials",
      ok: true,
      error: null,
      rework: { status: "dispatched" },
    }).state;
    expect(dispatched.notice).toEqual({ tone: "success", text: "已退回，并按新的派单记录重新派发修改任务。" });
    const skipped = run(deciding, {
      type: "gate_settled",
      gateId: "materials",
      ok: true,
      error: null,
      rework: { status: "skipped" },
    }).state;
    expect(skipped.notice?.tone).toBe("info");
    const rejected = run(deciding, {
      type: "gate_settled",
      gateId: "materials",
      ok: true,
      error: null,
      rework: { status: "rejected", error: "目标成员不在当前工作区" },
    }).state;
    expect(rejected.notice).toEqual({ tone: "error", text: "已退回，但重新派发失败：目标成员不在当前工作区" });
  });

  it("验收通过适配器完成，失败时如实显示", () => {    const accepting = run(start(), { type: "accept_step", stepId: "prd" });
    expect(accepting.effects).toEqual([{ type: "accept_step", stepId: "prd" }]);
    const failed = run(accepting.state, { type: "accept_settled", stepId: "prd", ok: false, error: "网络错误" }).state;
    expect(failed.notice).toEqual({ tone: "error", text: "验收失败：网络错误" });
    const done = run(accepting.state, { type: "accept_settled", stepId: "prd", ok: true, error: null }).state;
    expect(done.notice?.tone).toBe("success");
  });

  it("发消息带上选中节点的上下文，失败时保留输入", () => {
    const selected = run(start(), { type: "select", selection: { kind: "step", id: "prd" } }).state;
    const sending = run({ ...selected, chatText: " 范围是否包含导出？ " }, { type: "send_chat" });
    expect(sending.effects).toEqual([
      { type: "send_chat", text: "范围是否包含导出？", context: "② PRD 草案", stageId: "prd" },
    ]);
    expect(sending.state.chatPending).toEqual({ text: "范围是否包含导出？", context: "② PRD 草案" });
    const failed = run(sending.state, {
      type: "chat_settled",
      text: "范围是否包含导出？",
      outcome: { kind: "post_failed", error: "网络错误" },
    }).state;
    expect(failed.chatText).toBe("范围是否包含导出？");
    expect(failed.chatPending).toBeNull();
  });

  it("助手不可用时清掉等待态，并给出对话内提示", () => {
    const sending = run({ ...start(), chatText: "范围是否包含导出？" }, { type: "send_chat" });
    const settled = run(sending.state, {
      type: "chat_settled",
      text: "范围是否包含导出？",
      outcome: { kind: "unavailable", reason: "服务端未配置模型，助手不可用" },
    }).state;
    expect(settled.busyKey).toBeNull();
    expect(settled.chatPending).toBeNull();
    expect(settled.chatStatus).toEqual({
      tone: "info",
      text: "助手暂时不可用：服务端未配置模型，助手不可用。消息已记录在需求项评论里，你仍然可以在需求项上留言。",
    });
    expect(settled.chatText).toBe("");
  });

  it("消息超过上限时不发送并提示", () => {
    const long = { ...start(), chatText: "长".repeat(4001) };
    const result = run(long, { type: "send_chat" });
    expect(result.effects).toEqual([]);
    expect(result.state.notice).toEqual({
      tone: "error",
      text: "消息超过 4000 个字符的上限，请精简后再发送。",
    });
  });
});

describe("Squad 展开与显示密度", () => {
  it("展开与收起 Squad 子任务", () => {
    const opened = run(start(), { type: "toggle_squad", squadId: "sq-a" }).state;
    expect(opened.expandedSquads).toEqual(["sq-a"]);
    expect(run(opened, { type: "toggle_squad", squadId: "sq-a" }).state.expandedSquads).toEqual([]);
  });

  it("切换显示密度", () => {
    expect(run(start(), { type: "set_density", density: "detail" }).state.density).toBe("detail");
  });
});

describe("派发命令类型", () => {
  it("生成的命令满足契约的字段", () => {
    const command: DispatchCommand | undefined = dispatchOf(run(start(), { type: "start_step", stepId: "research" }).effects)?.command;
    expect(Object.keys(command ?? {}).sort()).toEqual(
      ["dispatch_key", "expected_outputs", "instructions", "parent_issue_id", "source_step", "stage", "start_mode", "target", "title"].sort(),
    );
  });
});

describe("调研材料作为步骤输入", () => {
  it("派发说明写入简报链接和已上传材料链接", () => {
    const command = stepDispatchCommand({
      config: config(),
      stepId: "research",
      startMode: "now",
      rootIssueId: "root-uuid",
      briefTitle: "导出报表 调研简报",
      briefDocId: "doc-1",
      materials: [{ id: "att-1", title: "访谈纪要.md", href: "/api/attachments/att-1/download" }],
      attempt: 0,
    });
    expect(command?.instructions.inputs).toContain("[导出报表 调研简报](mention://doc/doc-1)");
    expect(command?.instructions.inputs).toContain("[访谈纪要.md](/api/attachments/att-1/download)");
  });

  it("同步到的材料会进入启动步骤的派发命令", () => {
    const synced = run(start({ briefTitle: "简报", briefDocId: "doc-1" }), {
      type: "sync_materials",
      materials: [{ id: "att-1", title: "纪要.md", href: "/download/att-1" }],
    }).state;
    const command = dispatchOf(run(synced, { type: "start_step", stepId: "research" }).effects)?.command;
    expect(command?.instructions.inputs).toContain("已上传材料：[纪要.md](/download/att-1)");
  });

  it("上传文件经过忙碌、成功与失败三种状态", () => {
    const file = new File(["a"], "纪要.md");
    const uploading = run(start(), { type: "upload_materials", files: [file] });
    expect(uploading.effects).toEqual([{ type: "upload_materials", files: [file] }]);
    expect(uploading.state.busyKey).toBe("materials");
    const done = run(uploading.state, { type: "materials_settled", ok: true, uploaded: 1, error: null }).state;
    expect(done.busyKey).toBeNull();
    expect(done.notice?.text).toContain("已上传 1 份材料");
    const failed = run(uploading.state, { type: "materials_settled", ok: false, uploaded: 0, error: "网络错误" }).state;
    expect(failed.notice).toEqual({ tone: "error", text: "上传材料失败：网络错误" });
    expect(run(start(), { type: "upload_materials", files: [] }).effects).toEqual([]);
  });
});
