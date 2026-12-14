// @vitest-environment node

import { describe, expect, it } from "vitest";
// react-dom is resolved through the workspace's React install; this package
// cannot declare it without a lockfile change, which the project rules forbid.
// eslint-disable-next-line import-x/no-extraneous-dependencies
import { renderToStaticMarkup } from "react-dom/server";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import { groupUnifiedStages, UNIFIED_WORKFLOW_NAME } from "./stage-model";
import { UnifiedStageBlocks } from "./unified-pipeline-view";

const COLUMN_KEYS = [
  "station_1", "gate_1", "station_2", "gate_2", "station_3", "gate_3",
  "station_4", "gate_4", "station_5", "gate_5", "station_6", "gate_6",
  "station_7", "gate_7", "station_8", "gate_8", "station_9", "gate_9",
  "released", "archive_summary", "archive_confirm", "archived",
];

const GATE_KEYS = new Set([
  ...COLUMN_KEYS.filter((key) => key.startsWith("gate_")),
  "archive_confirm",
]);

const STATUS_NAMES: Record<string, string> = {
  station_1: "需求调研",
  gate_1: "G1 材料确认",
  station_7: "开发",
  gate_7: "G7 提测确认",
  station_8: "测试联调",
  gate_8: "G8 验收确认",
  station_9: "发布复盘",
  gate_9: "G9 发布确认",
  released: "已发布",
  archive_summary: "产物汇总",
  archive_confirm: "归档确认",
  archived: "沉淀完成",
};

const WORKFLOW: IssueWorkflow = {
  id: "wf-unified",
  workspace_id: "ws-1",
  name: UNIFIED_WORKFLOW_NAME,
  description: "",
  is_default: false,
  owner_id: "owner-1",
  steps: COLUMN_KEYS.map(
    (key): IssueWorkflowStep => ({
      status_key: key,
      handler: GATE_KEYS.has(key)
        ? { type: "member", id: "owner-1" }
        : { type: "agent", id: "agent-1" },
      instructions: "",
    }),
  ),
  project_ids: ["project-1"],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

describe("UnifiedStageBlocks", () => {
  it("renders the four blocks and marks every gate column", () => {
    const groups = groupUnifiedStages(WORKFLOW, STATUS_NAMES);
    const html = renderToStaticMarkup(<UnifiedStageBlocks groups={groups} />);

    for (const title of ["客户调研与需求", "研发", "上线", "知识沉淀"]) {
      expect(html).toContain(title);
    }
    for (const column of ["开发", "测试联调", "已发布", "产物汇总", "沉淀完成"]) {
      expect(html).toContain(column);
    }
    expect(html.match(/人工门禁/g)?.length).toBe(10);
    expect(html.match(/智能体执行/g)?.length).toBe(12);
  });

  it("renders nothing before the workflow is seeded", () => {
    expect(renderToStaticMarkup(<UnifiedStageBlocks groups={[]} />)).toBe("");
  });
});
