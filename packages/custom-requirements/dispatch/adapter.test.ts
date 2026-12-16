// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgentTask, CreateIssueRequest } from "@multica/core/types";
import type { FlowConfig, FlowStep } from "../collab";
import { createMulticaDispatchAdapter } from "./adapter";
import type {
  DispatchAgentLike,
  DispatchCommentLike,
  DispatchIssueLike,
  DispatchMemberLike,
  DispatchSquadLike,
  MulticaDispatchGateway,
} from "./gateway";
import type { DispatchCommand, HandlerRef } from "../collab";

// The flow contract in ../collab is used as published. Only the platform is
// faked: a workspace that answers like Multica does for the cases the adapter
// relies on. Its run rule mirrors server/internal/service/issue_trigger.go: an
// agent or squad assignee created outside backlog starts one run — for a
// squad, against its leader only.

function step(id: string, order: number, title: string, expectedOutputs: string[]): FlowStep {
  return { id, order, title, summary: "", handler: null, role: null, expectedOutputs, assistants: [] };
}

const CONFIG: FlowConfig = {
  steps: [step("research", 1, "客户调研", ["访谈纪要"]), step("prd", 2, "PRD 草案", ["PRD Doc"])],
  gates: [{ id: "materials", title: "材料确认", summary: "", afterStep: "research", unlocks: ["prd"] }],
};

interface FakeWorkspace {
  root: DispatchIssueLike;
  comments: DispatchCommentLike[];
  children: DispatchIssueLike[];
  runs: Record<string, AgentTask[]>;
  members: DispatchMemberLike[];
  agents: DispatchAgentLike[];
  squads: DispatchSquadLike[];
  calls: string[];
  requests: CreateIssueRequest[];
  /** Lets a test replace a call, e.g. to lose the answer of a create. */
  onCreate?: (request: CreateIssueRequest) => Promise<DispatchIssueLike>;
  onGetIssue?: () => Promise<DispatchIssueLike>;
  onAddComment?: (issueId: string, content: string) => Promise<void>;
}

function workspace(overrides: Partial<FakeWorkspace> = {}): FakeWorkspace {
  return {
    root: { id: "root-1", title: "支付重构", description: null, status: "in_progress", priority: "high", project_id: null },
    comments: [{ content: "/note\n<!-- collab:step step=research -->", created_at: "2026-12-09T10:00:00Z" }],
    children: [],
    runs: {},
    members: [{ id: "member-row-1", user_id: "user-1" }],
    agents: [
      { id: "agent-pm", name: "ProductManager", runtime_bound: true },
      { id: "agent-designer", name: "Designer", runtime_bound: true },
      { id: "agent-leader", name: "Leader", runtime_bound: true },
      { id: "agent-unbound", name: "未绑定", runtime_bound: false },
      { id: "agent-gone", name: "已归档", archived_at: "2026-12-01T00:00:00Z", runtime_bound: true },
    ],
    squads: [{ id: "squad-1", leader_id: "agent-leader" }],
    calls: [],
    requests: [],
    ...overrides,
  };
}

function fakeGateway(ws: FakeWorkspace): MulticaDispatchGateway {
  const platformCreate = async (request: CreateIssueRequest): Promise<DispatchIssueLike> => {
    const id = `child-${ws.children.length + 1}`;
    ws.children.push({
      id,
      title: request.title,
      description: request.description ?? null,
      status: request.status ?? "todo",
      parent_issue_id: request.parent_issue_id ?? null,
    });
    if ((request.assignee_type === "agent" || request.assignee_type === "squad") && request.status !== "backlog" && request.assignee_id) {
      ws.runs[id] = [
        {
          id: `run-${id}`,
          agent_id:
            request.assignee_type === "squad"
              ? ws.squads.find((squad) => squad.id === request.assignee_id)!.leader_id
              : request.assignee_id,
          squad_id: request.assignee_type === "squad" ? request.assignee_id : undefined,
          is_leader_task: request.assignee_type === "squad",
          status: "queued",
          created_at: "2026-12-09T10:10:00Z",
        } as AgentTask,
      ];
    }
    return ws.children[ws.children.length - 1]!;
  };
  return {
    getIssue: async (id) => {
      ws.calls.push(`getIssue:${id}`);
      return ws.onGetIssue ? ws.onGetIssue() : ws.root;
    },
    listComments: async (id) => {
      ws.calls.push(`listComments:${id}`);
      return ws.comments;
    },
    listChildren: async (id) => {
      ws.calls.push(`listChildren:${id}`);
      return ws.children;
    },
    listRuns: async (id) => {
      ws.calls.push(`listRuns:${id}`);
      return ws.runs[id] ?? [];
    },
    createIssue: async (request) => {
      ws.calls.push("createIssue");
      ws.requests.push(request);
      return ws.onCreate ? ws.onCreate(request) : platformCreate(request);
    },
    addComment: async (issueId, content) => {
      ws.calls.push(`addComment:${issueId}`);
      if (ws.onAddComment) return ws.onAddComment(issueId, content);
      ws.comments.push({ content, created_at: `2026-12-09T11:${10 + ws.comments.length}:00Z` });
    },
    listMembers: async () => ws.members,
    listAgents: async () => ws.agents,
    listSquads: async () => ws.squads,
  };
}

function command(overrides: Partial<DispatchCommand> = {}): DispatchCommand {
  return {
    parent_issue_id: "root-1",
    source_step: "research",
    title: "整理访谈纪要",
    instructions: { inputs: "访谈录音", scope: "纪要", constraints: "", acceptance: "覆盖全部问题" },
    target: { kind: "member", id: "member-row-1" },
    stage: 1,
    start_mode: "now",
    expected_outputs: ["访谈纪要 Doc"],
    dispatch_key: "research.member-member-row-1.notes",
    ...overrides,
  };
}

const PM: HandlerRef = { kind: "agent", id: "agent-pm" };
const SQUAD: HandlerRef = { kind: "squad", id: "squad-1" };

function setup(ws = workspace()) {
  const gateway = fakeGateway(ws);
  const adapter = createMulticaDispatchAdapter(gateway, { config: () => CONFIG });
  return { ws, gateway, adapter };
}

const creates = (ws: FakeWorkspace) => ws.calls.filter((call) => call === "createIssue").length;

describe("multica dispatch adapter: dispatch", () => {
  it("member：只创建并分配子 Issue，不产生 Agent 运行", async () => {
    const { ws, adapter } = setup();
    const result = await adapter.dispatch(command());

    expect(result.status).toBe("created");
    expect(ws.requests).toHaveLength(1);
    expect(ws.requests[0]).toMatchObject({
      parent_issue_id: "root-1",
      // The platform stores a member assignee as the user id behind the member row.
      assignee_type: "member",
      assignee_id: "user-1",
      status: "todo",
      stage: 1,
      title: "整理访谈纪要",
    });
    expect(ws.requests[0]!.blocked_by).toBeUndefined();
    expect(ws.runs).toEqual({});
    // The association travels inside the child issue: no extra write.
    expect(ws.calls).not.toContain("addComment:root-1");
    expect(result).toMatchObject({ record: { child_issue_id: "child-1", status: "created" } });
  });

  it("agent + now：子 Issue 分配给智能体并以 todo 创建，由平台启动运行", async () => {
    const { ws, adapter } = setup();
    const result = await adapter.dispatch(command({ target: PM, dispatch_key: "research.agent-agent-pm.notes" }));
    expect(result.status).toBe("created");
    expect(ws.requests[0]).toMatchObject({ assignee_type: "agent", assignee_id: "agent-pm", status: "todo" });
    // What the platform started, not what the adapter claims: the result only says the issue exists.
    expect(ws.runs["child-1"]?.[0]).toMatchObject({ agent_id: "agent-pm", status: "queued" });
    expect(result).not.toHaveProperty("run");
  });

  it("agent + backlog：子 Issue 以 backlog 创建，只待命不启动", async () => {
    const { ws, adapter } = setup();
    const result = await adapter.dispatch(
      command({ target: PM, start_mode: "backlog", dispatch_key: "research.agent-agent-pm.notes" }),
    );
    expect(result.status).toBe("created");
    expect(ws.requests[0]).toMatchObject({ assignee_type: "agent", assignee_id: "agent-pm", status: "backlog" });
    expect(ws.runs).toEqual({});
  });

  it("squad：只把子 Issue 路由给 Squad，平台仅启动 Leader，不向成员 fan-out", async () => {
    const { ws, adapter } = setup();
    await adapter.dispatch(command({ target: SQUAD, dispatch_key: "research.squad-squad-1.enter" }));

    expect(ws.requests).toHaveLength(1);
    expect(ws.requests[0]).toMatchObject({ assignee_type: "squad", assignee_id: "squad-1", status: "todo" });
    const started = Object.values(ws.runs).flat();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ agent_id: "agent-leader", squad_id: "squad-1", is_leader_task: true });
  });

  it("Stage 表达同父任务顺序，不建立兄弟任务依赖", async () => {
    const { ws, adapter } = setup();
    await adapter.dispatch(command({ stage: 3, dispatch_key: "research.member-member-row-1.late" }));
    expect(ws.requests[0]).toMatchObject({ stage: 3, parent_issue_id: "root-1" });
    expect(ws.requests[0]!.blocked_by).toBeUndefined();
  });

  it("子 Issue 描述带派发标记与任务说明", async () => {
    const { ws, adapter } = setup();
    await adapter.dispatch(command());
    expect(ws.requests[0]!.description).toContain("<!-- collab:dispatch key=research.member-member-row-1.notes ");
    expect(ws.requests[0]!.description).toContain("访谈录音");
  });

  it("派发前读取需求项的最新状态与目录，而不是页面缓存的旧值", async () => {
    const { ws, adapter } = setup();
    await adapter.dispatch(command());
    expect(ws.calls.slice(0, 4)).toEqual([
      "getIssue:root-1",
      "listComments:root-1",
      "listChildren:root-1",
      "createIssue",
    ]);
  });

  it("输入不完整时按契约拒绝，不调用平台写入", async () => {
    const { ws, adapter } = setup();
    const result = await adapter.dispatch(
      command({ instructions: { inputs: "访谈录音", scope: "纪要", constraints: "", acceptance: " " } }),
    );
    expect(result).toMatchObject({ status: "rejected", error: { code: "invalid_command", field: "instructions.acceptance" } });
    expect(ws.requests).toEqual([]);
  });

  it("门禁未通过时拒绝向被锁步骤派发", async () => {
    const ws = workspace({ comments: [{ content: "<!-- collab:step step=prd -->", created_at: "2026-12-09T10:00:00Z" }] });
    const { adapter } = setup(ws);
    const result = await adapter.dispatch(command({ source_step: "prd", dispatch_key: "prd.agent-agent-pm.draft" }));
    expect(result).toMatchObject({ status: "rejected", error: { code: "gate_locked" } });
    expect(ws.requests).toEqual([]);
  });

  it("门禁通过后（MULT-28 的门禁标记）同一派发被接受", async () => {
    const ws = workspace({
      comments: [
        { content: "<!-- collab:step step=prd -->", created_at: "2026-12-09T10:00:00Z" },
        { content: "<!-- pipeline:gate gate=materials -->", created_at: "2026-12-09T10:05:00Z" },
      ],
    });
    const { adapter } = setup(ws);
    const result = await adapter.dispatch(command({ source_step: "prd", target: PM, dispatch_key: "prd.agent-agent-pm.draft" }));
    expect(result.status).toBe("created");
  });
});

describe("multica dispatch adapter: no duplicate, no stale dispatch", () => {
  it("连点两次：同一个 dispatch_key 只创建一个子任务", async () => {
    const { ws, adapter } = setup();
    const [first, second] = await Promise.all([adapter.dispatch(command()), adapter.dispatch(command())]);

    expect(ws.requests).toHaveLength(1);
    expect([first.status, second.status].sort()).toEqual(["created", "rejected"]);
    expect(second).toMatchObject({ status: "rejected", error: { code: "duplicate_dispatch_key" } });
  });

  it("对话消息里引用的派发记录不锁住阶段", async () => {
    const ws = workspace({
      comments: [
        { content: "/note\n<!-- collab:step step=research -->", created_at: "2026-12-09T10:00:00Z" },
        {
          content:
            "/note <!-- workbench:chat role=user -->\n<!-- collab:dispatch key=research.member-member-row-1.notes parent=root-1 step=research target=member:member-row-1 mode=now -->\n这样派发对吗？",
          created_at: "2026-12-09T10:05:00Z",
        },
      ],
    });
    const { adapter } = setup(ws);
    const result = await adapter.dispatch(command());
    expect(result.status).toBe("created");
    expect(ws.requests).toHaveLength(1);
  });

  it("页面重开后同一 key 仍被拒绝：记录从子 Issue 描述恢复", async () => {
    const ws = workspace();
    await setup(ws).adapter.dispatch(command());

    const again = await setup(ws).adapter.dispatch(command());
    expect(again).toMatchObject({ status: "rejected", error: { code: "duplicate_dispatch_key" } });
    expect(ws.requests).toHaveLength(1);
  });

  it("当前步骤变化后拒绝过期派发，不创建任何子任务", async () => {
    const ws = workspace({ comments: [{ content: "<!-- collab:step step=prd -->", created_at: "2026-12-09T10:00:00Z" }] });
    const { adapter } = setup(ws);
    const result = await adapter.dispatch(command({ source_step: "research" }));

    expect(result).toMatchObject({ status: "rejected", error: { code: "stale_step" } });
    expect(ws.requests).toEqual([]);
  });

  it("目标用平台的最新目录校验：已归档或未绑定运行时的智能体被拒绝", async () => {
    const { ws, adapter } = setup();
    const archived = await adapter.dispatch(command({ target: { kind: "agent", id: "agent-gone" }, dispatch_key: "research.agent-agent-gone.notes" }));
    expect(archived).toMatchObject({ status: "rejected", error: { code: "invalid_target" } });

    const unbound = await adapter.dispatch(
      command({ target: { kind: "agent", id: "agent-unbound" }, dispatch_key: "research.agent-agent-unbound.notes" }),
    );
    expect(unbound).toMatchObject({ status: "rejected", error: { code: "invalid_target" } });
    expect(ws.requests).toEqual([]);
  });

  it("缺少父任务时不调用平台", async () => {
    const { ws, adapter } = setup();
    const result = await adapter.dispatch(command({ parent_issue_id: "  " }));
    expect(result).toMatchObject({ status: "rejected", error: { code: "invalid_command", field: "parent_issue_id" } });
    expect(ws.calls).toEqual([]);
  });
});

describe("multica dispatch adapter: refused calls", () => {
  it("平台明确拒绝（403）时返回权限错误，不留锁记录，修复后同一 key 可以重试", async () => {
    let refuse = true;
    const ws = workspace({
      onCreate: async (request) => {
        if (refuse) throw Object.assign(new Error("you do not have permission"), { status: 403 });
        return { id: "child-1", title: request.title, description: request.description ?? null, status: "todo" };
      },
    });
    const { adapter } = setup(ws);

    const refused = await adapter.dispatch(command());
    expect(refused).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(ws.calls).not.toContain("addComment:root-1");

    refuse = false;
    expect((await adapter.dispatch(command())).status).toBe("created");
  });

  it("平台拒绝请求本身（400）时带上平台给出的原因", async () => {
    const ws = workspace({
      onCreate: async () => {
        throw Object.assign(new Error("parent issue not found in this workspace"), { status: 400 });
      },
    });
    const { adapter } = setup(ws);
    const result = await adapter.dispatch(command());
    expect(result).toMatchObject({
      status: "rejected",
      error: { code: "invalid_command", message: expect.stringContaining("parent issue not found in this workspace") },
    });
  });

  it("派发前读不到需求项时不做任何写入，并把读取失败抛给调用方", async () => {
    const ws = workspace({ onGetIssue: async () => { throw new TypeError("Failed to fetch"); } });
    const { adapter } = setup(ws);

    await expect(adapter.dispatch(command())).rejects.toThrow("平台未能完成读取，未创建子任务");
    expect(ws.requests).toEqual([]);
  });

  it("读取需求项没有权限（403）时返回权限错误", async () => {
    const ws = workspace({ onGetIssue: async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); } });
    const { adapter } = setup(ws);
    expect(await adapter.dispatch(command())).toMatchObject({
      status: "rejected",
      error: { code: "permission_denied" },
    });
  });
});

describe("multica dispatch adapter: unknown outcome", () => {
  /** The create call never answers; whether it landed is the test's choice. */
  function lostAnswer(landed: boolean): FakeWorkspace {
    const ws = workspace();
    ws.onCreate = async (request) => {
      if (landed) {
        ws.children.push({
          id: "child-1",
          title: request.title,
          description: request.description ?? null,
          status: request.status ?? "todo",
          parent_issue_id: request.parent_issue_id ?? null,
        });
      }
      throw new TypeError("Failed to fetch");
    };
    return ws;
  }

  it("创建结果不明确时先查询对账：子任务已存在则记为已创建", async () => {
    const ws = lostAnswer(true);
    const { adapter } = setup(ws);

    const result = await adapter.dispatch(command());
    expect(result).toMatchObject({ status: "created", record: { child_issue_id: "child-1" } });
    expect(creates(ws)).toBe(1);
    expect(ws.calls).not.toContain("addComment:root-1");
  });

  it("对账查不到时结果保持未知，并在根 Issue 留下锁记录", async () => {
    const ws = lostAnswer(false);
    const { adapter } = setup(ws);

    const result = await adapter.dispatch(command());
    expect(result).toMatchObject({ status: "unknown", record: { status: "unknown", child_issue_id: null } });
    expect(ws.comments[1]!.content).toContain("<!-- collab:dispatch key=research.member-member-row-1.notes ");
  });

  it("未知结果不会被盲目重试：同一 key 再次派发被拒绝", async () => {
    const ws = lostAnswer(false);
    const { adapter } = setup(ws);
    await adapter.dispatch(command());

    const again = await adapter.dispatch(command());
    expect(again).toMatchObject({ status: "rejected", error: { code: "outcome_unknown" } });
    expect(creates(ws)).toBe(1);
  });

  it("锁记录让重开后的页面也不会重复创建", async () => {
    const ws = lostAnswer(false);
    await setup(ws).adapter.dispatch(command());

    const again = await setup(ws).adapter.dispatch(command());
    expect(again).toMatchObject({ status: "rejected", error: { code: "outcome_unknown" } });
    expect(creates(ws)).toBe(1);
  });

  it("锁记录写入也失败时，本次会话内仍然不会重复创建", async () => {
    const ws = lostAnswer(false);
    ws.onAddComment = async () => {
      throw new TypeError("Failed to fetch");
    };
    const { adapter } = setup(ws);
    const result = await adapter.dispatch(command());

    expect(result).toMatchObject({ status: "unknown", record: { status: "unknown" } });
    expect(result).toMatchObject({ message: expect.stringContaining("派发记录未能写入平台") });
    expect(await adapter.dispatch(command())).toMatchObject({ status: "rejected", error: { code: "outcome_unknown" } });
    expect(creates(ws)).toBe(1);
  });

  it("reconcile 只读：查到子任务就落定，查不到仍为未知且不再创建", async () => {
    const ws = lostAnswer(false);
    const { adapter } = setup(ws);
    await adapter.dispatch(command());

    expect(await adapter.reconcile("root-1", command().dispatch_key)).toMatchObject({
      status: "unknown",
      record: { status: "unknown" },
    });

    // The lost create turns up later.
    ws.children.push({ id: "child-9", title: "整理访谈纪要", description: ws.requests[0]!.description ?? null, status: "todo" });
    expect(await adapter.reconcile("root-1", command().dispatch_key)).toMatchObject({
      status: "created",
      record: { child_issue_id: "child-9", status: "created" },
    });
    expect(creates(ws)).toBe(1);
  });

  it("reconcile 一个没有记录的 key 时明确告知，不做任何写入", async () => {
    const { ws, adapter } = setup();
    const result = await adapter.reconcile("root-1", "no-such-key");
    expect(result).toMatchObject({ status: "rejected", error: { code: "invalid_command", field: "dispatch_key" } });
    expect(ws.calls.filter((call) => call.startsWith("addComment") || call === "createIssue")).toEqual([]);
  });
});

describe("multica dispatch adapter: run state", () => {
  it("collectFacts 把 Issue、运行与步骤标记汇成图形可读的事实", async () => {
    const { adapter } = setup();
    await adapter.dispatch(command({ target: PM, dispatch_key: "research.agent-agent-pm.notes" }));

    const facts = await adapter.collectFacts("root-1");
    expect(facts.currentStep).toBe("research");
    expect(facts.tasks).toHaveLength(1);
    expect(facts.tasks[0]).toMatchObject({
      title: "整理访谈纪要",
      issueStatus: "todo",
      run: { status: "queued" },
      record: { child_issue_id: "child-1" },
    });
  });

  it("进入步骤、业务验收与退回都写在根 Issue 评论里，并被再次读出", async () => {
    const { adapter } = setup();

    await adapter.enterStep("root-1", "prd");
    await adapter.recordReturn("root-1", "prd", "research");
    await adapter.acceptStep("root-1", "research");

    const facts = await adapter.collectFacts("root-1");
    expect(facts.currentStep).toBe("prd");
    expect(facts.acceptedSteps).toEqual(["research"]);
    expect(facts.returns).toEqual([{ fromStep: "prd", toStep: "research", open: true }]);

    await adapter.resolveReturn("root-1", "prd", "research");
    expect((await adapter.collectFacts("root-1")).returns).toEqual([{ fromStep: "prd", toStep: "research", open: false }]);
  });

  it("适配器写在根 Issue 上的评论都是 /note：记录状态不会触发智能体运行", async () => {
    const { ws, adapter } = setup();
    await adapter.enterStep("root-1", "prd");
    await adapter.recordReturn("root-1", "prd", "research");
    await adapter.acceptStep("root-1", "research");
    await adapter.resolveReturn("root-1", "prd", "research");

    const written = ws.comments.slice(1);
    expect(written).toHaveLength(4);
    for (const comment of written) expect(comment.content?.startsWith("/note\n<!-- collab:")).toBe(true);
  });

  it("未知的流程步骤不会被写成标记", async () => {
    const { ws, adapter } = setup();
    await expect(adapter.enterStep("root-1", "no such step")).rejects.toThrow("未知流程步骤");
    await expect(adapter.enterStep("root-1", "prd extra")).rejects.toThrow("未知流程步骤");
    await expect(adapter.recordReturn("root-1", "prd", "prd")).rejects.toThrow("不能是当前步骤");
    expect(ws.calls).not.toContain("addComment:root-1");
  });

  it("进入步骤后，上一步骤的派发成为过期派发", async () => {
    const { ws, adapter } = setup();
    await adapter.enterStep("root-1", "prd");
    const result = await adapter.dispatch(command({ source_step: "research" }));
    expect(result).toMatchObject({ status: "rejected", error: { code: "stale_step" } });
    expect(ws.requests).toEqual([]);
  });
});
