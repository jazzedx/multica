import { describe, expect, it } from "vitest";
import { setStepHandler } from "./config";
import type { FlowConfig, HandlerRef, RunFacts, RunTaskFact } from "./contract";
import { projectCollabGraph } from "./projection";
import { createDefaultFlow } from "./template";
import { buildNetwork, STATUS_META, STATUS_ORDER } from "./network";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

const directory: WorkbenchDirectory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
    { id: "a-design", name: "Designer-A" },
  ],
  members: [
    { id: "u1", name: "张三" },
    { id: "u2", name: "李四" },
  ],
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

function flow(): FlowConfig {
  return createDefaultFlow({
    member: { kind: "member", id: "u1" },
    prd: { kind: "agent", id: "a-prd" },
    designer: { kind: "agent", id: "a-design" },
  });
}

function facts(patch: Partial<RunFacts> = {}): RunFacts {
  return {
    currentStep: null,
    approvedGates: [],
    acceptedSteps: [],
    tasks: [],
    returns: [],
    artifacts: [],
    ...patch,
  };
}

function task(
  dispatchKey: string,
  patch: Partial<RunTaskFact> = {},
): RunTaskFact {
  return {
    record: {
      dispatch_key: dispatchKey,
      parent_issue_id: "root",
      child_issue_id: `child-${dispatchKey}`,
      source_step: "prd",
      target: { kind: "agent", id: "a-prd" },
      stage: 1,
      start_mode: "now",
      status: "created",
    },
    title: "PRD 草案 · MULT-40",
    issueStatus: "in_progress",
    issueCategory: null,
    run: null,
    dispatchedBy: null,
    ...patch,
  };
}

function snapshot(patch: Partial<WorkbenchSnapshot> = {}): WorkbenchSnapshot {
  const roles: Partial<Record<string, HandlerRef>> = {
    leader: { kind: "agent", id: "a-lead" },
    prd: { kind: "agent", id: "a-prd" },
    designer: { kind: "agent", id: "a-design" },
    member: { kind: "member", id: "u1" },
  };
  return {
    config: flow(),
    squad: { roles, squad: { kind: "squad", id: "sq-a" }, humanInSquad: true, unbound: [] },
    squadLeaders: { "sq-a": "a-lead" },
    facts: facts(),
    handoffs: [],
    taskLinks: {},
    docHref: (docId) => (docId ? `/doc/${docId}` : null),
    ...patch,
  };
}

const node = (network: ReturnType<typeof buildNetwork>, id: string) =>
  network.nodes.find((candidate) => candidate.id === id);

describe("buildNetwork：节点、状态与连线来自契约投影", () => {
  it("画出人员、门禁、Leader 与两个角色智能体，主链按顺序连接", () => {
    const network = buildNetwork({ config: flow(), graph: projectCollabGraph(snapshot()), snapshot: snapshot(), directory }, { expandedSquads: [] });
    const ids = network.nodes.map((candidate) => candidate.id);
    expect(ids).toEqual(
      expect.arrayContaining(["actor:member:u1", "gate:materials", "actor:leader:a-lead", "actor:agent:a-prd", "actor:agent:a-design"]),
    );
    const flowEdges = network.edges.filter((edge) => edge.kind === "flow").map((edge) => `${edge.from}>${edge.to}`);
    expect(flowEdges).toEqual([
      "actor:member:u1>gate:materials",
      "gate:materials>actor:agent:a-prd",
      "actor:agent:a-prd>actor:agent:a-design",
    ]);
    expect(node(network, "actor:leader:a-lead")?.label).toBe("TechLead");
    expect(node(network, "actor:agent:a-prd")?.role).toBe("PRD");
  });

  it("没有执行者的步骤不画节点，也不画连线", () => {
    const config = setStepHandler(flow(), "prd", null);
    const source = snapshot({ config });
    const network = buildNetwork({ config, graph: projectCollabGraph(source), snapshot: source, directory }, { expandedSquads: [] });
    expect(network.nodes.some((candidate) => candidate.id === "actor:agent:a-prd" && candidate.stepIds.includes("prd"))).toBe(false);
    expect(network.edges.some((edge) => edge.kind === "flow" && edge.to === "actor:agent:a-prd")).toBe(false);
  });

  it("节点状态取自契约：运行中的子任务让节点与连线进入活动状态", () => {
    const running = snapshot({ facts: facts({ currentStep: "prd", tasks: [task("prd.agent-a-prd.enter", { run: { task_id: "t1", status: "running" } })] }) });
    const network = buildNetwork({ config: flow(), graph: projectCollabGraph(running), snapshot: running, directory }, { expandedSquads: [] });
    expect(node(network, "actor:agent:a-prd")?.status).toBe("running");
    const intoPrd = network.edges.find((edge) => edge.kind === "flow" && edge.to === "actor:agent:a-prd");
    expect(intoPrd?.active).toBe(true);
    const idle = snapshot();
    const still = buildNetwork({ config: flow(), graph: projectCollabGraph(idle), snapshot: idle, directory }, { expandedSquads: [] });
    expect(node(still, "actor:agent:a-prd")?.status).toBe("not_started");
    expect(still.edges.every((edge) => !edge.active)).toBe(true);
  });

  it("Leader 派出的子任务只在 Squad 展开后出现", () => {
    const squadFlow = setStepHandler(flow(), "prd", { kind: "squad", id: "sq-a" });
    // The step's own dispatch hangs under the step; work the leader handed on hangs under the leader.
    const squadTask = task("prd.squad-sq-a.enter", {
      record: {
        dispatch_key: "prd.squad-sq-a.enter",
        parent_issue_id: "root",
        child_issue_id: "child-squad",
        source_step: "prd",
        target: { kind: "squad", id: "sq-a" },
        stage: 1,
        start_mode: "now",
        status: "created",
      },
      dispatchedBy: { kind: "agent", id: "a-lead" },
    });
    const handed = task("prd.agent-a-prd.handoff", { dispatchedBy: { kind: "agent", id: "a-lead" } });
    const source = snapshot({
      config: squadFlow,
      facts: facts({ currentStep: "prd", tasks: [squadTask, handed] }),
      taskLinks: {
        "prd.squad-sq-a.enter": { identifier: "MULT-41", href: "/issues/MULT-41" },
        "prd.agent-a-prd.handoff": { identifier: "MULT-42", href: "/issues/MULT-42" },
      },
    });
    const graph = projectCollabGraph(source);
    const closed = buildNetwork({ config: squadFlow, graph, snapshot: source, directory }, { expandedSquads: [] });
    expect(closed.nodes.filter((candidate) => candidate.kind === "task").map((candidate) => candidate.id)).toEqual(["task:prd.squad-sq-a.enter"]);
    const open = buildNetwork({ config: squadFlow, graph, snapshot: source, directory }, { expandedSquads: ["sq-a"] });
    const chip = open.nodes.find((candidate) => candidate.kind === "task");
    expect(chip?.detail).toBe("MULT-41");
    expect(chip?.href).toBe("/issues/MULT-41");
    expect(open.edges.some((edge) => edge.kind === "task" && edge.from === "actor:leader:a-lead")).toBe(true);
  });

  it("Leader 与成员之间只有真实 Handoff 才是交接线，否则是成员连线", () => {
    const linked = snapshot();
    const network = buildNetwork({ config: flow(), graph: projectCollabGraph(linked), snapshot: linked, directory }, { expandedSquads: [] });
    expect(network.edges.find((edge) => edge.id === "squad:sq-a:actor:agent:a-prd")?.kind).toBe("link");
    const handed = snapshot({ handoffs: [{ issue_id: "child-1", squad_id: "sq-a", from_agent_id: "a-lead", to_agent_id: "a-prd", task_id: "t1", status: "completed" }] });
    const withHandoff = buildNetwork({ config: flow(), graph: projectCollabGraph(handed), snapshot: handed, directory }, { expandedSquads: [] });
    expect(withHandoff.edges.find((edge) => edge.id === "squad:sq-a:actor:agent:a-prd")?.kind).toBe("handoff");
  });

  it("退回画成回路线，并保留是否仍在修改中的标记", () => {
    const returned = snapshot({ facts: facts({ returns: [{ fromStep: "prd", toStep: "research", open: true }] }) });
    const network = buildNetwork({ config: flow(), graph: projectCollabGraph(returned), snapshot: returned, directory }, { expandedSquads: [] });
    const rework = network.edges.find((edge) => edge.kind === "return");
    expect(rework).toMatchObject({ from: "actor:agent:a-prd", to: "actor:member:u1", open: true });
  });

  it("产物挂在产出步骤的执行者下方，并可打开", () => {
    const produced = snapshot({ facts: facts({ artifacts: [{ step: "research", title: "调研纪要", docId: "d-1" }] }) });
    const network = buildNetwork({ config: flow(), graph: projectCollabGraph(produced), snapshot: produced, directory }, { expandedSquads: [] });
    const artifact = network.nodes.find((candidate) => candidate.kind === "artifact");
    expect(artifact).toMatchObject({ label: "调研纪要", href: "/doc/d-1", stepIds: ["research"] });
    expect(artifact && node(network, "actor:member:u1") && artifact.y > node(network, "actor:member:u1")!.y).toBe(true);
    expect(network.edges.some((edge) => edge.kind === "produce" && edge.from === "actor:member:u1")).toBe(true);
  });

  it("堆叠布局把节点排成一列，供窄屏阅读", () => {
    const network = buildNetwork({ config: flow(), graph: projectCollabGraph(snapshot()), snapshot: snapshot(), directory }, { expandedSquads: [], layout: "stacked" });
    const actors = network.nodes.filter((candidate) => candidate.kind !== "artifact" && candidate.kind !== "task");
    expect(actors.every((candidate) => candidate.x === actors[0]!.x)).toBe(true);
    const rows = actors.map((candidate) => candidate.y);
    expect(rows.every((y, index) => index === 0 || y > rows[index - 1]!)).toBe(true);
  });

  it("图例覆盖契约的每一种状态，且只有运行中带动画", () => {
    expect(STATUS_ORDER).toEqual(["not_started", "unscheduled", "queued", "running", "waiting_human", "failed", "completed"]);
    expect(STATUS_ORDER.map((status) => STATUS_META[status].animated)).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
  });
});
