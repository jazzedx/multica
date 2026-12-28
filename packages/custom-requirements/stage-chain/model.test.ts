import { describe, expect, it } from "vitest";
import {
  analysisGateStepsOf,
  chainStageOfRequirement,
  chainStageOfRow,
  needsChainGateEvidence,
  nextAnalysisGateOf,
} from "./model";

describe("MULT-261 unified chain stage model", () => {
  it("maps the MULT-248 shape (backlog + description, no gate evidence) to 范围确认", () => {
    const stage = chainStageOfRequirement({
      statusKey: "backlog",
      status: "需求池",
      requirementType: "标准",
      specStatus: "draft",
    });
    expect(stage.key).toBe("scope");
    expect(stage.label).toBe("范围确认");
    expect(stage.trace).toEqual({
      kind: "analysis-gate",
      key: "gate_2",
      label: "范围确认",
      state: "unread",
    });
    expect(stage.traceHint).toContain("G2");
    expect(stage.traceHint).toContain("未读取门禁记录");
  });

  it("keeps a requirement with no description or evidence in 调研", () => {
    for (const statusKey of ["backlog", "todo", ""]) {
      const stage = chainStageOfRequirement({
        statusKey,
        requirementType: "标准",
        specStatus: "missing",
      });
      expect(stage.key).toBe("research");
      expect(stage.label).toBe("调研");
    }
  });

  it("advances through the analysis gates as each gate is approved", () => {
    const base = {
      statusKey: "gate_2",
      requirementType: "标准" as const,
      specStatus: "draft" as const,
    };
    expect(chainStageOfRequirement({ ...base, approvedGates: [] }).key).toBe("scope");
    expect(chainStageOfRequirement({ ...base, approvedGates: ["gate_2"] }).key).toBe("spec");
    expect(chainStageOfRequirement({ ...base, approvedGates: ["gate_2", "gate_3"] }).key).toBe("spec");
    expect(
      chainStageOfRequirement({ ...base, approvedGates: ["gate_2", "gate_3", "gate_4"] }).key,
    ).toBe("contract");
    expect(
      chainStageOfRequirement({
        ...base,
        approvedGates: ["gate_2", "gate_3", "gate_4", "gate_5"],
      }).key,
    ).toBe("develop");
  });

  it("traces linear pipeline nodes back to the underlying node and label", () => {
    const dev = chainStageOfRequirement({ statusKey: "flow_dev", requirementType: "标准" });
    expect(dev.key).toBe("develop");
    expect(dev.label).toBe("研发");
    expect(dev.trace).toEqual({ kind: "pipeline-node", key: "flow_dev", label: "开发中" });
    expect(dev.nextAction).toBe("等待开发与自测");

    const test = chainStageOfRequirement({ statusKey: "flow_test", requirementType: "标准" });
    expect(test.key).toBe("develop");
    expect(test.trace).toEqual({ kind: "pipeline-node", key: "flow_test", label: "业务验证" });

    const legacy = chainStageOfRequirement({ statusKey: "station_7", requirementType: "标准" });
    expect(legacy.key).toBe("develop");
    expect(legacy.trace).toEqual({ kind: "pipeline-node", key: "flow_dev", label: "开发中" });

    const release = chainStageOfRequirement({ statusKey: "flow_review", requirementType: "标准" });
    expect(release.key).toBe("release");
    expect(release.trace).toEqual({ kind: "pipeline-node", key: "flow_review", label: "人工验收" });
  });

  it("marks blocked as 研发 blocked and keeps cancelled/done/unknown consistent", () => {
    const blocked = chainStageOfRequirement({ statusKey: "blocked", requirementType: "标准" });
    expect(blocked.key).toBe("develop");
    expect(blocked.blocked).toBe(true);
    expect(blocked.trace).toEqual({ kind: "pipeline-node", key: "blocked", label: "阻塞/需介入" });
    expect(chainStageOfRequirement({ statusKey: "flow_blocked", requirementType: "标准" }).blocked).toBe(true);

    expect(chainStageOfRequirement({ statusKey: "cancelled" }).label).toBe("已取消");
    expect(chainStageOfRequirement({ statusKey: "done" }).label).toBe("已交付");
    expect(chainStageOfRequirement({ statusKey: "archived" }).label).toBe("已交付");
    expect(chainStageOfRequirement({ statusKey: "mystery_status", status: "新状态" })).toMatchObject({
      key: "unknown",
      label: "待识别",
    });
  });

  it("projects lightweight requirements directly into 研发", () => {
    const stage = chainStageOfRequirement({
      statusKey: "backlog",
      requirementType: "轻量",
      specStatus: "missing",
    });
    expect(stage.key).toBe("develop");
  });

  it("derives gate steps and next gate from the chain stage", () => {
    const research = chainStageOfRequirement({ statusKey: "backlog", specStatus: "missing" });
    expect(nextAnalysisGateOf(research)).toBeNull();
    expect(analysisGateStepsOf(research).every((step) => step.state === "unstarted")).toBe(true);

    const scope = chainStageOfRequirement({ statusKey: "backlog", specStatus: "draft" });
    expect(nextAnalysisGateOf(scope)).toBe("gate_2");
    expect(analysisGateStepsOf(scope).find((step) => step.gateId === "gate_2")?.state).toBe("now");

    const spec = chainStageOfRequirement({
      statusKey: "gate_2",
      specStatus: "draft",
      approvedGates: ["gate_2"],
    });
    expect(nextAnalysisGateOf(spec)).toBe("gate_3");

    const contract = chainStageOfRequirement({
      statusKey: "gate_2",
      specStatus: "draft",
      approvedGates: ["gate_2", "gate_3", "gate_4"],
    });
    expect(nextAnalysisGateOf(contract)).toBe("gate_5");

    const develop = chainStageOfRequirement({ statusKey: "flow_dev" });
    expect(nextAnalysisGateOf(develop)).toBeNull();
    expect(analysisGateStepsOf(develop).every((step) => step.state === "done")).toBe(true);
  });

  it("uses the projected stage when a row already carries one", () => {
    const projected = chainStageOfRequirement({ statusKey: "flow_dev" });
    expect(chainStageOfRow({ statusKey: "backlog", chainStage: projected })).toBe(projected);
    expect(chainStageOfRow({ statusKey: "todo", specStatus: "missing" }).key).toBe("research");
  });

  it("limits gate evidence reads to entry/analysis columns", () => {
    expect(needsChainGateEvidence("backlog")).toBe(true);
    expect(needsChainGateEvidence("todo")).toBe(true);
    expect(needsChainGateEvidence("gate_2")).toBe(true);
    expect(needsChainGateEvidence("flow_dev")).toBe(false);
    expect(needsChainGateEvidence("flow_test")).toBe(false);
    expect(needsChainGateEvidence("done")).toBe(false);
  });
});
