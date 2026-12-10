// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_GATE_ID, createDefaultFlow } from "./index";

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

  it("leaves every handler unset until the caller supplies one", () => {
    const flow = createDefaultFlow();
    expect(flow.steps.every((step) => step.handler === null)).toBe(true);
    expect(flow.steps.every((step) => step.assistants.length === 0)).toBe(true);
    expect(flow.steps.every((step) => step.expectedOutputs.length > 0)).toBe(true);
  });

  it("returns a fresh object on every call", () => {
    expect(createDefaultFlow()).not.toBe(createDefaultFlow());
  });

  it("binds only the handlers it is given", () => {
    const flow = createDefaultFlow({
      member: { kind: "member", id: "u1" },
      prd: { kind: "agent", id: "a-pm" },
    });
    expect(flow.steps.map((step) => step.handler)).toEqual([
      { kind: "member", id: "u1" },
      { kind: "agent", id: "a-pm" },
      null,
    ]);
  });
});
