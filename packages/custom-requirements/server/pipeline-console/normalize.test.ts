import { describe, expect, it } from "vitest";
import { DEMO_EVIDENCE, DEMO_WORKFLOW_YAML } from "./fixture";
import { loadDemoEnvelope, loadLiveEnvelope } from "./git";
import {
  canonicalJson,
  computeRecordHash,
  normalizeSnapshot,
  parseWorkflowYaml,
  type PipelineState,
} from "./normalize";
import { DEMO_STATE } from "./fixture";

const cloneEvidence = (): Record<string, unknown> =>
  JSON.parse(JSON.stringify(DEMO_EVIDENCE)) as Record<string, unknown>;

describe("pipeline console normalization", () => {
  it("normalizes the bundled run-m1-196 evidence into a complete snapshot", () => {
    const envelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
    expect(envelope.available).toBe(true);
    if (!envelope.available) return;
    const snapshot = envelope.snapshot;
    expect(snapshot.source.mode).toBe("demo");
    expect(snapshot.source.revision_short).toBe("run-m1-196");
    expect(snapshot.evidence).toHaveLength(14);
    expect(snapshot.evidence.every((item) => item.chain_ok)).toBe(true);
    expect(snapshot.health.hash_chain_ok).toBe(true);
    expect(snapshot.health.hash_chain_verified).toBe(14);
    expect(snapshot.health.hash_chain_total).toBe(14);
    expect(snapshot.nodes).toHaveLength(6);
    expect(snapshot.runs).toHaveLength(1);
    expect(snapshot.runs[0]?.id).toBe("run-m1-196");
    expect(snapshot.runs[0]?.status).toBe("escalated");
    expect(snapshot.runs[0]?.retry_limit_exceeded).toBe(true);
    expect(snapshot.runs[0]?.root_issue.identifier).toBe("MULT-196");
    expect(snapshot.runs[0]?.initiator).toBe("XHB");
    expect(snapshot.runs[0]?.stations).toHaveLength(7);
    expect(snapshot.runs[0]?.rework_count).toBeGreaterThanOrEqual(3);
    expect(snapshot.workflow.stations.map((station) => station.status_key)).toEqual([
      "todo",
      "flow_design",
      "station_7",
      "stage_4",
      "flow_review",
      "flow_merge",
      "done",
      "cancelled",
    ]);
  });

  it("derives rework edges and marks cancelled fix nodes", () => {
    const envelope = loadDemoEnvelope();
    if (!envelope.available) throw new Error("demo unavailable");
    const { nodes, edges } = envelope.snapshot;
    const cancelled = nodes.filter((node) => node.status === "cancelled");
    expect(cancelled.map((node) => node.identifier).sort()).toEqual(["MULT-203", "MULT-204"]);
    const reworkEdges = edges.filter((edge) => edge.kind === "rework");
    expect(reworkEdges).toHaveLength(3);
    expect(reworkEdges.every((edge) => edge.from && edge.to)).toBe(true);
    const nan = nodes.find((node) => node.identifier === "MULT-199");
    expect(nan?.status).toBe("passed");
    expect(nan?.kind).toBe("task");
    expect(nan?.evidence_ids).toHaveLength(3);
    expect(nan?.gate?.verdict).toBe("fail");
    expect(nan?.findings.length).toBeGreaterThan(0);
    expect(nan?.gate?.findings.length).toBeGreaterThan(0);
    const fixOf199 = nodes.find((node) => node.identifier === "MULT-202");
    expect(fixOf199?.kind).toBe("fix");
    expect(fixOf199?.fix_of).toBe(nan?.id);
  });

  it("verifies a tampered evidence record as a broken hash chain", () => {
    const evidence = cloneEvidence();
    const path = "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/2.json";
    const record = evidence[path] as Record<string, unknown>;
    record.verdict = "approve";
    const snapshot = normalizeSnapshot({
      state: DEMO_STATE as PipelineState,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence,
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-20T12:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    });
    expect(snapshot.health.hash_chain_ok).toBe(false);
    expect(snapshot.health.hash_chain_verified).toBe(13);
    const tampered = snapshot.evidence.find((item) => item.id === path);
    expect(tampered?.chain_ok).toBe(false);
    expect(tampered?.chain_error).toContain("hash");
  });

  it("recomputes the stored hashes with canonical JSON", () => {
    const record = {
      type: "gate",
      node_id: "node-1",
      checks: [{ id: "schema", passed: true, detail: "ok" }],
      verdict: "pass",
      evidence_hashes: [],
      timestamp: "2026-12-20T10:00:00.000Z",
      prev_hash: "0".repeat(64),
    };
    const withHash = { ...record, hash: computeRecordHash(record) };
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(computeRecordHash(withHash)).toBe(withHash.hash);
  });

  it("parses workflow.yaml stations and metadata", () => {
    const workflow = parseWorkflowYaml(DEMO_WORKFLOW_YAML);
    expect(workflow?.name).toBe("线性研发流水线");
    expect(workflow?.stations).toHaveLength(8);
    const review = workflow?.stations.find((station) => station.status_key === "flow_review");
    expect(review?.manual_gate).toBe(true);
    expect(review?.handler_type).toBe("member");
    expect(review?.evidence_required).toEqual(["review", "gate"]);
    expect(parseWorkflowYaml("not: [valid")).toBeNull();
  });

  it("reports a missing state branch instead of fabricating a snapshot", async () => {
    const envelope = await loadLiveEnvelope({
      repoPath: process.cwd(),
      branch: "pipeline/does-not-exist",
    });
    expect(envelope.available).toBe(false);
    if (envelope.available) return;
    expect(envelope.code).toBe("state_branch_missing");
  });
});
