// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import {
  BUILT_IN_STATUS_KEYS,
  effectiveWorkflow,
  expectedOutputsFromInstructions,
  pipelineSquadIds,
  pipelineWorkflowSteps,
  resolveRequirementFlowSource,
  resolveWorkflowHandler,
  type SettledFlowSourceRows,
} from "./flow-source";
import { createDispatchLedger, planDispatch, stepEntryCommand } from "./dispatch";
import { saveStepHandler, type WorkflowWritePort } from "./flow-source-mutations";

const USER_ID = "user-xhb";
const MEMBER_ROW_ID = "member-row-xhb";
const LEADER_ID = "agent-leader";
const PM_ID = "agent-pm";
const DESIGNER_ID = "agent-designer";
const SQUAD_ID = "squad-product";

function step(over: Partial<IssueWorkflowStep> & { status_key: string }): IssueWorkflowStep {
  return {
    handler: { type: "none" },
    instructions: "",
    ...over,
  };
}

function fullSteps(): IssueWorkflowStep[] {
  return [
    step({ status_key: "backlog" }),
    step({ status_key: "todo" }),
    step({
      status_key: "req_research",
      handler: { type: "member", id: USER_ID },
      instructions: "产品/业务人员完成客户访谈\n产出：调研纪要、原始材料",
      next_status_key: "req_materials",
    }),
    step({
      status_key: "req_materials",
      handler: { type: "member", id: USER_ID },
      instructions: "人工确认调研材料可信\n产出：确认纪要",
      next_status_key: "req_prd",
      back_status_key: "req_research",
    }),
    step({
      status_key: "req_prd",
      handler: { type: "squad", id: SQUAD_ID },
      instructions: "Squad 生成 PRD 草案\n产出：PRD 草案",
      next_status_key: "req_ui",
      back_status_key: "req_materials",
    }),
    step({
      status_key: "req_ui",
      handler: { type: "squad", id: SQUAD_ID },
      instructions: "Squad 生成交互草案\n产出：交互草案",
      next_status_key: "in_review",
      back_status_key: "req_prd",
    }),
    step({ status_key: "in_progress" }),
    step({ status_key: "in_review" }),
    step({ status_key: "blocked" }),
    step({ status_key: "done" }),
    step({ status_key: "cancelled" }),
  ];
}

function workflow(over: Partial<IssueWorkflow> = {}): IssueWorkflow {
  return {
    id: "wf-product",
    workspace_id: "ws-1",
    name: "产品调研与方案交付流程",
    description: "",
    is_default: false,
    owner_id: USER_ID,
    steps: fullSteps(),
    project_ids: ["project-1"],
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...over,
  };
}

function rows(over: Partial<SettledFlowSourceRows> = {}): SettledFlowSourceRows {
  return {
    issue: { id: "issue-root", project_id: "project-1" },
    project: { id: "project-1", name: "流水线定制", workflow_id: "wf-product" },
    workflows: [
      workflow({ id: "wf-default", name: "Default", is_default: true, steps: [step({ status_key: "todo" })] }),
      workflow(),
    ],
    statuses: [
      { key: "req_research", name: "客户调研" },
      { key: "req_materials", name: "材料确认" },
      { key: "req_prd", name: "PRD 草案" },
      { key: "req_ui", name: "交互草案" },
    ],
    agents: [
      { id: LEADER_ID, name: "Leader" },
      { id: PM_ID, name: "ProductManager" },
      { id: DESIGNER_ID, name: "Designer" },
    ],
    members: [
      { id: MEMBER_ROW_ID, user_id: USER_ID, name: "XHB" },
      { id: "member-row-reviewer", user_id: "user-reviewer", name: "Reviewer" },
    ],
    squads: [{ id: SQUAD_ID, name: "产品调研与方案交付小队", leader_id: LEADER_ID }],
    squadMembers: {
      [SQUAD_ID]: [
        { member_type: "agent", member_id: LEADER_ID, role: "leader" },
        { member_type: "agent", member_id: PM_ID, role: "ProductManager" },
        { member_type: "agent", member_id: DESIGNER_ID, role: "Designer" },
        { member_type: "member", member_id: USER_ID, role: "产品业务负责人" },
      ],
    },
    ...over,
  };
}

describe("pipeline steps come from the workflow, not a template", () => {
  it("keeps every non-built-in column in board order and drops parking/closing columns", () => {
    const steps = pipelineWorkflowSteps(workflow());
    expect(steps.map((item) => item.status_key)).toEqual(["req_research", "req_materials", "req_prd", "req_ui"]);
    expect(BUILT_IN_STATUS_KEYS).toContain("in_review");
  });

  it("resolves the project's named workflow over Default", () => {
    const source = resolveRequirementFlowSource(rows());
    expect(source.status).toBe("ready");
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.workflow.id).toBe("wf-product");
    expect(source.config.steps.map((item) => item.title)).toEqual(["客户调研", "材料确认", "PRD 草案", "交互草案"]);
  });

  it("falls back to Default only when the project names none", () => {
    const def = workflow({ id: "wf-default", is_default: true });
    expect(effectiveWorkflow([def], { id: "project-1", name: "p", workflow_id: null })?.id).toBe("wf-default");
    // A dangling reference also falls back to Default, as the platform does.
    expect(effectiveWorkflow([def], { id: "project-1", name: "p", workflow_id: "gone" })?.id).toBe("wf-default");
    expect(effectiveWorkflow([], { id: "project-1", name: "p", workflow_id: null })).toBeNull();
  });

  it("says no_pipeline instead of drawing a template when the workflow has no business column", () => {
    const source = resolveRequirementFlowSource(
      rows({ workflows: [workflow({ steps: [step({ status_key: "todo" }), step({ status_key: "done" })] })] }),
    );
    expect(source.status).toBe("no_pipeline");
  });

  it("reports no project and no workflow as their own states", () => {
    expect(resolveRequirementFlowSource(rows({ issue: null })).status).toBe("no_issue");
    expect(resolveRequirementFlowSource(rows({ project: null })).status).toBe("no_project");
    expect(
      resolveRequirementFlowSource(rows({ project: { id: "project-1", name: "p", workflow_id: null }, workflows: [] }))
        .status,
    ).toBe("no_workflow");
  });
});

describe("step configuration is read from the stored handoff", () => {
  it("maps a member handoff's user id to the member row id the page names", () => {
    const source = resolveRequirementFlowSource(rows());
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.config.steps[0]?.handler).toEqual({ kind: "member", id: MEMBER_ROW_ID });
    expect(source.issues).toEqual([]);
  });

  it("keeps a squad handoff and names its real leader and members", () => {
    const source = resolveRequirementFlowSource(rows());
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.config.steps[2]?.handler).toEqual({ kind: "squad", id: SQUAD_ID });
    expect(source.squads).toHaveLength(1);
    const squad = source.squads[0]!;
    expect(squad.leaderName).toBe("Leader");
    expect(squad.members.map((member) => member.name)).toEqual(["Leader", "ProductManager", "Designer", "XHB"]);
    expect(squad.members.map((member) => member.role)).toEqual(["leader", "ProductManager", "Designer", "产品业务负责人"]);
    // A squad stores the person by account id; the page names them by member row id.
    expect(squad.members[3]?.id).toBe(MEMBER_ROW_ID);
    expect(source.directory.squads[0]?.members.map((member) => member.id)).toEqual([
      LEADER_ID,
      PM_ID,
      DESIGNER_ID,
      MEMBER_ROW_ID,
    ]);
  });

  it("reads instructions and their 产出 line into summary and expectations", () => {
    const source = resolveRequirementFlowSource(rows());
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.config.steps[0]?.summary).toBe("产品/业务人员完成客户访谈");
    expect(source.config.steps[0]?.expectedOutputs).toEqual(["调研纪要", "原始材料"]);
    expect(expectedOutputsFromInstructions("没有产出行", "客户调研")).toEqual(["客户调研产物"]);
  });

  it("does not invent a handler: a missing member is reported, not replaced", () => {
    const source = resolveRequirementFlowSource(
      rows({ members: [{ id: "member-row-other", user_id: "user-other", name: "Other" }] }),
    );
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.issues.map((issue) => issue.code)).toContain("member_not_in_workspace");
    expect(source.issues.some((issue) => issue.message.includes(USER_ID))).toBe(true);
  });

  it("reports an archived squad and a squad whose leader is gone", () => {
    const archived = resolveRequirementFlowSource(
      rows({ squads: [{ id: SQUAD_ID, name: "旧小队", leader_id: LEADER_ID, archived_at: "2026-12-01T00:00:00Z" }] }),
    );
    if (archived.status !== "ready") throw new Error("expected ready");
    expect(archived.issues.map((issue) => issue.code)).toContain("handler_archived");

    const leaderless = resolveRequirementFlowSource(rows({ agents: [{ id: PM_ID, name: "ProductManager" }] }));
    if (leaderless.status !== "ready") throw new Error("expected ready");
    expect(leaderless.issues.map((issue) => issue.code)).toContain("squad_without_leader");
  });

  it("leaves platform-dynamic handlers unnamed and says why", () => {
    const resolution = resolveWorkflowHandler(
      step({ status_key: "req_prd", handler: { type: "project_lead" } }),
      rows(),
    );
    expect(resolution.handler).toBeNull();
    expect(resolution.issues[0]?.code).toBe("step_without_handler");
  });

  it("names a step with no handler as unconfigured", () => {
    const steps = fullSteps();
    steps[3] = { ...steps[3]!, handler: { type: "none" } };
    const source = resolveRequirementFlowSource(rows({ workflows: [workflow({ steps })] }));
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.issues.some((issue) => issue.stepId === "req_materials" && issue.code === "step_without_handler")).toBe(true);
  });
});

describe("dispatch uses the real step handler", () => {
  it("starts only a squad's leader for a squad step", () => {
    const source = resolveRequirementFlowSource(rows());
    if (source.status !== "ready") throw new Error("expected ready");
    const command = stepEntryCommand(source.config, "req_prd", {
      parentIssueId: "issue-root",
      instructions: { inputs: "材料", scope: "PRD", constraints: "", acceptance: "可评审" },
    });
    expect(command?.target).toEqual({ kind: "squad", id: SQUAD_ID });
    expect(command?.expected_outputs).toEqual(["PRD 草案"]);

    const plan = command ? planStep(source, command, "req_prd") : null;
    expect(plan?.ok ? null : plan?.error).toBeNull();
    if (!plan?.ok) throw new Error("expected accepted plan");
    expect(plan.effect.runner).toBe("squad_leader");
    expect(plan.effect.startsRun).toBe(true);
  });

  it("never starts a run for a member step", () => {
    const source = resolveRequirementFlowSource(rows());
    if (source.status !== "ready") throw new Error("expected ready");
    const command = stepEntryCommand(source.config, "req_research", {
      parentIssueId: "issue-root",
      instructions: { inputs: "客户", scope: "访谈", constraints: "", acceptance: "纪要" },
    });
    const plan = command ? planStep(source, command, "req_research") : null;
    if (!plan?.ok) throw new Error("expected accepted plan");
    expect(plan.effect.startsRun).toBe(false);
    expect(plan.effect.runner).toBeNull();
  });

  it("dedupes the same intent by dispatch_key", () => {
    const source = resolveRequirementFlowSource(rows());
    if (source.status !== "ready") throw new Error("expected ready");
    const command = stepEntryCommand(source.config, "req_prd", {
      parentIssueId: "issue-root",
      instructions: { inputs: "材料", scope: "PRD", constraints: "", acceptance: "可评审" },
    })!;
    // A fresh plan judges the real read-only context; the duplicate branch is
    // covered by the dispatch suite, here we assert the key is deterministic.
    expect(command.dispatch_key).toBe(
      stepEntryCommand(source.config, "req_prd", {
        parentIssueId: "issue-root",
        instructions: { inputs: "材料", scope: "PRD", constraints: "", acceptance: "可评审" },
      })!.dispatch_key,
    );
  });

  it("needs a full roster to resolve the squad the steps name", () => {
    expect(pipelineSquadIds(workflow())).toEqual([SQUAD_ID]);
  });
});

/** Plans one dispatch over the real config and the real directory; no platform writes. */
function planStep(
  source: Extract<ReturnType<typeof resolveRequirementFlowSource>, { status: "ready" }>,
  command: NonNullable<ReturnType<typeof stepEntryCommand>>,
  currentStep: string,
) {
  return planDispatch(command, {
    config: source.config,
    currentStep,
    approvedGates: [],
    directory: source.targets,
    ledger: createDispatchLedger(),
  });
}

describe("the shape the default workspace workflow stores", () => {
  /** The live row after MULT-36 configured it: derived keys and real ids. */
  function liveRows(): SettledFlowSourceRows {
    const live = fullSteps().map((row) => ({ ...row }));
    const keys: Record<string, string> = {
      req_research: "started_2",
      req_materials: "started_3",
      req_prd: "prd",
      req_ui: "started_4",
    };
    for (const row of live) {
      const mapped = keys[row.status_key];
      if (!mapped) continue;
      row.status_key = mapped;
      row.next_status_key = keys[row.next_status_key ?? ""];
      row.back_status_key = keys[row.back_status_key ?? ""];
    }
    return rows({
      workflows: [workflow({ id: "wf-live", name: "产品调研与方案交付流程", steps: live })],
      project: { id: "project-1", name: "流水线定制", workflow_id: "wf-live" },
      statuses: [
        { key: "started_2", name: "客户调研" },
        { key: "started_3", name: "材料确认" },
        { key: "prd", name: "PRD 草案" },
        { key: "started_4", name: "交互草案" },
      ],
    });
  }

  it("resolves all four business columns, both human steps and both squad steps", () => {
    const source = resolveRequirementFlowSource(liveRows());
    if (source.status !== "ready") throw new Error("expected ready");
    expect(source.config.steps.map((item) => item.id)).toEqual(["started_2", "started_3", "prd", "started_4"]);
    expect(source.config.steps.map((item) => item.title)).toEqual(["客户调研", "材料确认", "PRD 草案", "交互草案"]);
    expect(source.config.steps.map((item) => item.handler?.kind)).toEqual(["member", "member", "squad", "squad"]);
    expect(source.squads[0]?.leaderName).toBe("Leader");
    expect(source.issues).toEqual([]);
  });

  it("saves a handler chosen by member row id with the rows the source exposes", async () => {
    const source = resolveRequirementFlowSource(liveRows());
    if (source.status !== "ready") throw new Error("expected ready");
    const calls: { id: string; handler: unknown }[] = [];
    const port: WorkflowWritePort = {
      updateIssueWorkflow: async (id, data) => {
        calls.push({ id, handler: data.steps?.find((item) => "status_key" in item && item.status_key === "prd")?.handler });
        return source.workflow;
      },
    };
    await saveStepHandler(port, {
      workflow: source.workflow,
      members: source.memberRows,
      statusKey: "prd",
      handler: { kind: "member", id: MEMBER_ROW_ID },
    });
    expect(calls).toEqual([{ id: "wf-live", handler: { type: "member", id: USER_ID } }]);
  });
});
