// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  SQUAD_ROLES,
  createDefaultFlow,
  createDispatchLedger,
  flowChain,
  gateOf,
  gatesLocking,
  isStepUnlocked,
  setStepAssistants,
  setStepHandler,
  stepOf,
  stepsInOrder,
  validateFlowConfig,
  type FlowConfig,
  type FlowStep,
  type HandlerRef,
} from "./index";

const pm: HandlerRef = { kind: "agent", id: "agent-pm" };
const designer: HandlerRef = { kind: "agent", id: "agent-designer" };
const requester: HandlerRef = { kind: "member", id: "member-u1" };

function flow(): FlowConfig {
  const config = createDefaultFlow();
  return setStepHandler(
    setStepHandler(setStepHandler(config, "research", requester), "prd", pm),
    "ui_draft",
    designer,
  );
}

describe("flowChain", () => {
  it("numbers the main chain 客户调研 → 材料确认 → PRD 草案 → 交互草案", () => {
    expect(flowChain(createDefaultFlow()).map((item) => [item.index, item.kind, item.title])).toEqual([
      [1, "step", "客户调研"],
      [2, "gate", "材料确认"],
      [3, "step", "PRD 草案"],
      [4, "step", "交互草案"],
    ]);
  });

  it("finds a step and the gate that locks another step", () => {
    const config = flow();
    expect(stepOf(config, "prd")?.title).toBe("PRD 草案");
    expect(stepOf(config, "nope")).toBeUndefined();
    expect(gateOf(config, "materials")?.afterStep).toBe("research");
    expect(gatesLocking(config, "prd").map((gate) => gate.id)).toEqual(["materials"]);
    expect(gatesLocking(config, "research")).toEqual([]);
    expect(stepsInOrder(config).map((step) => step.order)).toEqual([1, 2, 3]);
  });
});

describe("isStepUnlocked", () => {
  it("holds PRD 草案 and 交互草案 until 材料确认 is approved", () => {
    const config = flow();
    expect(isStepUnlocked(config, "research", [])).toBe(true);
    expect(isStepUnlocked(config, "prd", [])).toBe(false);
    expect(isStepUnlocked(config, "ui_draft", [])).toBe(false);
    expect(isStepUnlocked(config, "prd", ["materials"])).toBe(true);
    expect(isStepUnlocked(config, "ui_draft", ["materials"])).toBe(true);
  });
});

describe("configuration edits", () => {
  it("changes a handler without touching the config it was given", () => {
    const before = flow();
    const squad: HandlerRef = { kind: "squad", id: "squad-dev" };
    const after = setStepHandler(before, "prd", squad);

    expect(stepOf(after, "prd")?.handler).toEqual(squad);
    expect(stepOf(before, "prd")?.handler).toEqual(pm);
    // Untouched steps keep their identity, so a memoised view stays valid.
    expect(stepOf(after, "research")).toBe(stepOf(before, "research"));
    expect(after.gates).toBe(before.gates);
  });

  it("can clear a handler and is a no-op for an unknown step", () => {
    const before = flow();
    expect(stepOf(setStepHandler(before, "prd", null), "prd")?.handler).toBeNull();
    expect(setStepHandler(before, "nope", pm)).toBe(before);
  });

  it("swaps the optional assistants of one step only", () => {
    const base = flow();
    const researcher: HandlerRef = { kind: "agent", id: "agent-researcher" };
    const after = setStepAssistants(base, "research", [researcher]);
    expect(stepOf(after, "research")?.assistants).toEqual([researcher]);
    expect(stepOf(after, "prd")?.assistants).toEqual([]);
    const cleared = setStepAssistants(after, "research", []);
    expect(cleared).toEqual(base);
    expect(stepOf(cleared, "prd")).toBe(stepOf(base, "prd"));
  });

  it("yields plain data only: nothing in the result can start a run", () => {
    // Editing a handler returns a config and nothing else; the only thing
    // that starts a run is an explicit DispatchCommand through the adapter.
    const after = setStepHandler(flow(), "prd", { kind: "squad", id: "squad-dev" });
    expect(Object.keys(after).sort()).toEqual(["gates", "steps"]);
    expect(JSON.parse(JSON.stringify(after))).toEqual(after);
    // Configuring a handler is not dispatching: no key is taken and the
    // configuration stays valid.
    expect(createDispatchLedger().list("issue-parent")).toEqual([]);
    expect(validateFlowConfig(after)).toEqual([]);
  });
});

describe("validateFlowConfig", () => {
  it("accepts the default flow, bound or not", () => {
    expect(validateFlowConfig(createDefaultFlow())).toEqual([]);
    expect(validateFlowConfig(flow())).toEqual([]);
  });

  it("rejects duplicate step ids and broken ordering", () => {
    const config = flow();
    expect(validateFlowConfig({ ...config, steps: [config.steps[0]!, config.steps[0]!] }).map((i) => i.path))
      .toContain("steps[1].id");
    expect(
      validateFlowConfig({ ...config, steps: config.steps.map((step, i) => ({ ...step, order: i === 2 ? 5 : step.order })) })
        .map((issue) => issue.path),
    ).toEqual(["steps[2].order"]);
    expect(validateFlowConfig({ steps: [], gates: [] }).map((issue) => issue.path)).toEqual(["steps"]);
  });

  it("rejects a handler or assistant of the wrong shape", () => {
    const config = flow();
    const badKind = {
      ...config,
      steps: config.steps.map((s) =>
        s.id === "prd" ? ({ ...s, handler: { kind: "bot", id: "x" } } as unknown as FlowStep) : s,
      ),
    };
    expect(validateFlowConfig(badKind).map((issue) => issue.path)).toEqual(["steps[1].handler.kind"]);

    const noId = { ...config, steps: config.steps.map((s) => (s.id === "prd" ? { ...s, handler: { kind: "agent" as const, id: "" } } : s)) };
    expect(validateFlowConfig(noId).map((issue) => issue.path)).toEqual(["steps[1].handler.id"]);

    const humanAssistant = setStepAssistants(config, "research", [requester]);
    expect(validateFlowConfig(humanAssistant).map((issue) => issue.path)).toEqual(["steps[0].assistants[0]"]);
  });

  it("rejects a step without expected outputs or a blank title", () => {
    const config = flow();
    const blank = config.steps.map((s, i) => (i === 1 ? { ...s, title: "  ", expectedOutputs: [" "] } : s));
    expect(validateFlowConfig({ ...config, steps: blank }).map((issue) => issue.path)).toEqual([
      "steps[1].title",
      "steps[1].expectedOutputs[0]",
    ]);
  });

  it("rejects a gate that points at missing steps, unlocks nothing, or sits after the step it unlocks", () => {
    const config = flow();
    const [gate] = config.gates;
    expect(validateFlowConfig({ ...config, gates: [{ ...gate!, afterStep: "nope" }] }).map((i) => i.path))
      .toEqual(["gates[0].afterStep"]);
    expect(validateFlowConfig({ ...config, gates: [{ ...gate!, unlocks: [] }] }).map((i) => i.path))
      .toEqual(["gates[0].unlocks"]);
    expect(validateFlowConfig({ ...config, gates: [{ ...gate!, afterStep: "ui_draft", unlocks: ["prd"] }] }).map((i) => i.path))
      .toEqual(["gates[0].unlocks"]);
    expect(
      validateFlowConfig({ ...config, gates: [gate!, { ...gate!, id: "again", unlocks: ["ui_draft"] }] }).map((i) => i.path),
    ).toEqual(["gates[1].afterStep"]);
  });
});

describe("squad seats", () => {
  it("offers the architect seat next to the product roles", () => {
    expect(SQUAD_ROLES).toContain("architect");
  });
});
