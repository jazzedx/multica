// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep, IssueWorkflowWriteRequest } from "@multica/core/types";
import {
  saveStepHandler,
  saveWorkflowHandoff,
  workflowHandlerFromRef,
  workflowStepsAfterHandoff,
  workflowWriteRequest,
  type WorkflowWritePort,
} from "./flow-source-mutations";
import type { FlowSourceMemberRow } from "./flow-source";

const MEMBER_ROW_ID = "member-row-xhb";
const USER_ID = "user-xhb";

const members: FlowSourceMemberRow[] = [
  { id: MEMBER_ROW_ID, user_id: USER_ID, name: "XHB" },
  { id: "member-row-other", user_id: "user-other", name: "Other" },
];

function steps(): IssueWorkflowStep[] {
  return [
    { status_key: "backlog", handler: { type: "none" }, instructions: "" },
    { status_key: "todo", handler: { type: "none" }, instructions: "", next_status_key: "req_research" },
    {
      status_key: "req_research",
      handler: { type: "member", id: USER_ID },
      instructions: "调研\n产出：纪要",
      next_status_key: "req_materials",
    },
    {
      status_key: "req_materials",
      handler: { type: "member", id: USER_ID },
      instructions: "确认",
      next_status_key: "req_prd",
      back_status_key: "req_research",
    },
    { status_key: "req_prd", handler: { type: "squad", id: "squad-1" }, instructions: "PRD", next_status_key: "req_ui" },
    { status_key: "req_ui", handler: { type: "squad", id: "squad-1" }, instructions: "交互", next_status_key: "in_review" },
    { status_key: "done", handler: { type: "none" }, instructions: "" },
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
    steps: steps(),
    project_ids: ["project-1"],
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...over,
  };
}

/** A port that records writes and answers with the row the server would return. */
function recordingPort(): WorkflowWritePort & { calls: { id: string; data: IssueWorkflowWriteRequest }[] } {
  const calls: { id: string; data: IssueWorkflowWriteRequest }[] = [];
  return {
    calls,
    updateIssueWorkflow: async (id, data) => {
      calls.push({ id, data });
      const saved = (data.steps ?? []).map((stepInput) => {
        const base = "status_key" in stepInput ? stepInput.status_key : "";
        return {
          status_key: base,
          handler: stepInput.handler ?? { type: "none" },
          instructions: stepInput.instructions ?? "",
          next_status_key: stepInput.next_status_key,
          back_status_key: stepInput.back_status_key,
        } as IssueWorkflowStep;
      });
      return workflow({ steps: saved, updated_at: "2026-12-10T01:00:00Z" });
    },
  };
}

describe("a configuration write replaces exactly one column's handoff", () => {
  it("keeps every other step, its order and its own next/back", () => {
    const next = workflowStepsAfterHandoff(steps(), { statusKey: "req_prd", handler: { kind: "squad", id: "squad-2" } }, members);
    expect(next.map((step) => step.status_key)).toEqual([
      "backlog",
      "todo",
      "req_research",
      "req_materials",
      "req_prd",
      "req_ui",
      "done",
    ]);
    expect(next[4]?.handler).toEqual({ type: "squad", id: "squad-2" });
    expect(next[4]?.next_status_key).toBe("req_ui");
    expect(next[3]?.handler).toEqual({ type: "member", id: USER_ID });
    expect(next[3]?.back_status_key).toBe("req_research");
  });

  it("stores a member by user id, the platform's own shape", () => {
    expect(workflowHandlerFromRef({ kind: "member", id: MEMBER_ROW_ID }, members)).toEqual({
      type: "member",
      id: USER_ID,
    });
    // A user id that reaches here unchanged stays valid.
    expect(workflowHandlerFromRef({ kind: "member", id: USER_ID }, members)).toEqual({ type: "member", id: USER_ID });
  });

  it("clears a handler as none and leaves agent/squad ids alone", () => {
    expect(workflowHandlerFromRef(null, members)).toEqual({ type: "none" });
    expect(workflowHandlerFromRef({ kind: "agent", id: "agent-1" }, members)).toEqual({ type: "agent", id: "agent-1" });
  });

  it("edits instructions and the next/back route without touching the handler", () => {
    const next = workflowStepsAfterHandoff(
      steps(),
      { statusKey: "req_materials", instructions: "人工确认材料", nextStatusKey: "req_prd", backStatusKey: "" },
      members,
    );
    expect(next[3]?.instructions).toBe("人工确认材料");
    expect(next[3]?.back_status_key).toBe("");
    expect(next[3]?.handler).toEqual({ type: "member", id: USER_ID });
  });

  it("refuses a step the workflow does not have instead of writing a partial list", () => {
    expect(() => workflowStepsAfterHandoff(steps(), { statusKey: "req_missing" }, members)).toThrow("req_missing");
  });
});

describe("the save writes the whole ordered workflow and returns the stored row", () => {
  it("sends every step in board order with the changed handler", async () => {
    const port = recordingPort();
    const saved = await saveStepHandler(port, {
      workflow: workflow(),
      members,
      statusKey: "req_prd",
      handler: { kind: "member", id: MEMBER_ROW_ID },
    });

    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]?.id).toBe("wf-product");
    const requestSteps = port.calls[0]?.data.steps ?? [];
    expect(requestSteps.map((step) => ("status_key" in step ? step.status_key : ""))).toEqual([
      "backlog",
      "todo",
      "req_research",
      "req_materials",
      "req_prd",
      "req_ui",
      "done",
    ]);
    expect(requestSteps[4]?.handler).toEqual({ type: "member", id: USER_ID });
    // The platform's response, not the request, is what the caller keeps.
    expect(saved.steps[4]?.handler).toEqual({ type: "member", id: USER_ID });
  });

  it("starts nothing: saving configuration makes one write and no dispatch", async () => {
    let writes = 0;
    const port: WorkflowWritePort = {
      updateIssueWorkflow: async (id) => {
        writes += 1;
        return workflow({ id });
      },
    };
    await saveWorkflowHandoff(port, {
      workflow: workflow(),
      members,
      update: { statusKey: "req_ui", handler: { kind: "squad", id: "squad-1" } },
    });
    expect(writes).toBe(1);
  });

  it("builds a request the API accepts for built-in columns too", () => {
    const request = workflowWriteRequest(steps());
    expect(request.steps).toHaveLength(7);
    expect(request.steps?.[0]).toEqual({
      status_key: "backlog",
      handler: { type: "none" },
      instructions: "",
      next_status_key: "",
      back_status_key: "",
    });
  });
});
