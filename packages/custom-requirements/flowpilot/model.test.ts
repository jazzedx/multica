// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  FLOWPILOT_SNAPSHOT_PATH,
  FLOWPILOT_SYNC_PATH,
  flowpilotQueryKey,
  guardrailLabelKeys,
  needsSync,
  parseBatchState,
  parseFlowpilotSnapshot,
  parseFlowpilotSyncResult,
  parseWakeupStatus,
  pendingWakeups,
  type FlowpilotSnapshot,
} from "./model";

const RAW_SNAPSHOT = {
  active: true,
  issue_id: "issue-1",
  status: "biz_audit",
  labels: {
    needs_ui: true,
    needs_db_migration: false,
    biz_approved: true,
    need_human_help: true,
    milestone: "sprint-1",
  },
  breaker: { returns: 3, limit: 3, remaining: 0, tripped: true },
  acceptance_pack: {
    found: true,
    complete: true,
    comment_id: "c1",
    requirement: "REQ-014",
    branch: "feat/issue-14",
    preview_url: "https://preview.example.com",
    summary: "阈值校验",
    evidence: [
      { text: "单测通过", checked: true },
      { text: "截图", checked: false },
    ],
    guide: "确认后加 biz-approved",
  },
  batch: {
    milestone: "sprint-1",
    total: 2,
    ready: 1,
    released: 0,
    state: "waiting",
    waiting: [{ id: "issue-2", identifier: "#2", title: "第二条", status: "in_progress" }],
  },
  wakeups: [
    { key: "qa-review", agent: "QA", purpose: "输出验收包", status: "active" },
    { key: "ued-design", agent: "UED", purpose: "补充规范", status: "missing" },
    { key: "integrator-approve", agent: "Integrator", purpose: "建 PR", status: "label_missing" },
  ],
};

describe("flowpilot model", () => {
  it("builds issue endpoints and query keys", () => {
    expect(FLOWPILOT_SNAPSHOT_PATH("issue-1")).toBe("/api/flowpilot/issues/issue-1");
    expect(FLOWPILOT_SYNC_PATH("issue-1")).toBe("/api/flowpilot/issues/issue-1/sync");
    expect(flowpilotQueryKey("ws-1", "issue-1")).toEqual([
      "custom-requirements",
      "flowpilot",
      "ws-1",
      "issue-1",
    ]);
  });

  it("parses a full snapshot", () => {
    const snapshot = parseFlowpilotSnapshot(RAW_SNAPSHOT);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.active).toBe(true);
    expect(snapshot!.labels.needs_ui).toBe(true);
    expect(snapshot!.labels.milestone).toBe("sprint-1");
    expect(snapshot!.breaker).toEqual({ returns: 3, limit: 3, remaining: 0, tripped: true });
    expect(snapshot!.acceptancePack?.complete).toBe(true);
    expect(snapshot!.acceptancePack?.previewUrl).toBe("https://preview.example.com");
    expect(snapshot!.acceptancePack?.evidence).toHaveLength(2);
    expect(snapshot!.batch?.state).toBe("waiting");
    expect(snapshot!.batch?.waiting[0]?.identifier).toBe("#2");
    expect(snapshot!.wakeups).toHaveLength(3);
    expect(snapshot!.wakeups[2]?.status).toBe("label_missing");
  });

  it("falls back on missing or malformed fields", () => {
    expect(parseFlowpilotSnapshot(null)).toBeNull();
    expect(parseFlowpilotSnapshot([])).toBeNull();
    expect(parseFlowpilotSnapshot("nope")).toBeNull();

    const minimal = parseFlowpilotSnapshot({ active: true });
    expect(minimal).not.toBeNull();
    expect(minimal!.labels).toEqual({
      needs_ui: false,
      needs_db_migration: false,
      biz_approved: false,
      need_human_help: false,
    });
    expect(minimal!.breaker).toEqual({ returns: 0, limit: 0, remaining: 0, tripped: false });
    expect(minimal!.acceptancePack).toBeNull();
    expect(minimal!.batch).toBeNull();
    expect(minimal!.wakeups).toEqual([]);

    expect(parseBatchState("released")).toBe("released");
    expect(parseBatchState("unknown")).toBe("waiting");
    expect(parseWakeupStatus("agent_missing")).toBe("agent_missing");
    expect(parseWakeupStatus("bogus")).toBe("missing");
  });

  it("parses the sync response", () => {
    const result = parseFlowpilotSyncResult({
      snapshot: RAW_SNAPSHOT,
      created: ["ued-design"],
      attached_label: true,
      errors: ["integrator-approve: agent not invocable", 42],
    });
    expect(result).not.toBeNull();
    expect(result!.created).toEqual(["ued-design"]);
    expect(result!.attachedLabel).toBe(true);
    expect(result!.errors).toEqual(["integrator-approve: agent not invocable"]);
    expect(parseFlowpilotSyncResult({ created: [] })).toBeNull();
  });

  it("lists label flags, pending wakeups and whether sync is needed", () => {
    const snapshot = parseFlowpilotSnapshot(RAW_SNAPSHOT)! as FlowpilotSnapshot;
    expect(guardrailLabelKeys(snapshot.labels)).toEqual([
      "needs_ui",
      "biz_approved",
      "need_human_help",
    ]);
    expect(pendingWakeups(snapshot.wakeups).map((wakeup) => wakeup.key)).toEqual(["ued-design"]);
    expect(needsSync(snapshot)).toBe(true);

    const synced = parseFlowpilotSnapshot({
      ...RAW_SNAPSHOT,
      labels: { ...RAW_SNAPSHOT.labels, need_human_help: true },
      wakeups: RAW_SNAPSHOT.wakeups.map((wakeup) => ({ ...wakeup, status: "active" })),
    })!;
    expect(needsSync(synced)).toBe(false);

    const inactive = parseFlowpilotSnapshot({ ...RAW_SNAPSHOT, active: false })!;
    expect(needsSync(inactive)).toBe(false);
  });
});
