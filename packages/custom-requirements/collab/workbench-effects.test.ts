import { describe, expect, it, vi } from "vitest";
import type { MulticaCollabAdapter } from "../dispatch/adapter";
import type { AssistantReply } from "./assistant";
import { runWorkbenchEffect, settleThrownDispatch, withAssistantAgent } from "./workbench-effects";
import { gateReturnCommand } from "./materials";
import { createDefaultFlow } from "./template";
import type { DispatchCommand, FlowConfig, StepArtifact } from "./contract";
import type { FlowPosition, WorkbenchAction } from "./workbench-state";
import { withScopeGate } from "./scope";

function makePorts(
  position: FlowPosition = { currentStep: null, approvedGates: [] },
  options: { config?: FlowConfig; artifacts?: readonly StepArtifact[] } = {},
) {
  const adapter = {
    dispatch: vi.fn(),
    reconcile: vi.fn(),
    enterStep: vi.fn(async () => undefined),
    acceptStep: vi.fn(async () => undefined),
    recordReturn: vi.fn(async () => undefined),
  };
  const calls: string[] = [];
  for (const name of ["dispatch", "enterStep", "acceptStep", "recordReturn"] as const) {
    // The four methods return different shapes; the runner only awaits them.
    adapter[name].mockImplementation((async (...args: unknown[]) => {
      calls.push(name === "dispatch" ? "dispatch" : `${name}:${String(args[1])}`);
      return name === "dispatch" ? { status: "created", record: RECORD } : undefined;
    }) as never);
  }
  const posted: string[] = [];
  const posts: { content: string; attachmentIds?: string[] }[] = [];
  const asked: { issueId: string; stageId: string | null; message: string }[] = [];
  const saved: { statusKey: string; kind: string; id: string | null; instructions: string }[] = [];
  return {
    calls,
    posted,
    posts,
    asked,
    saved,
    adapterMock: adapter,
    ports: {
      adapter: adapter as unknown as Pick<MulticaCollabAdapter, "dispatch" | "reconcile" | "enterStep" | "acceptStep" | "recordReturn">,
      adapterMock: adapter,
      rootIssueId: "root-uuid",
      post: async (input: { content: string; attachmentIds?: string[] }) => {
        posted.push(input.content);
        posts.push(input);
      },
      askAssistant: async (input: {
        issueId: string;
        stageId: string | null;
        message: string;
      }): Promise<AssistantReply> => {
        asked.push(input);
        return { available: true, reply: "助手回答" };
      },
      uploadMaterial: async (file: File) => ({
        id: `att-${file.name}`,
        title: file.name,
        href: `/api/attachments/att-${file.name}/download`,
      }),
      saveHandler: async ({
        statusKey,
        handler,
        instructions,
      }: {
        statusKey: string;
        handler: { kind: string; id: string } | null;
        instructions: string;
      }) => {
        saved.push({ statusKey, kind: handler?.kind ?? "none", id: handler?.id ?? null, instructions });
      },
      instructions: () => ({ research: "保留的调研说明" }),
      config: () => options.config ?? createDefaultFlow({ member: { kind: "member", id: "u1" } }),
      position: () => position,
      artifacts: () => options.artifacts ?? [],
      rework: (_gateId: string, _note: string): DispatchCommand | null => null,
    },
  };
}

const RECORD = {
  dispatch_key: "research.member-u1.enter",
  parent_issue_id: "root-uuid",
  child_issue_id: "child-1",
  source_step: "research",
  target: { kind: "member" as const, id: "u1" },
  stage: 1,
  start_mode: "now" as const,
  status: "created" as const,
};

const COMMAND = {
  parent_issue_id: "root-uuid",
  source_step: "research",
  title: "客户调研",
  instructions: { inputs: "调研简报", scope: "访谈", constraints: "", acceptance: "纪要" },
  target: { kind: "member" as const, id: "u1" },
  stage: 1,
  start_mode: "now" as const,
  expected_outputs: ["调研纪要"],
  dispatch_key: "research.member-u1.enter",
};

function collect() {
  const sent: WorkbenchAction[] = [];
  return { sent, send: (action: WorkbenchAction) => sent.push(action) };
}

describe("派发通过适配器", () => {
  it("需求项不在该步骤时先进入步骤，再派发", async () => {
    const { calls, ports } = makePorts();
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "dispatch", command: COMMAND, stepId: "research" }, ports, send);
    expect(calls).toEqual(["enterStep:research", "dispatch"]);
    expect(sent).toEqual([{ type: "dispatch_settled", stepId: "research", result: { status: "created", record: RECORD } }]);
  });

  it("需求项已在该步骤时不重复进入步骤", async () => {
    const { calls, ports } = makePorts({ currentStep: "research", approvedGates: [] });
    await runWorkbenchEffect({ type: "dispatch", command: COMMAND, stepId: "research" }, ports, () => {});
    expect(calls.some((call) => call.startsWith("enterStep"))).toBe(false);
  });

  it("适配器的拒绝原样交回页面，不显示为成功", async () => {
    const { ports, adapterMock } = makePorts();
    adapterMock.dispatch.mockImplementation(async () => ({ status: "rejected", error: { code: "stale_step", message: "已拒绝过期派发" } }));
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "dispatch", command: COMMAND, stepId: "research" }, ports, send);
    expect(sent[0]).toMatchObject({ type: "dispatch_settled", result: { status: "rejected", error: { code: "stale_step" } } });
  });

  it("适配器抛出时只对账，不再次创建", async () => {
    const { ports, adapterMock } = makePorts();
    adapterMock.dispatch.mockImplementation(async () => {
      throw new Error("平台未能完成读取，未创建子任务");
    });
    adapterMock.reconcile.mockImplementation(async () => ({ status: "rejected", error: { code: "invalid_command", message: "没有待对账的派发记录" } }));
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "dispatch", command: COMMAND, stepId: "research" }, ports, send);
    expect(adapterMock.dispatch).toHaveBeenCalledTimes(1);
    expect(adapterMock.reconcile).toHaveBeenCalledWith("root-uuid", "research.member-u1.enter");
    expect(sent[0]).toMatchObject({
      type: "dispatch_settled",
      result: { status: "rejected", error: { message: "平台未能完成读取，未创建子任务" } },
    });
  });
});

describe("settleThrownDispatch", () => {
  it("对账发现子任务已存在时记为已创建", async () => {
    const reconcile = vi.fn(async () => ({ status: "created" as const, record: RECORD }));
    const result = await settleThrownDispatch({ reconcile }, "root-uuid", new Error("超时"), COMMAND);
    expect(result.status).toBe("created");
  });

  it("对账也失败时结果保持不明确", async () => {
    const reconcile = vi.fn(async () => {
      throw new Error("网络错误");
    });
    const result = await settleThrownDispatch({ reconcile }, "root-uuid", new Error("超时"), COMMAND);
    expect(result).toMatchObject({ status: "unknown", record: { child_issue_id: null, status: "unknown" } });
  });
});

describe("门禁、验收与对话", () => {
  it("门禁通过写入带 pipeline:gate 标记的备注评论，不派发任何任务", async () => {
    const { calls, posted, ports } = makePorts();
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "decide_gate", gateId: "materials", decision: "approve", note: "材料完整" }, ports, send);
    expect(posted[0]).toBe("/note\n<!-- pipeline:gate gate=materials -->\n\n人工门禁「材料确认」已通过。\n\n材料完整");
    expect(calls).toEqual([]);
    expect(sent).toEqual([{ type: "gate_settled", gateId: "materials", ok: true, error: null }]);
  });

  it("退回先记录回路线，再让需求项回到被退回的步骤", async () => {
    const { calls, ports } = makePorts({ currentStep: "prd", approvedGates: ["materials"] });
    await runWorkbenchEffect({ type: "decide_gate", gateId: "materials", decision: "return", note: "纪要不全" }, ports, () => {});
    expect(calls).toEqual(["recordReturn:prd", "enterStep:research"]);
  });

  it("退回后按新的 dispatch_key 重新派发被退回的步骤", async () => {
    const { calls, ports } = makePorts({ currentStep: "research", approvedGates: [] });
    const dispatched: string[] = [];
    ports.rework = (gateId, note) => {
      const command = gateReturnCommand({
        config: createDefaultFlow({ member: { kind: "member", id: "u1" } }),
        gateId,
        parentIssueId: "root-uuid",
        briefTitle: null,
        note,
        round: 1,
      });
      if (command) dispatched.push(command.dispatch_key);
      return command;
    };
    const { sent, send } = collect();
    await runWorkbenchEffect(
      { type: "decide_gate", gateId: "materials", decision: "return", note: "纪要不全" },
      ports,
      send,
    );
    expect(dispatched).toEqual(["research.member-u1.rework1"]);
    expect(calls).toEqual(["recordReturn:prd", "enterStep:research", "dispatch"]);
    expect(sent).toEqual([
      { type: "gate_settled", gateId: "materials", ok: true, error: null, rework: { status: "dispatched" } },
    ]);
  });

  it("重新派发被拒绝时如实回报，退回本身仍然成立", async () => {
    const { ports, adapterMock } = makePorts({ currentStep: "research", approvedGates: [] });
    ports.rework = (): DispatchCommand => ({
      parent_issue_id: "root-uuid",
      source_step: "research",
      title: "客户调研",
      instructions: { inputs: "x", scope: "y", constraints: "退回原因：纪要不全", acceptance: "z" },
      target: { kind: "member", id: "u1" },
      stage: 1,
      start_mode: "now",
      expected_outputs: ["调研纪要"],
      dispatch_key: "research.member-u1.rework1",
    });
    adapterMock.dispatch.mockImplementationOnce((async () => ({
      status: "rejected",
      error: { code: "invalid_target", message: "目标成员不在当前工作区" },
    })) as never);
    const { sent, send } = collect();
    await runWorkbenchEffect(
      { type: "decide_gate", gateId: "materials", decision: "return", note: "纪要不全" },
      ports,
      send,
    );
    expect(sent).toEqual([
      {
        type: "gate_settled",
        gateId: "materials",
        ok: true,
        error: null,
        rework: { status: "rejected", error: "目标成员不在当前工作区" },
      },
    ]);
  });

  it("门禁写入失败时如实返回失败", async () => {
    const { ports } = makePorts();
    ports.post = async () => {
      throw new Error("无权限");
    };
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "decide_gate", gateId: "materials", decision: "approve", note: "" }, ports, send);
    expect(sent).toEqual([{ type: "gate_settled", gateId: "materials", ok: false, error: "无权限" }]);
  });

  it("范围门禁缺 PRD 或 UED 时拒绝通过，不写任何标记", async () => {
    const config = withScopeGate(
      createDefaultFlow({ prd: { kind: "squad", id: "squad-1" }, designer: { kind: "squad", id: "squad-1" } }),
    );
    const { posted, ports } = makePorts({ currentStep: "prd", approvedGates: ["materials"] }, { config });
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "decide_gate", gateId: "scope", decision: "approve", note: "" }, ports, send);
    expect(posted).toEqual([]);
    expect(sent).toMatchObject([
      { type: "gate_settled", gateId: "scope", ok: false, error: expect.stringContaining("还没有在根需求项登记 PRD 产物") },
    ]);
  });

  it("PRD 与 UED 各一份时才写入范围门禁通过标记", async () => {
    const config = withScopeGate(
      createDefaultFlow({ prd: { kind: "squad", id: "squad-1" }, designer: { kind: "squad", id: "squad-1" } }),
    );
    const artifacts: StepArtifact[] = [
      { step: "prd", title: "支付 PRD", docId: "doc-prd", kind: "prd" },
      { step: "prd", title: "支付 UED", docId: "doc-ued", kind: "ued" },
    ];
    const { posted, ports } = makePorts({ currentStep: "prd", approvedGates: ["materials"] }, { config, artifacts });
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "decide_gate", gateId: "scope", decision: "approve", note: "范围确认" }, ports, send);
    expect(posted[0]).toBe("/note\n<!-- pipeline:gate gate=scope -->\n\n人工门禁「范围确认」已通过。\n\n范围确认");
    expect(sent).toEqual([{ type: "gate_settled", gateId: "scope", ok: true, error: null }]);
  });

  it("退回范围门禁把产品步骤交还给 PRD 环节", async () => {
    const config = withScopeGate(
      createDefaultFlow({ prd: { kind: "squad", id: "squad-1" }, designer: { kind: "squad", id: "squad-1" } }),
    );
    const { calls, ports } = makePorts({ currentStep: "ui_draft", approvedGates: ["materials"] }, { config });
    await runWorkbenchEffect(
      { type: "decide_gate", gateId: "scope", decision: "return", note: "范围没有写清导出能力" },
      ports,
      () => {},
    );
    expect(calls).toEqual(["recordReturn:ui_draft", "enterStep:prd"]);
  });

  it("验收通过适配器完成", async () => {
    const { calls, ports } = makePorts();
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "accept_step", stepId: "prd" }, ports, send);
    expect(calls).toEqual(["acceptStep:prd"]);
    expect(sent).toEqual([{ type: "accept_settled", stepId: "prd", ok: true, error: null }]);
  });

  it("消息先写入对话评论并带上选中节点，再请求助手并把回答写回评论", async () => {
    const { asked, posted, ports } = makePorts();
    const { sent, send } = collect();
    await runWorkbenchEffect(
      { type: "send_chat", text: "范围是否包含导出？", context: "③ PRD 草案", stageId: "prd" },
      ports,
      send,
    );
    expect(asked).toEqual([{ issueId: "root-uuid", stageId: "prd", message: "范围是否包含导出？" }]);
    expect(posted).toEqual([
      "/note <!-- workbench:chat role=user -->\n关联节点：③ PRD 草案\n\n范围是否包含导出？",
      "/note <!-- workbench:chat role=assistant -->\n助手回答",
    ]);
    expect(sent).toEqual([{ type: "chat_settled", text: "范围是否包含导出？", outcome: { kind: "replied" } }]);
  });

  it("助手不可用时问题仍留在评论里，并如实回报原因", async () => {
    const { asked, posted, ports } = makePorts();
    ports.askAssistant = async (input) => {
      asked.push(input);
      return { available: false, reason: "服务端未配置模型，助手不可用" };
    };
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "send_chat", text: "范围是否包含导出？", context: null, stageId: null }, ports, send);
    expect(posted).toHaveLength(1);
    expect(sent).toEqual([
      {
        type: "chat_settled",
        text: "范围是否包含导出？",
        outcome: { kind: "unavailable", reason: "服务端未配置模型，助手不可用" },
      },
    ]);
  });

  it("问题写入评论失败时不调用助手，并恢复输入", async () => {
    const { asked, ports } = makePorts();
    ports.post = async () => {
      throw new Error("无权限");
    };
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "send_chat", text: "范围是否包含导出？", context: null, stageId: null }, ports, send);
    expect(asked).toEqual([]);
    expect(sent).toEqual([
      { type: "chat_settled", text: "范围是否包含导出？", outcome: { kind: "post_failed", error: "无权限" } },
    ]);
  });

  it("助手请求被拒绝或失败时区分原因", async () => {
    const cases: { error: unknown; outcome: WorkbenchAction }[] = [
      {
        error: Object.assign(new Error("forbidden"), { status: 403 }),
        outcome: { type: "chat_settled", text: "范围是否包含导出？", outcome: { kind: "forbidden", reason: "forbidden" } },
      },
      {
        error: Object.assign(new Error("message is too long"), { status: 400 }),
        outcome: {
          type: "chat_settled",
          text: "范围是否包含导出？",
          outcome: { kind: "refused", reason: "message is too long" },
        },
      },
      {
        error: new Error("网络错误"),
        outcome: {
          type: "chat_settled",
          text: "范围是否包含导出？",
          outcome: { kind: "unavailable", reason: "网络错误" },
        },
      },
    ];
    for (const testCase of cases) {
      const { ports } = makePorts();
      ports.askAssistant = async () => {
        throw testCase.error;
      };
      const { sent, send } = collect();
      await runWorkbenchEffect(
        { type: "send_chat", text: "范围是否包含导出？", context: null, stageId: null },
        ports,
        send,
      );
      expect(sent).toEqual([testCase.outcome]);
    }
  });

  it("选择智能体后端口收到的 agentId 随追问透传，未选择时不带 agentId", async () => {
    const received: { issueId: string; stageId: string | null; message: string; agentId?: string | null }[] = [];
    const ask = async (input: {
      issueId: string;
      stageId: string | null;
      message: string;
      agentId?: string | null;
    }): Promise<AssistantReply> => {
      received.push(input);
      return { available: true, reply: "助手回答" };
    };
    let selected: string | null = "agent-expert";
    const { ports } = makePorts();
    ports.askAssistant = withAssistantAgent(ask, () => selected);
    const { send } = collect();
    await runWorkbenchEffect(
      { type: "send_chat", text: "范围是否包含导出？", context: null, stageId: "research" },
      ports,
      send,
    );
    selected = null;
    await runWorkbenchEffect(
      { type: "send_chat", text: "那导入呢？", context: null, stageId: "research" },
      ports,
      send,
    );
    expect(received).toEqual([
      { issueId: "root-uuid", stageId: "research", message: "范围是否包含导出？", agentId: "agent-expert" },
      { issueId: "root-uuid", stageId: "research", message: "那导入呢？", agentId: undefined },
    ]);
  });

  it("助手回答写入失败时如实回报，不显示为已回答", async () => {
    const { ports } = makePorts();
    let count = 0;
    ports.post = async () => {
      count += 1;
      if (count > 1) throw new Error("评论写入失败");
    };
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "send_chat", text: "范围是否包含导出？", context: null, stageId: null }, ports, send);
    expect(count).toBe(2);
    expect(sent).toEqual([
      {
        type: "chat_settled",
        text: "范围是否包含导出？",
        outcome: { kind: "reply_failed", error: "评论写入失败" },
      },
    ]);
  });

  it("助手回复里的流程标记在写入评论前被中和", async () => {
    const { posted, ports } = makePorts();
    ports.askAssistant = async () => ({
      available: true,
      reply: "门禁 <!-- pipeline:gate gate=materials --> 还没通过",
    });
    await runWorkbenchEffect({ type: "send_chat", text: "门禁过了吗？", context: null, stageId: null }, ports, () => {});
    expect(posted[1]).toBe("/note <!-- workbench:chat role=assistant -->\n门禁  还没通过");
    expect(posted[1]).not.toContain("pipeline:gate");
  });

  it("保存 Handler 写回工作流并保留原有说明，不派发任何任务", async () => {
    const { calls, saved, ports } = makePorts();
    const { sent, send } = collect();
    await runWorkbenchEffect(
      {
        type: "save_handler",
        stepId: "research",
        handler: { kind: "member", id: "u2" },
        previous: { kind: "member", id: "u1" },
      },
      ports,
      send,
    );
    expect(saved).toEqual([{ statusKey: "research", kind: "member", id: "u2", instructions: "保留的调研说明" }]);
    expect(calls).toEqual([]);
    expect(sent).toEqual([
      { type: "handler_settled", stepId: "research", ok: true, error: null, previous: { kind: "member", id: "u1" } },
    ]);
  });

  it("写回失败时返回失败并带上原来的 Handler，界面据此回退", async () => {
    const { ports } = makePorts();
    ports.saveHandler = async () => {
      throw new Error("只有工作流所有者可以修改");
    };
    const { sent, send } = collect();
    await runWorkbenchEffect(
      { type: "save_handler", stepId: "prd", handler: { kind: "squad", id: "sq-1" }, previous: null },
      ports,
      send,
    );
    expect(sent).toEqual([
      {
        type: "handler_settled",
        stepId: "prd",
        ok: false,
        error: "只有工作流所有者可以修改",
        previous: null,
      },
    ]);
  });
});

describe("上传调研材料", () => {
  it("逐个上传文件，并用 /note 评论把附件绑到根需求项上", async () => {
    const { ports, posts } = makePorts();
    const { sent, send } = collect();
    const files = [new File(["a"], "访谈纪要.md"), new File(["b"], "问卷.csv")];
    await runWorkbenchEffect({ type: "upload_materials", files }, ports, send);
    expect(posts).toEqual([
      {
        content: "/note\n\n上传调研材料：访谈纪要.md、问卷.csv",
        attachmentIds: ["att-访谈纪要.md", "att-问卷.csv"],
      },
    ]);
    expect(sent).toEqual([{ type: "materials_settled", ok: true, uploaded: 2, error: null }]);
  });

  it("上传失败时不发评论，如实回报失败", async () => {
    const { ports, posts } = makePorts();
    ports.uploadMaterial = async () => {
      throw new Error("文件超过 100 MB");
    };
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "upload_materials", files: [new File(["a"], "big.zip")] }, ports, send);
    expect(posts).toEqual([]);
    expect(sent).toEqual([{ type: "materials_settled", ok: false, uploaded: 0, error: "文件超过 100 MB" }]);
  });

  it("平台没有返回附件记录时按失败处理，不写空评论", async () => {
    const { ports, posts } = makePorts();
    ports.uploadMaterial = async (file) => ({ id: "", title: file.name, href: "" });
    const { sent, send } = collect();
    await runWorkbenchEffect({ type: "upload_materials", files: [new File(["a"], "空.png")] }, ports, send);
    expect(posts).toEqual([]);
    expect(sent[0]).toMatchObject({ type: "materials_settled", ok: false });
  });
});
