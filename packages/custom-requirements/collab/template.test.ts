// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GATE_ID,
  DEFAULT_SQUAD_TEMPLATE,
  MIKA_SYSTEM_KEY,
  automaticHandlers,
  bindSquadTemplate,
  createDefaultCollabSetup,
  createDefaultFlow,
  isMikaAgent,
  usesMika,
  type TargetDirectory,
} from "./index";

const PM_ID = "agent-pm";
const DESIGNER_ID = "agent-designer";
const LEADER_ID = "agent-leader";

function directory(over: Partial<TargetDirectory> = {}): TargetDirectory {
  return {
    members: [{ id: "member-u1" }, { id: "member-u2" }],
    agents: [
      { id: "agent-mika", name: "Mika", system_key: "mika", archived_at: null, runtime_bound: true },
      { id: LEADER_ID, name: "Leader", archived_at: null, runtime_bound: true },
      { id: PM_ID, name: "ProductManager", archived_at: null, runtime_bound: true },
      { id: DESIGNER_ID, name: "Designer", archived_at: null, runtime_bound: true },
      { id: "agent-researcher", name: "Researcher", archived_at: null, runtime_bound: true },
    ],
    squads: [
      {
        id: "squad-dev",
        leader_id: LEADER_ID,
        archived_at: null,
        members: [
          { member_type: "agent", member_id: LEADER_ID },
          { member_type: "agent", member_id: PM_ID },
          { member_type: "agent", member_id: DESIGNER_ID },
        ],
      },
    ],
    ...over,
  };
}

describe("default flow template", () => {
  it("is 客户调研 → 材料确认 → PRD 草案 → 交互草案", () => {
    const flow = createDefaultFlow();
    expect(flow.steps.map((step) => [step.id, step.title])).toEqual([
      ["research", "客户调研"],
      ["prd", "PRD 草案"],
      ["ui_draft", "交互草案"],
    ]);
    expect(flow.gates).toHaveLength(1);
    expect(flow.gates[0]).toMatchObject({
      id: DEFAULT_GATE_ID,
      title: "材料确认",
      afterStep: "research",
      unlocks: ["prd", "ui_draft"],
    });
  });

  it("leaves every handler unset until bound to the workspace", () => {
    const flow = createDefaultFlow();
    expect(flow.steps.every((step) => step.handler === null)).toBe(true);
    expect(flow.steps.every((step) => step.assistants.length === 0)).toBe(true);
    expect(flow.steps.every((step) => step.expectedOutputs.length > 0)).toBe(true);
  });

  it("returns a fresh object on every call", () => {
    expect(createDefaultFlow()).not.toBe(createDefaultFlow());
  });
});

describe("Mika identity", () => {
  it("is recognised by system key, never by display name", () => {
    expect(isMikaAgent({ system_key: "mika" })).toBe(true);
    expect(isMikaAgent({ system_key: undefined })).toBe(false);
    expect(isMikaAgent({})).toBe(false);
    expect(MIKA_SYSTEM_KEY).toBe("mika");
  });
});

describe("bindSquadTemplate", () => {
  it("binds Leader, PRD and 交互设计 to the workspace's existing agents", () => {
    const binding = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, directory(), { requesterId: "member-u1" });
    expect(binding.roles).toEqual({
      leader: { kind: "agent", id: LEADER_ID },
      prd: { kind: "agent", id: PM_ID },
      designer: { kind: "agent", id: DESIGNER_ID },
      member: { kind: "member", id: "member-u1" },
    });
    expect(binding.unbound).toEqual([]);
  });

  it("has every role of the confirmed default Squad", () => {
    expect(DEFAULT_SQUAD_TEMPLATE.slots.map((slot) => slot.role).sort()).toEqual(
      ["designer", "leader", "member", "prd"].sort(),
    );
    // Researcher is an opt-in research helper, not a Squad role.
    expect(DEFAULT_SQUAD_TEMPLATE.slots.map((slot) => slot.agentName)).not.toContain("Researcher");
  });

  it("reuses the existing squad that already holds the leader and both roles", () => {
    const binding = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, directory(), { requesterId: "member-u1" });
    expect(binding.squad).toEqual({ kind: "squad", id: "squad-dev" });
    expect(binding.humanInSquad).toBe(false);
  });

  it("reports a squad that also holds the human member", () => {
    const dir = directory();
    dir.squads[0]!.members = [
      ...dir.squads[0]!.members!,
      { member_type: "member", member_id: "member-u1" },
    ];
    const binding = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, dir, { requesterId: "member-u1" });
    expect(binding.squad).toEqual({ kind: "squad", id: "squad-dev" });
    expect(binding.humanInSquad).toBe(true);
  });

  it("never binds Mika as the leader, even when Mika is named Leader", () => {
    const dir = directory({
      agents: [
        { id: "agent-mika", name: "Leader", system_key: "mika", archived_at: null, runtime_bound: true },
        { id: PM_ID, name: "ProductManager", archived_at: null, runtime_bound: true },
        { id: DESIGNER_ID, name: "Designer", archived_at: null, runtime_bound: true },
      ],
      squads: [],
    });
    const binding = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, dir, { requesterId: "member-u1" });
    expect(binding.roles.leader).toBeUndefined();
    expect(binding.unbound).toEqual(["leader"]);
    expect(binding.squad).toBeNull();
  });

  it("skips archived agents and lists what the workspace cannot bind", () => {
    const dir = directory({
      agents: [
        { id: LEADER_ID, name: "Leader", archived_at: "2026-12-01T00:00:00Z", runtime_bound: true },
        { id: DESIGNER_ID, name: "Designer", archived_at: null, runtime_bound: true },
      ],
      squads: [],
    });
    const binding = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, dir, { requesterId: "member-u1" });
    expect(binding.unbound).toEqual(["leader", "prd"]);
    expect(binding.roles.designer).toEqual({ kind: "agent", id: DESIGNER_ID });
    expect(binding.roles.member).toEqual({ kind: "member", id: "member-u1" });
  });

  it("leaves the human member unbound when the requester is not a workspace member", () => {
    const binding = bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, directory(), { requesterId: "member-x" });
    expect(binding.roles.member).toBeUndefined();
    expect(binding.unbound).toEqual(["member"]);
  });

  it("does not match an archived squad or one whose membership is unknown", () => {
    const archived = directory();
    archived.squads[0]!.archived_at = "2026-12-01T00:00:00Z";
    expect(bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, archived, { requesterId: "member-u1" }).squad).toBeNull();

    const unknown = directory();
    unknown.squads[0]!.members = undefined;
    expect(bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, unknown, { requesterId: "member-u1" }).squad).toBeNull();
  });

  it("never mutates the directory", () => {
    const dir = directory();
    const before = JSON.stringify(dir);
    bindSquadTemplate(DEFAULT_SQUAD_TEMPLATE, dir, { requesterId: "member-u1" });
    expect(JSON.stringify(dir)).toBe(before);
  });
});

describe("createDefaultCollabSetup", () => {
  const setup = createDefaultCollabSetup(directory(), { requesterId: "member-u1" });

  it("handles 客户调研 with the requester and no research agent", () => {
    const research = setup.config.steps.find((step) => step.id === "research");
    expect(research?.handler).toEqual({ kind: "member", id: "member-u1" });
    expect(research?.role).toBe("member");
    expect(research?.assistants).toEqual([]);
  });

  it("routes PRD 草案 and 交互草案 to the PRD and design roles", () => {
    expect(setup.config.steps.find((step) => step.id === "prd")?.handler).toEqual({
      kind: "agent",
      id: PM_ID,
    });
    expect(setup.config.steps.find((step) => step.id === "ui_draft")?.handler).toEqual({
      kind: "agent",
      id: DESIGNER_ID,
    });
  });

  it("starts no Mika and no Researcher by default", () => {
    const automatic = automaticHandlers(setup.config);
    expect(automatic).toEqual([
      { kind: "agent", id: PM_ID },
      { kind: "agent", id: DESIGNER_ID },
    ]);
    expect(usesMika(setup.config, directory().agents)).toBe(false);
  });

  it("lists every role it could not bind instead of inventing a target", () => {
    const partial = createDefaultCollabSetup(
      directory({ agents: [{ id: DESIGNER_ID, name: "Designer", archived_at: null, runtime_bound: true }] }),
      { requesterId: "member-u1" },
    );
    expect(partial.config.steps.find((step) => step.id === "prd")?.handler).toBeNull();
    expect(partial.issues).toEqual([
      "工作区缺少可用的 Leader 智能体",
      "工作区缺少可用的 ProductManager 智能体",
    ]);
  });
});
