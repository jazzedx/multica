import {
  formatDuration,
  RUN_STATUS_LABEL,
  type ConsoleSnapshot,
  type Tone,
} from "./model";
import { evidenceChainFingerprint } from "./evidence-model";

export interface TraceStep {
  id: string;
  label: string;
  chips: string[];
  detail: string;
  at: string;
  statusLabel: string;
  tone: Tone;
}

export interface TraceSummary {
  steps: TraceStep[];
  integrity: {
    ok: boolean;
    verified: number;
    total: number;
  };
  kpis: {
    gatesPassed: number;
    gatesTotal: number;
    nodes: number;
    rework: number;
    signoffs: number;
    acceptance: number;
    durationSeconds: number | null;
  };
  meta: {
    runId: string;
    workflow: string;
    mergeStrategy: string;
    mergeCommit: string | null;
    events: number;
    revision: string;
    branch: string;
    fingerprint: { firstPrev: string; lastHash: string };
  };
}

const CANCELLED_LABEL = "已取消";

export function buildTrace(snapshot: ConsoleSnapshot, runId?: string | null): TraceSummary {
  const run = (runId ? snapshot.runs.find((candidate) => candidate.id === runId) : undefined) ?? snapshot.runs[0];
  const runNodeIds = new Set(run?.node_ids ?? []);
  const selectRun = Boolean(run) && snapshot.runs.length > 1;
  const nodes = selectRun ? snapshot.nodes.filter((node) => runNodeIds.has(node.id)) : snapshot.nodes;
  const evidence = selectRun
    ? snapshot.evidence.filter(
        (item) => (run?.evidence_ids.includes(item.id) ?? false) || item.run_id === run?.id,
      )
    : snapshot.evidence;
  const gates = selectRun
    ? snapshot.gate_reports.filter(
        (gate) => evidence.some((item) => item.id === gate.id) || runNodeIds.has(gate.node_id),
      )
    : snapshot.gate_reports;
  const decisions = selectRun
    ? snapshot.decisions.filter((decision) => !decision.run_id || decision.run_id === run?.id)
    : snapshot.decisions;
  const escalations = selectRun
    ? snapshot.inbox.escalations.filter((item) =>
        item.run_id ? item.run_id === run?.id : runNodeIds.has(item.node_id),
      )
    : snapshot.inbox.escalations;
  const timeline = selectRun
    ? snapshot.timeline.filter((item) => item.run_id === run?.id)
    : snapshot.timeline;
  const integrity = selectRun
    ? {
        ok: evidence.every((item) => item.chain_ok),
        verified: evidence.filter((item) => item.chain_ok).length,
        total: evidence.length,
      }
    : {
        ok: snapshot.health.hash_chain_ok,
        verified: snapshot.health.hash_chain_verified,
        total: snapshot.health.hash_chain_total,
      };
  const passedGates = gates.filter((gate) => gate.verdict === "pass").length;
  const failedGates = gates.length - passedGates;
  const mergeNode = nodes.find((node) => node.merge_commit);
  const mergeEvidence = [...evidence].reverse().find((item) => item.type === "merge");
  const mergeCommit = mergeNode?.merge_commit ?? (typeof mergeEvidence?.payload.commit === "string" ? mergeEvidence.payload.commit : null);
  const signoffs = decisions.filter((decision) => decision.kind === "signoff").length;
  const pendingEscalations = escalations.length;
  const acceptance = run?.acceptance ?? [];
  const delivered = run?.status === "delivered";
  const runStatusLabel = run ? RUN_STATUS_LABEL[run.status] : "—";
  const firstEvidenceAt = evidence[0]?.created_at ?? "";
  const lastEvidenceAt = evidence[evidence.length - 1]?.created_at ?? "";
  const lastGateAt = gates[gates.length - 1]?.timestamp ?? "";
  const lastDecisionAt = decisions[0]?.at ?? escalations[escalations.length - 1]?.waiting_since ?? "";
  const mergeAt = mergeEvidence?.created_at ?? mergeNode?.updated_at ?? "";
  const latestNodeAt = nodes.reduce((latest, node) => (node.updated_at > latest ? node.updated_at : latest), "");
  const nodeIdentifiers = nodes
    .map((node) => node.identifier)
    .filter(Boolean)
    .sort();
  const prUrls = [...new Set(nodes.map((node) => node.merge_pr_url).filter((url): url is string => Boolean(url)))];

  const steps: TraceStep[] = [
    {
      id: "goal",
      label: "目标 Issue",
      chips: run?.root_issue.identifier ? [run.root_issue.identifier] : [],
      detail: run?.root_issue.title
        ? `「${run.root_issue.title}」 · 发起人 ${run.initiator} · 作为运行基线归档。`
        : "状态分支未记录根 Issue。",
      at: run?.created_at ?? "",
      statusLabel: run?.root_issue.status || "已归档",
      tone: "indigo",
    },
    {
      id: "acceptance",
      label: "验收文档",
      chips: acceptance.length > 0 ? [`AC × ${acceptance.length}`] : [],
      detail:
        acceptance.length > 0
          ? `${acceptance.length} 条可校验条目：${acceptance.slice(0, 6).join("、")}${acceptance.length > 6 ? " …" : ""}`
          : "状态分支未声明契约条目。",
      at: run?.created_at ?? "",
      statusLabel: acceptance.length > 0 ? `${acceptance.length} 条可校验` : "未声明",
      tone: acceptance.length > 0 ? "green" : "gray",
    },
    {
      id: "design",
      label: "设计与任务 DAG",
      chips: [snapshot.workflow.name || "工作流"],
      detail: `${snapshot.workflow.name || "工作流"} · ${nodes.length} 个节点 / ${snapshot.edges.length} 条依赖边`,
      at: nodes[0]?.dispatched_at ?? run?.created_at ?? "",
      statusLabel: nodes.length > 0 ? "计划已生成" : "待生成",
      tone: nodes.length > 0 ? "green" : "gray",
    },
    {
      id: "subissues",
      label: "子 Issue 与 PR",
      chips: [...nodeIdentifiers.slice(0, 4), ...(nodeIdentifiers.length > 4 ? [`+${nodeIdentifiers.length - 4}`] : []), ...prUrls.map((url) => url.split("/").pop() ?? url)],
      detail:
        nodes.length > 0
          ? `${nodeIdentifiers.join("、")} 由控制循环按波次幂等派发；返工 ${Math.max(0, run?.rework_count ?? 0)} 次。`
          : "尚未派发子 Issue。",
      at: latestNodeAt,
      statusLabel: `${nodes.filter((node) => node.status === "passed").length} / ${nodes.length} 已通过`,
      tone: failedGates > 0 ? "amber" : "indigo",
    },
    {
      id: "evidence",
      label: "证据归档",
      chips: [`${evidence.length} 份 JSON`],
      detail: `${evidence.length} 条证据记录按哈希链追加；${integrity.ok ? "全部校验一致" : "发现哈希断裂"}。`,
      at: lastEvidenceAt,
      statusLabel: `哈希 ${integrity.verified} / ${integrity.total} 一致`,
      tone: integrity.ok ? "green" : "red",
    },
    {
      id: "gates",
      label: "门禁报告",
      chips: gates.length > 0 ? [`G1 – G${snapshot.workflow.stations.length}`] : [],
      detail:
        gates.length > 0
          ? `${passedGates} / ${gates.length} 通过；未通过原因可直接在运行详情门禁报告中定位。`
          : "尚无门禁判定记录。",
      at: lastGateAt || firstEvidenceAt,
      statusLabel: `${passedGates} / ${gates.length} 通过`,
      tone: failedGates > 0 ? "amber" : "green",
    },
    {
      id: "decisions",
      label: "人工决策",
      chips: decisions.slice(0, 3).map((decision) => decision.id),
      detail:
        signoffs + pendingEscalations > 0
          ? `${signoffs} 次成员签认${pendingEscalations > 0 ? `，${pendingEscalations} 项升级待决策（${escalations.map((item) => item.node_identifier).join("、")}）` : ""}。`
          : "暂无人工签认或升级记录。",
      at: lastDecisionAt,
      statusLabel: `${signoffs} 次签认${pendingEscalations > 0 ? ` · ${pendingEscalations} 待决策` : ""}`,
      tone: pendingEscalations > 0 ? "amber" : signoffs > 0 ? "green" : "gray",
    },
    {
      id: "merge",
      label: "合并到主干",
      chips: mergeCommit ? [`squash · ${mergeCommit.slice(0, 7)}`] : [],
      detail: mergeCommit
        ? `squash 合并提交 ${mergeCommit.slice(0, 7)}${mergeNode?.merge_pr_url ? ` · ${mergeNode.merge_pr_url}` : ""}`
        : "尚未发生 squash 合并。",
      at: mergeAt,
      statusLabel: mergeCommit ? "已合并" : "待合并",
      tone: mergeCommit ? "green" : "gray",
    },
    {
      id: "final",
      label: "最终验收报告",
      chips: acceptance.length > 0 ? [`验收条目 ${acceptance.length}`] : [],
      detail: delivered
        ? `运行已交付，${acceptance.length} 条验收条目随运行归档。`
        : run
          ? `运行状态：${runStatusLabel}${run.status_reason ? ` · ${run.status_reason}` : ""}。`
          : "尚无运行记录。",
      at: run?.updated_at ?? "",
      statusLabel: runStatusLabel,
      tone: delivered ? "green" : run?.status === "escalated" ? "red" : "indigo",
    },
  ];

  return {
    steps,
    integrity,
    kpis: {
      gatesPassed: passedGates,
      gatesTotal: gates.length,
      nodes: nodes.length,
      rework: Math.max(0, run?.rework_count ?? 0),
      signoffs,
      acceptance: acceptance.length,
      durationSeconds: run?.duration_seconds ?? null,
    },
    meta: {
      runId: run?.id ?? "—",
      workflow: snapshot.workflow.name || run?.workflow || "—",
      mergeStrategy: snapshot.workflow.merge_strategy || run?.merge_strategy || "squash",
      mergeCommit,
      events: timeline.length,
      revision: snapshot.source.revision_short || "—",
      branch: snapshot.source.state_branch,
      fingerprint: evidenceChainFingerprint(evidence),
    },
  };
}

export function formatTraceDuration(seconds: number | null): string {
  return formatDuration(seconds);
}

export function traceExportPayload(snapshot: ConsoleSnapshot, runId?: string | null): string {
  const run = runId ? (snapshot.runs.find((candidate) => candidate.id === runId) ?? null) : null;
  if (run) {
    const nodeIds = new Set(run.node_ids);
    const evidence = snapshot.evidence.filter(
      (item) => run.evidence_ids.includes(item.id) || item.run_id === run.id,
    );
    const evidenceIds = new Set(evidence.map((item) => item.id));
    return JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        source: snapshot.source,
        workflow: snapshot.workflow,
        run,
        nodes: snapshot.nodes.filter((node) => nodeIds.has(node.id)),
        edges: snapshot.edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
        evidence,
        gate_reports: snapshot.gate_reports.filter(
          (report) => evidenceIds.has(report.id) || nodeIds.has(report.node_id),
        ),
        decisions: snapshot.decisions.filter(
          (decision) => !decision.run_id || decision.run_id === run.id,
        ),
        inbox: {
          waiting_signoffs: snapshot.inbox.waiting_signoffs.filter(
            (item) => item.run_id === run.id || nodeIds.has(item.node_id),
          ),
          escalations: snapshot.inbox.escalations.filter(
            (item) => item.run_id === run.id || nodeIds.has(item.node_id),
          ),
        },
        health: snapshot.health,
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      source: snapshot.source,
      workflow: snapshot.workflow,
      run: snapshot.runs[0] ?? null,
      nodes: snapshot.nodes,
      edges: snapshot.edges,
      evidence: snapshot.evidence,
      gate_reports: snapshot.gate_reports,
      decisions: snapshot.decisions,
      inbox: snapshot.inbox,
      health: snapshot.health,
    },
    null,
    2,
  );
}

export function traceCancelledLabel(): string {
  return CANCELLED_LABEL;
}
