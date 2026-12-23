import { describe, expect, it } from "vitest";
import {
  applyWorkflowStepsToMapping,
  deriveWorkflowKpis,
  diffWorkflowSteps,
  gateConditionsForStep,
  parseWorkflowEnvelope,
  parseWorkflowMappingToDefinition,
  parseWorkflowSteps,
  renderWorkflowYaml,
  validateWorkflowSteps,
  type WorkflowStep,
} from "./workflow-definition";

const HANDLER_A = "b7cf74dd-afb8-434f-82db-0afc77308232";
const HANDLER_B = "30dc0192-201a-4ca2-8435-622c1fd8ae24";

function baseSteps(): WorkflowStep[] {
  return [
    {
      status_key: "todo",
      name: "待办",
      handler_type: "none",
      handler_id: "",
      instructions: "确认需求后进入设计。",
      next_status_key: "flow_design",
      back_status_key: "",
      confirm_before_advance: false,
      skippable: false,
      manual_gate: false,
      evidence_required: [],
      evidence_format: "无需证据。",
    },
    {
      status_key: "flow_design",
      name: "方案设计",
      handler_type: "agent",
      handler_id: HANDLER_A,
      instructions: "输出方案设计。",
      next_status_key: "flow_review",
      back_status_key: "todo",
      confirm_before_advance: true,
      skippable: true,
      manual_gate: false,
      evidence_required: ["implementation"],
      evidence_format: "implementation 证据。",
    },
    {
      status_key: "flow_review",
      name: "人工审核",
      handler_type: "member",
      handler_id: HANDLER_B,
      instructions: "人工审核交付物。",
      next_status_key: "done",
      back_status_key: "flow_design",
      confirm_before_advance: false,
      skippable: true,
      manual_gate: true,
      evidence_required: ["review", "gate"],
      evidence_format: "人工评审评论 + gate 报告。",
    },
    {
      status_key: "done",
      name: "完成",
      handler_type: "none",
      handler_id: "",
      instructions: "",
      next_status_key: "",
      back_status_key: "",
      confirm_before_advance: false,
      skippable: false,
      manual_gate: false,
      evidence_required: [],
      evidence_format: "",
    },
  ];
}

const mapping = () => ({
  workflow: {
    id: "da89fee1-c56e-4bed-9268-c93983a65692",
    name: "线性研发流水线",
    project_id: "547ea1d9-d4e3-4041-aa40-bd6db8275770",
    project_name: "线性研发流水线",
  },
  statuses: {
    todo: {
      station: "待办",
      handler_type: "none",
      next_status_key: "flow_design",
      confirm_before_advance: false,
      skippable: false,
      manual_gate: false,
      evidence_required: [],
      evidence_format: "无需证据。",
    },
    flow_design: {
      station: "方案设计",
      handler_type: "agent",
      handler_id: HANDLER_A,
      instructions: "输出方案设计。",
      next_status_key: "flow_review",
      back_status_key: "todo",
      confirm_before_advance: true,
      skippable: true,
      manual_gate: false,
      evidence_required: ["implementation"],
      evidence_format: "implementation 证据。",
    },
    flow_review: {
      station: "人工审核",
      handler_type: "member",
      handler_id: HANDLER_B,
      instructions: "人工审核交付物。",
      next_status_key: "done",
      back_status_key: "flow_design",
      confirm_before_advance: false,
      skippable: true,
      manual_gate: true,
      evidence_required: ["review", "gate"],
      evidence_format: "人工评审评论 + gate 报告。",
    },
    done: {
      station: "完成",
      handler_type: "none",
      confirm_before_advance: false,
      skippable: false,
      manual_gate: false,
      evidence_required: [],
      evidence_format: "",
    },
  },
  evidence: { types: ["implementation", "review", "gate"] },
  review_comment_template: "## 人工门禁签认",
});

describe("workflow definition model", () => {
  it("validates required fields, handler UUIDs and status references", () => {
    const steps = baseSteps();
    expect(validateWorkflowSteps(steps).ok).toBe(true);

    const empty = validateWorkflowSteps([]);
    expect(empty.ok).toBe(false);
    expect(empty.errors[0]?.message).toContain("至少需要一个工位");

    const missingHandler = validateWorkflowSteps(
      steps.map((step) => (step.status_key === "flow_design" ? { ...step, handler_id: "" } : step)),
    );
    expect(missingHandler.ok).toBe(false);
    expect(missingHandler.errors.some((issue) => issue.field === "handler_id")).toBe(true);

    const badUuid = validateWorkflowSteps(
      steps.map((step) =>
        step.status_key === "flow_design" ? { ...step, handler_id: "agent-architect" } : step,
      ),
    );
    expect(badUuid.ok).toBe(false);
    expect(badUuid.errors[0]?.message).toContain("UUID");

    const dangling = validateWorkflowSteps(
      steps.map((step) =>
        step.status_key === "flow_design" ? { ...step, next_status_key: "ghost" } : step,
      ),
    );
    expect(dangling.ok).toBe(false);
    expect(dangling.errors[0]?.message).toContain("ghost");

    const selfRef = validateWorkflowSteps(
      steps.map((step) =>
        step.status_key === "flow_design" ? { ...step, back_status_key: "flow_design" } : step,
      ),
    );
    expect(selfRef.ok).toBe(false);
    expect(selfRef.errors[0]?.message).toContain("自身");

    const duplicate = validateWorkflowSteps([...steps, { ...steps[0]! }]);
    expect(duplicate.ok).toBe(false);
    expect(duplicate.errors.some((issue) => issue.message.includes("重复"))).toBe(true);
  });

  it("derives KPIs, handoff counts and gate conditions", () => {
    const steps = baseSteps();
    const kpis = deriveWorkflowKpis(steps);
    expect(kpis.stations).toBe(4);
    expect(kpis.gates).toBe(2);
    expect(kpis.autoHandoff).toBe(1);
    expect(kpis.manualHandoff).toBe(1);
    expect(kpis.referenceOk).toBe(true);

    const review = steps.find((step) => step.status_key === "flow_review")!;
    const conditions = gateConditionsForStep(review);
    expect(conditions.map((item) => item.id)).toContain("independent_review");
    expect(conditions.map((item) => item.id)).toContain("schema");
    expect(gateConditionsForStep(steps[0]!)).toHaveLength(0);
  });

  it("computes field-level diffs for the confirm dialog", () => {
    const base = baseSteps();
    const draft = base.map((step) =>
      step.status_key === "flow_design"
        ? { ...step, instructions: "新的方案指令", next_status_key: "done" }
        : step,
    );
    const diffs = diffWorkflowSteps(base, draft);
    expect(diffs).toHaveLength(2);
    expect(diffs.map((item) => item.field).sort()).toEqual(["instructions", "next_status_key"]);
    expect(diffs.find((item) => item.field === "instructions")?.after).toBe("新的方案指令");
    expect(diffs[0]?.status_key).toBe("flow_design");
    expect(diffWorkflowSteps(base, base)).toHaveLength(0);
  });

  it("renders a declarative YAML preview of the draft", () => {
    const definition = parseWorkflowMappingToDefinition(mapping())!;
    const yaml = renderWorkflowYaml(definition, baseSteps());
    expect(yaml).toContain("statuses:");
    expect(yaml).toContain("flow_design:");
    expect(yaml).toContain("station: 方案设计");
    expect(yaml).toContain(`handler_id: ${HANDLER_A}`);
    expect(yaml).toContain("evidence_required:");
    expect(yaml).toContain("- implementation");
  });

  it("parses workflow mappings, preserves unrelated keys and round-trips edits", () => {
    const definition = parseWorkflowMappingToDefinition(mapping())!;
    expect(definition.id).toBe("da89fee1-c56e-4bed-9268-c93983a65692");
    expect(definition.steps.map((step) => step.status_key)).toEqual([
      "todo",
      "flow_design",
      "flow_review",
      "done",
    ]);
    expect(definition.steps[1]?.instructions).toBe("输出方案设计。");
    expect(definition.steps[2]?.manual_gate).toBe(true);

    const edited = definition.steps.map((step) =>
      step.status_key === "flow_design" ? { ...step, instructions: "更新后的指令" } : step,
    );
    const updated = applyWorkflowStepsToMapping(mapping(), edited);
    expect(updated.review_comment_template).toBe("## 人工门禁签认");
    expect(updated.evidence).toEqual({ types: ["implementation", "review", "gate"] });
    const reparsed = parseWorkflowMappingToDefinition(updated)!;
    expect(reparsed.steps[1]?.instructions).toBe("更新后的指令");
    expect(reparsed.steps.length).toBe(4);
  });

  it("parses defensive envelopes and posted steps", () => {
    expect(parseWorkflowEnvelope(null)).toBeNull();
    expect(parseWorkflowEnvelope({ available: false, code: "state_branch_missing", message: "x" })).toEqual({
      available: false,
      code: "state_branch_missing",
      message: "x",
    });
    expect(parseWorkflowEnvelope({ available: true, workflows: [] })).toMatchObject({
      available: false,
      code: "workflow_missing",
    });
    const parsed = parseWorkflowEnvelope({
      available: true,
      repo: "repo",
      branch: "pipeline/state",
      revision: "abc",
      active_id: "wf-1",
      workflows: [
        {
          id: "wf-1",
          name: "工作流",
          project: "项目",
          source: "state_branch",
          editable: true,
          read_only_reason: null,
          steps: [{ status_key: "todo", name: "待办", handler_type: "none" }],
          yaml: "statuses: {}",
        },
      ],
    });
    expect(parsed?.available).toBe(true);
    if (parsed?.available) {
      expect(parsed.workflows[0]?.steps[0]?.status_key).toBe("todo");
      expect(parsed.workflows[0]?.editable).toBe(true);
    }
    const steps = parseWorkflowSteps([
      { status_key: "a", name: "A", handler_type: "agent", handler_id: HANDLER_A, instructions: "do" },
      "garbage",
    ]);
    expect(steps).toHaveLength(2);
    expect(steps[0]?.handler_type).toBe("agent");
    expect(steps[1]?.handler_type).toBe("none");
  });
});
