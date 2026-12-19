// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  combineRunStatus,
  createDefaultFlow,
  projectCollabGraph,
  runStatusFromTask,
  setStepHandler,
  stationCards,
  stepRunStatus,
  type CollabSnapshot,
  type HandlerRef,
  type RunStatus,
  type RunTaskFact,
} from "./index";
import { flowFromWorkflow } from "./workflow";

const LEADER_ID = "agent-leader";

function task(over: Partial<RunTaskFact> = {}): RunTaskFact {
  return {
    title: "PRD 初稿",
    issueStatus: "in_progress",
    issueCategory: "started",
    run: { task_id: "task-1", status: "running" },
    dispatchedBy: null,
    record: {
      dispatch_key: "prd.agent-pm.draft",
      parent_issue_id: "issue-parent",
      child_issue_id: "issue-child",
      source_step: "prd",
      target: { kind: "agent", id: "agent-pm" },
      stage: 1,
      start_mode: "now",
      status: "created",
    },
    ...over,
  };
}

function snapshot(over: Partial<CollabSnapshot> = {}): CollabSnapshot {
  const config = createDefaultFlow({
    member: { kind: "member", id: "member-u1" },
    prd: { kind: "agent", id: "agent-pm" },
    designer: { kind: "agent", id: "agent-designer" },
  });
  return {
    config,
    squad: {
      roles: { leader: { kind: "agent", id: LEADER_ID } },
      squad: { kind: "squad", id: "squad-dev" },
      humanInSquad: false,
      unbound: [],
    },
    facts: { currentStep: null, approvedGates: [], acceptedSteps: [], tasks: [], returns: [], artifacts: [] },
    ...over,
  };
}

describe("runStatusFromTask", () => {
  const status = (over: Partial<RunTaskFact>) => runStatusFromTask(task(over));

  it("maps the platform task statuses onto the graph vocabulary", () => {
    expect(status({ run: { task_id: "t", status: "queued" } })).toBe<RunStatus>("queued");
    expect(status({ run: { task_id: "t", status: "dispatched" } })).toBe<RunStatus>("queued");
    expect(status({ run: { task_id: "t", status: "deferred" } })).toBe<RunStatus>("queued");
    expect(status({ run: { task_id: "t", status: "waiting_local_directory" } })).toBe<RunStatus>("queued");
    expect(status({ run: { task_id: "t", status: "running" } })).toBe<RunStatus>("running");
    expect(status({ run: { task_id: "t", status: "failed" } })).toBe<RunStatus>("failed");
  });

  it("treats a finished run as waiting for a human, not as business completion", () => {
    expect(status({ run: { task_id: "t", status: "completed" } })).toBe("waiting_human");
    expect(status({ run: { task_id: "t", status: "cancelled" } })).toBe("waiting_human");
  });

  it("counts only a closed or done issue as completed", () => {
    expect(status({ issueCategory: "done", issueStatus: "done", run: { task_id: "t", status: "completed" } })).toBe("completed");
    expect(status({ issueCategory: "closed", issueStatus: "cancelled", run: null })).toBe("completed");
  });

  it("keeps a backlog task unscheduled and a launched one queued when no run exists", () => {
    expect(status({ issueCategory: "unstarted", issueStatus: "backlog", run: null })).toBe("unscheduled");
    expect(status({ issueCategory: "unstarted", issueStatus: "todo", run: null })).toBe("queued");
  });

  it("shows a task handed to a person as waiting for them", () => {
    expect(
      status({
        issueCategory: "unstarted",
        issueStatus: "todo",
        run: null,
        record: { ...task().record, target: { kind: "member", id: "member-u1" } },
      }),
    ).toBe("waiting_human");
  });
});

describe("combineRunStatus", () => {
  it("lets the worst state win", () => {
    expect(combineRunStatus([])).toBe("not_started");
    expect(combineRunStatus(["completed", "running", "queued"])).toBe("running");
    expect(combineRunStatus(["completed", "queued"])).toBe("queued");
    expect(combineRunStatus(["waiting_human", "completed"])).toBe("waiting_human");
    expect(combineRunStatus(["completed", "failed", "running"])).toBe("failed");
    expect(combineRunStatus(["completed", "unscheduled"])).toBe("unscheduled");
    expect(combineRunStatus(["completed"])).toBe("completed");
  });
});

describe("stepRunStatus", () => {
  const snap = snapshot();
  const status = (stepId: string, facts: Partial<CollabSnapshot["facts"]>) =>
    stepRunStatus({ ...snap, facts: { ...snap.facts, ...facts } }, stepId);

  it("leaves every step unstarted before the flow begins", () => {
    expect(status("research", {})).toBe("not_started");
    expect(status("prd", {})).toBe("not_started");
  });

  it("shows the current member step as waiting for the person", () => {
    expect(status("research", { currentStep: "research" })).toBe("waiting_human");
  });

  it("shows an entered agent step as unscheduled until something is dispatched", () => {
    expect(status("prd", { currentStep: "prd" })).toBe("unscheduled");
    expect(status("prd", { currentStep: "prd", tasks: [task()] })).toBe("running");
  });

  it("does not finish a step because its runs finished", () => {
    const done = task({ issueCategory: "done", issueStatus: "done", run: { task_id: "t", status: "completed" } });
    expect(status("prd", { currentStep: "prd", tasks: [done] })).toBe("waiting_human");
  });

  it("finishes a step only through the gate or an explicit acceptance", () => {
    expect(status("research", { currentStep: "prd", approvedGates: ["materials"] })).toBe("completed");
    expect(status("research", { currentStep: "prd" })).toBe("waiting_human");
    expect(status("ui_draft", { currentStep: "ui_draft", acceptedSteps: ["ui_draft"] })).toBe("completed");
  });

  it("keeps a failed run from looking done", () => {
    const failed = task({ run: { task_id: "t", status: "failed" } });
    expect(status("prd", { currentStep: "prd", tasks: [failed] })).toBe("failed");
  });
});

describe("projectCollabGraph", () => {
  const node = (graph: ReturnType<typeof projectCollabGraph>, id: string) => graph.nodes.find((n) => n.id === id);
  const edge = (graph: ReturnType<typeof projectCollabGraph>, from: string, to: string) =>
    graph.edges.find((e) => e.from === from && e.to === to);

  it("draws the default collaboration graph before anything runs", () => {
    const graph = projectCollabGraph(snapshot());

    expect(graph.chain.map((item) => item.title)).toEqual(["客户调研", "材料确认", "PRD 草案", "交互草案"]);
    expect(graph.nodes.map((n) => [n.id, n.kind, n.status])).toEqual([
      ["step:research", "member", "not_started"],
      ["gate:materials", "gate", "not_started"],
      ["step:prd", "agent", "not_started"],
      ["step:ui_draft", "agent", "not_started"],
      [`leader:${LEADER_ID}`, "leader", "not_started"],
    ]);
    expect(graph.nodes.find((n) => n.id === "step:prd")?.handler).toEqual({ kind: "agent", id: "agent-pm" });
    expect(graph.edges.map((e) => [e.from, e.to, e.kind])).toEqual([
      ["step:research", "gate:materials", "flow"],
      ["gate:materials", "step:prd", "flow"],
      ["step:prd", "step:ui_draft", "flow"],
    ]);
  });

  it("marks the current path and the gate that waits for a human", () => {
    const graph = projectCollabGraph(snapshot({ facts: { ...snapshot().facts, currentStep: "prd", approvedGates: ["materials"], tasks: [task()] } }));
    expect(node(graph, "step:research")?.status).toBe("completed");
    expect(node(graph, "gate:materials")?.status).toBe("completed");
    expect(node(graph, "step:prd")?.status).toBe("running");
    expect(node(graph, "step:ui_draft")?.status).toBe("not_started");
    expect(graph.current).toBe("step:prd");
  });

  it("hangs dispatched sub-tasks under the step that raised them", () => {
    const graph = projectCollabGraph(snapshot({ facts: { ...snapshot().facts, currentStep: "prd", tasks: [task()] } }));
    expect(node(graph, "task:prd.agent-pm.draft")).toMatchObject({ kind: "task", status: "running", label: "PRD 初稿" });
    expect(edge(graph, "step:prd", "task:prd.agent-pm.draft")).toMatchObject({ kind: "handoff" });
  });

  it("routes a squad step through its leader and fans nothing out", () => {
    const squad: HandlerRef = { kind: "squad", id: "squad-dev" };
    const base = snapshot();
    const config = setStepHandler(base.config, "prd", squad);
    const squadTask = task({
      record: { ...task().record, dispatch_key: "prd.squad-squad-dev.draft", target: squad },
      dispatchedBy: { kind: "agent", id: LEADER_ID },
    });
    const memberTask = task({
      title: "写 PRD 第 3 节",
      record: {
        ...task().record,
        dispatch_key: "prd.agent-pm.section-3",
        target: { kind: "agent", id: "agent-pm" },
      },
      dispatchedBy: { kind: "agent", id: LEADER_ID },
    });

    const graph = projectCollabGraph({
      ...base,
      config,
      squadLeaders: { "squad-dev": LEADER_ID },
      facts: { ...base.facts, currentStep: "prd", tasks: [squadTask, memberTask] },
    });

    expect(node(graph, "step:prd")).toMatchObject({ kind: "squad", handler: squad });
    expect(edge(graph, "step:prd", `leader:${LEADER_ID}`)).toMatchObject({ kind: "handoff" });
    expect(edge(graph, "step:prd", "task:prd.agent-pm.section-3")).toBeUndefined();
    expect(edge(graph, `leader:${LEADER_ID}`, "task:prd.agent-pm.section-3")).toMatchObject({ kind: "handoff" });
    expect(edge(graph, "step:prd", "task:prd.squad-squad-dev.draft")).toMatchObject({ kind: "handoff" });
  });

  it("shows real products and a rework loop back to an earlier step", () => {
    const facts = {
      ...snapshot().facts,
      currentStep: "prd",
      approvedGates: ["materials"],
      artifacts: [{ step: "research", docId: "doc-1", title: "导出报表 调研纪要" }],
      returns: [{ fromStep: "prd", toStep: "research", open: true }],
    };
    const graph = projectCollabGraph(snapshot({ facts }));

    expect(node(graph, "artifact:research:doc-1")).toMatchObject({ kind: "artifact", label: "导出报表 调研纪要", docId: "doc-1" });
    expect(edge(graph, "step:research", "artifact:research:doc-1")).toMatchObject({ kind: "flow" });
    expect(edge(graph, "step:prd", "step:research")).toMatchObject({ kind: "return", open: true });
    expect(graph.nodes.filter((n) => n.kind === "artifact")).toHaveLength(1);
  });

  it("shows the PRD and the UED as two products of the same step", () => {
    const facts = {
      ...snapshot().facts,
      currentStep: "prd",
      artifacts: [
        { step: "prd", docId: "doc-prd", title: "导出报表 PRD", kind: "prd" },
        { step: "prd", docId: "doc-ued", title: "导出报表 UED", kind: "ued" },
      ],
    };
    const graph = projectCollabGraph(snapshot({ facts }));
    const products = graph.nodes.filter((node) => node.kind === "artifact");
    expect(products.map((node) => node.docId)).toEqual(["doc-prd", "doc-ued"]);
    expect(products.every((node) => node.step === "prd")).toBe(true);
  });

  it("drops a closed rework loop's open flag without removing the trail", () => {
    const facts = { ...snapshot().facts, currentStep: "prd", returns: [{ fromStep: "prd", toStep: "research", open: false }] };
    expect(edge(projectCollabGraph(snapshot({ facts })), "step:prd", "step:research")).toMatchObject({ kind: "return", open: false });
  });

  it("folds the gate into its station and keeps it closed until the step hands over work", () => {
    const config = createDefaultFlow({
      member: { kind: "agent", id: "agent-researcher" },
      prd: { kind: "agent", id: "agent-pm" },
    });
    const pending = snapshot({
      config,
      facts: { ...snapshot().facts, currentStep: "research" },
    });
    const pendingGraph = projectCollabGraph(pending);
    expect(node(pendingGraph, "step:research")?.status).toBe("unscheduled");
    expect(node(pendingGraph, "gate:materials")?.status).toBe("not_started");
    expect(stationCards(pending.config, pendingGraph)[0]).toMatchObject({
      index: 1,
      stepId: "research",
      title: "客户调研",
      gateId: "materials",
      gateReady: false,
      status: "unscheduled",
    });

    const delivered = snapshot({
      config,
      facts: {
        ...snapshot().facts,
        currentStep: "research",
        tasks: [
          task({
            record: { ...task().record, source_step: "research" },
            run: { task_id: "t1", status: "completed" },
          }),
        ],
      },
    });
    const deliveredGraph = projectCollabGraph(delivered);
    expect(node(deliveredGraph, "gate:materials")?.status).toBe("waiting_human");
    expect(stationCards(delivered.config, deliveredGraph)[0]).toMatchObject({
      gateReady: true,
      status: "waiting_human",
    });
  });

  it("numbers adjacent analysis stations by their shared folded card and keeps later ordinals continuous", () => {
    const base = createDefaultFlow({
      member: { kind: "member", id: "u1" },
      prd: { kind: "agent", id: "agent-pm" },
      designer: { kind: "agent", id: "agent-designer" },
    });
    const station = (source: (typeof base.steps)[number], id: string, title: string, order: number) => ({
      ...source,
      id,
      title,
      order,
    });
    const steps = [
      station(base.steps[0]!, "station_1", "需求调研", 1),
      station(base.steps[1]!, "station_2", "产品分析", 2),
      station(base.steps[1]!, "station_3", "PRD 定稿", 3),
      station(base.steps[2]!, "station_4", "UED 设计", 4),
      station(base.steps[2]!, "station_5", "架构与契约", 5),
      station(base.steps[0]!, "station_6", "需求拆分", 6),
      station(base.steps[1]!, "station_7", "开发", 7),
      station(base.steps[2]!, "station_8", "测试联调", 8),
      station(base.steps[2]!, "station_9", "发布复盘", 9),
      station(base.steps[1]!, "released", "已发布", 10),
    ];
    const config = { ...base, steps, gates: [] };
    const cards = stationCards(config, projectCollabGraph(snapshot({ config })));
    expect(cards.map((card) => [card.stepId, card.index])).toEqual([
      ["station_1", 1],
      ["station_2", 2],
      ["station_3", 2],
      ["station_4", 2],
      ["station_5", 3],
      ["station_6", 4],
      ["station_7", 5],
      ["station_8", 6],
      ["station_9", 7],
      ["released", 8],
    ]);
  });

describe("unified eight-stage station cards", () => {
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
          ? { type: "member", id: "user-requester" }
          : { type: "agent", id: `agent-${number}` },
      instructions: `${names[`stage_${number}` as keyof typeof names]}说明`,
    })),
    project_ids: ["p1"],
    created_at: "2026-12-19T00:00:00Z",
    updated_at: "2026-12-19T00:00:00Z",
  };
  const config = flowFromWorkflow(workflow as never, names).config;

  it("渲染严格八个阶段卡，编号 1 到 8 且不折叠旧分析分组", () => {
    const cards = stationCards(config, projectCollabGraph(snapshot({ config, facts: { ...snapshot().facts, currentStep: "stage_1" } })));
    expect(cards.map((card) => [card.index, card.title])).toEqual([
      [1, "需求澄清/拆分(UED按需)"],
      [2, "开发方案设计"],
      [3, "开发/单元测试"],
      [4, "业务测试"],
      [5, "产物汇总（测试截图/修改文件清单/遗留问题）"],
      [6, "人工审核"],
      [7, "合并/上线"],
      [8, "复盘(知识沉淀)"],
    ]);
    expect(cards.every((card) => card.analysis === false)).toBe(true);
    expect(cards.map((card) => card.gateId)).toEqual([
      null, null, null, null, null, "stage_6_review", null, null,
    ]);
  });

  it("到达人工审核时卡片等待人工确认，通过后完成并解锁后续阶段", () => {
    const pending = snapshot({ config, facts: { ...snapshot().facts, currentStep: "stage_6" } });
    const pendingCards = stationCards(config, projectCollabGraph(pending));
    expect(pendingCards[5]).toMatchObject({ stepId: "stage_6", status: "waiting_human", gateReady: true });
    expect(pendingCards[6]).toMatchObject({ stepId: "stage_7", status: "not_started" });

    const approved = snapshot({
      config,
      facts: { ...snapshot().facts, currentStep: "stage_6", approvedGates: ["stage_6_review"] },
    });
    const approvedCards = stationCards(config, projectCollabGraph(approved));
    expect(approvedCards[5]).toMatchObject({ status: "completed", gateReady: false });
    expect(approvedCards[6]?.status).toBe("not_started");
  });
});

  it("gives every node and edge a unique id", () => {
    const facts = {
      ...snapshot().facts,
      currentStep: "prd",
      tasks: [task(), task({ title: "第 2 个", record: { ...task().record, dispatch_key: "prd.agent-pm.draft-2" } })],
      artifacts: [{ step: "prd", title: "PRD 草案" }],
    };
    const graph = projectCollabGraph(snapshot({ facts }));
    const ids = [...graph.nodes, ...graph.edges].map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
