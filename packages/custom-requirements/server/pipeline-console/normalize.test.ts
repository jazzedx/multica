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

  it("surfaces stuck running nodes for dispatched-no-evidence and pending-evidence cases", () => {
    const makeState = (): PipelineState => ({
      version: 1,
      run: "run-stuck",
      root_issue: "root-1",
      project: "测试",
      workflow: "线性研发流水线",
      created_at: "2026-12-20T10:00:00.000Z",
      updated_at: "2026-12-20T10:00:00.000Z",
      issues: {
        "root-1": {
          id: "root-1",
          identifier: "MULT-228",
          title: "卡住的需求",
          status: "flow_design",
        },
      },
      nodes: {
        "root-1": {
          node_id: "root-1",
          issue_id: "root-1",
          identifier: "MULT-228",
          title: "卡住的需求",
          status: "dispatched",
          dispatched_at: "2026-12-20T10:00:00.000Z",
          updated_at: "2026-12-20T10:00:00.000Z",
        },
      },
    });
    const source = {
      mode: "live" as const,
      repo: "test",
      state_branch: "pipeline/state",
      revision: "abc1234",
      synced_at: null,
      generated_at: "2026-12-20T12:00:00.000Z",
      workflow_file: "pipeline/workflow.yaml",
    };
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    const empty = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      source,
      now,
    });
    expect(empty.inbox.stuck).toHaveLength(1);
    expect(empty.metrics.waiting_confirmation).toBe(1);
    expect(empty.inbox.stuck?.[0]).toMatchObject({
      kind: "dispatched_no_evidence",
      node_identifier: "MULT-228",
      station_key: "flow_design",
      waited_seconds: 7200,
      can_redispatch: true,
      can_takeover: true,
      can_terminate: true,
      followup: {
        active: false,
        blocked_at: null,
        actor: null,
        resume_status_key: null,
        active_task: null,
        actions: {
          cancel_task: false,
          resume: false,
          redispatch: true,
          terminate: true,
          trigger_loop: false,
        },
      },
    });

    const baseRecord = {
      type: "implementation",
      node_id: "root-1",
      author: "FlowDesigner",
      commit: "479e123",
      changed_files: ["docs/design.md"],
      commands: [],
      contract_refs: [],
      prev_hash: "0".repeat(64),
    };
    const record = { ...baseRecord, hash: computeRecordHash(baseRecord) };
    const withEvidence = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: { "evidence/run-stuck/root-1/1.json": record },
      fileTimes: { "evidence/run-stuck/root-1/1.json": "2026-12-20T11:00:00.000Z" },
      source,
      now,
    });
    expect(withEvidence.inbox.stuck?.[0]).toMatchObject({
      kind: "evidence_pending",
      evidence_count: 1,
      waited_seconds: 3600,
    });

    const tampered = { ...record, author: "Tampered" };
    const invalid = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: { "evidence/run-stuck/root-1/1.json": tampered },
      fileTimes: { "evidence/run-stuck/root-1/1.json": "2026-12-20T11:00:00.000Z" },
      source,
      now,
    });
    expect(invalid.inbox.stuck?.[0]).toMatchObject({
      kind: "evidence_chain_invalid",
    });
    expect(invalid.inbox.stuck?.[0]?.chain_error).toContain("hash");
  });

  it("reports a stuck fix node at its own station with origin failure context and keeps the run active", () => {
    const state: PipelineState = {
      version: 1,
      run: "run-mult-222",
      root_issue: "root-1",
      project: "测试",
      workflow: "线性研发流水线",
      created_at: "2026-12-21T08:39:19.764Z",
      updated_at: "2026-12-21T10:05:46.898Z",
      issues: {
        "root-1": { id: "root-1", identifier: "MULT-222", title: "需求", status: "done" },
        "fix-1": {
          id: "fix-1",
          identifier: "MULT-224",
          title: "修复 MULT-222 门禁失败 #1",
          status: "todo",
        },
      },
      nodes: {
        "root-1": {
          node_id: "root-1",
          issue_id: "root-1",
          identifier: "MULT-222",
          title: "需求",
          status: "passed",
          attempts: [
            {
              attempt: 1,
              verdict: "fail",
              reason: "commands[0]: stdout_hash mismatch",
              evidence_path: "evidence/run-mult-222/root-1/8.json",
              fix_node_id: "fix-1",
              at: "2026-12-21T09:44:14.013Z",
            },
          ],
          updated_at: "2026-12-21T09:45:16.021Z",
        },
        "fix-1": {
          node_id: "fix-1",
          issue_id: "fix-1",
          identifier: "MULT-224",
          title: "修复 MULT-222 门禁失败 #1",
          kind: "fix",
          fix_of: "root-1",
          status: "dispatched",
          dispatched_at: "2026-12-21T09:44:14.013Z",
          updated_at: "2026-12-21T09:44:14.013Z",
        },
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-22T10:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
      now: Date.parse("2026-12-22T10:00:00.000Z"),
    });
    expect(snapshot.inbox.stuck).toHaveLength(1);
    expect(snapshot.inbox.stuck?.[0]).toMatchObject({
      node_identifier: "MULT-224",
      node_kind: "fix",
      station_key: "todo",
      station_name: "待办",
      status_key: "todo",
      issue_status: "todo",
      dispatched_at: "2026-12-21T09:44:14.013Z",
      run_status: "in_progress",
      run_status_reason: "仍有未完成节点",
      origin_node_identifier: "MULT-222",
      origin_node_status_label: "已完成",
      origin_reason: "commands[0]: stdout_hash mismatch",
    });
    expect(snapshot.my_tasks).toHaveLength(1);
    expect(snapshot.my_tasks[0]).toMatchObject({
      issue_identifier: "MULT-224",
      status: "running",
    });
  });

  it("shows a pending fix node of a done root issue as an unfinished task", () => {
    const state: PipelineState = {
      version: 1,
      run: "run-mult-231",
      root_issue: "root-1",
      project: "测试",
      workflow: "线性研发流水线",
      created_at: "2026-12-22T03:08:09.789Z",
      updated_at: "2026-12-22T11:37:17.588Z",
      issues: {
        "root-1": { id: "root-1", identifier: "MULT-231", title: "需求", status: "done" },
        "fix-1": {
          id: "fix-1",
          identifier: "MULT-235",
          title: "修复 MULT-231 门禁失败 #1",
          status: "flow_merge",
        },
      },
      nodes: {
        "root-1": {
          node_id: "root-1",
          issue_id: "root-1",
          identifier: "MULT-231",
          title: "需求",
          status: "passed",
          updated_at: "2026-12-22T10:36:15.035Z",
        },
        "fix-1": {
          node_id: "fix-1",
          issue_id: "fix-1",
          identifier: "MULT-235",
          title: "修复 MULT-231 门禁失败 #1",
          kind: "fix",
          fix_of: "root-1",
          status: "pending",
          updated_at: "2026-12-22T11:37:17.588Z",
        },
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-22T12:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
      now: Date.parse("2026-12-22T12:00:00.000Z"),
    });
    expect(snapshot.runs[0]).toMatchObject({
      status: "in_progress",
      status_reason: "仍有未完成节点",
    });
    expect(snapshot.my_tasks).toHaveLength(1);
    expect(snapshot.my_tasks[0]).toMatchObject({
      issue_identifier: "MULT-235",
      status: "pending",
    });
  });

  it("treats a dispatched task node whose issue is done as passed instead of unfinished", () => {
    const state: PipelineState = {
      version: 1,
      run: "run-mult-241",
      root_issue: "root-1",
      project: "测试",
      workflow: "线性研发流水线",
      created_at: "2026-12-22T13:34:00.771Z",
      updated_at: "2026-12-23T00:45:31.125Z",
      issues: {
        "root-1": { id: "root-1", identifier: "MULT-241", title: "需求", status: "done" },
      },
      nodes: {
        "root-1": {
          node_id: "root-1",
          issue_id: "root-1",
          identifier: "MULT-241",
          title: "需求",
          status: "dispatched",
          updated_at: "2026-12-23T00:45:31.125Z",
        },
      },
    };
    const snapshot = normalizeSnapshot({
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-23T01:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
      now: Date.parse("2026-12-23T01:00:00.000Z"),
    });
    expect(snapshot.runs[0]?.status).toBe("delivered");
    expect(snapshot.my_tasks).toEqual([]);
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

  it("derives work packages with acceptance, outputs, upstream, whitelist and data gaps", () => {
    const envelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
    if (!envelope.available) throw new Error("demo unavailable");
    const snapshot = envelope.snapshot;
    const node = snapshot.nodes.find((item) => item.identifier === "MULT-199");
    const workPackage = node?.work_package;
    expect(workPackage).toBeTruthy();
    if (!workPackage) return;
    expect(workPackage.goal).toContain("开发");
    expect(workPackage.evidence_required).toEqual(["implementation", "review"]);
    const implementation = workPackage.output_requirements.find((item) => item.type === "implementation");
    expect(implementation?.fields).toContain("commands[{cmd, exit_code, stdout_hash, tail}]");
    expect(implementation?.fields).toContain("changed_files[]");
    expect(workPackage.output_requirements.map((item) => item.type)).toContain("review");
    expect(workPackage.repo).toBe("ps-harness-platform");
    expect(workPackage.branch).toBe("pipeline/run-m1-196");
    expect(workPackage.path_allowlist_status).toBe("default");
    expect(workPackage.path_allowlist).toEqual(["packages/**", "docs/**", "scripts/**"]);
    expect(workPackage.evidence_format).toContain("implementation");
    expect(workPackage.acceptance).toContain("docs/branch-naming.md");
    expect(workPackage.upstream).toHaveLength(node?.deps.length ?? 0);
    expect(workPackage.next_actions.length).toBeGreaterThan(0);
    expect(workPackage.signoff_status).toBe("not_required");
    expect(workPackage.data_gaps.some((gap) => gap.includes("instructions"))).toBe(true);
  });

  it("uses a configured whitelist and flags an unavailable whitelist explicitly", () => {
    const state = JSON.parse(JSON.stringify(DEMO_STATE)) as PipelineState;
    const base = {
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: DEMO_EVIDENCE,
      source: {
        mode: "live" as const,
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-20T12:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    };
    const configured = normalizeSnapshot({
      ...base,
      pathAllowlist: { paths: ["docs/**"], status: "configured", note: "来自测试配置" },
    });
    const configuredPackage = configured.nodes.find((node) => node.identifier === "MULT-199")?.work_package;
    expect(configuredPackage?.path_allowlist).toEqual(["docs/**"]);
    expect(configuredPackage?.path_allowlist_status).toBe("configured");
    expect(configuredPackage?.data_gaps.some((gap) => gap.includes("白名单"))).toBe(false);

    const unavailable = normalizeSnapshot({
      ...base,
      pathAllowlist: { paths: [], status: "unavailable", note: "配置不可读" },
    });
    const unavailablePackage = unavailable.nodes.find((node) => node.identifier === "MULT-199")?.work_package;
    expect(unavailablePackage?.path_allowlist).toEqual([]);
    expect(unavailablePackage?.path_allowlist_status).toBe("unavailable");
    expect(unavailablePackage?.data_gaps.some((gap) => gap.includes("允许路径白名单不可用"))).toBe(true);
  });

  it("derives manual-gate signoff status on the work package and aggregates my tasks by assignee", () => {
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
      now: Date.parse("2026-12-20T12:00:00.000Z"),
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
    const node = snapshot.nodes.find((item) => item.id === nodeId);
    const workPackage = node?.work_package;
    expect(workPackage?.manual_gate).toBe(true);
    expect(workPackage?.signoff_status).toBe("pending");
    expect(workPackage?.signoff_actor).toBe("30dc0192-201a-4ca2-8435-622c1fd8ae24");
    expect(workPackage?.next_actions[0]?.label).toContain("人工签认");

    const tasks = snapshot.my_tasks;
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.some((task) => task.issue_identifier === "MULT-199")).toBe(false);
    const blocked = tasks.find((task) => task.issue_identifier === "MULT-201");
    expect(blocked?.status).toBe("blocked");
    expect(blocked?.reason.length).toBeGreaterThan(0);
    expect(blocked?.next_action.length).toBeGreaterThan(0);
    const signoffTask = tasks.find((task) => task.node_id === nodeId);
    expect(signoffTask?.action_kind).toBe("signoff");
    expect(signoffTask?.assignee_type).toBe("member");
    expect(signoffTask?.issue_identifier).toBe("MULT-201");
    expect(signoffTask?.waiting_seconds).toBe(1800);
    expect(signoffTask?.manual_gate).toBe(true);
    expect(snapshot.health.hash_chain_ok).toBe(true);
  });

  it("renders readable my-task assignees, waiting time and reasons for a running node", () => {
    const state = JSON.parse(JSON.stringify(DEMO_STATE)) as PipelineState;
    const nodeId = "01a29316-b308-7dc2-8681-bcc96628206d";
    const handlerId = "6b120b93-056f-461a-8c0d-ee0b1d1a694f";
    state.issues = state.issues ?? {};
    state.issues[nodeId] = {
      ...state.issues[nodeId],
      status: "flow_merge",
      assignee_id: handlerId,
      assignee_type: "agent",
    };
    state.nodes = state.nodes ?? {};
    state.nodes[nodeId] = {
      ...state.nodes[nodeId],
      status: "dispatched",
      dispatched_at: "2026-12-21T10:42:27.028Z",
      updated_at: "2026-12-21T12:17:23.887Z",
    };
    state.dispatch = {
      ...(state.dispatch ?? {}),
      [`station:${nodeId}:flow_merge`]: {
        agent_id: handlerId,
        at: "2026-12-22T05:30:00.000Z",
      },
    };
    const base = {
      state,
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: DEMO_EVIDENCE,
      now: Date.parse("2026-12-22T06:00:00.000Z"),
      source: {
        mode: "live" as const,
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-22T06:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
    };

    const named = normalizeSnapshot({
      ...base,
      assigneeNames: { [handlerId]: "合并助手" },
    });
    const namedTask = named.my_tasks.find((task) => task.node_id === nodeId);
    expect(namedTask?.assignee).toBe("合并助手");
    expect(namedTask?.assignee_type).toBe("agent");
    expect(namedTask?.waiting_since).toBe("2026-12-22T05:30:00.000Z");
    expect(namedTask?.waiting_seconds).toBe(1800);
    expect(namedTask?.reason).not.toContain("检查通过");
    expect(namedTask?.reason).toContain("合并助手");
    expect(namedTask?.reason).toContain("代码合并");

    const unnamed = normalizeSnapshot(base);
    const unnamedTask = unnamed.my_tasks.find((task) => task.node_id === nodeId);
    expect(unnamedTask?.assignee).toBe("Agent 6b120b93…");
    expect(unnamedTask?.assignee).not.toContain(handlerId);
  });
});

describe("stuck takeover follow-up derivation", () => {
  const source = {
    mode: "live" as const,
    repo: "test",
    state_branch: "pipeline/state",
    revision: "abc1234",
    synced_at: null,
    generated_at: "2026-12-22T10:00:00.000Z",
    workflow_file: "pipeline/workflow.yaml",
  };
  const makeState = (): PipelineState => ({
    version: 1,
    run: "run-mult-228",
    root_issue: "root-1",
    project: "测试",
    workflow: "线性研发流水线",
    created_at: "2026-12-22T08:00:00.000Z",
    updated_at: "2026-12-22T09:20:00.000Z",
    issues: {
      "root-1": {
        id: "root-1",
        identifier: "MULT-228",
        title: "卡住的需求",
        status: "blocked",
        status_category: "blocked",
      },
    },
    nodes: {
      "root-1": {
        node_id: "root-1",
        issue_id: "root-1",
        identifier: "MULT-228",
        title: "卡住的需求",
        status: "blocked",
        updated_at: "2026-12-22T09:20:00.000Z",
      },
    },
  });
  const takeover = {
    id: "dec-takeover",
    run_id: "run-mult-228",
    kind: "intervention",
    node_id: "root-1",
    node_identifier: "MULT-228",
    issue_id: "root-1",
    issue_identifier: "MULT-228",
    gate_name: "G2 方案设计 · 卡住",
    choice: "manual_takeover",
    choice_label: "转人工接管（暂停自动推进）",
    actor: "xhb",
    comment: "",
    auto_advance: false,
    status_from: "flow_design",
    status_to: "blocked",
    conditions: [],
    at: "2026-12-22T09:20:00.000Z",
  };
  const now = Date.parse("2026-12-22T10:00:00.000Z");

  it("surfaces a blocked taken-over node with follow-up actions", () => {
    const snapshot = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      decisions: { "decisions/dec-takeover.json": takeover },
      source,
      now,
    });
    expect(snapshot.inbox.stuck).toHaveLength(1);
    expect(snapshot.inbox.stuck?.[0]).toMatchObject({
      node_identifier: "MULT-228",
      station_key: "flow_design",
      issue_status: "blocked",
      can_takeover: false,
      can_redispatch: true,
      can_terminate: true,
      followup: {
        active: true,
        blocked_at: "2026-12-22T09:20:00.000Z",
        actor: "xhb",
        station_key: "flow_design",
        resume_status_key: "flow_design",
        active_task: null,
        actions: {
          cancel_task: false,
          resume: true,
          redispatch: true,
          terminate: true,
          trigger_loop: false,
        },
      },
    });
  });

  it("keeps the takeover active after cancel_task and releases it after a follow-up resume", () => {
    const cancelTask = {
      ...takeover,
      id: "dec-cancel",
      kind: "followup",
      choice: "cancel_task",
      choice_label: "取消任务",
      status_to: null,
      task_id: "task-1",
      at: "2026-12-22T09:30:00.000Z",
    };
    const stillActive = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      decisions: {
        "decisions/dec-takeover.json": takeover,
        "decisions/dec-cancel.json": cancelTask,
      },
      source,
      now,
    });
    expect(stillActive.inbox.stuck).toHaveLength(1);
    expect(stillActive.inbox.stuck?.[0]?.followup?.active).toBe(true);
    expect(stillActive.decisions.find((decision) => decision.id === "dec-cancel")).toMatchObject({
      kind: "followup",
      choice: "cancel_task",
      task_id: "task-1",
    });

    const resume = {
      ...takeover,
      id: "dec-resume",
      kind: "followup",
      choice: "resume",
      choice_label: "恢复自动推进",
      status_to: "flow_design",
      at: "2026-12-22T09:40:00.000Z",
    };
    const released = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      decisions: {
        "decisions/dec-takeover.json": takeover,
        "decisions/dec-cancel.json": cancelTask,
        "decisions/dec-resume.json": resume,
      },
      source,
      now,
    });
    expect(released.inbox.stuck).toHaveLength(0);
  });

  it("falls back to the node station when the takeover decision has no status_from", () => {
    const snapshot = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      decisions: { "decisions/dec-takeover.json": { ...takeover, status_from: "" } },
      source,
      now,
    });
    expect(snapshot.inbox.stuck?.[0]?.followup?.resume_status_key).toBe("station_7");
  });

  it("treats a follow-up terminate decision as terminating the run", () => {
    const terminate = {
      ...takeover,
      id: "dec-terminate",
      kind: "followup",
      choice: "terminate",
      choice_label: "终止运行",
      status_to: "cancelled",
      at: "2026-12-22T09:50:00.000Z",
    };
    const snapshot = normalizeSnapshot({
      state: makeState(),
      workflowYaml: DEMO_WORKFLOW_YAML,
      evidence: {},
      decisions: {
        "decisions/dec-takeover.json": takeover,
        "decisions/dec-terminate.json": terminate,
      },
      source,
      now,
    });
    expect(snapshot.inbox.stuck).toHaveLength(0);
    expect(snapshot.runs[0]?.status).toBe("cancelled");
  });
});
