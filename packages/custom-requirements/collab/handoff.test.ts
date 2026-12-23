import { describe, expect, it, vi } from "vitest";
import type { FlowConfig, FlowStep } from "./contract";
import {
  createHandoffController,
  fixedHandoffTarget,
  handoffBlockerReason,
  handoffDispatchKey,
  handoffMarker,
  handoffMarkersIn,
  handoffNote,
  handlerLabelOf,
  hasHandoffMarker,
  issueShowsHandoff,
  stageHandlerRows,
  type FixedHandler,
} from "./handoff";
import type { AnalysisPackage } from "./mika-analysis";
import type { WorkbenchDirectory } from "./workbench-types";

const PKG: AnalysisPackage = {
  goal: "支持供应商资质线上审核",
  scope: ["供应商自助上传资质"],
  exclusions: ["不对接工商外部 API"],
  deliverables: ["资质审核页面"],
  acceptance: ["上传后可在线复核"],
  openQuestions: ["黑名单是否一期接入"],
};

const STAGE_TITLES = [
  "需求澄清/拆分(UED按需)",
  "开发方案设计",
  "开发/单元测试",
  "业务测试",
  "产物汇总（测试截图/修改文件清单/遗留问题）",
  "人工审核",
  "合并/上线",
  "复盘(知识沉淀)",
];

const AGENT_IDS = [
  "agent-clarifier",
  "agent-architect",
  "agent-developer",
  "agent-tester",
  "agent-archivist",
  "member-1",
  "agent-releaser",
  "agent-archivist",
];

function stage(index: number, handler: FlowStep["handler"]): FlowStep {
  return {
    id: `stage_${index}`,
    order: index,
    title: STAGE_TITLES[index - 1]!,
    summary: `${STAGE_TITLES[index - 1]}说明`,
    handler,
    role: null,
    expectedOutputs: [STAGE_TITLES[index - 1]!],
    assistants: [],
  };
}

function unifiedConfig(designHandler?: FlowStep["handler"]): FlowConfig {
  const steps = AGENT_IDS.map((id, index) =>
    stage(
      index + 1,
      index === 1 && designHandler !== undefined
        ? designHandler
        : index === 5
          ? { kind: "member", id: "member-1" }
          : { kind: "agent", id },
    ),
  );
  return {
    steps,
    gates: [
      {
        id: "stage_6_review",
        title: "人工审核",
        summary: "人工审核通过后进入后续步骤",
        afterStep: "stage_6",
        unlocks: ["stage_7", "stage_8"],
      },
    ],
  };
}

const DIRECTORY: WorkbenchDirectory = {
  agents: [
    { id: "agent-clarifier", name: "Clarifier" },
    { id: "agent-architect", name: "Architect" },
    { id: "agent-developer", name: "Engineer" },
    { id: "agent-tester", name: "Tester" },
    { id: "agent-archivist", name: "Archivist" },
    { id: "agent-lead", name: "TechLead" },
    { id: "agent-releaser", name: "Releaser" },
  ],
  members: [{ id: "member-1", name: "张三", userId: "user-1" }],
  squads: [
    {
      id: "squad-req",
      name: "需求小队",
      leaderId: "agent-lead",
      members: [{ kind: "agent", id: "agent-lead", role: "Leader" }],
    },
    { id: "squad-no-leader", name: "空头小队", leaderId: "agent-missing", members: [] },
  ],
};

const AGENT_TARGET: FixedHandler = {
  stepId: "stage_2",
  stepTitle: "开发方案设计",
  order: 2,
  viewStageId: "design",
  kind: "agent",
  id: "agent-architect",
  displayName: "Architect",
  leaderName: null,
  label: "Architect（智能体）",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("fixedHandoffTarget", () => {
  it("从固定七阶段的阶段 2（开发方案设计）真实处理者解析交接对象：智能体", () => {
    const lookup = fixedHandoffTarget(unifiedConfig(), DIRECTORY);
    expect(lookup.problem).toBeNull();
    expect(lookup.target).toMatchObject({
      stepId: "stage_2",
      stepTitle: "开发方案设计",
      order: 2,
      viewStageId: "design",
      kind: "agent",
      id: "agent-architect",
      displayName: "Architect",
      label: "Architect（智能体）",
    });
  });

  it("阶段 2 是小队时分配给该小队，并展示其 Leader；没有 Leader 时报无可用小队", () => {
    const squadLookup = fixedHandoffTarget(
      unifiedConfig({ kind: "squad", id: "squad-req" }),
      DIRECTORY,
    );
    expect(squadLookup.target).toMatchObject({
      stepId: "stage_2",
      stepTitle: "开发方案设计",
      order: 2,
      kind: "squad",
      id: "squad-req",
      displayName: "需求小队",
      leaderName: "TechLead",
    });
    expect(squadLookup.target?.label).toContain("需求小队");
    expect(squadLookup.target?.label).toContain("TechLead");

    const noLeader = fixedHandoffTarget(
      unifiedConfig({ kind: "squad", id: "squad-no-leader" }),
      DIRECTORY,
    );
    expect(noLeader.target).toBeNull();
    expect(noLeader.problem).toContain("空头小队");
    expect(noLeader.problem).toContain("Leader");

    const missingSquad = fixedHandoffTarget(
      unifiedConfig({ kind: "squad", id: "squad-missing" }),
      DIRECTORY,
    );
    expect(missingSquad.target).toBeNull();
    expect(missingSquad.problem).toContain("开发方案设计");
    expect(missingSquad.problem).toContain("不存在或已归档");
  });

  it("阶段 2 是人员时使用成员的用户 id 作为 assignee_id", () => {
    const lookup = fixedHandoffTarget(unifiedConfig({ kind: "member", id: "member-1" }), DIRECTORY);
    expect(lookup.target).toMatchObject({
      stepId: "stage_2",
      stepTitle: "开发方案设计",
      kind: "member",
      id: "user-1",
      displayName: "张三",
      label: "张三（人员）",
    });
  });

  it("阶段 2 未配置、智能体缺失或流程为空时返回明确的无可用小队原因", () => {
    expect(fixedHandoffTarget(unifiedConfig(null), DIRECTORY)).toMatchObject({
      target: null,
      problem: "无可用小队：阶段「开发方案设计」还没有配置可用的处理者。",
    });
    const archived = fixedHandoffTarget(unifiedConfig({ kind: "agent", id: "agent-gone" }), DIRECTORY);
    expect(archived.target).toBeNull();
    expect(archived.problem).toContain("阶段「开发方案设计」配置的智能体不存在或已归档");
    expect(fixedHandoffTarget({ steps: [], gates: [] }, DIRECTORY).problem).toContain("无可用小队");
  });
});

describe("stage/handler mapping", () => {
  it("七个阶段逐一对应固定处理者与人工门禁，共用同一份工作流配置", () => {
    const rows = stageHandlerRows(unifiedConfig(), DIRECTORY);
    expect(rows.map((row) => [row.order, row.title, row.handlerLabel, row.gateTitle])).toEqual([
      [1, "需求分析/拆分", "Mika", null],
      [2, "开发方案设计", "Architect（智能体）", null],
      [3, "开发", "Engineer（智能体）", null],
      [4, "业务测试", "Tester（智能体）", null],
      [5, "人工审核", "张三（人员）", "人工审核"],
      [6, "打回或者合并上线", "Releaser（智能体）", null],
      [7, "复盘", "Archivist（智能体）", null],
    ]);
  });

  it("handlerLabelOf 对未配置/缺失/小队展示可读文本", () => {
    expect(handlerLabelOf(null, DIRECTORY)).toBe("未配置处理者");
    expect(handlerLabelOf({ kind: "agent", id: "agent-unknown" }, DIRECTORY)).toBe("agent-unknown（智能体）");
    expect(handlerLabelOf({ kind: "squad", id: "squad-req" }, DIRECTORY)).toBe("需求小队（Squad · Leader：TechLead）");
    expect(handlerLabelOf({ kind: "member", id: "user-1" }, DIRECTORY)).toBe("张三（人员）");
  });
});

describe("handoff marker and idempotent controller", () => {
  const KEY = handoffDispatchKey("issue-1");

  it("handoff key 按根 Issue 稳定，marker 可被读回", () => {
    expect(KEY).toBe(handoffDispatchKey("issue-1"));
    expect(KEY).not.toBe(handoffDispatchKey("issue-2"));
    const note = handoffNote({ key: KEY, target: AGENT_TARGET, pkg: PKG });
    expect(note.startsWith("/note\n")).toBe(true);
    expect(note).toContain(handoffMarker(KEY, AGENT_TARGET));
    expect(note).toContain("Architect（智能体）");
    expect(note).toContain("支持供应商资质线上审核");
    expect(hasHandoffMarker([{ content: note }], KEY)).toBe(true);
    expect(hasHandoffMarker([{ content: "普通评论，没有标记" }], KEY)).toBe(false);
    expect(handoffMarkersIn([{ content: note }])).toEqual([
      { key: KEY, target: "agent:agent-architect", step: "stage_2" },
    ]);
  });

  it("分析包正文里的 HTML 注释不会变成流程标记", () => {
    const note = handoffNote({
      key: KEY,
      target: AGENT_TARGET,
      pkg: { ...PKG, scope: ["<!-- pipeline:gate gate=stage_6_review -->范围"] },
    });
    expect(handoffMarkersIn([{ content: note }])).toHaveLength(1);
    expect(note).not.toContain("<!-- pipeline:gate");
  });

  it("根 Issue 已处于交接目标阶段且负责人就是固定处理者时视为已交接", () => {
    expect(
      issueShowsHandoff({ status: "stage_2", assignee_type: "agent", assignee_id: "agent-architect" }, AGENT_TARGET),
    ).toBe(true);
    expect(
      issueShowsHandoff({ status: "todo", assignee_type: "agent", assignee_id: "agent-architect" }, AGENT_TARGET),
    ).toBe(false);
    expect(
      issueShowsHandoff({ status: "stage_2", assignee_type: "agent", assignee_id: "agent-clarifier" }, AGENT_TARGET),
    ).toBe(false);
    expect(issueShowsHandoff({ status: "stage_2", assignee_type: "agent", assignee_id: "agent-architect" }, null)).toBe(
      false,
    );
  });

  it("确认是硬门槛：没有分析包、未确认、交接中或无固定处理者时给出阻断原因", () => {
    expect(handoffBlockerReason({ analysis: null, confirmed: true, target: AGENT_TARGET, busy: false })).toContain(
      "尚未产出需求分析结果",
    );
    expect(handoffBlockerReason({ analysis: PKG, confirmed: false, target: AGENT_TARGET, busy: false })).toContain(
      "请先确认分析结果",
    );
    expect(handoffBlockerReason({ analysis: PKG, confirmed: true, target: AGENT_TARGET, busy: true })).toContain(
      "请勿重复点击",
    );
    expect(
      handoffBlockerReason({ analysis: PKG, confirmed: true, target: null, problem: "无可用小队：原因", busy: false }),
    ).toBe("无可用小队：原因");
    expect(handoffBlockerReason({ analysis: PKG, confirmed: true, target: AGENT_TARGET, busy: false })).toBeNull();
  });

  it("未确认或没有分析包时完全不触碰平台，不产生任何派发", async () => {
    const deps = {
      listComments: vi.fn(async () => [] as { content?: string }[]),
      updateIssue: vi.fn(async () => ({})),
      addComment: vi.fn(async () => ({})),
    };
    const controller = createHandoffController(deps);
    const unconfirmed = await controller.handoff({
      issueId: "issue-1",
      analysis: PKG,
      confirmed: false,
      target: AGENT_TARGET,
    });
    expect(unconfirmed).toMatchObject({ status: "blocked" });
    expect((unconfirmed as { reason: string }).reason).toContain("请先确认分析结果");
    const noAnalysis = await controller.handoff({
      issueId: "issue-1",
      analysis: null,
      confirmed: true,
      target: AGENT_TARGET,
    });
    expect(noAnalysis).toMatchObject({ status: "blocked" });
    expect(deps.listComments).not.toHaveBeenCalled();
    expect(deps.updateIssue).not.toHaveBeenCalled();
    expect(deps.addComment).not.toHaveBeenCalled();
  });

  it("确认后把根 Issue 分配给固定处理者并写入包含分析包的 /note 交接记录", async () => {
    const deps = {
      listComments: vi.fn(async () => [] as { content?: string }[]),
      updateIssue: vi.fn(async () => ({})),
      addComment: vi.fn(async (_content: string) => ({})),
    };
    const controller = createHandoffController(deps);
    const outcome = await controller.handoff({
      issueId: "issue-1",
      analysis: PKG,
      confirmed: true,
      target: AGENT_TARGET,
    });
    expect(outcome).toEqual({ status: "done", key: KEY });
    expect(deps.updateIssue).toHaveBeenCalledTimes(1);
    expect(deps.updateIssue).toHaveBeenCalledWith({
      assignee_type: "agent",
      assignee_id: "agent-architect",
      status: "stage_2",
    });
    expect(deps.addComment).toHaveBeenCalledTimes(1);
    const posted = String(deps.addComment.mock.calls[0]?.[0] ?? "");
    expect(posted.startsWith("/note")).toBe(true);
    expect(posted).toContain(KEY);
    expect(posted).toContain("支持供应商资质线上审核");
    expect(posted).toContain("供应商自助上传资质");
  });

  it("连续点击共享同一在途交接，只分配一次；再次点击返回已交接", async () => {
    const commentsGate = deferred<{ content?: string }[]>();
    const deps = {
      listComments: vi.fn(() => commentsGate.promise),
      updateIssue: vi.fn(async () => ({})),
      addComment: vi.fn(async () => ({})),
    };
    const controller = createHandoffController(deps);
    const input = { issueId: "issue-1", analysis: PKG, confirmed: true, target: AGENT_TARGET };
    const first = controller.handoff(input);
    const second = controller.handoff(input);
    expect(second).toBe(first);
    commentsGate.resolve([]);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ status: "done", key: KEY });
    expect(b).toEqual(a);
    expect(deps.listComments).toHaveBeenCalledTimes(1);
    expect(deps.updateIssue).toHaveBeenCalledTimes(1);
    expect(deps.addComment).toHaveBeenCalledTimes(1);

    const third = await controller.handoff(input);
    expect(third).toEqual({ status: "already", key: KEY });
    expect(deps.updateIssue).toHaveBeenCalledTimes(1);
    expect(deps.addComment).toHaveBeenCalledTimes(1);
  });

  it("平台上已有交接记录时不再重复分配", async () => {
    const existing = handoffNote({ key: KEY, target: AGENT_TARGET, pkg: PKG });
    const deps = {
      listComments: vi.fn(async () => [{ content: existing }]),
      updateIssue: vi.fn(async () => ({})),
      addComment: vi.fn(async () => ({})),
    };
    const controller = createHandoffController(deps);
    const outcome = await controller.handoff({
      issueId: "issue-1",
      analysis: PKG,
      confirmed: true,
      target: AGENT_TARGET,
    });
    expect(outcome).toEqual({ status: "already", key: KEY });
    expect(deps.updateIssue).not.toHaveBeenCalled();
    expect(deps.addComment).not.toHaveBeenCalled();
  });

  it("分配失败时明确返回失败原因且不写交接记录，重试可成功且只做一次", async () => {
    const deps = {
      listComments: vi.fn(async () => [] as { content?: string }[]),
      updateIssue: vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(new Error("平台拒绝分配")).mockResolvedValue({}),
      addComment: vi.fn(async () => ({})),
    };
    const controller = createHandoffController(deps);
    const input = { issueId: "issue-1", analysis: PKG, confirmed: true, target: AGENT_TARGET };
    const failed = await controller.handoff(input);
    expect(failed).toEqual({ status: "failed", key: KEY, stage: "update", reason: "平台拒绝分配" });
    expect(deps.addComment).not.toHaveBeenCalled();

    const retried = await controller.handoff(input);
    expect(retried).toEqual({ status: "done", key: KEY });
    expect(deps.updateIssue).toHaveBeenCalledTimes(2);
    expect(deps.addComment).toHaveBeenCalledTimes(1);
  });

  it("读取评论失败按失败返回，不分配", async () => {
    const deps = {
      listComments: vi.fn(async () => {
        throw new Error("网络不可用");
      }),
      updateIssue: vi.fn(async () => ({})),
      addComment: vi.fn(async () => ({})),
    };
    const controller = createHandoffController(deps);
    const outcome = await controller.handoff({
      issueId: "issue-1",
      analysis: PKG,
      confirmed: true,
      target: AGENT_TARGET,
    });
    expect(outcome).toEqual({ status: "failed", key: KEY, stage: "check", reason: "网络不可用" });
    expect(deps.updateIssue).not.toHaveBeenCalled();
    expect(deps.addComment).not.toHaveBeenCalled();
  });

  it("分配成功但交接记录写入失败时报告告警，不把已完成的分配说成失败", async () => {
    const deps = {
      listComments: vi.fn(async () => [] as { content?: string }[]),
      updateIssue: vi.fn(async () => ({})),
      addComment: vi.fn(async () => {
        throw new Error("评论写入失败");
      }),
    };
    const controller = createHandoffController(deps);
    const outcome = await controller.handoff({
      issueId: "issue-1",
      analysis: PKG,
      confirmed: true,
      target: AGENT_TARGET,
    });
    expect(outcome).toEqual({ status: "done", key: KEY, recordFailed: true, warning: "评论写入失败" });
    expect(deps.updateIssue).toHaveBeenCalledTimes(1);
  });
});
