// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import {
  UNIFIED_COLUMNS,
  UNIFIED_STAGES,
  UNIFIED_TERMINAL_STATUS,
  UNIFIED_WORKFLOW_NAME,
  findUnifiedWorkflow,
  groupUnifiedStages,
  stageOfStatus,
} from "./stage-model";

/** The 22 columns ticket 01 locks into the seeded workflow, in flow order. */
const COLUMN_KEYS = [
  "station_1",
  "gate_1",
  "station_2",
  "gate_2",
  "station_3",
  "gate_3",
  "station_4",
  "gate_4",
  "station_5",
  "gate_5",
  "station_6",
  "gate_6",
  "station_7",
  "gate_7",
  "station_8",
  "gate_8",
  "station_9",
  "gate_9",
  "released",
  "archive_summary",
  "archive_confirm",
  "archived",
] as const;

const GATE_KEYS = new Set([
  "gate_1",
  "gate_2",
  "gate_3",
  "gate_4",
  "gate_5",
  "gate_6",
  "gate_7",
  "gate_8",
  "gate_9",
  "archive_confirm",
]);

const AGENT = { type: "agent", id: "agent-1" } as const;
const MEMBER = { type: "member", id: "owner-1" } as const;

function step(
  statusKey: string,
  handler: IssueWorkflowStep["handler"],
): IssueWorkflowStep {
  return { status_key: statusKey, handler, instructions: "" };
}

function workflow(steps: readonly IssueWorkflowStep[] = COLUMN_KEYS.map((key) => step(key, GATE_KEYS.has(key) ? MEMBER : AGENT))): IssueWorkflow {
  return {
    id: "wf-unified",
    workspace_id: "ws-1",
    name: UNIFIED_WORKFLOW_NAME,
    description: "",
    is_default: false,
    owner_id: "owner-1",
    steps: [...steps],
    project_ids: ["project-1"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const STATUS_NAMES: Record<string, string> = Object.fromEntries(
  COLUMN_KEYS.map((key) => [key, `名称-${key}`]),
);

describe("UNIFIED_STAGES", () => {
  it("folds all 22 seeded columns into four blocks, once each", () => {
    expect(UNIFIED_STAGES.map((stage) => stage.key)).toEqual([
      "discovery",
      "development",
      "release",
      "archive",
    ]);
    expect(UNIFIED_STAGES.map((stage) => stage.columns.length)).toEqual([
      12, 4, 3, 3,
    ]);
    expect(UNIFIED_COLUMNS).toEqual([...COLUMN_KEYS]);
    expect(new Set(UNIFIED_COLUMNS).size).toBe(22);
  });

  it("keeps development and test as separate columns behind G7 and G8", () => {
    const development = UNIFIED_STAGES.find((stage) => stage.key === "development");
    expect(development?.columns).toEqual([
      "station_7",
      "gate_7",
      "station_8",
      "gate_8",
    ]);
    expect(
      development?.columns.filter((key) => key.startsWith("station_")),
    ).toHaveLength(2);
  });

  it("ends on archived, with released still inside the release block", () => {
    expect(UNIFIED_TERMINAL_STATUS).toBe("archived");
    expect(stageOfStatus("released")).toBe("release");
    expect(stageOfStatus("archived")).toBe("archive");
  });
});

describe("stageOfStatus", () => {
  it("maps every seeded column to exactly one block", () => {
    for (const key of COLUMN_KEYS) {
      expect(stageOfStatus(key)).not.toBeNull();
    }
    expect(stageOfStatus("gate_7")).toBe("development");
    expect(stageOfStatus("archive_confirm")).toBe("archive");
  });

  it("has no block for a status outside the unified workflow", () => {
    expect(stageOfStatus("todo")).toBeNull();
    expect(stageOfStatus("dev_build")).toBeNull();
    expect(stageOfStatus("")).toBeNull();
  });
});

describe("findUnifiedWorkflow", () => {
  it("picks the seeded unified workflow by name", () => {
    const other: IssueWorkflow = { ...workflow(), id: "wf-other", name: "默认" };
    expect(findUnifiedWorkflow([other, workflow()])?.id).toBe("wf-unified");
  });

  it("answers null while workflows are unknown or the pipeline is absent", () => {
    expect(findUnifiedWorkflow(undefined)).toBeNull();
    expect(findUnifiedWorkflow([{ ...workflow(), name: "人机协作研发流水线" }])).toBeNull();
  });
});

describe("groupUnifiedStages", () => {
  it("puts every workflow column in one block, with no omission or duplicate", () => {
    const groups = groupUnifiedStages(workflow(), STATUS_NAMES);
    expect(groups.map((group) => group.key)).toEqual([
      "discovery",
      "development",
      "release",
      "archive",
    ]);
    const keys = groups.flatMap((group) => group.columns.map((column) => column.key));
    expect([...keys].sort()).toEqual([...COLUMN_KEYS].sort());
    expect(new Set(keys).size).toBe(22);
    expect(groups.flatMap((group) => group.columns).every((column) => column.title.startsWith("名称-"))).toBe(true);
  });

  it("places each human gate in the block that owns its column", () => {
    const byKey = Object.fromEntries(
      groupUnifiedStages(workflow(), STATUS_NAMES).map((group) => [
        group.key,
        group.columns.filter((column) => column.gate).map((column) => column.key),
      ]),
    );
    expect(byKey.discovery).toEqual([
      "gate_1",
      "gate_2",
      "gate_3",
      "gate_4",
      "gate_5",
      "gate_6",
    ]);
    expect(byKey.development).toEqual(["gate_7", "gate_8"]);
    expect(byKey.release).toEqual(["gate_9"]);
    expect(byKey.archive).toEqual(["archive_confirm"]);
  });

  it("follows the workbench gate rule when a member column is not a handoff", () => {
    // A member column followed by another member column is a step, not a
    // gate; neither is a member column at the very end of the chain.
    const steps = COLUMN_KEYS.map((key) => {
      if (key === "station_8" || key === "archived") return step(key, MEMBER);
      return step(key, GATE_KEYS.has(key) ? MEMBER : AGENT);
    });
    const byKey = Object.fromEntries(
      groupUnifiedStages(workflow(steps), STATUS_NAMES).map((group) => [
        group.key,
        group.columns.filter((column) => column.gate).map((column) => column.key),
      ]),
    );
    expect(byKey.development).toEqual(["gate_8"]);
    expect(byKey.archive).toEqual([]);
  });

  it("shows no groups for an unseeded workspace", () => {
    expect(groupUnifiedStages(null, STATUS_NAMES)).toEqual([]);
    expect(groupUnifiedStages(undefined, STATUS_NAMES)).toEqual([]);
  });
});
