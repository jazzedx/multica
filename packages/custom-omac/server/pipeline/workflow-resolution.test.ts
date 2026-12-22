import { describe, expect, it } from "vitest";
import {
  LINEAR_STATIONS,
  LINEAR_WORKFLOW_ID,
  LINEAR_PROJECT_ID,
  LINEAR_PROJECT_NAME,
  LINEAR_WORKFLOW_NAME,
  workflowMapping,
  workflowMappingYaml,
} from "./workflow.ts";
import {
  LINEAR_WORKFLOW,
  WorkflowContractResolver,
  parseWorkflowContract,
  resolveWorkflowMapping,
} from "./workflow-resolution.ts";

const OTHER_PROJECT_ID = "9398930c-ee7e-4b6e-929c-afcc2c77140c";

function validMapping(): Record<string, unknown> {
  return structuredClone(workflowMapping()) as unknown as Record<string, unknown>;
}

describe("workflow-resolution", () => {
  it("resolves the published workflow.yaml contract for its bound project", () => {
    const resolved = parseWorkflowContract(workflowMappingYaml(), {
      projectId: LINEAR_PROJECT_ID,
      revision: "state-rev-1",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const workflow = resolved.workflow;
    expect(workflow.id).toBe(LINEAR_WORKFLOW_ID);
    expect(workflow.name).toBe(LINEAR_WORKFLOW_NAME);
    expect(workflow.projectId).toBe(LINEAR_PROJECT_ID);
    expect(workflow.revision).toBe("state-rev-1");
    expect(workflow.stations.map((station) => station.status_key)).toEqual(
      LINEAR_STATIONS.map((station) => station.status_key),
    );
    expect(workflow.stationForStatus("station_7")?.handler).toEqual({
      type: "agent",
      id: "abe90ca8-bc70-4190-9d54-b7c21f5c9c21",
    });
    expect(workflow.stationForStatus("station_7")?.instructions).toContain("按已确认的方案实现代码与单元测试");
    expect(workflow.stationForStatus("station_7")?.confirm_before_advance).toBe(true);
    expect(workflow.nextStatusFor("flow_design")).toBe("flow_design_review");
    expect(workflow.backStatusFor("station_7")).toBe("flow_design");
    expect(workflow.nextStationAgentForStatus("flow_design_review")).toBe(
      "abe90ca8-bc70-4190-9d54-b7c21f5c9c21",
    );
    expect(workflow.backStatusFor("flow_design_review")).toBe("flow_design");
    expect(workflow.stationInstructions("flow_review")).toContain("人工审核");
    expect(workflow.stationForStatus("missing")).toBeUndefined();
  });

  it("rejects a workflow bound to another project and missing bindings", () => {
    const mismatch = parseWorkflowContract(workflowMappingYaml(), { projectId: OTHER_PROJECT_ID });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.errors.join("; ")).toContain("does not match project");
    }

    const mapping = validMapping();
    const workflow = mapping.workflow as Record<string, unknown>;
    delete workflow.project_id;
    const missing = resolveWorkflowMapping(mapping, { projectId: LINEAR_PROJECT_ID });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.join("; ")).toContain("project_id is required");

    expect(parseWorkflowContract("workflow: [unclosed", {}).ok).toBe(false);
  });

  it("validates routes, handlers, manual gates and evidence declarations", () => {
    const mapping = validMapping();
    const statuses = mapping.statuses as Record<string, Record<string, unknown>>;
    statuses.station_7!.next_status_key = "ghost_status";
    statuses.todo!.back_status_key = "todo";
    statuses.flow_review!.handler_type = "agent";
    statuses.stage_4!.handler_id = "not-a-uuid";
    statuses.flow_merge!.evidence_required = ["implementation", "implementation", "unknown"];
    statuses.flow_design!.confirm_before_advance = "yes";

    const resolved = resolveWorkflowMapping(mapping, { projectId: LINEAR_PROJECT_ID });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    const text = resolved.errors.join("\n");
    expect(text).toContain("next_status_key references unknown status ghost_status");
    expect(text).toContain("back_status_key cannot point to itself");
    expect(text).toContain("manual_gate requires a member handler");
    expect(text).toContain("handler_id must be a UUID");
    expect(text).toContain("duplicate evidence type implementation");
    expect(text).toContain("unknown evidence type unknown");
    expect(text).toContain("confirm_before_advance must be a boolean");
  });

  it("caches resolved contracts by workflow_id + revision and revalidates new revisions", () => {
    const resolver = new WorkflowContractResolver();
    const source = workflowMappingYaml();
    const first = resolver.resolveSource({
      source,
      revision: "rev-1",
      projectId: LINEAR_PROJECT_ID,
    });
    expect(first.ok).toBe(true);
    expect(resolver.size).toBe(1);
    const second = resolver.resolveSource({
      source,
      revision: "rev-1",
      projectId: LINEAR_PROJECT_ID,
    });
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) expect(second.workflow).toBe(first.workflow);
    expect(resolver.size).toBe(1);

    // A cached contract is never handed to a different project.
    const wrongProject = resolver.resolveSource({
      source,
      revision: "rev-1",
      projectId: OTHER_PROJECT_ID,
    });
    expect(wrongProject.ok).toBe(false);

    const nextRevision = resolver.resolveSource({
      source,
      revision: "rev-2",
      projectId: LINEAR_PROJECT_ID,
    });
    expect(nextRevision.ok).toBe(true);
    if (first.ok && nextRevision.ok) {
      expect(nextRevision.workflow).not.toBe(first.workflow);
      expect(nextRevision.workflow.revision).toBe("rev-2");
    }
    expect(resolver.size).toBe(2);
    resolver.clear();
    expect(resolver.size).toBe(0);
  });

  it("resolves a workflow from the project's workflow_id binding", () => {
    const resolver = new WorkflowContractResolver();
    const workflows = [
      { id: LINEAR_WORKFLOW_ID, revision: "rev-1", source: workflowMappingYaml() },
    ];
    const resolved = resolver.resolveProject({
      project: { id: LINEAR_PROJECT_ID, workflow_id: LINEAR_WORKFLOW_ID },
      workflows,
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.workflow.projectId).toBe(LINEAR_PROJECT_ID);
      expect(resolved.workflow.name).toBe(LINEAR_WORKFLOW_NAME);
    }

    const unbound = resolver.resolveProject({
      project: { id: LINEAR_PROJECT_ID, workflow_id: null },
      workflows,
    });
    expect(unbound.ok).toBe(false);
    if (!unbound.ok) expect(unbound.errors[0]).toContain("no workflow_id binding");

    const missing = resolver.resolveProject({
      project: { id: LINEAR_PROJECT_ID, workflow_id: "00000000-0000-0000-0000-000000000000" },
      workflows,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors[0]).toContain("was not found");

    const foreignProject = resolver.resolveProject({
      project: { id: OTHER_PROJECT_ID, workflow_id: LINEAR_WORKFLOW_ID },
      workflows,
    });
    expect(foreignProject.ok).toBe(false);
  });

  it("exposes a built-in linear workflow fallback for state branches without a contract", () => {
    expect(LINEAR_WORKFLOW.id).toBe(LINEAR_WORKFLOW_ID);
    expect(LINEAR_WORKFLOW.name).toBe(LINEAR_WORKFLOW_NAME);
    expect(LINEAR_WORKFLOW.projectId).toBe(LINEAR_PROJECT_ID);
    expect(LINEAR_WORKFLOW.revision).toBe("builtin");
    expect(LINEAR_WORKFLOW.stations).toBe(LINEAR_STATIONS);
    expect(LINEAR_WORKFLOW.stationForStatus("todo")?.station).toBe("待办");
    expect(LINEAR_PROJECT_NAME).toBe("线性研发流水线");
  });
});
