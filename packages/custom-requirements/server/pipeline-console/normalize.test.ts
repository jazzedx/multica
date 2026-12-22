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
    expect(snapshot.runs[0]?.stations).toHaveLength(8);
    expect(snapshot.runs[0]?.rework_count).toBeGreaterThanOrEqual(3);
    expect(snapshot.workflow.stations.map((station) => station.status_key)).toEqual([
      "todo",
      "flow_design",
      "flow_design_review",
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
    expect(workflow?.stations).toHaveLength(9);
    const review = workflow?.stations.find((station) => station.status_key === "flow_review");
    expect(review?.manual_gate).toBe(true);
    expect(review?.handler_type).toBe("member");
    expect(review?.evidence_required).toEqual(["review", "gate"]);
    expect(parseWorkflowYaml("not: [valid")).toBeNull();
  });

  it("derives inbox escalations and manual sign-off waits from state facts", () => {
    const envelope = loadDemoEnvelope();
    if (!envelope.available) throw new Error("demo unavailable");
    expect(envelope.snapshot.inbox.escalations).toHaveLength(1);
    const escalation = envelope.snapshot.inbox.escalations[0];
    expect(escalation?.node_identifier).toBe("MULT-201");
    expect(escalation?.issue_identifier).toBe("MULT-201");
    expect(escalation?.attempts).toHaveLength(3);
    expect(escalation?.max_retries).toBe(2);
    expect(escalation?.reason).toContain("independent_review");
    expect(escalation?.waiting_since).toBe("2026-12-20T10:59:25.457Z");
    expect(envelope.snapshot.inbox.waiting_signoffs).toHaveLength(0);

    const state = JSON.parse(JSON.stringify(DEMO_STATE)) as PipelineState;
    const nodeId = "01a29313-cb4a-7168-97f8-1e65d7c1269a";
    state.issues = state.issues ?? {};
    state.issues[nodeId] = { ...state.issues[nodeId], status: "flow_review" };
    state.wakeups = {
      [`${nodeId}:flow_review`]: {
        at: "2026-12-20T11:30:00.000Z",
        issue_id: nodeId,
        status_key: "flow_review",
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: DEMO_EVIDENCE,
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
    expect(snapshot.inbox.waiting_signoffs).toHaveLength(1);
    const signoff = snapshot.inbox.waiting_signoffs[0];
    expect(signoff?.node_identifier).toBe("MULT-201");
    expect(signoff?.gate_name).toBe("G6 人工审核");
    expect(signoff?.status_key).toBe("flow_review");
    expect(signoff?.next_status_key).toBe("flow_merge");
    expect(signoff?.back_status_key).toBe("stage_4");
    expect(signoff?.waiting_since).toBe("2026-12-20T11:30:00.000Z");
    expect(signoff?.conditions.length).toBeGreaterThan(0);
    expect(signoff?.conditions.some((condition) => condition.label.includes("独立评审"))).toBe(true);
    expect(signoff?.conditions.filter((condition) => condition.id === "evidence_chain")).toHaveLength(1);
    const independentReview = signoff?.conditions.find((condition) => condition.id === "independent_review");
    expect(independentReview?.detail).toBe("独立评审未通过：reviewer reviewer-qa is independent; verdict=reject");
    expect(signoff?.changed_files.map((file) => file.path)).toContain("packages/custom-omac/server/pipeline/schemas.ts");
  });

  it("ignores a stale manual-gate wakeup after the issue has moved on", () => {
    const state = JSON.parse(JSON.stringify(DEMO_STATE)) as PipelineState;
    const nodeId = "01a29313-cb4a-7168-97f8-1e65d7c1269a";
    state.issues = state.issues ?? {};
    state.issues[nodeId] = { ...state.issues[nodeId], status: "station_7" };
    state.wakeups = {
      [`${nodeId}:flow_review`]: {
        at: "2026-12-20T11:30:00.000Z",
        issue_id: nodeId,
        status_key: "flow_review",
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: DEMO_EVIDENCE,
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
    expect(snapshot.inbox.waiting_signoffs).toHaveLength(0);
  });

  it("surfaces a pending sign-off for the next manual gate when an agent station hands off", () => {
    const workflowYaml = DEMO_WORKFLOW_YAML.replace(
      "    next_status_key: station_7\n    confirm_before_advance: true\n    skippable: true",
      "    next_status_key: flow_design_review\n    confirm_before_advance: true\n    skippable: true",
    ).replace(
      "  station_7:\n",
      [
        "  flow_design_review:",
        "    station: 方案设计确认",
        "    handler_type: member",
        "    handler_id: 30dc0192-201a-4ca2-8435-622c1fd8ae24",
        "    next_status_key: station_7",
        "    back_status_key: flow_design",
        "    manual_gate: true",
        "    evidence_required:",
        "      - review",
        "      - gate",
        "  station_7:",
        "",
      ].join("\n"),
    );
    const nodeId = "node-design";
    const implementation = {
      type: "implementation",
      node_id: nodeId,
      author: "FlowDesigner",
      commit: "4d1344a1200c2eacc9bb7c9469ee33c51bfd2343",
      changed_files: ["docs/design.md"],
      commands: [],
      contract_refs: [],
      prev_hash: "0".repeat(64),
    };
    const evidence = {
      [`evidence/run-design/${nodeId}/1.json`]: {
        ...implementation,
        hash: computeRecordHash(implementation),
      },
    };
    const state: PipelineState = {
      version: 1,
      run: "run-design",
      root_issue: "issue-1",
      issues: {
        "issue-1": {
          id: "issue-1",
          identifier: "MULT-225",
          title: "方案设计交付",
          status: "flow_design",
        },
      },
      nodes: {
        [nodeId]: {
          node_id: nodeId,
          issue_id: "issue-1",
          identifier: "MULT-225",
          title: "方案设计交付",
          status: "dispatched",
          updated_at: "2026-12-21T11:12:00.000Z",
        },
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml,
      evidence,
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-21T12:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    });
    expect(snapshot.runs[0]?.status).toBe("waiting_confirmation");
    const reviewStation = snapshot.runs[0]?.stations.find(
      (station) => station.status_key === "flow_design_review",
    );
    expect(reviewStation?.state).toBe("wait");
    expect(reviewStation?.detail).toBe("待人工签认");
    expect(snapshot.inbox.waiting_signoffs).toHaveLength(1);
    const signoff = snapshot.inbox.waiting_signoffs[0];
    expect(signoff?.status_key).toBe("flow_design_review");
    expect(signoff?.status_name).toBe("方案设计确认");
    expect(signoff?.gate_name).toBe("G3 方案设计确认");
    expect(signoff?.next_status_key).toBe("station_7");
    expect(signoff?.back_status_key).toBe("flow_design");
    expect(signoff?.conditions.some((condition) => condition.id === "implementation" && condition.checked)).toBe(
      true,
    );
    expect(signoff?.conditions.some((condition) => condition.id === "evidence_chain" && condition.checked)).toBe(
      true,
    );
  });

  it("does not invent a manual sign-off before the current station evidence is submitted", () => {
    const workflowYaml = DEMO_WORKFLOW_YAML.replace(
      "    next_status_key: station_7\n    confirm_before_advance: true\n    skippable: true",
      "    next_status_key: flow_design_review\n    confirm_before_advance: true\n    skippable: true",
    ).replace(
      "  station_7:\n",
      [
        "  flow_design_review:",
        "    station: 方案设计确认",
        "    handler_type: member",
        "    handler_id: 30dc0192-201a-4ca2-8435-622c1fd8ae24",
        "    next_status_key: station_7",
        "    back_status_key: flow_design",
        "    manual_gate: true",
        "    evidence_required:",
        "      - review",
        "      - gate",
        "  station_7:",
        "",
      ].join("\n"),
    );
    const state: PipelineState = {
      version: 1,
      run: "run-design",
      root_issue: "issue-1",
      issues: {
        "issue-1": {
          id: "issue-1",
          identifier: "MULT-225",
          title: "方案设计交付",
          status: "flow_design",
        },
      },
      nodes: {
        "node-design": {
          node_id: "node-design",
          issue_id: "issue-1",
          identifier: "MULT-225",
          title: "方案设计交付",
          status: "dispatched",
          updated_at: "2026-12-21T11:12:00.000Z",
        },
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml,
      evidence: {},
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-21T12:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    });
    expect(snapshot.inbox.waiting_signoffs).toHaveLength(0);
    expect(snapshot.runs[0]?.status).toBe("in_progress");
  });

  it("normalizes only valid decision records belonging to the run", () => {
    const envelope = loadDemoEnvelope();
    if (!envelope.available) throw new Error("demo unavailable");
    const base = envelope.snapshot;
    const state = JSON.parse(JSON.stringify(DEMO_STATE)) as PipelineState;
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: DEMO_EVIDENCE,
      decisions: {
        "decisions/dec-1.json": {
          id: "dec-1",
          run_id: "run-m1-196",
          kind: "signoff",
          node_id: "n1",
          node_identifier: "MULT-199",
          issue_id: "i1",
          issue_identifier: "MULT-199",
          gate_name: "G5 人工审核",
          choice: "approve",
          choice_label: "确认（通过并签认）",
          actor: "XHB",
          comment: "ok",
          auto_advance: true,
          status_from: "flow_review",
          status_to: "flow_merge",
          conditions: [{ label: "独立评审", checked: true }],
          at: "2026-12-20T12:00:00.000Z",
        },
        "decisions/dec-other.json": {
          id: "dec-other",
          run_id: "run-other",
          kind: "signoff",
          choice: "approve",
        },
        "decisions/broken.json": { kind: "unknown" },
      },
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
    expect(base.decisions).toHaveLength(0);
    expect(snapshot.decisions).toHaveLength(1);
    expect(snapshot.decisions[0]?.id).toBe("dec-1");
    expect(snapshot.decisions[0]?.path).toBe("decisions/dec-1.json");
    expect(snapshot.decisions[0]?.status_to).toBe("flow_merge");
    expect(snapshot.decisions[0]?.conditions[0]?.checked).toBe(true);
  });

  it("resolves an escalated run from a recorded terminate decision", () => {
    const envelope = loadDemoEnvelope();
    if (!envelope.available) throw new Error("demo unavailable");
    const base = envelope.snapshot;
    expect(base.runs[0]?.status).toBe("escalated");
    expect(base.inbox.escalations).toHaveLength(1);
    const state = JSON.parse(JSON.stringify(DEMO_STATE)) as PipelineState;
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: DEMO_EVIDENCE,
      decisions: {
        "decisions/dec-terminate.json": {
          id: "dec-terminate",
          run_id: "run-m1-196",
          kind: "escalation",
          node_id: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
          node_identifier: "MULT-201",
          issue_id: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
          issue_identifier: "MULT-201",
          gate_name: "G4 开发 · 重试超限",
          choice: "terminate",
          choice_label: "终止运行",
          actor: "XHB",
          comment: "",
          auto_advance: false,
          status_from: "",
          status_to: "cancelled",
          conditions: [],
          at: "2026-12-22T06:43:42.395Z",
        },
      },
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-22T06:44:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    });
    expect(snapshot.runs[0]?.status).toBe("cancelled");
    expect(snapshot.runs[0]?.status_reason).toContain("已终止");
    expect(snapshot.inbox.escalations).toHaveLength(0);
    expect(snapshot.health.unresolved_escalations).toBe(0);
    expect(snapshot.nodes.find((node) => node.identifier === "MULT-201")?.status).toBe("cancelled");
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
