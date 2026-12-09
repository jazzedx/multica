import { describe, expect, it } from "vitest";
import { buildNetwork, stepStatus } from "./network";
import { defaultFlow } from "./config";
import type {
  CollabArtifactFact,
  CollabDirectory,
  CollabFlowConfig,
  CollabGateFact,
  CollabRunFact,
  CollabSnapshot,
  CollabStepRuntime,
  CollabTaskFact,
} from "./types";

const directory: CollabDirectory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
    { id: "a-design", name: "Designer-A" },
  ],
  members: [{ id: "u1", name: "张三" }],
  squads: [
    {
      id: "sq-a",
      name: "需求小队",
      leaderId: "a-lead",
      members: [
        { kind: "agent", id: "a-prd", role: "PRD" },
        { kind: "agent", id: "a-design", role: "交互设计" },
        { kind: "member", id: "u1", role: "调研" },
      ],
    },
  ],
};

function flow(): CollabFlowConfig {
  const config = defaultFlow(directory);
  config.steps[0]!.handler = { kind: "member", id: "u1", name: "张三" };
  return config;
}

function emptySnapshot(stepIds: string[]): CollabSnapshot {
  const steps: Record<string, CollabStepRuntime> = {};
  for (const id of stepIds) steps[id] = { stepId: id, status: "idle", runs: [], tasks: [], dispatched: false };
  return { steps, artifacts: [], gates: {}, handoffs: [] };
}

const STEP_IDS = ["research", "materials", "prd", "ui_draft"];

function runtime(
  snapshot: CollabSnapshot,
  stepId: string,
  patch: Partial<CollabStepRuntime>,
): CollabSnapshot {
  return {
    ...snapshot,
    steps: { ...snapshot.steps, [stepId]: { ...snapshot.steps[stepId]!, ...patch } },
  };
}

function gate(snapshot: CollabSnapshot, stepId: string, decision: "approve" | "return"): CollabSnapshot {
  const fact: CollabGateFact = { stepId, decision, note: "", at: null, actor: null };
  return { ...snapshot, gates: { ...snapshot.gates, [stepId]: fact } };
}

describe("stepStatus：运行态不等于业务完成", () => {
  it("尚无任何事实时为未启动", () => {
    const snapshot = emptySnapshot(STEP_IDS);
    expect(stepStatus(flow().steps[0]!, flow(), snapshot)).toBe("idle");
    expect(stepStatus(flow().steps[1]!, flow(), snapshot)).toBe("idle");
  });

  it("有运行中的任务就是运行中，排队中的任务就是排队", () => {
    const base = emptySnapshot(STEP_IDS);
    const running: CollabRunFact = { id: "r1", state: "running", actorName: "PM-A", actorId: "a-prd", createdAt: "t", durationSec: null };
    expect(stepStatus(flow().steps[2]!, flow(), runtime(base, "prd", { status: "idle", runs: [running] }))).toBe(
      "running",
    );
    const queued: CollabRunFact = { ...running, id: "r2", state: "queued" };
    expect(stepStatus(flow().steps[2]!, flow(), runtime(base, "prd", { status: "idle", runs: [queued] }))).toBe(
      "queued",
    );
  });

  it("运行完成但没有登记产物时是等待人工，不算完成", () => {
    const base = emptySnapshot(STEP_IDS);
    const done: CollabRunFact = { id: "r1", state: "completed", actorName: "PM-A", actorId: "a-prd", createdAt: "t", durationSec: 80 };
    const status = stepStatus(flow().steps[2]!, flow(), runtime(base, "prd", { status: "idle", runs: [done] }));
    expect(status).toBe("waiting_human");
  });

  it("运行失败是失败，即使更早有过成功的运行", () => {
    const base = emptySnapshot(STEP_IDS);
    const ok: CollabRunFact = { id: "r1", state: "completed", actorName: "PM-A", actorId: "a-prd", createdAt: "1", durationSec: 1 };
    const bad: CollabRunFact = { id: "r2", state: "failed", actorName: "PM-A", actorId: "a-prd", createdAt: "2", durationSec: 1 };
    const status = stepStatus(flow().steps[2]!, flow(), runtime(base, "prd", { status: "idle", runs: [ok, bad] }));
    expect(status).toBe("failed");
  });

  it("子任务全部在 backlog 时是待调度", () => {
    const base = emptySnapshot(STEP_IDS);
    const tasks: CollabTaskFact[] = [
      { id: "c1", identifier: "MULT-41", title: "写背景", state: "backlog", assigneeId: "a-prd", assigneeName: "PM-A", href: null },
    ];
    const status = stepStatus(flow().steps[2]!, flow(), runtime(base, "prd", { status: "idle", tasks }));
    expect(status).toBe("pending");
  });

  it("登记了产物但后续门禁未通过时是等待人工", () => {
    const base = emptySnapshot(STEP_IDS);
    const artifact: CollabArtifactFact = { id: "art-1", stepId: "research", title: "调研纪要", href: null };
    const snapshot = { ...runtime(base, "research", { status: "idle", dispatched: true }), artifacts: [artifact] };
    expect(stepStatus(flow().steps[0]!, flow(), snapshot)).toBe("waiting_human");
  });

  it("登记了产物且没有后续门禁时才是完成", () => {
    const base = emptySnapshot(STEP_IDS);
    const artifact: CollabArtifactFact = { id: "art-1", stepId: "ui_draft", title: "交互草案", href: null };
    const snapshot = { ...base, artifacts: [artifact] };
    expect(stepStatus(flow().steps[3]!, flow(), snapshot)).toBe("done");
  });
});

describe("stepStatus：门禁", () => {
  it("上游没有产物时门禁未启动", () => {
    expect(stepStatus(flow().steps[1]!, flow(), emptySnapshot(STEP_IDS))).toBe("idle");
  });

  it("上游登记产物后门禁等待人工", () => {
    const base = emptySnapshot(STEP_IDS);
    const artifact: CollabArtifactFact = { id: "art-1", stepId: "research", title: "调研纪要", href: null };
    const snapshot = { ...base, artifacts: [artifact] };
    expect(stepStatus(flow().steps[1]!, flow(), snapshot)).toBe("waiting_human");
  });

  it("通过是完成，退回是已退回", () => {
    const base = gate(emptySnapshot(STEP_IDS), "materials", "approve");
    expect(stepStatus(flow().steps[1]!, flow(), base)).toBe("done");
    expect(stepStatus(flow().steps[1]!, flow(), gate(base, "materials", "return"))).toBe("returned");
  });
});

describe("buildNetwork：节点", () => {
  it("人员、Leader、小队成员、门禁各自成节点", () => {
    const network = buildNetwork(flow(), emptySnapshot(STEP_IDS), directory, { expandedSquads: [] });
    const kinds = network.nodes.map((node) => node.kind);
    expect(kinds).toContain("member");
    expect(kinds).toContain("leader");
    expect(kinds.filter((kind) => kind === "agent")).toHaveLength(2);
    expect(kinds).toContain("gate");
  });

  it("Leader 不是 Mika，图中不出现 Mika", () => {
    const network = buildNetwork(flow(), emptySnapshot(STEP_IDS), directory, { expandedSquads: [] });
    const leader = network.nodes.find((node) => node.kind === "leader");
    expect(leader?.actorId).toBe("a-lead");
    expect(network.nodes.some((node) => node.label.includes("Mika"))).toBe(false);
  });

  it("小队成员的状态取自自己的运行，没轮到的成员是待调度", () => {
    const base = emptySnapshot(STEP_IDS);
    const runs: CollabRunFact[] = [
      { id: "r1", state: "running", actorName: "PM-A", actorId: "a-prd", createdAt: "t", durationSec: null },
    ];
    const network = buildNetwork(
      flow(),
      runtime(base, "prd", { status: "idle", runs }),
      directory,
      { expandedSquads: [] },
    );
    const statusOf = (label: string) => network.nodes.find((node) => node.label === label)?.status;
    expect(statusOf("PM-A")).toBe("running");
    expect(statusOf("Designer-A")).toBe("pending");
    expect(statusOf("TechLead")).toBe("running");
  });

  it("窄屏改用纵向排列：节点上下堆叠，画布收窄", () => {
    const network = buildNetwork(flow(), emptySnapshot(STEP_IDS), directory, {
      expandedSquads: [],
      layout: "stacked",
    });
    expect(network.width).toBeLessThan(480);
    expect(new Set(network.nodes.map((node) => node.x)).size).toBe(1);
    expect(new Set(network.nodes.map((node) => node.y)).size).toBe(network.nodes.length);
    for (const node of network.nodes) {
      expect(node.y).toBeLessThan(network.height);
    }
    // A gate is a tall diamond with two caption lines, and an edge label sits
    // beside every rung, so neighbours need more than a label's height
    // between them.
    const column = [...network.nodes].sort((a, b) => a.y - b.y);
    for (let index = 1; index < column.length; index += 1) {
      const gap = column[index]!.y - column[index - 1]!.y;
      expect(gap).toBeGreaterThanOrEqual(150);
      if (column[index - 1]!.kind === "gate") expect(gap).toBeGreaterThanOrEqual(190);
    }
  });

  it("窄屏下产物与子任务标签靠左摆放，不挡住中线上从前一步到后一步的连线", () => {
    const artifact: CollabArtifactFact = { id: "d-1", stepId: "research", title: "调研纪要", href: "/doc/d-1" };
    const task: CollabTaskFact = {
      id: "c1",
      identifier: "MULT-41",
      title: "撰写背景",
      state: "todo",
      assigneeId: "a-prd",
      assigneeName: "PM-A",
      href: "/issue/c1",
    };
    const base = emptySnapshot(STEP_IDS);
    const snapshot = {
      ...base,
      artifacts: [artifact],
      steps: { ...base.steps, prd: { ...base.steps.prd!, tasks: [task] } },
    };
    const network = buildNetwork(flow(), snapshot, directory, {
      expandedSquads: ["sq-a"],
      layout: "stacked",
    });
    const spine = network.nodes.filter((node) => node.kind !== "artifact" && node.kind !== "task");
    const line = spine[0]!.x;
    expect(new Set(spine.map((node) => node.x))).toEqual(new Set([line]));
    for (const chip of network.nodes.filter((node) => node.kind === "artifact" || node.kind === "task")) {
      expect(chip.x).toBeLessThan(line - 120);
      expect(chip.x - 97).toBeGreaterThanOrEqual(0);
    }
  });

  it("同一个执行者只出现一次", () => {
    const config = flow();
    config.steps[2]!.handler = { kind: "member", id: "u1", name: "张三" };
    config.steps[3]!.handler = { kind: "member", id: "u1", name: "张三" };
    const network = buildNetwork(config, emptySnapshot(STEP_IDS), directory, { expandedSquads: [] });
    expect(network.nodes.filter((node) => node.kind === "member")).toHaveLength(1);
    expect(network.nodes.find((node) => node.kind === "member")?.stepIds).toEqual([
      "research",
      "prd",
      "ui_draft",
    ]);
  });

  it("产物是独立节点，挂在产出它的步骤的执行者下方", () => {
    const base = emptySnapshot(STEP_IDS);
    const artifact: CollabArtifactFact = { id: "art-1", stepId: "research", title: "调研纪要", href: "/doc/1" };
    const network = buildNetwork(
      flow(),
      { ...base, artifacts: [artifact] },
      directory,
      { expandedSquads: [] },
    );
    const node = network.nodes.find((candidate) => candidate.kind === "artifact");
    const person = network.nodes.find((candidate) => candidate.kind === "member");
    expect(node?.id).toBe("artifact:art-1");
    expect(node?.href).toBe("/doc/1");
    expect(node?.x).toBe(person?.x);
    expect(node?.y).toBeGreaterThan(person?.y ?? 0);
  });

  it("小队收起时不画子任务，展开后每个子任务是一个节点", () => {
    const base = emptySnapshot(STEP_IDS);
    const tasks: CollabTaskFact[] = [
      { id: "c1", identifier: "MULT-41", title: "写背景", state: "in_progress", assigneeId: "a-prd", assigneeName: "PM-A", href: null },
      { id: "c2", identifier: "MULT-42", title: "画流程", state: "todo", assigneeId: "a-design", assigneeName: "Designer-A", href: null },
    ];
    const snapshot = runtime(base, "prd", { status: "idle", tasks });
    const collapsed = buildNetwork(flow(), snapshot, directory, { expandedSquads: [] });
    expect(collapsed.nodes.some((node) => node.kind === "task")).toBe(false);
    const expanded = buildNetwork(flow(), snapshot, directory, { expandedSquads: ["sq-a"] });
    expect(expanded.nodes.filter((node) => node.kind === "task")).toHaveLength(2);
    expect(expanded.width).toBeGreaterThan(collapsed.width);
  });
});

describe("buildNetwork：连线", () => {
  const person = "actor:member:u1";
  const leader = "actor:leader:sq-a";

  it("主路径是 人员 → 门禁 → Leader", () => {
    const network = buildNetwork(flow(), emptySnapshot(STEP_IDS), directory, { expandedSquads: [] });
    const flows = network.edges.filter((edge) => edge.kind === "flow");
    expect(flows.map((edge) => [edge.from, edge.to])).toContainEqual([person, "gate:materials"]);
    expect(flows.map((edge) => [edge.from, edge.to])).toContainEqual(["gate:materials", leader]);
  });

  it("没有真实 Handoff 时，Leader 到成员只是待派发的虚线，不冒充 Handoff", () => {
    const network = buildNetwork(flow(), emptySnapshot(STEP_IDS), directory, { expandedSquads: [] });
    expect(network.edges.some((edge) => edge.kind === "handoff")).toBe(false);
    const links = network.edges.filter((edge) => edge.kind === "link");
    expect(links).toHaveLength(2);
    expect(links.every((edge) => edge.from === leader)).toBe(true);
  });

  it("真实 Handoff 画成带标签的实线", () => {
    const base = emptySnapshot(STEP_IDS);
    const snapshot = {
      ...base,
      handoffs: [{ id: "h1", fromId: "a-lead", toId: "a-prd", label: "写 PRD 草案", at: null }],
    };
    const network = buildNetwork(flow(), snapshot, directory, { expandedSquads: [] });
    const handoff = network.edges.find((edge) => edge.kind === "handoff");
    expect(handoff?.to).toBe("actor:agent:a-prd");
    expect(handoff?.label).toBe("写 PRD 草案");
  });

  it("门禁退回后有一条从门禁回到上游执行者的回路线", () => {
    const plain = buildNetwork(flow(), emptySnapshot(STEP_IDS), directory, { expandedSquads: [] });
    expect(plain.edges.some((edge) => edge.kind === "return")).toBe(false);
    const returned = buildNetwork(
      flow(),
      gate(emptySnapshot(STEP_IDS), "materials", "return"),
      directory,
      { expandedSquads: [] },
    );
    const back = returned.edges.find((edge) => edge.kind === "return");
    expect(back?.from).toBe("gate:materials");
    expect(back?.to).toBe(person);
  });

  it("只有正在运行的路径上的连线是活动的", () => {
    const base = emptySnapshot(STEP_IDS);
    const running: CollabRunFact = { id: "r1", state: "running", actorName: "张三", actorId: "u1", createdAt: "t", durationSec: null };
    const snapshot = runtime(base, "research", { status: "idle", runs: [running] });
    const network = buildNetwork(flow(), snapshot, directory, { expandedSquads: [] });
    const active = network.edges.filter((edge) => edge.active).map((edge) => [edge.from, edge.to]);
    expect(active).toContainEqual([person, "gate:materials"]);
    expect(active).not.toContainEqual(["gate:materials", leader]);
  });
});

describe("layout：节点不重叠且都在画布内", () => {
  it("任意两个节点不占同一个位置", () => {
    const base = emptySnapshot(STEP_IDS);
    const snapshot = runtime(base, "prd", {
      status: "idle",
      tasks: [
        { id: "c1", identifier: "MULT-41", title: "写背景", state: "todo", assigneeId: "a-prd", assigneeName: "PM-A", href: null },
      ],
    });
    const network = buildNetwork(flow(), snapshot, directory, { expandedSquads: ["sq-a"] });
    const positions = network.nodes.map((node) => `${node.x},${node.y}`);
    expect(new Set(positions).size).toBe(positions.length);
    for (const node of network.nodes) {
      expect(node.x).toBeGreaterThan(0);
      expect(node.x).toBeLessThan(network.width);
      expect(node.y).toBeGreaterThan(0);
      expect(node.y).toBeLessThan(network.height);
    }
  });
});
