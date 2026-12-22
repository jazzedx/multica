import { createHash } from "node:crypto";
import {
  gateCheckDetailText,
  gateCheckLabel,
  isSkippedGateRule,
  type ConsoleDirectory,
  type ConsoleEdge,
  type ConsoleNode,
  type ConsolePerson,
  type ConsoleSnapshot,
  type ConsoleStation,
  type ConsoleTimelineItem,
  type DecisionCondition,
  type DecisionRecord,
  type EvidenceDetail,
  type GateFinding,
  type GateReport,
  type InboxEscalation,
  type InboxSignoff,
  type InboxSnapshot,
  type InboxStuck,
  type IssueRef,
  type MyTaskItem,
  type NodeCheck,
  type PassRate7d,
  type RunSummary,
  type StationProgress,
  type Tone,
  type WorkflowInfo,
  type WorkPackage,
  type WorkPackageNextAction,
  type WorkPackageOutputRequirement,
  type WorkPackageUpstream,
} from "../../pipeline-console/model";

const ZERO_HASH = "0".repeat(64);
const MAX_RETRIES = 2;
const DEFAULT_IMPLEMENTATION_STATION = "station_7";
const KNOWN_AGENTS: Record<string, string> = {
  "5e885f01-8d0b-40f5-8ac7-5e3e2df19c3d": "DeveloperBot",
  "b02e3027-cd1a-412b-804e-dafd82fd8825": "ReviewerQA",
  "f44f43c6-5a65-44da-b6b8-9cdcd0cdac68": "LeadArchitect",
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AssigneeDirectory = Readonly<Record<string, string>>;

/** Turns assignee IDs into readable labels; unresolved UUIDs keep a short prefix and role. */
function resolveTaskAssignee(
  raw: string,
  assigneeType: "member" | "agent" | "unassigned",
  names?: AssigneeDirectory,
): string {
  const id = raw.trim();
  if (!id) return "未指派";
  if (!UUID_PATTERN.test(id)) return id;
  const resolved = names?.[id] || KNOWN_AGENTS[id];
  if (resolved) return resolved;
  const short = id.slice(0, 8);
  if (assigneeType === "member") return `成员 ${short}…`;
  if (assigneeType === "agent") return `Agent ${short}…`;
  return short;
}

function resolveAssigneeType(rawType: string | null | undefined): "member" | "agent" | "unassigned" {
  return rawType === "member" || rawType === "agent" ? rawType : "unassigned";
}

function resolvePersonType(rawType: string | null | undefined): ConsolePerson["type"] {
  if (rawType === "member" || rawType === "agent" || rawType === "squad") return rawType;
  return "unassigned";
}

function resolveConsolePerson(
  rawId: string | null | undefined,
  rawType: string | null | undefined,
  names?: AssigneeDirectory,
  directory?: ConsoleDirectory,
): ConsolePerson | undefined {
  const id = (rawId ?? "").trim();
  if (!id) return undefined;
  const declared = resolvePersonType(rawType);
  const type: ConsolePerson["type"] =
    declared !== "unassigned"
      ? declared
      : directory?.agents.some((agent) => agent.id === id) || KNOWN_AGENTS[id]
        ? "agent"
        : directory?.members.some((member) => member.id === id) || names?.[id]
          ? "member"
          : "unassigned";
  const dirName =
    directory?.members.find((member) => member.id === id)?.name ||
    directory?.agents.find((agent) => agent.id === id)?.name;
  const label =
    dirName || names?.[id] || KNOWN_AGENTS[id] || id.slice(0, 8);
  return { id, type, label };
}

/** Current-station dispatch timestamps keyed by `${nodeId}|${stationKey}`. */
function collectStationDispatchTimes(state: PipelineState): Record<string, string> {
  const times: Record<string, string> = {};
  for (const [key, entry] of Object.entries(state.dispatch ?? {})) {
    if (!key.startsWith("station:")) continue;
    const at = str(entry?.at);
    if (!at) continue;
    const rest = key.slice("station:".length);
    const split = rest.lastIndexOf(":");
    if (split <= 0) continue;
    const slot = `${rest.slice(0, split)}|${rest.slice(split + 1)}`;
    if (!times[slot] || at > times[slot]) times[slot] = at;
  }
  return times;
}

type Dict<T = unknown> = Record<string, T>;

export interface StateIssue {
  id?: string;
  identifier?: string;
  title?: string;
  status?: string;
  status_category?: string;
  assignee_id?: string | null;
  assignee_type?: string | null;
  parent_issue_id?: string | null;
  blocked_by?: string[];
  revision?: number;
  updated_at?: string;
}

export interface StateAttempt {
  attempt?: number;
  gate_hash?: string;
  verdict?: string;
  reason?: string;
  evidence_path?: string;
  fix_node_id?: string | null;
  at?: string;
}

export interface StateNode {
  node_id?: string;
  issue_id?: string;
  identifier?: string;
  title?: string;
  kind?: string;
  fix_of?: string | null;
  deps?: string[];
  status?: string;
  retries?: number;
  attempts?: StateAttempt[];
  evidence_seq?: number;
  last_gate_hash?: string | null;
  last_gate_verdict?: string | null;
  handled_gate_hash?: string | null;
  dispatched_at?: string | null;
  merge_commit?: string | null;
  merge_pr_url?: string | null;
  updated_at?: string;
}

export interface PipelineState {
  version?: number;
  run?: string;
  root_issue?: string;
  project?: string;
  workflow?: string;
  created_at?: string;
  updated_at?: string;
  last_sync_at?: string;
  issues?: Dict<StateIssue>;
  drift?: Array<{ at?: string; issue_id?: string; field?: string; before?: unknown; after?: unknown }>;
  nodes?: Dict<StateNode>;
  dispatch?: Dict<{ at?: string; agent_id?: string }>;
  wakeups?: Dict<{ at?: string; issue_id?: string; status_key?: string }>;
  escalations?: Array<{ node_id?: string; reason?: string; at?: string }>;
}

export interface PathAllowlistInfo {
  paths: string[];
  status: "configured" | "default" | "unavailable";
  note: string;
}

export interface SnapshotInput {
  state: PipelineState;
  workflowYaml: string | null;
  evidence: Record<string, unknown>;
  fileTimes?: Record<string, string>;
  pathAllowlist?: PathAllowlistInfo | null;
  source: {
    mode: "live" | "demo";
    repo: string;
    state_branch: string;
    revision: string;
    synced_at: string | null;
    state_branch_updated_at?: string | null;
    generated_at: string;
    workflow_file: string;
  };
  decisions?: Record<string, unknown>;
  facts?: {
    initiator?: string;
    acceptance?: string[];
    issueTitle?: string;
    issueStatus?: string;
  };
  assigneeNames?: AssigneeDirectory;
  directory?: ConsoleDirectory;
  now?: number;
}

interface ParsedEvidence {
  path: string;
  nodeId: string;
  runId: string;
  seq: number;
  record: Dict<unknown>;
}

const isRecord = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strArr = (value: unknown): string[] => arr(value).filter((item): item is string => typeof item === "string");
const shortHash = (value: unknown, head = 7): string => {
  const text = str(value);
  return text.length > head ? text.slice(0, head) : text || "—";
};

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"');
  }
  return trimmed;
}

/** Minimal YAML reader for the control loop's `pipeline/workflow.yaml` shape. */
export function parseWorkflowYaml(yaml: string | null): WorkflowInfo | null {
  if (!yaml) return null;
  const lines = yaml.split(/\r?\n/);
  const byKey = new Map<string, ConsoleStation>();
  let inWorkflow = false;
  let inStatuses = false;
  let currentKey: string | null = null;
  let inEvidenceList = false;
  const meta: Record<string, string> = {};

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const text = line.trim();

    if (indent === 0) {
      inWorkflow = text === "workflow:";
      inStatuses = text === "statuses:";
      currentKey = null;
      inEvidenceList = false;
      continue;
    }
    if (inWorkflow && indent >= 2) {
      const idx = text.indexOf(":");
      if (idx > 0) meta[text.slice(0, idx).trim()] = unquote(text.slice(idx + 1));
      continue;
    }
    if (!inStatuses) continue;

    if (indent === 2 && text.endsWith(":")) {
      currentKey = unquote(text.slice(0, -1));
      inEvidenceList = false;
      byKey.set(currentKey, {
        status_key: currentKey,
        name: currentKey,
        handler_type: "none",
        manual_gate: false,
        evidence_required: [],
      });
      continue;
    }
    if (!currentKey) continue;
    const station = byKey.get(currentKey);
    if (!station) continue;
    if (indent >= 6 && text.startsWith("- ") && inEvidenceList) {
      station.evidence_required.push(unquote(text.slice(2)));
      continue;
    }
    if (inEvidenceList && text !== "evidence_required:") inEvidenceList = false;
    const idx = text.indexOf(":");
    if (idx <= 0) continue;
    const field = text.slice(0, idx).trim();
    const value = text.slice(idx + 1).trim();
    switch (field) {
      case "station":
        station.name = unquote(value);
        break;
      case "handler_type":
        station.handler_type = unquote(value);
        break;
      case "handler_id":
        station.handler_id = unquote(value);
        break;
      case "next_status_key":
        station.next_status_key = unquote(value);
        break;
      case "back_status_key":
        station.back_status_key = unquote(value);
        break;
      case "manual_gate":
        station.manual_gate = unquote(value) === "true";
        break;
      case "evidence_required": {
        if (value.startsWith("[") && value.endsWith("]")) {
          station.evidence_required = value
            .slice(1, -1)
            .split(",")
            .map((item) => unquote(item))
            .filter(Boolean);
        } else {
          inEvidenceList = value === "";
        }
        break;
      }
      case "evidence_format":
        station.evidence_format = unquote(value);
        break;
      case "instructions":
      case "description":
        station.instructions = unquote(value);
        break;
      default:
        break;
    }
  }

  if (byKey.size === 0) return null;
  return {
    id: meta.id ?? "",
    name: meta.name ?? meta.project_name ?? "研发流水线",
    project: meta.project_name ?? meta.name ?? "",
    merge_strategy: "squash",
    stations: [...byKey.values()],
  };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Dict;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function computeRecordHash(record: Dict): string {
  const { hash: _hash, ...rest } = record;
  return sha256Hex(canonicalJson(rest));
}

function parseEvidencePaths(evidence: Record<string, unknown>): ParsedEvidence[] {
  const parsed: ParsedEvidence[] = [];
  for (const [path, raw] of Object.entries(evidence)) {
    const match = /^evidence\/([^/]+)\/([^/]+)\/(\d+)\.json$/.exec(path);
    if (!match) continue;
    if (!isRecord(raw)) continue;
    parsed.push({
      path,
      runId: match[1] ?? "",
      nodeId: match[2] ?? "",
      seq: Number(match[3]),
      record: raw,
    });
  }
  return parsed.sort((a, b) => a.seq - b.seq || a.path.localeCompare(b.path));
}

function issueRef(
  issue: StateIssue | undefined,
  fallbackId: string,
  assigneeNames?: AssigneeDirectory,
): IssueRef {
  const assigneeType = resolveAssigneeType(issue?.assignee_type);
  const assignee = issue?.assignee_id
    ? resolveTaskAssignee(issue.assignee_id, assigneeType, assigneeNames)
    : null;
  return {
    id: str(issue?.id, fallbackId),
    identifier: str(issue?.identifier),
    title: str(issue?.title),
    status: str(issue?.status),
    assignee,
    ...(issue?.assignee_id ? { assignee_id: issue.assignee_id } : {}),
    ...(assignee ? { assignee_type: assigneeType } : {}),
    updated_at: issue?.updated_at ?? null,
  };
}

interface EvidenceAnalysis {
  list: EvidenceDetail[];
  byPath: Map<string, EvidenceDetail>;
  reviewByHash: Map<string, Dict>;
  payloadByPath: Map<string, Dict>;
  verified: number;
  chainOk: boolean;
  hashes: string[];
}

function analyzeEvidence(
  parsed: ParsedEvidence[],
  state: PipelineState,
  fileTimes: Record<string, string>,
): EvidenceAnalysis {
  const byNode = new Map<string, ParsedEvidence[]>();
  for (const item of parsed) {
    const list = byNode.get(item.nodeId) ?? [];
    list.push(item);
    byNode.set(item.nodeId, list);
  }
  const result: EvidenceDetail[] = [];
  const byPath = new Map<string, EvidenceDetail>();
  const reviewByHash = new Map<string, Dict>();
  const payloadByPath = new Map<string, Dict>();
  let verified = 0;
  let chainOk = true;

  for (const [nodeId, group] of byNode) {
    let expectedPrev = ZERO_HASH;
    const nodeState = state.nodes?.[nodeId];
    const nodeIdentifier = str(nodeState?.identifier);
    const ordered = [...group].sort((a, b) => a.seq - b.seq);
    for (const item of ordered) {
      const record = item.record;
      const storedPrev = str(record.prev_hash);
      const storedHash = str(record.hash);
      const recomputed = computeRecordHash(record);
      let error: string | null = null;
      if (storedPrev !== expectedPrev) error = "prev_hash 与上一条证据不一致";
      else if (recomputed !== storedHash) error = "记录内容与 hash 不一致";
      else if (str(record.node_id) && str(record.node_id) !== item.nodeId) error = "node_id 与证据路径不一致";
      const ok = error === null;
      if (ok) verified += 1;
      else chainOk = false;
      if (str(record.hash)) reviewByHash.set(str(record.hash), record);
      expectedPrev = storedHash || recomputed;
      const type = str(record.type);
      const createdAt =
        str(record.timestamp) ||
        (str(record.at) ? str(record.at) : "") ||
        fileTimes[item.path] ||
        str(nodeState?.updated_at);
      const detail = describeEvidence({
        path: item.path,
        seq: item.seq,
        runId: item.runId,
        nodeId,
        nodeIdentifier,
        record,
        createdAt,
        chainOk: ok,
        chainError: error,
        type,
      });
      result.push(detail);
      byPath.set(item.path, detail);
      payloadByPath.set(item.path, record);
    }
  }
  result.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return { list: result, byPath, reviewByHash, payloadByPath, verified, chainOk, hashes: result.map((e) => e.hash) };
}

function describeEvidence(input: {
  path: string;
  seq: number;
  runId: string;
  nodeId: string;
  nodeIdentifier: string;
  record: Dict;
  createdAt: string;
  chainOk: boolean;
  chainError: string | null;
  type: string;
}): EvidenceDetail {
  const { record } = input;
  const type =
    input.type === "review" || input.type === "gate" || input.type === "merge"
      ? input.type
      : "implementation";
  let verdict = "recorded";
  let statusLabel = "已记录";
  let tone: Tone = "purple";
  let summary = "";
  const facts: Array<{ label: string; value: string }> = [];

  if (type === "implementation") {
    const commands = arr(record.commands);
    const changedFiles = strArr(record.changed_files);
    summary = `${str(record.author, "未知作者")} 提交 ${changedFiles.length} 个变更文件 · 运行 ${commands.length} 条自测命令`;
    facts.push({ label: "作者", value: str(record.author, "—") });
    facts.push({ label: "提交", value: shortHash(record.commit) });
    facts.push({ label: "变更文件", value: `${changedFiles.length} 个` });
    facts.push({
      label: "自测命令",
      value:
        commands.length > 0
          ? commands
              .map((cmd) => `${str(isRecord(cmd) ? cmd.cmd : "")} → exit ${num(isRecord(cmd) ? cmd.exit_code : 0, -1)}`)
              .join("；")
          : "—",
    });
    facts.push({ label: "契约引用", value: strArr(record.contract_refs).join("、") || "—" });
  } else if (type === "review") {
    const approve = str(record.verdict) === "approve";
    verdict = str(record.verdict, "recorded");
    statusLabel = approve ? "通过" : "未通过";
    tone = approve ? "green" : "red";
    const findings = arr(record.findings).length;
    summary = `${str(record.reviewer, "评审人")} ${approve ? "通过" : "要求修改"} · ${findings} 条发现`;
    facts.push({ label: "评审人", value: str(record.reviewer, "—") });
    facts.push({ label: "作者", value: str(record.author, "—") });
    facts.push({ label: "结论", value: approve ? "approve" : "reject" });
    facts.push({ label: "发现项", value: `${findings} 条` });
  } else if (type === "gate") {
    const checks = arr(record.checks);
    const passed = checks.filter((check) => isRecord(check) && check.passed === true).length;
    const pass = str(record.verdict) === "pass";
    verdict = str(record.verdict, "fail");
    statusLabel = pass ? "通过" : "未通过";
    tone = pass ? "green" : "red";
    summary = pass
      ? `门禁通过：${passed} / ${checks.length} 项检查`
      : `门禁未通过：${passed} / ${checks.length} 项检查通过`;
    const failed = checks
      .filter((check) => isRecord(check) && check.passed !== true)
      .map((check) => (isRecord(check) ? gateCheckLabel(str(check.id)) : ""))
      .filter(Boolean);
    facts.push({ label: "判定结果", value: pass ? "通过" : "未通过" });
    facts.push({ label: "检查项", value: `${passed} / ${checks.length} 项通过` });
    facts.push({ label: "未通过项", value: failed.join("、") || "无" });
    facts.push({ label: "判定时间", value: str(record.timestamp, "—") });
  } else {
    verdict = "merged";
    statusLabel = "已合并";
    tone = "green";
    summary = `已合并：${str(record.strategy, "squash")} → ${str(record.target_branch, "—")} · ${shortHash(record.commit)}`;
    facts.push({ label: "合并提交", value: shortHash(record.commit) });
    facts.push({ label: "合并策略", value: str(record.strategy, "—") });
    facts.push({ label: "源分支", value: str(record.source_branch, "—") });
    facts.push({ label: "目标分支", value: str(record.target_branch, "—") });
    facts.push({ label: "PR", value: str(record.pr_url, "—") });
  }
  facts.push({ label: "哈希链前驱", value: shortHash(record.prev_hash, 12) });
  facts.push({ label: "本记录哈希", value: shortHash(record.hash, 12) });

  return {
    id: input.path,
    seq: input.seq,
    type,
    type_label: { implementation: "实现证据", review: "独立评审", gate: "门禁报告", merge: "合并证据" }[type],
    node_id: input.nodeId,
    node_identifier: input.nodeIdentifier,
    run_id: input.runId,
    verdict,
    status_label: statusLabel,
    tone,
    hash: str(record.hash),
    prev_hash: str(record.prev_hash),
    chain_ok: input.chainOk,
    chain_error: input.chainError,
    created_at: input.createdAt,
    path: input.path,
    summary,
    facts,
    payload: record,
  };
}

function findingsFromReview(record: Dict | undefined): GateFinding[] {
  if (!record) return [];
  return arr(record.findings)
    .filter(isRecord)
    .map((finding) => ({
      id: typeof finding.id === "string" ? finding.id : undefined,
      severity: str(finding.severity, "info"),
      message: str(finding.message),
      file: typeof finding.file === "string" ? finding.file : undefined,
      line: typeof finding.line === "number" ? finding.line : undefined,
    }));
}

function buildGateReports(analysis: EvidenceAnalysis, parsed: ParsedEvidence[]): GateReport[] {
  const reports: GateReport[] = [];
  for (const item of parsed) {
    if (str(item.record.type) !== "gate") continue;
    const verdict = str(item.record.verdict) === "pass" ? "pass" : "fail";
    const checks = arr(item.record.checks)
      .filter(isRecord)
      .map((check) => {
        const id = str(check.id);
        const passed = check.passed === true;
        return {
          id,
          passed,
          detail: gateCheckDetailText(id, passed, str(check.detail)),
        };
      });
    const hashes = strArr(item.record.evidence_hashes);
    const findings: GateFinding[] = [];
    for (const hash of hashes) {
      const review = analysis.reviewByHash.get(hash);
      if (review && str(review.type) === "review") findings.push(...findingsFromReview(review));
    }
    const failedCheck = checks.find((check) => !check.passed);
    reports.push({
      id: item.path,
      node_id: item.nodeId,
      verdict,
      checks,
      evidence_hashes: hashes,
      timestamp: str(item.record.timestamp),
      hash: str(item.record.hash),
      reason:
        verdict === "pass"
          ? `${checks.filter((check) => check.passed).length} / ${checks.length} 项检查通过`
          : failedCheck
            ? `${gateCheckLabel(failedCheck.id)}未通过：${failedCheck.detail}`
            : "门禁未通过",
      findings,
    });
  }
  return reports.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function issueForNode(state: PipelineState, node: StateNode): StateIssue | undefined {
  const id = str(node.issue_id, str(node.node_id));
  return state.issues?.[id];
}

function resolveNodeStatus(node: StateNode, issue: StateIssue | undefined): ConsoleNode["status"] {
  const raw = str(node.status, "");
  const issueStatus = str(issue?.status, "");
  if (raw === "passed") return "passed";
  if (raw === "blocked") return issueStatus === "cancelled" ? "cancelled" : "blocked";
  if (raw === "running" || raw === "dispatched") return "running";
  if (raw === "failed") return "failed";
  if (raw === "cancelled" || issueStatus === "cancelled") return "cancelled";
  if (issueStatus === "done") return "passed";
  if (issueStatus === "in_progress") return "running";
  return "pending";
}

function nodeStatusLabel(status: ConsoleNode["status"], escalated: boolean): string {
  if (status === "passed") return "已完成";
  if (status === "failed") return "门禁失败";
  if (status === "blocked") return escalated ? "已升级" : "已阻塞";
  if (status === "running") return "进行中";
  if (status === "cancelled") return "已取消";
  return "待开始";
}

function buildNodeChecks(
  status: ConsoleNode["status"],
  gate: GateReport | null,
  evidence: EvidenceDetail[],
): NodeCheck[] {
  if (gate) {
    const checks = gate.checks.map((check) => ({
      label: gateCheckLabel(check.id),
      ok: check.passed,
      detail: check.detail,
    }));
    for (const item of evidence) {
      checks.push({
        label: `哈希链 · ${item.path.split("/").pop() ?? item.id}`,
        ok: item.chain_ok,
        detail: item.chain_ok ? "prev_hash 与记录 hash 校验一致" : item.chain_error ?? "哈希校验失败",
      });
    }
    return checks;
  }
  const checks: NodeCheck[] = [];
  if (status === "pending") {
    checks.push({ label: "依赖状态", ok: null, detail: "等待前置依赖完成" });
  }
  if (status === "cancelled") {
    checks.push({ label: "节点状态", ok: null, detail: "节点已取消，不再派发或判门" });
  }
  checks.push({ label: "证据 Schema", ok: null, detail: status === "pending" ? "待提交" : "等待实现证据" });
  checks.push({ label: "独立评审", ok: null, detail: status === "pending" ? "待判门" : "尚未进入门禁" });
  return checks;
}

function deriveGateForNode(reports: GateReport[], nodeId: string): GateReport | null {
  const forNode = reports.filter((report) => report.node_id === nodeId);
  return forNode.length > 0 ? forNode[forNode.length - 1] ?? null : null;
}

function buildNodeFacts(
  nodeId: string,
  node: StateNode,
  issue: StateIssue | undefined,
  evidence: EvidenceDetail[],
  gate: GateReport | null,
  workflow: WorkflowInfo,
  escalationIds: Set<string>,
  allNodes: Record<string, StateNode>,
  terminated = false,
  assigneeNames?: AssigneeDirectory,
): ConsoleNode {
  const resolved = resolveNodeStatus(node, issue);
  const status = terminated && resolved !== "passed" ? "cancelled" : resolved;
  const escalated = !terminated && (escalationIds.has(nodeId) || (node.retries ?? 0) > MAX_RETRIES);
  const station = resolveStationForNode(issue, workflow);
  const fixNodes = Object.entries(allNodes)
    .filter(([, candidate]) => candidate.fix_of === nodeId)
    .map(([id]) => id);
  const latestReview = [...evidence].reverse().find((item) => item.type === "review");
  const reviewRecord = latestReview ? latestReview.payload : undefined;
  return {
    id: nodeId,
    key: str(node.identifier) || shortHash(nodeId, 8),
    identifier: str(node.identifier),
    title: str(node.title, str(issue?.title)),
    kind: node.kind === "fix" ? "fix" : "task",
    fix_of: str(node.fix_of) || null,
    status,
    status_label: nodeStatusLabel(status, escalated),
    station_key: station.status_key,
    station_name: station.name,
    issue_status: str(issue?.status),
    assignee: issue?.assignee_id
      ? resolveTaskAssignee(issue.assignee_id, resolveAssigneeType(issue.assignee_type), assigneeNames)
      : null,
    deps: strArr(node.deps),
    fix_node_ids: fixNodes,
    retries: num(node.retries),
    max_retries: MAX_RETRIES,
    attempts: arr(node.attempts)
      .filter(isRecord)
      .map((attempt) => ({
        attempt: num(attempt.attempt),
        verdict: str(attempt.verdict),
        reason: str(attempt.reason),
        evidence_path: str(attempt.evidence_path),
        evidence_id: str(attempt.evidence_path),
        fix_node_id: typeof attempt.fix_node_id === "string" ? attempt.fix_node_id : null,
        at: str(attempt.at),
      })),
    evidence_ids: evidence.map((item) => item.id),
    gate,
    checks: buildNodeChecks(status, gate, evidence),
    findings: gate ? gate.findings : findingsFromReview(reviewRecord),
    merge_commit: typeof node.merge_commit === "string" ? node.merge_commit : null,
    merge_pr_url: typeof node.merge_pr_url === "string" ? node.merge_pr_url : null,
    dispatched_at: typeof node.dispatched_at === "string" ? node.dispatched_at : null,
    updated_at: str(node.updated_at, str(issue?.updated_at)),
    acs: [...new Set(
      evidence
        .filter((item) => item.type === "implementation")
        .flatMap((item) => strArr(item.payload.contract_refs)),
    )],
    work_package: null,
  };
}

function resolveStationForNode(
  issue: StateIssue | undefined,
  workflow: WorkflowInfo,
): ConsoleStation {
  const statusKey = str(issue?.status);
  const exact = workflow.stations.find((station) => station.status_key === statusKey);
  if (exact && statusKey !== "cancelled" && statusKey !== "done") return exact;
  const defaultStation =
    workflow.stations.find((station) => station.status_key === DEFAULT_IMPLEMENTATION_STATION) ??
    workflow.stations.find((station) => station.evidence_required.includes("implementation")) ??
    workflow.stations[0];
  return (
    defaultStation ?? {
      status_key: DEFAULT_IMPLEMENTATION_STATION,
      name: "开发",
      handler_type: "agent",
      manual_gate: false,
      evidence_required: ["implementation", "review"],
    }
  );
}

function buildEdges(nodes: ConsoleNode[]): ConsoleEdge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: ConsoleEdge[] = [];
  for (const node of nodes) {
    for (const dep of node.deps) {
      const from = byId.get(dep);
      const state: ConsoleEdge["state"] =
        node.status === "passed" && from?.status === "passed"
          ? "done"
          : node.status === "running"
            ? "active"
            : "pending";
      edges.push({
        id: `dep:${dep}->${node.id}`,
        from: dep,
        to: node.id,
        kind: "dep",
        state,
      });
    }
    if (node.kind === "fix" && node.fix_of) {
      edges.push({
        id: `rework:${node.fix_of}->${node.id}`,
        from: node.fix_of,
        to: node.id,
        kind: "rework",
        state: "rework",
      });
    }
  }
  return edges;
}

function buildStationsProgress(
  workflow: WorkflowInfo,
  nodes: ConsoleNode[],
  runStatus: RunSummary["status"],
  pendingSignoffKeys: ReadonlySet<string> = new Set(),
): { stations: StationProgress[]; stationIndex: number } {
  const active = workflow.stations.filter((station) => station.status_key !== "cancelled");
  const stations = active.length > 0 ? active : workflow.stations;
  const blockedNode = nodes.find((node) => node.status === "blocked" || node.status === "failed");
  const activeNode = nodes.find((node) => node.status === "running");
  const focusNode = blockedNode ?? activeNode;
  let currentIndex = stations.findIndex((station) => station.status_key === focusNode?.station_key);
  const pendingIndex = stations.findIndex((station) => pendingSignoffKeys.has(station.status_key));
  if (pendingIndex >= 0 && !blockedNode) currentIndex = pendingIndex;
  else if (currentIndex < 0) {
    if (runStatus === "delivered") currentIndex = stations.length - 1;
    else currentIndex = Math.min(2, Math.max(0, stations.length - 1));
  }
  const progress: StationProgress[] = stations.map((station, index) => {
    let state: StationProgress["state"] = "pending";
    let detail = "待开始";
    if (runStatus === "delivered" || index < currentIndex) {
      state = "done";
      detail = "已通过";
    } else if (index === currentIndex) {
      if (blockedNode && (blockedNode.status === "blocked" || blockedNode.status === "failed")) {
        state = "fail";
        detail = blockedNode.status === "blocked" ? "门禁未通过 · 等待人工决策" : "门禁未通过";
      } else if (pendingSignoffKeys.has(station.status_key)) {
        state = "wait";
        detail = "待人工签认";
      } else if (runStatus === "waiting_confirmation" && station.manual_gate) {
        state = "wait";
        detail = "待人工签认";
      } else {
        state = "current";
        detail = station.manual_gate ? "待人工签认" : "判门中";
      }
    }
    return {
      status_key: station.status_key,
      name: station.name,
      state,
      gate: `G${index + 1}`,
      detail,
    };
  });
  return { stations: progress, stationIndex: currentIndex };
}

function deriveRunStatus(
  state: PipelineState,
  nodes: ConsoleNode[],
  escalations: StatePipelineEscalation[],
  awaitingSignoff = false,
  terminated = false,
): Pick<RunSummary, "status" | "status_reason" | "retry_limit_exceeded"> {
  const rootIssue = state.issues?.[str(state.root_issue)] ?? undefined;
  const rootStatus = str(rootIssue?.status);
  const hasEscalation = escalations.length > 0;
  const retryLimitExceeded =
    hasEscalation || nodes.some((node) => node.retries > node.max_retries);
  if (rootStatus === "cancelled" || (nodes.length > 0 && nodes.every((node) => node.status === "cancelled"))) {
    return { status: "cancelled", status_reason: "运行已取消", retry_limit_exceeded: retryLimitExceeded };
  }
  if (terminated) {
    return { status: "cancelled", status_reason: "运行已终止（未交付）", retry_limit_exceeded: retryLimitExceeded };
  }
  if (hasEscalation) {
    const escalatedNodeId = str(escalations[0]?.node_id);
    const node = nodes.find((item) => item.id === escalatedNodeId);
    return {
      status: "escalated",
      status_reason: node
        ? `节点 ${node.identifier || node.key} 重试超限，等待人工升级决策`
        : "节点重试超限，等待人工升级决策",
      retry_limit_exceeded: true,
    };
  }
  if (nodes.some((node) => node.status === "blocked")) {
    return { status: "waiting_confirmation", status_reason: "节点阻塞，等待人工确认", retry_limit_exceeded: retryLimitExceeded };
  }
  if (awaitingSignoff) {
    return { status: "waiting_confirmation", status_reason: "等待人工签认", retry_limit_exceeded: retryLimitExceeded };
  }
  if (nodes.length > 0 && nodes.every((node) => node.status === "passed")) {
    return { status: "delivered", status_reason: "全部节点已通过并合并", retry_limit_exceeded: retryLimitExceeded };
  }
  if (rootStatus === "done") {
    return { status: "delivered", status_reason: "根 Issue 已完成", retry_limit_exceeded: retryLimitExceeded };
  }
  return { status: "in_progress", status_reason: "控制循环推进中", retry_limit_exceeded: retryLimitExceeded };
}

interface StatePipelineEscalation {
  node_id?: string;
  reason?: string;
  at?: string;
}

function collectAcceptance(state: PipelineState, evidence: EvidenceDetail[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const item of evidence) {
    if (item.type !== "implementation") continue;
    for (const ref of strArr(item.payload.contract_refs)) {
      if (!seen.has(ref)) {
        seen.add(ref);
        list.push(ref);
      }
    }
  }
  if (list.length === 0 && state.root_issue) {
    const root = state.issues?.[state.root_issue];
    if (root?.identifier) list.push(`${root.identifier} 验收基线`);
  }
  return list;
}

function buildTimeline(
  parsed: ParsedEvidence[],
  analysis: EvidenceAnalysis,
  state: PipelineState,
  nodes: ConsoleNode[],
  nodeMap: Dict<StateNode>,
  runId: string,
  gateReports: GateReport[],
): ConsoleTimelineItem[] {
  const items: ConsoleTimelineItem[] = [];
  const nodeLabel = (nodeId: string) => {
    const node = nodes.find((item) => item.id === nodeId);
    return node ? node.identifier || node.key : shortHash(nodeId, 8);
  };
  const reportByPath = new Map(gateReports.map((report) => [report.id, report]));
  for (const item of parsed) {
    const detail = analysis.byPath.get(item.path);
    if (!detail) continue;
    const node = nodeLabel(item.nodeId);
    let title = "";
    let detailText = "";
    if (detail.type === "gate") {
      const report = reportByPath.get(item.path);
      const passed = report?.checks.filter((check) => check.passed).length ?? 0;
      const total = report?.checks.length ?? 0;
      title = `门禁判定 ${detail.status_label} · 节点 ${node}`;
      detailText = `${passed} / ${total} 项检查通过${detail.tone === "red" ? " · 未通过项见门禁报告" : ""}`;
    } else if (detail.type === "review") {
      title = `${str(item.record.reviewer, "评审人")} 提交独立评审 ${detail.status_label} · 节点 ${node}`;
      detailText = `${arr(item.record.findings).length} 条发现 · ${str(item.record.verdict, "")}`;
    } else if (detail.type === "implementation") {
      title = `${str(item.record.author, "作者")} 提交实现证据 · 节点 ${node}`;
      detailText = `${strArr(item.record.changed_files).length} 个变更文件 · commit ${shortHash(item.record.commit)}`;
    } else {
      title = `节点 ${node} 合并 ${shortHash(item.record.commit)}`;
      detailText = `${str(item.record.strategy, "squash")} → ${str(item.record.target_branch, "main")}`;
    }
    items.push({
      id: `evidence:${item.path}`,
      at: detail.created_at,
      tone: detail.tone,
      title,
      detail: detailText,
      run_id: runId,
      node_id: item.nodeId,
      evidence_id: item.path,
    });
  }
  for (const node of nodes) {
    const stateNode = nodeMap[node.id];
    if (stateNode?.dispatched_at) {
      items.push({
        id: `dispatch:${node.id}`,
        at: stateNode.dispatched_at,
        tone: "indigo",
        title: `派发节点 ${node.identifier || node.key} · ${node.title}`,
        detail: `当前工位 ${node.station_name}`,
        run_id: runId,
        node_id: node.id,
        evidence_id: null,
      });
    }
    for (const attempt of node.attempts) {
      const fixNode = attempt.fix_node_id ? nodes.find((candidate) => candidate.id === attempt.fix_node_id) : undefined;
      if (fixNode) {
        items.push({
          id: `rework:${node.id}:${attempt.attempt}`,
          at: attempt.at,
          tone: "red",
          title: `门禁未通过 → 自动生成修复节点 ${fixNode.identifier || fixNode.key}`,
          detail: `节点 ${node.identifier || node.key} 第 ${attempt.attempt} 次尝试 · ${attempt.reason || "见门禁报告"}`,
          run_id: runId,
          node_id: node.id,
          evidence_id: attempt.evidence_path || null,
        });
      }
    }
  }
  for (const escalation of state.escalations ?? []) {
    const nodeId = str(escalation.node_id);
    const node = nodes.find((item) => item.id === nodeId);
    items.push({
      id: `escalation:${nodeId}`,
      at: str(escalation.at),
      tone: "red",
      title: `节点 ${node?.identifier || shortHash(nodeId, 8)} 重试超限，升级等待人工决策`,
      detail: str(escalation.reason, "超过最大重试次数"),
      run_id: runId,
      node_id: nodeId,
      evidence_id: null,
    });
  }
  if (state.created_at) {
    items.push({
      id: `run:${runId}:created`,
      at: state.created_at,
      tone: "gray",
      title: `运行创建 · 工作流 ${str(state.workflow, "—")}`,
      detail: `根 Issue ${issueRef(state.issues?.[str(state.root_issue)], str(state.root_issue)).identifier || "—"}`,
      run_id: runId,
      node_id: null,
      evidence_id: null,
    });
  }
  return items
    .filter((item) => item.at)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 120);
}

function computeMetrics(
  run: RunSummary,
  evidence: EvidenceDetail[],
  gateReports: GateReport[],
  escalations: StatePipelineEscalation[],
  now: number,
  stuckCount = 0,
): ConsoleSnapshot["metrics"] {
  const firstPass = gateReports.filter((report) => report.verdict === "pass").length;
  const totalGates = gateReports.length;
  const waitCandidates = escalations
    .map((escalation) => str(escalation.at))
    .map((iso) => Date.parse(iso))
    .filter((time) => Number.isFinite(time));
  const avgWait =
    waitCandidates.length > 0
      ? waitCandidates.reduce((sum, time) => sum + Math.max(0, Math.round((now - time) / 1000)), 0) /
        waitCandidates.length
      : null;
  const reworks = Math.max(0, run.rework_count);
  const passCount = gateReports.filter((report) => report.verdict === "pass").length;
  const firstPassCount = gateReports.filter(
    (report) =>
      report.verdict === "pass" &&
      // A pass that followed a failed attempt on the same node is a rework pass.
      !evidence.some(
        (item) =>
          item.node_id === report.node_id &&
          item.type === "gate" &&
          item.verdict === "fail" &&
          item.created_at < report.timestamp,
      ),
  ).length;
  const reworkPass = Math.max(0, passCount - firstPassCount);
  const deliveredThisWeek = run.status === "delivered" ? 1 : 0;
  return {
    active_runs: run.status === "in_progress" || run.status === "waiting_confirmation" ? 1 : 0,
    waiting_confirmation:
      run.status === "waiting_confirmation" || run.status === "escalated" || stuckCount > 0 ? 1 : 0,
    avg_wait_seconds: avgWait,
    delivered_this_week: deliveredThisWeek,
    auto_pass_rate: totalGates > 0 ? Math.round((firstPass / totalGates) * 100) : null,
    avg_delivery_seconds: run.duration_seconds,
    rework_rate: totalGates > 0 ? Math.round((reworks / totalGates) * 100) : null,
    pass_rate_7d: {
      first_pass: firstPassCount,
      rework_pass: reworkPass,
      manual: escalations.length,
      failed: gateReports.filter((report) => report.verdict === "fail").length,
    },
  };
}

function parseDecisionRecord(raw: unknown, path: string, runId: string): DecisionRecord | null {
  if (!isRecord(raw)) return null;
  const kind =
    raw.kind === "escalation"
      ? "escalation"
      : raw.kind === "intervention"
        ? "intervention"
        : raw.kind === "signoff"
          ? "signoff"
          : null;
  if (!kind) return null;
  const recordRun = str(raw.run_id, runId);
  if (recordRun && recordRun !== runId) return null;
  const conditions: DecisionCondition[] = arr(raw.conditions)
    .filter(isRecord)
    .map((item) => ({ label: str(item.label), checked: item.checked === true }));
  return {
    id: str(raw.id, path.split("/").pop()?.replace(/\.json$/, "") ?? path),
    run_id: recordRun || runId,
    kind,
    node_id: str(raw.node_id),
    node_identifier: str(raw.node_identifier),
    issue_id: str(raw.issue_id),
    issue_identifier: str(raw.issue_identifier),
    gate_name: str(raw.gate_name),
    choice: str(raw.choice),
    choice_label: str(raw.choice_label),
    actor: str(raw.actor),
    comment: str(raw.comment),
    auto_advance: raw.auto_advance === true,
    status_from: str(raw.status_from),
    status_to: typeof raw.status_to === "string" && raw.status_to ? raw.status_to : null,
    conditions,
    at: str(raw.at),
    path,
  };
}

function collectDecisions(decisions: Record<string, unknown> | undefined, runId: string): DecisionRecord[] {
  if (!decisions) return [];
  const list: DecisionRecord[] = [];
  for (const [path, raw] of Object.entries(decisions)) {
    if (!path.startsWith("decisions/") || !path.endsWith(".json")) continue;
    const parsed = parseDecisionRecord(raw, path, runId);
    if (parsed) list.push(parsed);
  }
  return list.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

function terminatedNodeIdsFor(decisions: DecisionRecord[]): Set<string> {
  const latestByNode = new Map<string, DecisionRecord>();
  for (const decision of decisions) {
    if (decision.kind === "signoff" || !decision.node_id) continue;
    if (!latestByNode.has(decision.node_id)) latestByNode.set(decision.node_id, decision);
  }
  const terminated = new Set<string>();
  for (const [nodeId, decision] of latestByNode) {
    if (decision.choice === "terminate") terminated.add(nodeId);
  }
  return terminated;
}

function stationGateName(workflow: WorkflowInfo, statusKey: string): string {
  const active = workflow.stations.filter((station) => station.status_key !== "cancelled");
  const index = active.findIndex((station) => station.status_key === statusKey);
  const station = index >= 0 ? active[index] : undefined;
  if (!station) return statusKey || "门禁";
  return `G${index + 1} ${station.name}`;
}

function changedFilesForEvidence(evidence: EvidenceDetail[]): InboxSignoff["changed_files"] {
  const latestImplementation = [...evidence]
    .filter((item) => item.type === "implementation")
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!latestImplementation) return [];
  return strArr(latestImplementation.payload.changed_files).map((file) => ({
    path: file,
    note: "变更文件",
  }));
}

const STUCK_GRACE_SECONDS = 600;
const GIT_COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function evidenceShapeError(item: EvidenceDetail): string | null {
  if (!item.chain_ok) return item.chain_error || "哈希链校验失败";
  const payload = item.payload;
  if (item.type === "implementation") {
    const changedFiles = payload.changed_files;
    if (
      !nonEmptyString(payload.author) ||
      !GIT_COMMIT_PATTERN.test(nonEmptyString(payload.commit)) ||
      !Array.isArray(changedFiles) ||
      changedFiles.length === 0
    ) {
      return "implementation 证据缺少 author / commit / changed_files";
    }
  } else if (item.type === "review") {
    if (
      !nonEmptyString(payload.reviewer) ||
      !nonEmptyString(payload.author) ||
      (payload.verdict !== "approve" && payload.verdict !== "reject")
    ) {
      return "review 证据缺少 reviewer / author / verdict";
    }
  } else if (item.type === "gate") {
    if (
      !Array.isArray(payload.checks) ||
      payload.checks.length === 0 ||
      (payload.verdict !== "pass" && payload.verdict !== "fail") ||
      !Array.isArray(payload.evidence_hashes) ||
      !nonEmptyString(payload.timestamp)
    ) {
      return "gate 证据缺少 checks / verdict / evidence_hashes / timestamp";
    }
  } else {
    const strategy = payload.strategy;
    if (
      (strategy !== "squash" && strategy !== "merge" && strategy !== "rebase") ||
      !GIT_COMMIT_PATTERN.test(nonEmptyString(payload.commit)) ||
      !nonEmptyString(payload.source_branch) ||
      !nonEmptyString(payload.target_branch)
    ) {
      return "merge 证据缺少 strategy / commit / source_branch / target_branch";
    }
  }
  return null;
}

function resolveLineageIssue(
  state: PipelineState,
  nodeId: string,
): { issue: StateIssue | undefined; issueId: string } {
  const seen = new Set<string>();
  let currentId = nodeId;
  let current = state.nodes?.[currentId];
  while (current && current.kind === "fix" && current.fix_of && !seen.has(currentId)) {
    seen.add(currentId);
    currentId = current.fix_of;
    current = state.nodes?.[currentId];
  }
  const issueId = str(current?.issue_id, str(state.nodes?.[currentId]?.node_id, currentId));
  return { issue: state.issues?.[issueId], issueId };
}

function formatStuckWait(waitedSeconds: number): string {
  const minutes = Math.max(1, Math.floor(waitedSeconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function buildStuckItems(input: {
  workflow: WorkflowInfo;
  state: PipelineState;
  nodes: ConsoleNode[];
  evidence: EvidenceDetail[];
  now: number;
}): InboxStuck[] {
  const { workflow, state, nodes, evidence, now } = input;
  const stationsByKey = new Map(workflow.stations.map((station) => [station.status_key, station]));
  const kindLabel: Record<InboxStuck["kind"], string> = {
    dispatched_no_evidence: "已派发但长时间没有证据",
    evidence_pending: "证据已到但控制循环未处理",
    evidence_chain_invalid: "证据校验未通过",
  };
  const stuck: InboxStuck[] = [];
  for (const node of nodes) {
    if (node.status !== "running") continue;
    const rawNode = state.nodes?.[node.id];
    const issueId = str(rawNode?.issue_id, str(rawNode?.node_id, node.id));
    const ownIssue = state.issues?.[issueId];
    const lineage = resolveLineageIssue(state, node.id);
    const ownerIssue = lineage.issue ?? ownIssue;
    const ownerStatus = str(ownIssue?.status, str(ownerIssue?.status, node.issue_status));
    // Fix nodes carry their own Issue and station; the lineage root Issue can
    // already be done while the fix node is still waiting in an earlier station.
    const station =
      stationsByKey.get(node.station_key) ??
      stationsByKey.get(node.issue_status) ??
      stationsByKey.get(ownerStatus);
    if (!station || station.manual_gate) continue;
    const nodeEvidence = evidence
      .filter((item) => item.node_id === node.id && item.type !== "gate")
      .slice()
      .sort((left, right) => left.seq - right.seq || left.created_at.localeCompare(right.created_at));
    const latestEvidence = nodeEvidence[nodeEvidence.length - 1];
    const shapeError = nodeEvidence
      .map((item) => ({ item, error: evidenceShapeError(item) }))
      .find((entry) => entry.error);
    const since = shapeError
      ? shapeError.item.created_at
      : nodeEvidence.length > 0
        ? latestEvidence?.created_at ?? node.updated_at
        : node.dispatched_at || node.updated_at || ownerIssue?.updated_at || "";
    const sinceMs = Date.parse(since);
    if (Number.isNaN(sinceMs)) continue;
    const waitedSeconds = Math.max(0, Math.round((now - sinceMs) / 1000));
    if (waitedSeconds < STUCK_GRACE_SECONDS) continue;
    let kind: InboxStuck["kind"];
    let reason: string;
    let chainError: string | null = null;
    if (shapeError) {
      kind = "evidence_chain_invalid";
      chainError = shapeError.error;
      reason = `${kindLabel[kind]}：${shapeError.error}`;
    } else if (nodeEvidence.length === 0) {
      kind = "dispatched_no_evidence";
      reason = `节点已派发到「${station.name}」已等待 ${formatStuckWait(waitedSeconds)}仍未收到证据，控制循环不会自动重派。`;
    } else {
      kind = "evidence_pending";
      reason = `节点已有 ${nodeEvidence.length} 份证据，但已等待 ${formatStuckWait(waitedSeconds)}仍未被控制循环判门或推进。`;
    }
    const issue = state.issues?.[issueId] ?? ownerIssue;
    const originNode =
      node.kind === "fix" && node.fix_of
        ? nodes.find((candidate) => candidate.id === node.fix_of)
        : undefined;
    const originAttempt =
      originNode?.attempts.find((attempt) => attempt.fix_node_id === node.id) ??
      originNode?.attempts
        .slice()
        .reverse()
        .find((attempt) => attempt.verdict === "fail");
    stuck.push({
      id: `stuck:${node.id}`,
      run_id: str(state.run),
      kind,
      node_id: node.id,
      node_identifier: node.identifier || shortHash(node.id, 8),
      node_title: node.title,
      issue_id: str(issue?.id, issueId),
      issue_identifier: str(issue?.identifier, node.identifier),
      gate_name: `${stationGateName(workflow, station.status_key)} · 卡住`,
      station_key: station.status_key,
      station_name: station.name,
      status_key: str(issue?.status, node.issue_status) || station.status_key,
      issue_status: str(issue?.status, node.issue_status),
      reason,
      waiting_since: since,
      waited_seconds: waitedSeconds,
      evidence_count: nodeEvidence.length,
      chain_error: chainError,
      can_redispatch: true,
      can_takeover: true,
      can_terminate: true,
      node_kind: node.kind,
      node_station_key: node.station_key,
      node_station_name: node.station_name,
      dispatched_at: node.dispatched_at,
      origin_node_identifier: originNode?.identifier || null,
      origin_node_status_label: originNode?.status_label ?? null,
      origin_reason: originAttempt?.reason || null,
    });
  }
  return stuck.sort((left, right) => right.waited_seconds - left.waited_seconds);
}

function buildInbox(input: {
  workflow: WorkflowInfo;
  state: PipelineState;
  nodes: ConsoleNode[];
  evidence: EvidenceDetail[];
  escalations: StatePipelineEscalation[];
  now: number;
  assigneeNames?: AssigneeDirectory;
  directory?: ConsoleDirectory;
}): InboxSnapshot {
  const { workflow, state, nodes, evidence, escalations, now, assigneeNames, directory } = input;
  const wakeups = state.wakeups ?? {};
  const wakeupsByIssue = new Map<string, { at: string; issue_id: string; status_key: string }[]>();
  for (const wakeup of Object.values(wakeups)) {
    if (!wakeup || typeof wakeup !== "object") continue;
    const record = wakeup as { at?: string; issue_id?: string; status_key?: string };
    if (!record.issue_id) continue;
    const list = wakeupsByIssue.get(record.issue_id) ?? [];
    list.push({
      at: str(record.at),
      issue_id: record.issue_id,
      status_key: str(record.status_key),
    });
    wakeupsByIssue.set(record.issue_id, list);
  }
  const manualStations = new Map(
    workflow.stations.filter((station) => station.manual_gate).map((station) => [station.status_key, station]),
  );
  const stationsByKey = new Map(
    workflow.stations.map((station) => [station.status_key, station]),
  );
  const waitingSignoffs: InboxSignoff[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    if (node.status === "passed" || node.status === "cancelled") continue;
    if (seen.has(node.id)) continue;
    const nodeState = state.nodes?.[node.id];
    const issue = (nodeState ? state.issues?.[str(nodeState.issue_id)] : undefined) ?? state.issues?.[node.id];
    const issueWakeups = [
      ...(wakeupsByIssue.get(node.id) ?? []),
      ...(issue ? wakeupsByIssue.get(str(issue.id)) ?? [] : []),
    ];
    // Wakeup records are never removed from state, so an older manual-gate
    // wakeup outlives the sign-off it was created for. The issue's current
    // status is authoritative; a wakeup only applies when it matches it.
    let statusKey = node.issue_status || issueWakeups[issueWakeups.length - 1]?.status_key || "";
    let station = manualStations.get(statusKey);
    let currentStation: ConsoleStation | null = null;
    if (!station) {
      // Agent stations hand off by leaving the issue on the current status while
      // the following station is a manual gate. Once the current station's
      // required evidence is in and no gate has been recorded yet, surface the
      // sign-off so the manual gate can be operated without waiting for the
      // control loop to move the issue onto the gate status.
      if (node.status !== "running" || node.gate) continue;
      currentStation = stationsByKey.get(node.station_key) ?? null;
      if (!currentStation || currentStation.manual_gate) continue;
      const nextStation = currentStation.next_status_key
        ? stationsByKey.get(currentStation.next_status_key) ?? null
        : null;
      if (!nextStation?.manual_gate) continue;
      const nodeEvidence = evidence.filter((item) => item.node_id === node.id);
      const requiredEvidence = currentStation.evidence_required.filter(
        (item) => item === "implementation" || item === "review",
      );
      if (requiredEvidence.length === 0) continue;
      if (
        !requiredEvidence.every((required) =>
          nodeEvidence.some((item) => item.type === required),
        )
      ) {
        continue;
      }
      station = nextStation;
      statusKey = nextStation.status_key;
    }
    seen.add(node.id);
    const nodeEvidence = evidence.filter((item) => item.node_id === node.id);
    const gate = node.gate;
    let conditions: InboxSignoff["conditions"];
    if (gate) {
      conditions = gate.checks.map((check) => ({
        id: check.id,
        label: gateCheckLabel(check.id),
        detail: check.detail,
        checked: check.passed,
      }));
    } else if (currentStation) {
      conditions = currentStation.evidence_required
        .filter((required) => required === "implementation" || required === "review")
        .map((required) => {
          const submitted = nodeEvidence.some((item) => item.type === required);
          return {
            id: required,
            label: `必需证据 · ${required}`,
            detail: submitted ? "已提交" : "等待提交",
            checked: submitted,
          };
        });
    } else {
      conditions = station.evidence_required.map((required) => ({
        id: required,
        label: `必需证据 · ${required}`,
        detail: "等待提交证据",
        checked: false,
      }));
    }
    if (nodeEvidence.length > 0) {
      const verified = nodeEvidence.filter((item) => item.chain_ok).length;
      const total = nodeEvidence.length;
      const chainDetail = `${verified} / ${total} 份节点证据哈希链一致`;
      const existingChain = conditions.find((condition) => condition.id === "evidence_chain");
      if (existingChain) {
        const ruleWasSkipped = isSkippedGateRule(existingChain.detail);
        existingChain.checked = verified === total;
        existingChain.detail =
          verified === total
            ? ruleWasSkipped
              ? `${total} 份节点证据哈希链一致`
              : `门禁记录与 ${total} 份节点证据哈希链均一致`
            : chainDetail;
      } else {
        conditions.push({
          id: "evidence_chain",
          label: gateCheckLabel("evidence_chain"),
          detail: chainDetail,
          checked: verified === total,
        });
      }
    }
    const latestEvidence = nodeEvidence[nodeEvidence.length - 1];
    const wakeup = issueWakeups.find((record) => record.status_key === statusKey);
    const owner = resolveConsolePerson(issue?.assignee_id, issue?.assignee_type, assigneeNames, directory);
    const executor = resolveConsolePerson(
      station.handler_id,
      station.handler_type,
      assigneeNames,
      directory,
    );
    waitingSignoffs.push({
      id: `signoff:${node.id}:${statusKey}`,
      run_id: str(state.run),
      node_id: node.id,
      node_identifier: node.identifier || shortHash(node.id, 8),
      node_title: node.title,
      issue_id: str(issue?.id, node.id),
      issue_identifier: str(issue?.identifier, node.identifier),
      gate_name: stationGateName(workflow, station.status_key),
      station_key: station.status_key,
      status_key: statusKey,
      status_name: station.name,
      next_status_key: station.next_status_key ?? null,
      back_status_key: station.back_status_key ?? null,
      waiting_since:
        wakeup?.at || latestEvidence?.created_at || node.updated_at || node.dispatched_at || "",
      conditions,
      changed_files: changedFilesForEvidence(nodeEvidence),
      evidence_path: gate?.id ?? latestEvidence?.path ?? null,
      gate_hash: gate?.hash ?? null,
      ...(owner ? { owner } : {}),
      ...(executor ? { executor } : {}),
    });
  }

  const inboxEscalations: InboxEscalation[] = [];
  for (const escalation of escalations) {
    const nodeId = str(escalation.node_id);
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) continue;
    const issue = state.issues?.[nodeId];
    const lastAttempt = node.attempts[node.attempts.length - 1];
    const reason = str(escalation.reason) || node.gate?.reason || "超过最大重试次数";
    inboxEscalations.push({
      id: `escalation:${nodeId}`,
      run_id: str(state.run),
      node_id: nodeId,
      node_identifier: node.identifier || node.key || shortHash(nodeId, 8),
      node_title: node.title,
      issue_id: str(issue?.id, nodeId),
      issue_identifier: str(issue?.identifier, node.identifier),
      gate_name: `${stationGateName(workflow, node.station_key)} · 重试超限`,
      station_key: node.station_key,
      reason,
      waiting_since: str(escalation.at) || node.updated_at,
      max_retries: node.max_retries,
      attempts: node.attempts,
      evidence_path: lastAttempt?.evidence_path || node.gate?.id || null,
      gate_hash: node.gate?.hash ?? null,
    });
  }
  inboxEscalations.sort((a, b) => a.waiting_since.localeCompare(b.waiting_since));
  const stuck = buildStuckItems({ workflow, state, nodes, evidence, now });

  return { waiting_signoffs: waitingSignoffs, escalations: inboxEscalations, stuck };
}

const EVIDENCE_OUTPUT_SPECS: Record<string, { label: string; fields: string[]; format: string }> = {
  implementation: {
    label: "实现证据",
    fields: [
      "node_id",
      "author",
      "commit",
      "changed_files[]",
      "commands[{cmd, exit_code, stdout_hash, tail}]",
      "contract_refs[]",
    ],
    format: "evidence/<run-id>/<node-id>/<seq>.json · 只追加，带 prev_hash/hash 哈希链",
  },
  review: {
    label: "独立评审",
    fields: ["node_id", "reviewer", "author", "verdict(approve|reject)", "findings[]"],
    format: "evidence/<run-id>/<node-id>/<seq>.json · reviewer 不得等于 author",
  },
  gate: {
    label: "门禁报告",
    fields: ["node_id", "checks[{id, passed, detail}]", "verdict(pass|fail)", "evidence_hashes[]", "timestamp"],
    format: "evidence/<run-id>/<node-id>/<seq>.json · 逐项检查结果可展开",
  },
  merge: {
    label: "合并证据",
    fields: ["node_id", "merged_by", "strategy", "commit", "source_branch", "target_branch", "pr_url", "changed_files[]"],
    format: "evidence/<run-id>/<node-id>/<seq>.json · 记录合并策略与目标分支",
  },
};

const DEFAULT_PATH_ALLOWLIST: PathAllowlistInfo = {
  paths: [],
  status: "unavailable",
  note: "未读取到 .pipeline/config.yaml 的路径白名单",
};

function buildOutputRequirements(evidenceRequired: string[]): WorkPackageOutputRequirement[] {
  return evidenceRequired.map((type) => {
    const spec = EVIDENCE_OUTPUT_SPECS[type];
    return {
      type,
      label: spec?.label ?? type,
      fields: spec?.fields ?? [],
      format: spec?.format ?? "evidence/<run-id>/<node-id>/<seq>.json · 只追加哈希链",
    };
  });
}

function buildUpstream(
  node: ConsoleNode,
  nodes: ConsoleNode[],
  evidence: EvidenceDetail[],
): WorkPackageUpstream[] {
  return node.deps.map((depId) => {
    const dep = nodes.find((candidate) => candidate.id === depId);
    const depEvidence = evidence
      .filter((item) => item.node_id === depId)
      .sort((a, b) => a.seq - b.seq);
    return {
      node_id: depId,
      identifier: dep?.identifier || depId,
      title: dep?.title || "",
      status: dep?.status ?? "pending",
      status_label: dep?.status_label ?? "待开始",
      evidence_ids: depEvidence.map((item) => item.id),
      evidence_summary: depEvidence.slice(-3).map((item) => item.summary).filter(Boolean),
      contract_refs: [
        ...new Set(
          depEvidence
            .filter((item) => item.type === "implementation")
            .flatMap((item) => strArr(item.payload.contract_refs)),
        ),
      ],
    };
  });
}

function describeSignoff(
  node: ConsoleNode,
  station: ConsoleStation | undefined,
  inbox: InboxSnapshot,
  decisions: DecisionRecord[],
): Pick<WorkPackage, "manual_gate" | "signoff_actor" | "signoff_status" | "signoff_note"> {
  const handlerType = station?.handler_type ?? "none";
  const actor = station?.handler_id || (handlerType === "member" ? "人工签认人" : null) || null;
  if (!station?.manual_gate) {
    return { manual_gate: false, signoff_actor: null, signoff_status: "not_required", signoff_note: "该工位不设人工门禁。" };
  }
  const waiting = inbox.waiting_signoffs.find((item) => item.node_id === node.id);
  const decision = decisions.find(
    (item) => item.node_id === node.id && item.kind === "signoff",
  );
  if (node.status === "passed" || (decision && decision.status_to && node.issue_status === decision.status_to)) {
    return {
      manual_gate: true,
      signoff_actor: decision?.actor || actor,
      signoff_status: "signed",
      signoff_note: decision ? `${decision.actor} 已签认（${decision.choice_label || decision.choice}）` : "节点已通过门禁。",
    };
  }
  if (waiting) {
    return {
      manual_gate: true,
      signoff_actor: actor,
      signoff_status: "pending",
      signoff_note: `等待签认 · 门禁 ${waiting.gate_name} · 自 ${waiting.waiting_since || "—"} 起等待`,
    };
  }
  return {
    manual_gate: true,
    signoff_actor: actor,
    signoff_status: node.status === "pending" ? "pending" : "unknown",
    signoff_note: node.status === "pending" ? "尚未进入签认阶段" : "等待状态分支写入签认等待记录",
  };
}

function buildNextActions(input: {
  node: ConsoleNode;
  station: ConsoleStation | undefined;
  run: RunSummary;
  evidenceRequired: string[];
  signoff: Pick<WorkPackage, "manual_gate" | "signoff_actor" | "signoff_status" | "signoff_note">;
  gate: GateReport | null;
}): WorkPackageNextAction[] {
  const { node, station, run, evidenceRequired, signoff, gate } = input;
  const requiredText = evidenceRequired.length > 0 ? evidenceRequired.join("、") : "无";
  const nextKey = station?.next_status_key || "下一工位";
  if (node.status === "passed") {
    return [{ label: "查看后续工位", detail: `节点已通过，关注流转到 ${nextKey} 的后续节点` }];
  }
  if (signoff.manual_gate) {
    return [
      {
        label: signoff.signoff_status === "signed" ? "查看签认记录" : "等待人工签认",
        detail:
          signoff.signoff_status === "signed"
            ? signoff.signoff_note
            : `由 ${signoff.signoff_actor ?? "人工签认人"} 在「待我确认」签认；通过后流转到 ${nextKey}${station?.back_status_key ? `，退回时回到 ${station.back_status_key}` : ""}`,
      },
    ];
  }
  if (node.status === "failed" || node.status === "blocked") {
    const failedCheck = gate?.checks.find((check) => !check.passed);
    return [
      {
        label: "修复门禁未通过项后重新提测",
        detail: gate?.reason || failedCheck?.detail || "查看门禁报告逐项结果与修复提示",
      },
      { label: "补齐必需证据", detail: `必需证据：${requiredText}` },
    ];
  }
  if (node.status === "running") {
    return [
      {
        label: "执行工位并提交必需证据",
        detail: `提交 ${requiredText} 至 pipeline/state 分支 evidence/${run.id}/${node.id}/<seq>.json（只追加哈希链）`,
      },
    ];
  }
  if (node.status === "pending") {
    return [
      {
        label: "等待上游节点完成",
        detail: node.deps.length > 0 ? `上游节点：${node.deps.join("、")}` : "等待控制循环派发本工位",
      },
    ];
  }
  return [{ label: "查看节点详情", detail: `当前状态：${node.status_label}` }];
}

function buildWorkPackage(input: {
  node: ConsoleNode;
  workflow: WorkflowInfo;
  run: RunSummary;
  nodes: ConsoleNode[];
  evidence: EvidenceDetail[];
  inbox: InboxSnapshot;
  decisions: DecisionRecord[];
  pathAllowlist: PathAllowlistInfo;
}): WorkPackage {
  const { node, workflow, run, nodes, evidence, inbox, decisions, pathAllowlist } = input;
  const station = workflow.stations.find((item) => item.status_key === node.station_key);
  const evidenceRequired = station?.evidence_required ?? [];
  const signoff = describeSignoff(node, station, inbox, decisions);
  const acceptance = node.acs.length > 0 ? node.acs : run.acceptance;
  const goal = station?.instructions
    ? station.instructions
    : `在「${station?.name || node.station_name || node.station_key}」工位完成交付并提交${evidenceRequired.length > 0 ? ` ${evidenceRequired.join("、")} ` : ""}证据通过门禁`;
  const dataGaps: string[] = [];
  if (!station?.instructions) {
    dataGaps.push("工位 instructions 未结构化落入 pipeline/state 或 workflow.yaml，请以 Issue 派发评论为事实来源；工作包不编造说明正文。");
  }
  if (acceptance.length === 0) {
    dataGaps.push("状态分支未声明验收条目或契约引用，待实现证据提交后补充。");
  }
  if (!station?.evidence_format) {
    dataGaps.push("workflow.yaml 未提供该工位 evidence_format，输出要求按证据 schema 展示。");
  }
  if (pathAllowlist.status === "unavailable") {
    dataGaps.push(`允许路径白名单不可用：${pathAllowlist.note}`);
  }
  return {
    goal,
    goal_source: station?.instructions ? "workflow.yaml" : "workflow.yaml 工位名 + Issue 派发事实",
    acceptance,
    evidence_required: evidenceRequired,
    output_requirements: buildOutputRequirements(evidenceRequired),
    evidence_format: station?.evidence_format ?? null,
    upstream: buildUpstream(node, nodes, evidence),
    repo: run.repo,
    branch: run.branch,
    path_allowlist: pathAllowlist.paths,
    path_allowlist_status: pathAllowlist.status,
    path_allowlist_note: pathAllowlist.note,
    next_actions: buildNextActions({
      node,
      station,
      run,
      evidenceRequired,
      signoff,
      gate: node.gate,
    }),
    ...signoff,
    data_gaps: dataGaps,
  };
}

// Escalated runs still need a human decision, so their tasks stay visible.
const CLOSED_RUN_STATUSES = new Set<RunSummary["status"]>(["delivered", "cancelled"]);

function buildMyTasks(input: {
  runs: RunSummary[];
  nodes: ConsoleNode[];
  workflow: WorkflowInfo;
  inbox: InboxSnapshot;
  evidence: EvidenceDetail[];
  assigneeNames?: AssigneeDirectory;
  stationDispatchTimes?: Record<string, Record<string, string>>;
  now: number;
}): MyTaskItem[] {
  const { runs, nodes, workflow, inbox, evidence, assigneeNames, stationDispatchTimes, now } = input;
  const items: MyTaskItem[] = [];
  for (const run of runs) {
    if (CLOSED_RUN_STATUSES.has(run.status)) continue;
    for (const nodeId of run.node_ids) {
      const node = nodes.find((candidate) => candidate.id === nodeId);
      if (!node) continue;
      if (node.status === "passed" || node.status === "cancelled") continue;
      const station = workflow.stations.find((item) => item.status_key === node.station_key);
      const waiting = inbox.waiting_signoffs.find((item) => item.node_id === node.id);
      const handlerType = station?.handler_type ?? "none";
      const assignee =
        node.assignee ||
        (handlerType === "member" ? station?.handler_id : undefined) ||
        station?.handler_id ||
        "";
      const assigneeType: MyTaskItem["assignee_type"] = assignee
        ? handlerType === "member"
          ? "member"
          : "agent"
        : "unassigned";
      const assigneeLabel = resolveTaskAssignee(assignee, assigneeType, assigneeNames);
      const stationDispatchedAt =
        stationDispatchTimes?.[run.id]?.[`${node.id}|${node.station_key}`] || null;
      const waitingSince =
        waiting?.waiting_since || stationDispatchedAt || node.dispatched_at || node.updated_at || null;
      const waitingMs = waitingSince ? Date.parse(waitingSince) : Number.NaN;
      const waitingSeconds = Number.isFinite(waitingMs)
        ? Math.max(0, Math.round((now - waitingMs) / 1000))
        : null;
      const lastAttempt = node.attempts[node.attempts.length - 1];
      const failureReason =
        (node.gate && node.gate.verdict !== "pass" ? node.gate.reason : "") ||
        (lastAttempt && lastAttempt.verdict !== "pass" ? lastAttempt.reason : "") ||
        "";
      const stationLabel = node.station_name || node.station_key || "当前工位";
      const reason = waiting
        ? `等待 ${waiting.gate_name} 人工签认`
        : failureReason ||
          (node.status === "running"
            ? `${assigneeLabel} 正在「${stationLabel}」工位处理，等待提交证据`
            : node.status === "pending"
              ? "等待上游依赖或控制循环派发"
              : run.status_reason || "无阻塞原因");
      const nextAction = node.work_package?.next_actions[0];
      const actionKind: MyTaskItem["action_kind"] = waiting
        ? "signoff"
        : node.status === "failed" || node.status === "blocked"
          ? "fix"
          : node.status === "running"
            ? "execute"
            : "wait";
      const nodeEvidence = evidence.filter((item) => item.node_id === node.id);
      items.push({
        id: `${run.id}:${node.id}`,
        run_id: run.id,
        node_id: node.id,
        issue_id: run.root_issue.id,
        issue_identifier: node.identifier || run.root_issue.identifier || node.key,
        issue_title: node.title || run.root_issue.title || run.title,
        issue_status: node.issue_status || run.root_issue.status,
        station_key: node.station_key,
        station_name: node.station_name,
        status: node.status,
        status_label: node.status_label,
        assignee: assigneeLabel,
        assignee_type: assigneeType,
        waiting_since: waitingSince,
        waiting_seconds: waitingSeconds,
        reason,
        next_action: nextAction?.label ?? (waiting ? "等待人工签认" : "推进工位"),
        next_action_detail:
          nextAction?.detail ?? `已归档 ${nodeEvidence.length} 条证据，查看工位工作包与下一步动作。`,
        action_kind: actionKind,
        manual_gate: station?.manual_gate === true,
      });
    }
  }
  return items.sort(
    (left, right) =>
      (right.waiting_seconds ?? -1) - (left.waiting_seconds ?? -1) ||
      left.issue_identifier.localeCompare(right.issue_identifier) ||
      left.id.localeCompare(right.id),
  );
}

export function normalizeSnapshot(input: SnapshotInput): ConsoleSnapshot {
  const { state, workflowYaml, evidence, fileTimes = {}, source, facts } = input;
  const assigneeNames = input.assigneeNames;
  const directory =
    input.directory ??
    (assigneeNames && Object.keys(assigneeNames).length > 0
      ? {
          members: Object.entries(assigneeNames)
            .filter(([id]) => !KNOWN_AGENTS[id])
            .map(([id, name]) => ({ id, name })),
          agents: Object.entries(assigneeNames)
            .filter(([id]) => Boolean(KNOWN_AGENTS[id]))
            .map(([id, name]) => ({ id, name })),
        }
      : undefined);
  const now = input.now ?? Date.now();
  const fallbackWorkflow = parseWorkflowYaml(workflowYaml);
  const workflow: WorkflowInfo = fallbackWorkflow ?? {
    id: "",
    name: str(state.workflow, "线性研发流水线"),
    project: str(state.project, "流水线定制"),
    merge_strategy: "squash",
    stations: [],
  };
  workflow.merge_strategy = "squash";
  const parsedEvidence = parseEvidencePaths(evidence);
  const analysis = analyzeEvidence(parsedEvidence, state, fileTimes);
  const gateReports = buildGateReports(analysis, parsedEvidence);
  const nodeMap = state.nodes ?? {};
  const runId = str(state.run, str(state.root_issue, "run"));
  const decisions = collectDecisions(input.decisions, runId);
  const terminatedNodeIds = terminatedNodeIdsFor(decisions);
  const runTerminated = terminatedNodeIds.size > 0;
  const escalations = (state.escalations ?? []).filter(
    (escalation) => !terminatedNodeIds.has(str(escalation.node_id)),
  );
  const escalatedIds = new Set(escalations.map((escalation) => str(escalation.node_id)).filter(Boolean));

  const nodes: ConsoleNode[] = Object.entries(nodeMap)
    .map(([nodeId, node]) => {
      const issue = issueForNode(state, node);
      const nodeEvidence = analysis.list.filter((item) => item.node_id === nodeId);
      const gate = deriveGateForNode(gateReports, nodeId);
      return buildNodeFacts(
        nodeId,
        node,
        issue,
        nodeEvidence,
        gate,
        workflow,
        escalatedIds,
        nodeMap,
        terminatedNodeIds.has(nodeId),
        assigneeNames,
      );
    })
    .sort((a, b) => a.identifier.localeCompare(b.identifier) || a.id.localeCompare(b.id));

  const edges = buildEdges(nodes);
  const rawInbox = buildInbox({
    workflow,
    state,
    nodes,
    evidence: analysis.list,
    escalations,
    now,
    assigneeNames,
    directory,
  });
  const pendingSignoffKeys = new Set(rawInbox.waiting_signoffs.map((item) => item.station_key));
  const runStatus = deriveRunStatus(
    state,
    nodes,
    escalations,
    rawInbox.waiting_signoffs.length > 0,
    runTerminated,
  );
  const { stations, stationIndex } = buildStationsProgress(
    workflow,
    nodes,
    runStatus.status,
    pendingSignoffKeys,
  );
  const rootIssueRaw = state.issues?.[str(state.root_issue)];
  const rootIssue: IssueRef = {
    ...issueRef(rootIssueRaw, str(state.root_issue), assigneeNames),
    title: facts?.issueTitle || str(rootIssueRaw?.title),
    status: facts?.issueStatus || str(rootIssueRaw?.status),
  };
  const createdAt = str(state.created_at);
  const updatedAt = str(state.updated_at, str(state.last_sync_at));
  const createdMs = Date.parse(createdAt);
  const updatedMs = Date.parse(updatedAt);
  const durationSeconds =
    Number.isFinite(createdMs) && Number.isFinite(updatedMs)
      ? Math.max(0, Math.round((updatedMs - createdMs) / 1000))
      : null;
  const run: RunSummary = {
    id: runId,
    title: rootIssue.title || str(state.run, "流水线运行"),
    root_issue: rootIssue,
    project: str(state.project),
    workflow: str(state.workflow, workflow.name),
    repo: source.repo,
    branch: `pipeline/${runId}`,
    merge_strategy: "squash",
    status: runStatus.status,
    status_reason: runStatus.status_reason,
    created_at: createdAt,
    updated_at: updatedAt,
    duration_seconds: durationSeconds,
    initiator: facts?.initiator || "—",
    station_index: stationIndex,
    stations,
    node_ids: nodes.map((node) => node.id),
    evidence_ids: analysis.list.map((item) => item.id),
    rework_count: gateReports.filter((report) => report.verdict === "fail").length,
    retry_count: nodes.reduce((max, node) => Math.max(max, node.retries), 0),
    retry_limit_exceeded: runStatus.retry_limit_exceeded,
    acceptance: facts?.acceptance ?? collectAcceptance(state, analysis.list),
    metrics: {
      total_nodes: nodes.length,
      done_nodes: nodes.filter((node) => node.status === "passed").length,
      active_nodes: nodes.filter((node) => node.status === "running").length,
      failed_nodes: nodes.filter((node) => node.status === "failed" || node.status === "blocked").length,
      attempts: nodes.reduce((sum, node) => sum + node.attempts.length, 0),
    },
  };
  const inbox: InboxSnapshot = {
    ...rawInbox,
    stuck: (rawInbox.stuck ?? []).map((item) => ({
      ...item,
      run_status: run.status,
      run_status_reason: run.status_reason,
    })),
  };

  const timeline = buildTimeline(parsedEvidence, analysis, state, nodes, nodeMap, runId, gateReports);
  const pathAllowlist = input.pathAllowlist ?? DEFAULT_PATH_ALLOWLIST;
  const nodesWithWorkPackages: ConsoleNode[] = nodes.map((node) => ({
    ...node,
    work_package: buildWorkPackage({
      node,
      workflow,
      run,
      nodes,
      evidence: analysis.list,
      inbox,
      decisions,
      pathAllowlist,
    }),
  }));
  const stationDispatchTimes = collectStationDispatchTimes(state);
  const myTasks = buildMyTasks({
    runs: [run],
    nodes: nodesWithWorkPackages,
    workflow,
    inbox,
    evidence: analysis.list,
    assigneeNames: input.assigneeNames,
    stationDispatchTimes: { [runId]: stationDispatchTimes },
    now,
  });
  const metrics = computeMetrics(
    run,
    analysis.list,
    gateReports,
    escalations,
    now,
    inbox.stuck?.length ?? 0,
  );
  const loopStatus: ConsoleSnapshot["health"]["control_loop"] =
    runStatus.status === "escalated" || runStatus.status === "waiting_confirmation"
      ? "waiting"
      : "running";
  const health: ConsoleSnapshot["health"] = {
    status_branch_present: true,
    workflow_loaded: Boolean(fallbackWorkflow),
    last_sync_at: state.last_sync_at ?? null,
    control_loop: loopStatus,
    control_loop_label: loopStatus === "waiting" ? "等待人工决策" : "运行正常",
    hash_chain_ok: analysis.chainOk,
    hash_chain_verified: analysis.verified,
    hash_chain_total: analysis.list.length,
    unresolved_escalations: escalations.length,
    drift_count: arr(state.drift).length,
  };

  return {
    version: 1,
      source: {
        ...source,
        state_branch_updated_at: source.state_branch_updated_at ?? null,
        revision_short: shortHash(source.revision),
      },
      ...(directory ? { directory } : {}),
    workflow,
    runs: [run],
    nodes: nodesWithWorkPackages,
    edges,
    evidence: analysis.list,
    gate_reports: gateReports,
    timeline,
    metrics,
    health,
    decisions,
    inbox,
    my_tasks: myTasks,
  };
}

export interface RunSnapshotInput {
  state: PipelineState;
  evidence: Record<string, unknown>;
  decisions?: Record<string, unknown>;
  fileTimes?: Record<string, string>;
}

export interface MultiSnapshotInput {
  runs: RunSnapshotInput[];
  runTitles?: Record<string, string>;
  workflowYaml: string | null;
  decisions?: Record<string, unknown>;
  fileTimes?: Record<string, string>;
  source: SnapshotInput["source"];
  facts?: SnapshotInput["facts"];
  pathAllowlist?: PathAllowlistInfo | null;
  assigneeNames?: AssigneeDirectory;
  directory?: ConsoleDirectory;
  now?: number;
}

const EXCLUDED_DEV_RUN_PREFIX = "run-01a292df-";

function filterDecisionsForRun(
  all: Record<string, unknown> | undefined,
  own: Record<string, unknown> | undefined,
  runId: string,
  index: number,
): Record<string, unknown> {
  if (own) return own;
  if (!all) return {};
  const result: Record<string, unknown> = {};
  for (const [path, raw] of Object.entries(all)) {
    const recordRun =
      isRecord(raw) && typeof raw.run_id === "string" && raw.run_id ? raw.run_id : null;
    if (recordRun ? recordRun === runId : index === 0) result[path] = raw;
  }
  return result;
}

function qualifySnapshotIds(
  single: ConsoleSnapshot,
  runId: string,
  duplicateIds: Set<string>,
): ConsoleSnapshot {
  if (duplicateIds.size === 0) return single;
  const mapId = (id: string): string => (duplicateIds.has(id) ? `${runId}::${id}` : id);
  const run = single.runs[0];
  const nodes = single.nodes.map((node) => ({
    ...node,
    id: mapId(node.id),
    fix_of: node.fix_of ? mapId(node.fix_of) : null,
    fix_node_ids: node.fix_node_ids.map(mapId),
    attempts: node.attempts.map((attempt) => ({
      ...attempt,
      fix_node_id: attempt.fix_node_id ? mapId(attempt.fix_node_id) : null,
    })),
    work_package: node.work_package
      ? {
          ...node.work_package,
          upstream: node.work_package.upstream.map((item) => ({
            ...item,
            node_id: mapId(item.node_id),
          })),
        }
      : null,
  }));
  const edges = single.edges.map((edge) => ({
    ...edge,
    id: `${runId}:${edge.id}`,
    from: mapId(edge.from),
    to: mapId(edge.to),
  }));
  const evidence = single.evidence.map((item) => ({ ...item, node_id: mapId(item.node_id) }));
  const gateReports = single.gate_reports.map((report) => ({
    ...report,
    node_id: mapId(report.node_id),
  }));
  const timeline = single.timeline.map((item) => ({
    ...item,
    id: `${runId}:${item.id}`,
    node_id: item.node_id ? mapId(item.node_id) : null,
  }));
  const decisions = single.decisions.map((decision) => ({
    ...decision,
    node_id: mapId(decision.node_id),
  }));
  const inbox = {
    waiting_signoffs: single.inbox.waiting_signoffs.map((item) => ({
      ...item,
      id: `${runId}:${item.id}`,
      run_id: runId,
      node_id: mapId(item.node_id),
    })),
    escalations: single.inbox.escalations.map((item) => ({
      ...item,
      id: `${runId}:${item.id}`,
      run_id: runId,
      node_id: mapId(item.node_id),
    })),
    stuck: (single.inbox.stuck ?? []).map((item) => ({
      ...item,
      id: `${runId}:${item.id}`,
      run_id: runId,
      node_id: mapId(item.node_id),
    })),
  };
  return {
    ...single,
    ...(run
      ? { runs: [{ ...run, node_ids: run.node_ids.map(mapId) }] }
      : {}),
    nodes,
    edges,
    evidence,
    gate_reports: gateReports,
    timeline,
    decisions,
    inbox,
  };
}

function aggregateRunMetrics(
  runs: readonly RunSummary[],
  singletons: readonly ConsoleSnapshot[],
  states: readonly PipelineState[],
  now: number,
): ConsoleSnapshot["metrics"] {
  const passRate: PassRate7d = { first_pass: 0, rework_pass: 0, manual: 0, failed: 0 };
  for (const single of singletons) {
    passRate.first_pass += single.metrics.pass_rate_7d.first_pass;
    passRate.rework_pass += single.metrics.pass_rate_7d.rework_pass;
    passRate.manual += single.metrics.pass_rate_7d.manual;
    passRate.failed += single.metrics.pass_rate_7d.failed;
  }
  const totalGates = passRate.first_pass + passRate.rework_pass + passRate.failed;
  const runsWithStuck = new Set(
    singletons
      .filter((single) => (single.inbox.stuck?.length ?? 0) > 0)
      .map((single) => single.runs[0]?.id)
      .filter((id): id is string => Boolean(id)),
  );
  const deliveredRuns = runs.filter((run) => run.status === "delivered");
  const durationSource = deliveredRuns.length > 0 ? deliveredRuns : runs;
  const durations = durationSource
    .map((run) => run.duration_seconds)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  const avgDelivery =
    durations.length > 0 ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null;
  const waitCandidates = states.flatMap((state) =>
    arr(state.escalations)
      .map((escalation) => (isRecord(escalation) ? Date.parse(str(escalation.at)) : Number.NaN))
      .filter((time) => Number.isFinite(time)),
  );
  const avgWait =
    waitCandidates.length > 0
      ? waitCandidates.reduce(
          (sum, time) => sum + Math.max(0, Math.round((now - time) / 1000)),
          0,
        ) / waitCandidates.length
      : null;
  return {
    active_runs: runs.filter(
      (run) => run.status === "in_progress" || run.status === "waiting_confirmation",
    ).length,
    waiting_confirmation: runs.filter(
      (run) =>
        run.status === "waiting_confirmation" ||
        run.status === "escalated" ||
        runsWithStuck.has(run.id),
    ).length,
    avg_wait_seconds: avgWait,
    delivered_this_week: deliveredRuns.length,
    auto_pass_rate: totalGates > 0 ? Math.round((passRate.first_pass / totalGates) * 100) : null,
    avg_delivery_seconds: avgDelivery,
    rework_rate: totalGates > 0 ? Math.round((passRate.failed / totalGates) * 100) : null,
    pass_rate_7d: passRate,
  };
}

function aggregateRunHealth(
  singletons: readonly ConsoleSnapshot[],
  states: readonly PipelineState[],
  runs: readonly RunSummary[],
): ConsoleSnapshot["health"] {
  const syncTimes = states
    .map((state) => (typeof state.last_sync_at === "string" ? state.last_sync_at : null))
    .filter((value): value is string => Boolean(value))
    .sort();
  const waiting = runs.some(
    (run) => run.status === "escalated" || run.status === "waiting_confirmation",
  );
  return {
    status_branch_present: true,
    workflow_loaded: singletons[0]?.health.workflow_loaded ?? false,
    last_sync_at: syncTimes[syncTimes.length - 1] ?? null,
    control_loop: waiting ? "waiting" : "running",
    control_loop_label: waiting ? "等待人工决策" : "运行正常",
    hash_chain_ok: singletons.every((single) => single.health.hash_chain_ok),
    hash_chain_verified: singletons.reduce(
      (sum, single) => sum + single.health.hash_chain_verified,
      0,
    ),
    hash_chain_total: singletons.reduce((sum, single) => sum + single.health.hash_chain_total, 0),
    unresolved_escalations: singletons.reduce(
      (sum, single) => sum + single.health.unresolved_escalations,
      0,
    ),
    drift_count: states.reduce((sum, state) => sum + arr(state.drift).length, 0),
  };
}

function applyRunTitle(snapshot: ConsoleSnapshot, title: string | undefined): ConsoleSnapshot {
  const run = snapshot.runs[0];
  if (!title || !run || (run.title && run.title !== run.id)) return snapshot;
  return { ...snapshot, runs: [{ ...run, title }] };
}

export function normalizeRunsSnapshot(input: MultiSnapshotInput): ConsoleSnapshot {
  const filteredInputs = input.runs.filter(
    (runInput) => !runInput.state.run?.startsWith(EXCLUDED_DEV_RUN_PREFIX),
  );
  if (filteredInputs.length === 1) {
    const only = filteredInputs[0]!;
    const decisions = only.decisions ?? input.decisions;
    const fileTimes = only.fileTimes ?? input.fileTimes;
    const snapshot = normalizeSnapshot({
      state: only.state,
      workflowYaml: input.workflowYaml,
      evidence: only.evidence,
      ...(decisions ? { decisions } : {}),
      ...(fileTimes ? { fileTimes } : {}),
      ...(input.pathAllowlist ? { pathAllowlist: input.pathAllowlist } : {}),
      source: input.source,
      ...(input.facts ? { facts: input.facts } : {}),
      ...(input.assigneeNames ? { assigneeNames: input.assigneeNames } : {}),
      ...(input.directory ? { directory: input.directory } : {}),
      ...(input.now !== undefined ? { now: input.now } : {}),
    });
    return applyRunTitle(
      snapshot,
      only.state.run ? input.runTitles?.[only.state.run] : undefined,
    );
  }
  if (filteredInputs.length === 0) {
    const workflow = parseWorkflowYaml(input.workflowYaml);
    const base = emptySnapshot();
    return {
      ...base,
      source: {
        ...input.source,
        state_branch_updated_at: input.source.state_branch_updated_at ?? null,
        revision_short: shortHash(input.source.revision),
      },
      workflow: workflow ?? base.workflow,
      health: {
        ...base.health,
        status_branch_present: true,
        workflow_loaded: Boolean(workflow),
        control_loop: "error",
        control_loop_label: "暂无运行",
      },
    };
  }

  const singles = filteredInputs.map((runInput, index) => {
    const decisions = filterDecisionsForRun(
      input.decisions,
      runInput.decisions,
      runInput.state.run ?? "",
      index,
    );
    const fileTimes = runInput.fileTimes ?? input.fileTimes;
    const snapshot = normalizeSnapshot({
      state: runInput.state,
      workflowYaml: input.workflowYaml,
      evidence: runInput.evidence,
      decisions,
      ...(fileTimes ? { fileTimes } : {}),
      ...(input.pathAllowlist ? { pathAllowlist: input.pathAllowlist } : {}),
      source: input.source,
      ...(input.facts ? { facts: input.facts } : {}),
      ...(input.assigneeNames ? { assigneeNames: input.assigneeNames } : {}),
      ...(input.directory ? { directory: input.directory } : {}),
      ...(input.now !== undefined ? { now: input.now } : {}),
    });
    return { runId: runInput.state.run ?? runInput.state.root_issue ?? "run", snapshot };
  });

  const nodeCounts = new Map<string, number>();
  for (const single of singles) {
    for (const node of single.snapshot.nodes) {
      nodeCounts.set(node.id, (nodeCounts.get(node.id) ?? 0) + 1);
    }
  }
  const duplicateIds = new Set(
    [...nodeCounts.entries()].filter(([, count]) => count > 1).map(([id]) => id),
  );
  const entries = singles
    .map((single) => {
      const snapshot = applyRunTitle(
        qualifySnapshotIds(single.snapshot, single.runId, duplicateIds),
        input.runTitles?.[single.runId],
      );
      return { run: snapshot.runs[0], snapshot };
    })
    .filter((entry): entry is { run: RunSummary; snapshot: ConsoleSnapshot } => Boolean(entry.run))
    .sort(
      (left, right) =>
        right.run.updated_at.localeCompare(left.run.updated_at) ||
        left.run.id.localeCompare(right.run.id),
    );

  const runs = entries.map((entry) => entry.run);
  const snapshots = entries.map((entry) => entry.snapshot);
  const states = filteredInputs.map((runInput) => runInput.state);
  const gateReports = snapshots
    .flatMap((snapshot) => snapshot.gate_reports)
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  const timeline = snapshots
    .flatMap((snapshot) => snapshot.timeline)
    .sort((left, right) => right.at.localeCompare(left.at))
    .slice(0, 120);
  const decisions = snapshots
    .flatMap((snapshot) => snapshot.decisions)
    .sort((left, right) => right.at.localeCompare(left.at) || left.id.localeCompare(right.id));
  const waitingSignoffs = snapshots
    .flatMap((snapshot) => snapshot.inbox.waiting_signoffs)
    .sort((left, right) => left.waiting_since.localeCompare(right.waiting_since));
  const escalations = snapshots
    .flatMap((snapshot) => snapshot.inbox.escalations)
    .sort((left, right) => left.waiting_since.localeCompare(right.waiting_since));
  const stuck = snapshots
    .flatMap((snapshot) => snapshot.inbox.stuck ?? [])
    .sort((left, right) => right.waited_seconds - left.waited_seconds);
  const firstWorkflow = snapshots[0]?.workflow ?? {
    id: "",
    name: "",
    project: "",
    merge_strategy: "squash",
    stations: [],
  };

  const allNodes = snapshots.flatMap((snapshot) => snapshot.nodes);
  const allEvidence = snapshots.flatMap((snapshot) => snapshot.evidence);
  const stationDispatchTimes: Record<string, Record<string, string>> = {};
  for (const runInput of filteredInputs) {
    const stateRunId = str(runInput.state.run, str(runInput.state.root_issue, "run"));
    stationDispatchTimes[stateRunId] = collectStationDispatchTimes(runInput.state);
  }
  const myTasks = buildMyTasks({
    runs,
    nodes: allNodes,
    workflow: firstWorkflow,
    inbox: { waiting_signoffs: waitingSignoffs, escalations, stuck },
    evidence: allEvidence,
    assigneeNames: input.assigneeNames,
    stationDispatchTimes,
    now: input.now ?? Date.now(),
  });

  return {
    version: 1,
    source: {
      ...input.source,
      state_branch_updated_at: input.source.state_branch_updated_at ?? null,
      revision_short: shortHash(input.source.revision),
    },
    workflow: firstWorkflow,
    runs,
    nodes: allNodes,
    edges: snapshots.flatMap((snapshot) => snapshot.edges),
    evidence: allEvidence,
    gate_reports: gateReports,
    timeline,
    metrics: aggregateRunMetrics(runs, snapshots, states, input.now ?? Date.now()),
    health: aggregateRunHealth(snapshots, states, runs),
    decisions,
    inbox: { waiting_signoffs: waitingSignoffs, escalations, stuck },
    my_tasks: myTasks,
    ...(input.directory ? { directory: input.directory } : {}),
  };
}

export function emptySnapshot(): ConsoleSnapshot {
  return {
    version: 1,
    source: {
      mode: "live",
      repo: "",
      state_branch: "pipeline/state",
      revision: "",
      revision_short: "",
      synced_at: null,
      state_branch_updated_at: null,
      generated_at: new Date(0).toISOString(),
      workflow_file: "pipeline/workflow.yaml",
    },
    workflow: { id: "", name: "", project: "", merge_strategy: "squash", stations: [] },
    runs: [],
    nodes: [],
    edges: [],
    evidence: [],
    gate_reports: [],
    timeline: [],
    metrics: {
      active_runs: 0,
      waiting_confirmation: 0,
      avg_wait_seconds: null,
      delivered_this_week: 0,
      auto_pass_rate: null,
      avg_delivery_seconds: null,
      rework_rate: null,
      pass_rate_7d: { first_pass: 0, rework_pass: 0, manual: 0, failed: 0 },
    },
    health: {
      status_branch_present: false,
      workflow_loaded: false,
      last_sync_at: null,
      control_loop: "error",
      control_loop_label: "未连接",
      hash_chain_ok: true,
      hash_chain_verified: 0,
      hash_chain_total: 0,
      unresolved_escalations: 0,
      drift_count: 0,
    },
    decisions: [],
    inbox: { waiting_signoffs: [], escalations: [], stuck: [] },
    my_tasks: [],
  };
}
