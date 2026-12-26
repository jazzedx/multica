import { describe, expect, it } from "vitest";
import type { IssueWorkflow } from "@multica/core/types";
import { DEMO_WORKFLOW_YAML } from "../server/pipeline-console/fixture";
import {
  LINEAR_PIPELINE_LEGACY_ALIASES,
  LINEAR_PIPELINE_NODES,
  LINEAR_PIPELINE_STATUS_KEYS,
  WORKFLOW_STATUS_LABELS,
  isLinearManualGate,
  isLinearPipelineStatus,
  linearNextActionLabel,
  linearNodeLabel,
  linearNodeOwnerLabel,
  linearNodeOwnerOf,
  linearPipelineNode,
  pipelineSignoffHref,
  workflowStatusLabel,
} from "./pipeline-nodes";

function statusStations(yaml: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = yaml.split(/\r?\n/);
  let inStatuses = false;
  let current: string | null = null;
  for (const line of lines) {
    if (/^statuses:/.test(line)) {
      inStatuses = true;
      continue;
    }
    if (inStatuses && /^\S/.test(line)) {
      inStatuses = false;
      current = null;
    }
    if (!inStatuses) continue;
    const key = /^ {2}([a-z0-9_]+):\s*$/.exec(line);
    if (key) {
      current = key[1]!;
      continue;
    }
    const station = /^ {4}station:\s*(.+?)\s*$/.exec(line);
    if (station && current) result[current] = station[1]!.replace(/^"|"$/g, "");
  }
  return result;
}

describe("MULT-237 linear pipeline node vocabulary", () => {
  it("maps all twelve linear keys explicitly with labels matching the default pipeline.yaml", () => {
    expect(LINEAR_PIPELINE_STATUS_KEYS).toEqual([
      "backlog",
      "todo",
      "flow_design",
      "flow_design_review",
      "flow_dev",
      "flow_self_review",
      "flow_test",
      "flow_review",
      "flow_merge",
      "blocked",
      "done",
      "cancelled",
    ]);
    const stations = statusStations(DEMO_WORKFLOW_YAML);
    for (const key of LINEAR_PIPELINE_STATUS_KEYS) {
      expect(LINEAR_PIPELINE_NODES[key].label).toBe(stations[key]);
      expect(linearPipelineNode(key)?.key).toBe(key);
      expect(isLinearPipelineStatus(key)).toBe(true);
    }
    expect(isLinearPipelineStatus("mystery_status")).toBe(false);
    expect(linearPipelineNode("mystery_status")).toBeNull();
    expect(linearNodeLabel("flow_review")).toBe("人工验收");
    expect(linearNodeLabel("flow_merge")).toBe("待合并/批量发版");
    expect(linearNodeLabel("flow_design_review")).toBe("方案确认");
    expect(linearNodeLabel("stage_4")).toBe("业务验证");
    expect(linearNodeLabel("flow_dev")).toBe("开发中");
    expect(linearNodeLabel("flow_self_review")).toBe("AI 代码自审");
    expect(linearNodeLabel("flow_blocked")).toBe("阻塞/需介入");
    expect(linearNodeLabel("done")).toBe("已完成");
        expect(linearNodeLabel("blocked")).toBe("阻塞/需介入");
    expect(linearNodeLabel("mystery_status")).toBeNull();
  });

  it("keeps legacy status keys as aliases for the current linear nodes", () => {
    expect(LINEAR_PIPELINE_LEGACY_ALIASES).toEqual({
      station_7: "flow_dev",
      stage_4: "flow_test",
      flow_blocked: "blocked",
    });
    expect(linearNodeLabel("flow_blocked")).toBe("阻塞/需介入");
    expect(isLinearPipelineStatus("flow_blocked")).toBe(true);
    expect(isLinearPipelineStatus("stage_4")).toBe(true);
    expect(linearNodeLabel("stage_4")).toBe("业务验证");
    expect(isLinearPipelineStatus("station_7")).toBe(true);
    expect(linearPipelineNode("station_7")?.key).toBe("flow_dev");
    expect(linearNodeLabel("station_7")).toBe("开发中");
    expect(linearNextActionLabel("station_7")).toBe("等待开发与自测");
  });

  it("exposes one shared workflow status label vocabulary", () => {
    expect(WORKFLOW_STATUS_LABELS.backlog).toBe("需求池");
    for (const key of LINEAR_PIPELINE_STATUS_KEYS) {
      expect(workflowStatusLabel(key)).toBe(LINEAR_PIPELINE_NODES[key].label);
    }
    expect(workflowStatusLabel("station_7")).toBe("开发中");
    expect(workflowStatusLabel("backlog")).toBe("需求池");
    expect(workflowStatusLabel("mystery_status")).toBeNull();
    expect(workflowStatusLabel(null)).toBeNull();
  });

  it("keeps 人工门禁 as an attribute instead of part of any node name", () => {
    expect(isLinearManualGate("flow_design_review")).toBe(true);
    expect(isLinearManualGate("flow_review")).toBe(true);
    expect(isLinearManualGate("flow_design")).toBe(false);
    expect(isLinearManualGate("blocked")).toBe(false);
    for (const key of LINEAR_PIPELINE_STATUS_KEYS) {
      expect(LINEAR_PIPELINE_NODES[key].label).not.toContain("人工门禁");
    }
  });

  it("derives next-step actions from the node spec", () => {
    for (const key of LINEAR_PIPELINE_STATUS_KEYS) {
      expect(linearNextActionLabel(key)).toBe(LINEAR_PIPELINE_NODES[key].nextActionLabel);
    }
    expect(linearNextActionLabel("flow_design_review")).toBe("去签认");
    expect(linearNextActionLabel("flow_review")).toBe("去签认");
  });

  it("builds signoff deep links with inbox issue/status parameters", () => {
    expect(
      pipelineSignoffHref("acme", { identifier: "MULT-237", statusKey: "flow_design_review" }),
    ).toBe("/acme/cockpit/pipeline#view=inbox&issue=MULT-237&status=flow_design_review");
    expect(
      pipelineSignoffHref("acme", {
        identifier: "MULT-237",
        statusKey: "flow_review",
        signoffId: "s-1",
      }),
    ).toBe("/acme/cockpit/pipeline#view=inbox&issue=MULT-237&status=flow_review&signoff=s-1");
    expect(pipelineSignoffHref("acme")).toBe("/acme/cockpit/pipeline#view=inbox");
  });

  it("resolves owners from the bound workflow handler and directory", () => {
    const workflow = {
      id: "wf-1",
      workspace_id: "ws-1",
      name: "线性研发流水线",
      description: "",
      is_default: false,
      owner_id: null,
      project_ids: ["p1"],
      created_at: "",
      updated_at: "",
      steps: [
        { status_key: "flow_design", handler: { type: "agent", id: "agent-1" }, instructions: "" },
        { status_key: "flow_design_review", handler: { type: "member", id: "member-1" }, instructions: "" },
        { status_key: "todo", handler: { type: "none" }, instructions: "" },
      ],
    } as IssueWorkflow;
    expect(linearNodeOwnerOf(workflow, "p1", "flow_design")).toEqual({ kind: "agent", id: "agent-1" });
    expect(linearNodeOwnerOf(workflow, "p1", "flow_design_review")).toEqual({ kind: "member", id: "member-1" });
    expect(linearNodeOwnerOf(workflow, "p1", "todo")).toBeNull();
    expect(linearNodeOwnerOf(workflow, "p2", "flow_design")).toBeNull();
    expect(linearNodeOwnerLabel({ kind: "agent", id: "agent-1" }, { agents: { "agent-1": "开发助手" } })).toBe("开发助手");
    expect(linearNodeOwnerLabel({ kind: "member", id: "member-1" }, {})).toBe("成员");
    expect(linearNodeOwnerLabel({ kind: "agent", id: "agent-x" }, {})).toBe("Agent");
    expect(linearNodeOwnerLabel(null, {})).toBe("未指派");
  });
});
