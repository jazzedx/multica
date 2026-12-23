/**
 * FlowPilot console snapshot contract and pure view-model helpers.
 *
 * The server normalizes the read-only `pipeline/state` branch into this shape;
 * the demo fixture uses the same normalizer from bundled `run-m1-196` evidence.
 * Parsing is defensive so an older server or a partial payload degrades to an
 * explicit unavailable state instead of a blank page.
 */

export type RunStatus =
  | "in_progress"
  | "waiting_confirmation"
  | "escalated"
  | "delivered"
  | "cancelled";

export type NodeStatus =
  | "passed"
  | "failed"
  | "blocked"
  | "running"
  | "pending"
  | "cancelled";

export type EvidenceType = "implementation" | "review" | "gate" | "merge";
export type StationState = "done" | "current" | "wait" | "fail" | "pending";
export type Tone = "green" | "red" | "amber" | "indigo" | "purple" | "gray";

export interface ConsoleStation {
  status_key: string;
  name: string;
  handler_type: string;
  handler_id?: string;
  manual_gate: boolean;
  next_status_key?: string;
  back_status_key?: string;
  evidence_required: string[];
  evidence_format?: string;
  instructions?: string;
}

export interface WorkflowInfo {
  id: string;
  name: string;
  project: string;
  merge_strategy: string;
  stations: ConsoleStation[];
}

export interface ConsoleSource {
  mode: "live" | "demo";
  repo: string;
  state_branch: string;
  revision: string;
  revision_short: string;
  synced_at: string | null;
  state_branch_updated_at: string | null;
  generated_at: string;
  workflow_file: string;
}

export interface IssueRef {
  id: string;
  identifier: string;
  title: string;
  status: string;
  assignee: string | null;
  assignee_id?: string | null;
  assignee_type?: "member" | "agent" | "unassigned";
  updated_at: string | null;
}

export interface StationProgress {
  status_key: string;
  name: string;
  state: StationState;
  gate: string;
  detail: string;
}

export interface RunSummary {
  id: string;
  title: string;
  root_issue: IssueRef;
  project: string;
  workflow: string;
  repo: string;
  branch: string;
  merge_strategy: string;
  status: RunStatus;
  status_reason: string;
  created_at: string;
  updated_at: string;
  duration_seconds: number | null;
  initiator: string;
  station_index: number;
  stations: StationProgress[];
  node_ids: string[];
  evidence_ids: string[];
  rework_count: number;
  retry_count: number;
  retry_limit_exceeded: boolean;
  acceptance: string[];
  metrics: {
    total_nodes: number;
    done_nodes: number;
    active_nodes: number;
    failed_nodes: number;
    attempts: number;
  };
}

export interface GateCheck {
  id: string;
  passed: boolean;
  detail: string;
}

export interface GateFinding {
  id?: string;
  severity: string;
  message: string;
  file?: string;
  line?: number;
}

export interface AttemptSummary {
  attempt: number;
  verdict: string;
  reason: string;
  evidence_path: string;
  evidence_id: string;
  fix_node_id: string | null;
  at: string;
}

export interface GateReport {
  id: string;
  node_id: string;
  verdict: "pass" | "fail";
  checks: GateCheck[];
  evidence_hashes: string[];
  timestamp: string;
  hash: string;
  reason: string;
  findings: GateFinding[];
}

export interface NodeCheck {
  label: string;
  ok: boolean | null;
  detail: string;
}

export interface WorkPackageUpstream {
  node_id: string;
  identifier: string;
  title: string;
  status: NodeStatus;
  status_label: string;
  evidence_ids: string[];
  evidence_summary: string[];
  contract_refs: string[];
}

export interface WorkPackageOutputRequirement {
  type: EvidenceType | string;
  label: string;
  fields: string[];
  format: string;
}

export interface WorkPackageNextAction {
  label: string;
  detail: string;
  command?: string;
}

export interface WorkPackage {
  goal: string;
  goal_source: string;
  acceptance: string[];
  evidence_required: string[];
  output_requirements: WorkPackageOutputRequirement[];
  evidence_format: string | null;
  upstream: WorkPackageUpstream[];
  repo: string;
  branch: string;
  path_allowlist: string[];
  path_allowlist_status: "configured" | "default" | "unavailable";
  path_allowlist_note: string;
  next_actions: WorkPackageNextAction[];
  manual_gate: boolean;
  signoff_actor: string | null;
  signoff_status: "not_required" | "pending" | "signed" | "unknown";
  signoff_note: string;
  data_gaps: string[];
}

export type MyTaskActionKind = "signoff" | "execute" | "fix" | "wait";

export interface MyTaskItem {
  id: string;
  run_id: string;
  node_id: string;
  issue_id: string;
  issue_identifier: string;
  issue_title: string;
  issue_status: string;
  station_key: string;
  station_name: string;
  status: NodeStatus;
  status_label: string;
  assignee: string;
  assignee_type: "member" | "agent" | "unassigned";
  waiting_since: string | null;
  waiting_seconds: number | null;
  reason: string;
  next_action: string;
  next_action_detail: string;
  action_kind: MyTaskActionKind;
  manual_gate: boolean;
}

export interface ConsoleNode {
  id: string;
  key: string;
  identifier: string;
  title: string;
  kind: "task" | "fix";
  fix_of: string | null;
  status: NodeStatus;
  status_label: string;
  station_key: string;
  station_name: string;
  issue_status: string;
  assignee: string | null;
  deps: string[];
  fix_node_ids: string[];
  retries: number;
  max_retries: number;
  attempts: AttemptSummary[];
  evidence_ids: string[];
  gate: GateReport | null;
  checks: NodeCheck[];
  findings: GateFinding[];
  merge_commit: string | null;
  merge_pr_url: string | null;
  dispatched_at: string | null;
  updated_at: string;
  acs: string[];
  work_package: WorkPackage | null;
}

export interface ConsoleEdge {
  id: string;
  from: string;
  to: string;
  kind: "dep" | "rework";
  state: "done" | "active" | "pending" | "rework";
}

export interface EvidenceFact {
  label: string;
  value: string;
}

export interface EvidenceDetail {
  id: string;
  seq: number;
  type: EvidenceType;
  type_label: string;
  node_id: string;
  node_identifier: string;
  run_id: string;
  verdict: string;
  status_label: string;
  tone: Tone;
  hash: string;
  prev_hash: string;
  chain_ok: boolean;
  chain_error: string | null;
  created_at: string;
  path: string;
  summary: string;
  facts: EvidenceFact[];
  payload: Record<string, unknown>;
}

export interface ConsoleTimelineItem {
  id: string;
  at: string;
  tone: Tone;
  title: string;
  detail: string;
  run_id: string;
  node_id: string | null;
  evidence_id: string | null;
}

export interface PassRate7d {
  first_pass: number;
  rework_pass: number;
  manual: number;
  failed: number;
}

export interface ConsoleMetrics {
  active_runs: number;
  waiting_confirmation: number;
  avg_wait_seconds: number | null;
  delivered_this_week: number;
  auto_pass_rate: number | null;
  avg_delivery_seconds: number | null;
  rework_rate: number | null;
  pass_rate_7d: PassRate7d;
}

export interface ConsoleHealth {
  status_branch_present: boolean;
  workflow_loaded: boolean;
  last_sync_at: string | null;
  control_loop: "running" | "waiting" | "error";
  control_loop_label: string;
  hash_chain_ok: boolean;
  hash_chain_verified: number;
  hash_chain_total: number;
  unresolved_escalations: number;
  drift_count: number;
}

export type DecisionKind = "signoff" | "escalation" | "intervention";

export interface DecisionCondition {
  label: string;
  checked: boolean;
}

export interface DecisionRecord {
  id: string;
  run_id: string;
  kind: DecisionKind;
  node_id: string;
  node_identifier: string;
  issue_id: string;
  issue_identifier: string;
  gate_name: string;
  choice: string;
  choice_label: string;
  actor: string;
  comment: string;
  auto_advance: boolean;
  status_from: string;
  status_to: string | null;
  conditions: DecisionCondition[];
  at: string;
  path: string;
}

export interface InboxCondition {
  id: string;
  label: string;
  detail: string;
  checked: boolean;
}

export interface InboxChangedFile {
  path: string;
  note: string;
}

export interface InboxRequirementClause {
  title: string;
  content: string;
}

/** Issue requirement text attached to a sign-off by the snapshot route. */
export interface InboxRequirements {
  description: string;
  clauses: InboxRequirementClause[];
}

export interface ConsolePerson {
  id: string | null;
  type: "member" | "agent" | "squad" | "unassigned";
  label: string;
}

export interface ConsoleDirectory {
  members: Array<{ id: string; name: string }>;
  agents: Array<{ id: string; name: string }>;
}

export interface InboxSignoff {
  id: string;
  run_id?: string;
  node_id: string;
  node_identifier: string;
  node_title: string;
  issue_id: string;
  issue_identifier: string;
  gate_name: string;
  station_key: string;
  status_key: string;
  status_name: string;
  next_status_key: string | null;
  back_status_key: string | null;
  waiting_since: string;
  conditions: InboxCondition[];
  changed_files: InboxChangedFile[];
  evidence_path: string | null;
  gate_hash: string | null;
  requirements?: InboxRequirements;
  /** Issue owner (assignee) resolved to a readable name. */
  owner?: ConsolePerson;
  /** Current station handler resolved to a readable name. */
  executor?: ConsolePerson;
  task_runs?: InboxTaskRun[];
  latest_task_run?: InboxTaskRun | null;
  latest_comment?: InboxStuckComment | null;
  facts_status?: InboxFactsStatus;
}

export interface InboxEscalation {
  id: string;
  run_id?: string;
  node_id: string;
  node_identifier: string;
  node_title: string;
  issue_id: string;
  issue_identifier: string;
  gate_name: string;
  station_key: string;
  reason: string;
  waiting_since: string;
  max_retries: number;
  attempts: AttemptSummary[];
  evidence_path: string | null;
  gate_hash: string | null;
  requirements?: InboxRequirements;
  task_runs?: InboxTaskRun[];
  latest_task_run?: InboxTaskRun | null;
  latest_comment?: InboxStuckComment | null;
  facts_status?: InboxFactsStatus;
}

export type InboxStuckKind =
  | "dispatched_no_evidence"
  | "evidence_pending"
  | "evidence_chain_invalid";

export interface InboxTaskRun {
  id?: string;
  status: string;
  attempt: number | null;
  max_attempts: number | null;
  error: string | null;
  at: string | null;
  failure_reason?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  duration_seconds?: number | null;
  output?: string | null;
  agent_name?: string | null;
}

/** @deprecated use InboxTaskRun */
export type InboxStuckTaskRun = InboxTaskRun;

export type InboxFactReadState = "ok" | "failed" | "skipped";

export interface InboxFactsStatus {
  task_runs: InboxFactReadState;
  comments: InboxFactReadState;
}

export interface InboxStuckComment {
  author_type: string;
  author_name?: string | null;
  excerpt: string;
  at: string;
}

/** A running node the control loop has left waiting without a sign-off or escalation. */
export interface InboxStuck {
  id: string;
  run_id?: string;
  kind: InboxStuckKind;
  node_id: string;
  node_identifier: string;
  node_title: string;
  issue_id: string;
  issue_identifier: string;
  gate_name: string;
  station_key: string;
  station_name: string;
  status_key: string;
  issue_status: string;
  reason: string;
  waiting_since: string;
  waited_seconds: number;
  evidence_count: number;
  chain_error: string | null;
  can_redispatch: boolean;
  can_takeover: boolean;
  can_terminate: boolean;
  node_kind?: "task" | "fix";
  node_station_key?: string;
  node_station_name?: string;
  dispatched_at?: string | null;
  run_status?: RunStatus | "";
  run_status_reason?: string;
  origin_node_identifier?: string | null;
  origin_node_status_label?: string | null;
  origin_reason?: string | null;
  latest_task_run?: InboxTaskRun | null;
  latest_comment?: InboxStuckComment | null;
  requirements?: InboxRequirements;
  task_runs?: InboxTaskRun[];
  facts_status?: InboxFactsStatus;
}

export interface InboxSnapshot {
  waiting_signoffs: InboxSignoff[];
  escalations: InboxEscalation[];
  stuck?: InboxStuck[];
}

export interface ConsoleSnapshot {
  version: number;
  source: ConsoleSource;
  workflow: WorkflowInfo;
  runs: RunSummary[];
  nodes: ConsoleNode[];
  edges: ConsoleEdge[];
  evidence: EvidenceDetail[];
  gate_reports: GateReport[];
  timeline: ConsoleTimelineItem[];
  metrics: ConsoleMetrics;
  health: ConsoleHealth;
  decisions: DecisionRecord[];
  inbox: InboxSnapshot;
  my_tasks: MyTaskItem[];
  directory?: ConsoleDirectory;
}

export type SnapshotEnvelope =
  | { available: true; snapshot: ConsoleSnapshot }
  | { available: false; code: string; message: string };

// Served by the web app's own route handler; kept outside `/api/*` because
// the runtime proxy forwards every `/api/*` request to the Go backend.
export const SNAPSHOT_ENDPOINT = "/pipeline-console/snapshot";
export const WORKFLOW_ENDPOINT = "/pipeline-console/workflow";
export const CONFIG_ENDPOINT = "/pipeline-console/config";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const asNullableNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const asNullableString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function parseNodeStatus(value: unknown): NodeStatus {
  return value === "passed" ||
    value === "failed" ||
    value === "blocked" ||
    value === "running" ||
    value === "cancelled"
    ? value
    : "pending";
}

function parseWorkPackage(raw: unknown): WorkPackage | null {
  if (!isRecord(raw)) return null;
  const allowStatus = asString(raw.path_allowlist_status, "unavailable");
  return {
    goal: asString(raw.goal),
    goal_source: asString(raw.goal_source),
    acceptance: asStringArray(raw.acceptance),
    evidence_required: asStringArray(raw.evidence_required),
    output_requirements: asArray(raw.output_requirements)
      .filter(isRecord)
      .map((item) => ({
        type: asString(item.type),
        label: asString(item.label),
        fields: asStringArray(item.fields),
        format: asString(item.format),
      })),
    evidence_format: asNullableString(raw.evidence_format),
    upstream: asArray(raw.upstream)
      .filter(isRecord)
      .map((item) => ({
        node_id: asString(item.node_id),
        identifier: asString(item.identifier),
        title: asString(item.title),
        status: parseNodeStatus(item.status),
        status_label: asString(item.status_label),
        evidence_ids: asStringArray(item.evidence_ids),
        evidence_summary: asStringArray(item.evidence_summary),
        contract_refs: asStringArray(item.contract_refs),
      })),
    repo: asString(raw.repo),
    branch: asString(raw.branch),
    path_allowlist: asStringArray(raw.path_allowlist),
    path_allowlist_status:
      allowStatus === "configured" || allowStatus === "default" ? allowStatus : "unavailable",
    path_allowlist_note: asString(raw.path_allowlist_note),
    next_actions: asArray(raw.next_actions)
      .filter(isRecord)
      .map((item) => ({
        label: asString(item.label),
        detail: asString(item.detail),
        ...(asNullableString(item.command) ? { command: asString(item.command) } : {}),
      })),
    manual_gate: raw.manual_gate === true,
    signoff_actor: asNullableString(raw.signoff_actor),
    signoff_status:
      raw.signoff_status === "not_required" ||
      raw.signoff_status === "pending" ||
      raw.signoff_status === "signed"
        ? raw.signoff_status
        : "unknown",
    signoff_note: asString(raw.signoff_note),
    data_gaps: asStringArray(raw.data_gaps),
  };
}

function parseMyTask(raw: unknown): MyTaskItem {
  const record = isRecord(raw) ? raw : {};
  const action = asString(record.action_kind, "wait");
  const assigneeType = asString(record.assignee_type, "unassigned");
  return {
    id: asString(record.id),
    run_id: asString(record.run_id),
    node_id: asString(record.node_id),
    issue_id: asString(record.issue_id),
    issue_identifier: asString(record.issue_identifier),
    issue_title: asString(record.issue_title),
    issue_status: asString(record.issue_status),
    station_key: asString(record.station_key),
    station_name: asString(record.station_name),
    status: parseNodeStatus(record.status),
    status_label: asString(record.status_label),
    assignee: asString(record.assignee),
    assignee_type:
      assigneeType === "member" || assigneeType === "agent" ? assigneeType : "unassigned",
    waiting_since: asNullableString(record.waiting_since),
    waiting_seconds: asNullableNumber(record.waiting_seconds),
    reason: asString(record.reason),
    next_action: asString(record.next_action),
    next_action_detail: asString(record.next_action_detail),
    action_kind:
      action === "signoff" || action === "execute" || action === "fix" ? action : "wait",
    manual_gate: record.manual_gate === true,
  };
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function parseIssueRef(raw: unknown): IssueRef {
  const record = isRecord(raw) ? raw : {};
  const jobTitle = asString(record.title);
  const assigneeType = asString(record.assignee_type, "unassigned");
  return {
    id: asString(record.id),
    identifier: asString(record.identifier),
    title: jobTitle,
    status: asString(record.status),
    assignee: asNullableString(record.assignee),
    assignee_id: asNullableString(record.assignee_id),
    assignee_type:
      assigneeType === "member" || assigneeType === "agent" ? assigneeType : "unassigned",
    updated_at: asNullableString(record.updated_at),
  };
}

function parseStations(raw: unknown): ConsoleStation[] {
  return asArray(raw)
    .filter(isRecord)
    .map((record) => ({
      status_key: asString(record.status_key),
      name: asString(record.name),
      handler_type: asString(record.handler_type, "none"),
      handler_id: asNullableString(record.handler_id) ?? undefined,
      manual_gate: record.manual_gate === true,
      next_status_key: asNullableString(record.next_status_key) ?? undefined,
      back_status_key: asNullableString(record.back_status_key) ?? undefined,
      evidence_required: asArray(record.evidence_required).filter(
        (item): item is string => typeof item === "string",
      ),
      evidence_format: asNullableString(record.evidence_format) ?? undefined,
      instructions: asNullableString(record.instructions) ?? undefined,
    }));
}

function parseStationProgress(raw: unknown): StationProgress {
  const record = isRecord(raw) ? raw : {};
  const state = asString(record.state, "pending");
  return {
    status_key: asString(record.status_key),
    name: asString(record.name),
    state:
      state === "done" || state === "current" || state === "wait" || state === "fail"
        ? state
        : "pending",
    gate: asString(record.gate),
    detail: asString(record.detail),
  };
}

function parseRun(raw: unknown): RunSummary {
  const record = isRecord(raw) ? raw : {};
  const status = asString(record.status, "in_progress");
  const metrics = isRecord(record.metrics) ? record.metrics : {};
  return {
    id: asString(record.id),
    title: asString(record.title),
    root_issue: parseIssueRef(record.root_issue),
    project: asString(record.project),
    workflow: asString(record.workflow),
    repo: asString(record.repo),
    branch: asString(record.branch),
    merge_strategy: asString(record.merge_strategy, "squash"),
    status:
      status === "waiting_confirmation" ||
      status === "escalated" ||
      status === "delivered" ||
      status === "cancelled"
        ? status
        : "in_progress",
    status_reason: asString(record.status_reason),
    created_at: asString(record.created_at),
    updated_at: asString(record.updated_at),
    duration_seconds: asNullableNumber(record.duration_seconds),
    initiator: asString(record.initiator),
    station_index: asNumber(record.station_index),
    stations: asArray(record.stations).map(parseStationProgress),
    node_ids: asArray(record.node_ids).filter((item): item is string => typeof item === "string"),
    evidence_ids: asArray(record.evidence_ids).filter(
      (item): item is string => typeof item === "string",
    ),
    rework_count: asNumber(record.rework_count),
    retry_count: asNumber(record.retry_count),
    retry_limit_exceeded: record.retry_limit_exceeded === true,
    acceptance: asArray(record.acceptance).filter((item): item is string => typeof item === "string"),
    metrics: {
      total_nodes: asNumber(metrics.total_nodes),
      done_nodes: asNumber(metrics.done_nodes),
      active_nodes: asNumber(metrics.active_nodes),
      failed_nodes: asNumber(metrics.failed_nodes),
      attempts: asNumber(metrics.attempts),
    },
  };
}

function parseGateReport(raw: unknown): GateReport {
  const record = isRecord(raw) ? raw : {};
  return {
    id: asString(record.id),
    node_id: asString(record.node_id),
    verdict: record.verdict === "pass" ? "pass" : "fail",
    checks: asArray(record.checks)
      .filter(isRecord)
      .map((check) => ({
        id: asString(check.id),
        passed: check.passed === true,
        detail: asString(check.detail),
      })),
    evidence_hashes: asArray(record.evidence_hashes).filter(
      (item): item is string => typeof item === "string",
    ),
    timestamp: asString(record.timestamp),
    hash: asString(record.hash),
    reason: asString(record.reason),
    findings: asArray(record.findings)
      .filter(isRecord)
      .map((finding) => ({
        id: asNullableString(finding.id) ?? undefined,
        severity: asString(finding.severity, "info"),
        message: asString(finding.message),
        file: asNullableString(finding.file) ?? undefined,
        line: typeof finding.line === "number" ? finding.line : undefined,
      })),
  };
}

function parseAttempt(raw: unknown): AttemptSummary {
  const record = isRecord(raw) ? raw : {};
  return {
    attempt: asNumber(record.attempt),
    verdict: asString(record.verdict),
    reason: asString(record.reason),
    evidence_path: asString(record.evidence_path),
    evidence_id: asString(record.evidence_id, asString(record.evidence_path)),
    fix_node_id: asNullableString(record.fix_node_id),
    at: asString(record.at),
  };
}

function parseNode(raw: unknown): ConsoleNode {
  const record = isRecord(raw) ? raw : {};
  const status = asString(record.status, "pending");
  return {
    id: asString(record.id),
    key: asString(record.key, asString(record.id)),
    identifier: asString(record.identifier),
    title: asString(record.title),
    kind: record.kind === "fix" ? "fix" : "task",
    fix_of: asNullableString(record.fix_of),
    status:
      status === "passed" ||
      status === "failed" ||
      status === "blocked" ||
      status === "running" ||
      status === "cancelled"
        ? status
        : "pending",
    status_label: asString(record.status_label),
    station_key: asString(record.station_key),
    station_name: asString(record.station_name),
    issue_status: asString(record.issue_status),
    assignee: asNullableString(record.assignee),
    deps: asArray(record.deps).filter((item): item is string => typeof item === "string"),
    fix_node_ids: asArray(record.fix_node_ids).filter(
      (item): item is string => typeof item === "string",
    ),
    retries: asNumber(record.retries),
    max_retries: asNumber(record.max_retries, 2),
    attempts: asArray(record.attempts).map(parseAttempt),
    evidence_ids: asArray(record.evidence_ids).filter(
      (item): item is string => typeof item === "string",
    ),
    gate: isRecord(record.gate) ? parseGateReport(record.gate) : null,
    checks: asArray(record.checks)
      .filter(isRecord)
      .map((check) => ({
        label: asString(check.label),
        ok: typeof check.ok === "boolean" ? check.ok : null,
        detail: asString(check.detail),
      })),
    findings: asArray(record.findings)
      .filter(isRecord)
      .map((finding) => ({
        id: asNullableString(finding.id) ?? undefined,
        severity: asString(finding.severity, "info"),
        message: asString(finding.message),
        file: asNullableString(finding.file) ?? undefined,
        line: typeof finding.line === "number" ? finding.line : undefined,
      })),
    merge_commit: asNullableString(record.merge_commit),
    merge_pr_url: asNullableString(record.merge_pr_url),
    dispatched_at: asNullableString(record.dispatched_at),
    updated_at: asString(record.updated_at),
    acs: asArray(record.acs).filter((item): item is string => typeof item === "string"),
    work_package: parseWorkPackage(record.work_package),
  };
}

function parseTone(value: unknown): Tone {
  return value === "green" ||
    value === "red" ||
    value === "amber" ||
    value === "indigo" ||
    value === "purple"
    ? value
    : "gray";
}

function parseEvidence(raw: unknown): EvidenceDetail {
  const record = isRecord(raw) ? raw : {};
  const type = asString(record.type, "implementation");
  return {
    id: asString(record.id),
    seq: asNumber(record.seq),
    type:
      type === "review" || type === "gate" || type === "merge" ? type : "implementation",
    type_label: asString(record.type_label),
    node_id: asString(record.node_id),
    node_identifier: asString(record.node_identifier),
    run_id: asString(record.run_id),
    verdict: asString(record.verdict),
    status_label: asString(record.status_label),
    tone: parseTone(record.tone),
    hash: asString(record.hash),
    prev_hash: asString(record.prev_hash),
    chain_ok: record.chain_ok !== false,
    chain_error: asNullableString(record.chain_error),
    created_at: asString(record.created_at),
    path: asString(record.path, asString(record.id)),
    summary: asString(record.summary),
    facts: asArray(record.facts)
      .filter(isRecord)
      .map((fact) => ({ label: asString(fact.label), value: asString(fact.value) })),
    payload: isRecord(record.payload) ? record.payload : {},
  };
}

function parseEdge(raw: unknown): ConsoleEdge {
  const record = isRecord(raw) ? raw : {};
  const kind = record.kind === "rework" ? "rework" : "dep";
  const state = asString(record.state, "pending");
  return {
    id: asString(record.id),
    from: asString(record.from),
    to: asString(record.to),
    kind,
    state:
      state === "done" || state === "active" || state === "rework" ? state : "pending",
  };
}

function parseTimeline(raw: unknown): ConsoleTimelineItem {
  const record = isRecord(raw) ? raw : {};
  return {
    id: asString(record.id),
    at: asString(record.at),
    tone: parseTone(record.tone),
    title: asString(record.title),
    detail: asString(record.detail),
    run_id: asString(record.run_id),
    node_id: asNullableString(record.node_id),
    evidence_id: asNullableString(record.evidence_id),
  };
}

function parseInboxCondition(raw: unknown): InboxCondition {
  const record = isRecord(raw) ? raw : {};
  return {
    id: asString(record.id),
    label: asString(record.label),
    detail: asString(record.detail),
    checked: record.checked === true,
  };
}

function parseInboxRequirements(raw: unknown): InboxRequirements | undefined {
  if (!isRecord(raw)) return undefined;
  const description = asString(raw.description).trim();
  const clauses = asArray(raw.clauses)
    .filter(isRecord)
    .map((clause) => ({
      title: asString(clause.title).trim(),
      content: asString(clause.content).trim(),
    }))
    .filter((clause) => clause.title.length > 0 && clause.content.length > 0);
  if (!description && clauses.length === 0) return undefined;
  return { description, clauses };
}

function parseConsolePerson(raw: unknown): ConsolePerson | undefined {
  if (!isRecord(raw)) return undefined;
  const type = asString(raw.type, "unassigned");
  return {
    id: asNullableString(raw.id),
    type:
      type === "member" || type === "agent" || type === "squad" ? type : "unassigned",
    label: asString(raw.label),
  };
}

function parseConsoleDirectory(raw: unknown): ConsoleDirectory | undefined {
  if (!isRecord(raw)) return undefined;
  const parseList = (value: unknown) =>
    asArray(value)
      .filter(isRecord)
      .map((item) => ({ id: asString(item.id), name: asString(item.name) }))
      .filter((item) => item.id.length > 0 && item.name.length > 0);
  return { members: parseList(raw.members), agents: parseList(raw.agents) };
}

function parseInboxSignoff(raw: unknown): InboxSignoff {
  const record = isRecord(raw) ? raw : {};
  const requirements = parseInboxRequirements(record.requirements);
  const owner = parseConsolePerson(record.owner);
  const executor = parseConsolePerson(record.executor);
  return {
    id: asString(record.id),
    run_id: asString(record.run_id),
    node_id: asString(record.node_id),
    node_identifier: asString(record.node_identifier),
    node_title: asString(record.node_title),
    issue_id: asString(record.issue_id),
    issue_identifier: asString(record.issue_identifier),
    gate_name: asString(record.gate_name),
    station_key: asString(record.station_key),
    status_key: asString(record.status_key),
    status_name: asString(record.status_name),
    next_status_key: asNullableString(record.next_status_key),
    back_status_key: asNullableString(record.back_status_key),
    waiting_since: asString(record.waiting_since),
    conditions: asArray(record.conditions).map(parseInboxCondition),
    changed_files: asArray(record.changed_files)
      .filter(isRecord)
      .map((file) => ({ path: asString(file.path), note: asString(file.note) })),
    evidence_path: asNullableString(record.evidence_path),
    gate_hash: asNullableString(record.gate_hash),
    ...(requirements ? { requirements } : {}),
    ...(owner ? { owner } : {}),
    ...(executor ? { executor } : {}),
    ...parseInboxFactFields(record),
  };
}

function parseNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseInboxTaskRun(raw: unknown): InboxTaskRun | null {
  if (!isRecord(raw)) return null;
  return {
    ...(raw.id !== undefined ? { id: asString(raw.id) } : {}),
    status: asString(raw.status),
    attempt: parseNullableNumber(raw.attempt),
    max_attempts: parseNullableNumber(raw.max_attempts),
    error: asNullableString(raw.error),
    at: asNullableString(raw.at),
    ...(raw.failure_reason !== undefined
      ? { failure_reason: asNullableString(raw.failure_reason) }
      : {}),
    ...(raw.started_at !== undefined ? { started_at: asNullableString(raw.started_at) } : {}),
    ...(raw.completed_at !== undefined ? { completed_at: asNullableString(raw.completed_at) } : {}),
    ...(raw.duration_seconds !== undefined
      ? { duration_seconds: parseNullableNumber(raw.duration_seconds) }
      : {}),
    ...(raw.output !== undefined ? { output: asNullableString(raw.output) } : {}),
    ...(raw.agent_name !== undefined ? { agent_name: asNullableString(raw.agent_name) } : {}),
  };
}

function parseInboxTaskRuns(raw: unknown): InboxTaskRun[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .map(parseInboxTaskRun)
    .filter((run): run is InboxTaskRun => run !== null)
    .sort((left, right) => (right.at ?? "").localeCompare(left.at ?? ""));
}

function parseInboxFactState(value: unknown): InboxFactReadState {
  return value === "ok" || value === "failed" || value === "skipped" ? value : "skipped";
}

function parseInboxFactsStatus(raw: unknown): InboxFactsStatus | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.task_runs === undefined && raw.comments === undefined) return undefined;
  return {
    task_runs: parseInboxFactState(raw.task_runs),
    comments: parseInboxFactState(raw.comments),
  };
}

function parseInboxFactFields(record: Record<string, unknown>) {
  const taskRuns = parseInboxTaskRuns(record.task_runs);
  const factsStatus = parseInboxFactsStatus(record.facts_status);
  return {
    ...(taskRuns !== undefined ? { task_runs: taskRuns } : {}),
    ...(record.latest_task_run !== undefined
      ? { latest_task_run: parseInboxTaskRun(record.latest_task_run) }
      : {}),
    ...(record.latest_comment !== undefined
      ? { latest_comment: parseInboxStuckComment(record.latest_comment) }
      : {}),
    ...(factsStatus ? { facts_status: factsStatus } : {}),
  };
}

function parseInboxStuckComment(raw: unknown): InboxStuckComment | null {
  if (!isRecord(raw)) return null;
  const excerpt = asString(raw.excerpt);
  if (!excerpt) return null;
  return {
    author_type: asString(raw.author_type),
    ...(raw.author_name !== undefined ? { author_name: asNullableString(raw.author_name) } : {}),
    excerpt,
    at: asString(raw.at),
  };
}

function parseInboxStuck(raw: unknown): InboxStuck {
  const record = isRecord(raw) ? raw : {};
  const kind = asString(record.kind, "dispatched_no_evidence");
  const runStatus = asString(record.run_status);
  const requirements = parseInboxRequirements(record.requirements);
  return {
    id: asString(record.id),
    run_id: asString(record.run_id),
    kind:
      kind === "evidence_pending" || kind === "evidence_chain_invalid"
        ? kind
        : "dispatched_no_evidence",
    node_id: asString(record.node_id),
    node_identifier: asString(record.node_identifier),
    node_title: asString(record.node_title),
    issue_id: asString(record.issue_id),
    issue_identifier: asString(record.issue_identifier),
    gate_name: asString(record.gate_name),
    station_key: asString(record.station_key),
    station_name: asString(record.station_name),
    status_key: asString(record.status_key),
    issue_status: asString(record.issue_status),
    reason: asString(record.reason),
    waiting_since: asString(record.waiting_since),
    waited_seconds: asNumber(record.waited_seconds),
    evidence_count: asNumber(record.evidence_count),
    chain_error: asNullableString(record.chain_error),
    can_redispatch: record.can_redispatch !== false,
    can_takeover: record.can_takeover !== false,
    can_terminate: record.can_terminate !== false,
    ...(record.node_kind === "fix" || record.node_kind === "task"
      ? { node_kind: record.node_kind }
      : {}),
    ...(record.node_station_key !== undefined
      ? { node_station_key: asString(record.node_station_key) }
      : {}),
    ...(record.node_station_name !== undefined
      ? { node_station_name: asString(record.node_station_name) }
      : {}),
    ...(record.dispatched_at !== undefined
      ? { dispatched_at: asNullableString(record.dispatched_at) }
      : {}),
    ...(runStatus === "in_progress" ||
    runStatus === "waiting_confirmation" ||
    runStatus === "escalated" ||
    runStatus === "delivered" ||
    runStatus === "cancelled"
      ? { run_status: runStatus }
      : {}),
    ...(record.run_status_reason !== undefined
      ? { run_status_reason: asString(record.run_status_reason) }
      : {}),
    ...(record.origin_node_identifier !== undefined
      ? { origin_node_identifier: asNullableString(record.origin_node_identifier) }
      : {}),
    ...(record.origin_node_status_label !== undefined
      ? { origin_node_status_label: asNullableString(record.origin_node_status_label) }
      : {}),
    ...(record.origin_reason !== undefined
      ? { origin_reason: asNullableString(record.origin_reason) }
      : {}),
    ...parseInboxFactFields(record),
    ...(requirements ? { requirements } : {}),
  };
}

function parseInboxEscalation(raw: unknown): InboxEscalation {
  const record = isRecord(raw) ? raw : {};
  const requirements = parseInboxRequirements(record.requirements);
  return {
    id: asString(record.id),
    run_id: asString(record.run_id),
    node_id: asString(record.node_id),
    node_identifier: asString(record.node_identifier),
    node_title: asString(record.node_title),
    issue_id: asString(record.issue_id),
    issue_identifier: asString(record.issue_identifier),
    gate_name: asString(record.gate_name),
    station_key: asString(record.station_key),
    reason: asString(record.reason),
    waiting_since: asString(record.waiting_since),
    max_retries: asNumber(record.max_retries, 2),
    attempts: asArray(record.attempts).map(parseAttempt),
    evidence_path: asNullableString(record.evidence_path),
    gate_hash: asNullableString(record.gate_hash),
    ...(requirements ? { requirements } : {}),
    ...parseInboxFactFields(record),
  };
}

function parseDecision(raw: unknown): DecisionRecord {
  const record = isRecord(raw) ? raw : {};
  return {
    id: asString(record.id),
    run_id: asString(record.run_id),
    kind:
      record.kind === "escalation"
        ? "escalation"
        : record.kind === "intervention"
          ? "intervention"
          : "signoff",
    node_id: asString(record.node_id),
    node_identifier: asString(record.node_identifier),
    issue_id: asString(record.issue_id),
    issue_identifier: asString(record.issue_identifier),
    gate_name: asString(record.gate_name),
    choice: asString(record.choice),
    choice_label: asString(record.choice_label),
    actor: asString(record.actor),
    comment: asString(record.comment),
    auto_advance: record.auto_advance === true,
    status_from: asString(record.status_from),
    status_to: asNullableString(record.status_to),
    conditions: asArray(record.conditions)
      .filter(isRecord)
      .map((condition) => ({ label: asString(condition.label), checked: condition.checked === true })),
    at: asString(record.at),
    path: asString(record.path),
  };
}

export function parseSnapshotEnvelope(raw: unknown): SnapshotEnvelope | null {
  if (!isRecord(raw)) return null;
  if (raw.available === false) {
    return {
      available: false,
      code: asString(raw.code, "unavailable"),
      message: asString(raw.message, "数据暂不可用"),
    };
  }
  if (raw.available !== true || !isRecord(raw.snapshot)) return null;
  const snapshot = raw.snapshot;
  const source = isRecord(snapshot.source) ? snapshot.source : {};
  const workflow = isRecord(snapshot.workflow) ? snapshot.workflow : {};
  const metrics = isRecord(snapshot.metrics) ? snapshot.metrics : {};
  const passRate = isRecord(metrics.pass_rate_7d) ? metrics.pass_rate_7d : {};
  const health = isRecord(snapshot.health) ? snapshot.health : {};
  const loop = asString(health.control_loop, "error");
  return {
    available: true,
    snapshot: {
      version: asNumber(snapshot.version, 1),
      source: {
        mode: source.mode === "demo" ? "demo" : "live",
        repo: asString(source.repo),
        state_branch: asString(source.state_branch, "pipeline/state"),
        revision: asString(source.revision),
        revision_short: asString(source.revision_short),
        synced_at: asNullableString(source.synced_at),
        state_branch_updated_at: asNullableString(source.state_branch_updated_at),
        generated_at: asString(source.generated_at),
        workflow_file: asString(source.workflow_file, "pipeline/workflow.yaml"),
      },
      workflow: {
        id: asString(workflow.id),
        name: asString(workflow.name),
        project: asString(workflow.project),
        merge_strategy: asString(workflow.merge_strategy, "squash"),
        stations: parseStations(workflow.stations),
      },
      runs: asArray(snapshot.runs).map(parseRun),
      nodes: asArray(snapshot.nodes).map(parseNode),
      edges: asArray(snapshot.edges).map(parseEdge),
      evidence: asArray(snapshot.evidence).map(parseEvidence),
      gate_reports: asArray(snapshot.gate_reports).map(parseGateReport),
      timeline: asArray(snapshot.timeline).map(parseTimeline),
      decisions: asArray(snapshot.decisions).map(parseDecision),
      my_tasks: asArray(snapshot.my_tasks).map(parseMyTask),
      inbox: (() => {
        const inbox = isRecord(snapshot.inbox) ? snapshot.inbox : {};
        return {
          waiting_signoffs: asArray(inbox.waiting_signoffs).map(parseInboxSignoff),
          escalations: asArray(inbox.escalations).map(parseInboxEscalation),
          stuck: asArray(inbox.stuck).map(parseInboxStuck),
        };
      })(),
      metrics: {
        active_runs: asNumber(metrics.active_runs),
        waiting_confirmation: asNumber(metrics.waiting_confirmation),
        avg_wait_seconds: asNullableNumber(metrics.avg_wait_seconds),
        delivered_this_week: asNumber(metrics.delivered_this_week),
        auto_pass_rate: asNullableNumber(metrics.auto_pass_rate),
        avg_delivery_seconds: asNullableNumber(metrics.avg_delivery_seconds),
        rework_rate: asNullableNumber(metrics.rework_rate),
        pass_rate_7d: {
          first_pass: asNumber(passRate.first_pass),
          rework_pass: asNumber(passRate.rework_pass),
          manual: asNumber(passRate.manual),
          failed: asNumber(passRate.failed),
        },
      },
      health: {
        status_branch_present: health.status_branch_present !== false,
        workflow_loaded: health.workflow_loaded !== false,
        last_sync_at: asNullableString(health.last_sync_at),
        control_loop: loop === "running" || loop === "waiting" ? loop : "error",
        control_loop_label: asString(health.control_loop_label),
        hash_chain_ok: health.hash_chain_ok !== false,
        hash_chain_verified: asNumber(health.hash_chain_verified),
        hash_chain_total: asNumber(health.hash_chain_total),
        unresolved_escalations: asNumber(health.unresolved_escalations),
        drift_count: asNumber(health.drift_count),
      },
      ...(parseConsoleDirectory(snapshot.directory)
        ? { directory: parseConsoleDirectory(snapshot.directory) }
        : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Copy labels and presentation helpers
// ---------------------------------------------------------------------------

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  in_progress: "执行中",
  waiting_confirmation: "待我确认",
  escalated: "已升级",
  delivered: "已交付",
  cancelled: "已取消",
};

export const RUN_STATUS_TONE: Record<RunStatus, Tone> = {
  in_progress: "indigo",
  waiting_confirmation: "amber",
  escalated: "red",
  delivered: "green",
  cancelled: "gray",
};

export const NODE_STATUS_LABEL: Record<NodeStatus, string> = {
  passed: "已完成",
  failed: "门禁失败",
  blocked: "已升级",
  running: "进行中",
  pending: "待开始",
  cancelled: "已取消",
};

export const NODE_STATUS_TONE: Record<NodeStatus, Tone> = {
  passed: "green",
  failed: "red",
  blocked: "amber",
  running: "indigo",
  pending: "gray",
  cancelled: "gray",
};

export const EVIDENCE_TYPE_LABEL: Record<EvidenceType, string> = {
  implementation: "实现证据",
  review: "独立评审",
  gate: "门禁报告",
  merge: "合并证据",
};

export const GATE_CHECK_LABEL: Record<string, string> = {
  schema: "材料格式",
  evidence_chain: "记录完整性",
  required_evidence: "该交的材料",
  independent_review: "独立评审",
  commands: "提交的命令",
  ci: "持续集成（CI）",
  changed_files: "改动文件范围",
  dependency: "依赖检查",
};

export function gateCheckLabel(id: string): string {
  return GATE_CHECK_LABEL[id] ?? id;
}

const SKIPPED_GATE_RULE_PATTERN =
  /rule (?:disabled|skipped)|规则未启用|规则跳过|规则已跳过|规则关闭|本环节不要求|不适用/i;

/** Disabled gate rules and CI rules without a conclusion need no manual confirmation. */
export function isSkippedGateRule(detail: string): boolean {
  return SKIPPED_GATE_RULE_PATTERN.test(detail);
}

/** Translates raw gate-engine diagnostics into result-oriented Chinese copy for signers. */
export function gateCheckDetailText(id: string, passed: boolean, detail: string): string {
  const text = detail.trim();
  if (isSkippedGateRule(text)) {
    return /unavailable/i.test(text) ? "暂时拿不到 CI 结果，已跳过" : "本环节不要求";
  }
  switch (id) {
    case "schema":
      return passed ? "提交的记录格式都正确" : `材料格式不符合要求：${text || "校验失败"}`;
    case "evidence_chain":
      return passed ? "记录没有被改动过" : `记录完整性校验失败：${text || "记录不一致"}`;
    case "required_evidence": {
      if (passed) {
        const present = text.replace(/^required evidence present:\s*/i, "").trim();
        return present ? `必需的材料已齐全：${present}` : "必需的材料已齐全";
      }
      const missing = text.replace(/^missing required evidence:\s*/i, "").trim();
      return `缺少必需的材料：${missing || "未提交"}`;
    }
    case "independent_review":
      return passed
        ? `独立评审已通过：${text || "评审人已确认"}`
        : `独立评审未通过：${text || "评审未通过，或评审人与作者相同"}`;
    case "commands": {
      if (/^no commands declared$/i.test(text)) return "未提交检查命令";
      const match = /^(\d+)\s+command\(s\)\s+exited 0 with verified stdout_hash$/i.exec(text);
      if (passed) {
        return match
          ? `${match[1]} 条命令全部成功执行，输出已核对`
          : "命令全部成功执行，输出已核对";
      }
      return `提交的命令未通过：${text || "exit 非 0，或输出与记录不一致"}`;
    }
    case "ci": {
      const match = /^CI status=([^\s(]+)/i.exec(text);
      if (passed) return match ? `持续集成（CI）状态：${match[1]}` : "持续集成（CI）检查通过";
      return match ? `持续集成（CI）未通过（${match[1]}）` : `持续集成（CI）未通过${text ? `：${text}` : ""}`;
    }
    case "changed_files": {
      const match = /^(\d+)\s+changed file\(s\)\s+within allowlist$/i.exec(text);
      if (passed) {
        return match ? `${match[1]} 个改动文件都在允许范围内` : "改动文件都在允许范围内";
      }
      const outside = text.replace(/^files outside allowlist:\s*/i, "").trim();
      return `有改动文件不在允许范围内${outside ? `：${outside}` : ""}`;
    }
    default:
      return text || (passed ? "检查通过" : "检查未通过");
  }
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "—";
  }
  const whole = Math.round(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${secs}s`;
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "—";
  const delta = Math.max(0, Math.round((now - time) / 1000));
  if (delta < 60) return "刚刚";
  if (delta < 3600) return `${Math.floor(delta / 60)} 分钟前`;
  if (delta < 86400) return `${Math.floor(delta / 3600)} 小时前`;
  return `${Math.floor(delta / 86400)} 天前`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

export function shortHash(value: string, head = 7): string {
  if (!value) return "—";
  return value.length > head ? `${value.slice(0, head)}` : value;
}

export function filterRuns(runs: readonly RunSummary[], filter: RunStatus | "all"): RunSummary[] {
  return filter === "all" ? [...runs] : runs.filter((run) => run.status === filter);
}

export function runCounts(runs: readonly RunSummary[]): Record<RunStatus | "all", number> {
  const counts: Record<RunStatus | "all", number> = {
    all: runs.length,
    in_progress: 0,
    waiting_confirmation: 0,
    escalated: 0,
    delivered: 0,
    cancelled: 0,
  };
  for (const run of runs) counts[run.status] += 1;
  return counts;
}

export function nodeById(snapshot: ConsoleSnapshot, id: string | null | undefined): ConsoleNode | null {
  if (!id) return null;
  return snapshot.nodes.find((node) => node.id === id) ?? null;
}

export function evidenceById(
  snapshot: ConsoleSnapshot,
  id: string | null | undefined,
): EvidenceDetail | null {
  if (!id) return null;
  return snapshot.evidence.find((item) => item.id === id || item.path === id) ?? null;
}

export function evidenceForNode(snapshot: ConsoleSnapshot, nodeId: string): EvidenceDetail[] {
  return snapshot.evidence.filter((item) => item.node_id === nodeId);
}

export function contractRefsForNode(snapshot: ConsoleSnapshot, nodeId: string): string[] {
  const refs = new Set<string>();
  for (const item of snapshot.evidence) {
    if (item.node_id !== nodeId) continue;
    const raw = item.payload.contract_refs;
    if (!Array.isArray(raw)) continue;
    for (const ref of raw) {
      if (typeof ref === "string" && ref) refs.add(ref);
    }
  }
  return [...refs];
}

export const EVIDENCE_SYNC_GRACE_SECONDS = 600;

export interface EvidenceSyncGap {
  node_id: string;
  node_identifier: string;
  station_name: string;
  missing_types: string[];
  waited_seconds: number;
}

/**
 * Flags an active run whose current station requires implementation/review
 * evidence that the state branch has not recorded yet after a grace period.
 * It usually means the evidence was committed locally but not published to
 * the console state repository.
 */
export function evidenceSyncGap(
  snapshot: ConsoleSnapshot,
  run: RunSummary,
  nowMs: number = Date.parse(snapshot.source.generated_at),
): EvidenceSyncGap | null {
  if (run.status !== "in_progress") return null;
  const runNodes = snapshot.nodes.filter((node) => run.node_ids.includes(node.id));
  const active = runNodes.find((node) => node.status === "running");
  if (!active) return null;
  const station = snapshot.workflow.stations.find(
    (candidate) => candidate.status_key === active.station_key,
  );
  if (!station) return null;
  const required = station.evidence_required.filter(
    (type) => type === "implementation" || type === "review",
  );
  if (required.length === 0) return null;
  const runEvidence = snapshot.evidence.filter(
    (item) => run.evidence_ids.includes(item.id) || item.run_id === run.id,
  );
  const missing = required.filter(
    (type) =>
      !runEvidence.some((item) => item.node_id === active.id && item.type === type),
  );
  if (missing.length === 0) return null;
  const since = Date.parse(active.dispatched_at || active.updated_at || run.updated_at);
  if (!Number.isFinite(since) || !Number.isFinite(nowMs)) return null;
  const waited = Math.max(0, Math.round((nowMs - since) / 1000));
  if (waited < EVIDENCE_SYNC_GRACE_SECONDS) return null;
  return {
    node_id: active.id,
    node_identifier: active.identifier || active.key,
    station_name: active.station_name || station.name,
    missing_types: missing,
    waited_seconds: waited,
  };
}

export function passRateDistribution(passRate: PassRate7d): {
  firstPass: number;
  reworkPass: number;
  manual: number;
  failed: number;
} {
  const total = passRate.first_pass + passRate.rework_pass + passRate.manual + passRate.failed;
  if (total <= 0) return { firstPass: 0, reworkPass: 0, manual: 0, failed: 0 };
  return {
    firstPass: (passRate.first_pass / total) * 100,
    reworkPass: (passRate.rework_pass / total) * 100,
    manual: (passRate.manual / total) * 100,
    failed: (passRate.failed / total) * 100,
  };
}

// ---------------------------------------------------------------------------
// Hash routing: view=overview|run|inbox|trace|workflow|evidence|settings|workspace|chat
// ---------------------------------------------------------------------------

export type ConsoleView =
  | "overview"
  | "run"
  | "inbox"
  | "mytasks"
  | "trace"
  | "workflow"
  | "evidence"
  | "settings"
  | "workspace"
  | "chat";
export type RunTab = "dag" | "nodes" | "evidence" | "timeline";

export interface ConsoleLocation {
  view: ConsoleView;
  run: string | null;
  node: string | null;
  tab: RunTab;
  q?: string;
  status?: string;
  project?: string;
  page?: number;
  /** MULT-237: inbox deep link selecting a requirement's pending sign-off. */
  inboxIssue?: string | null;
  inboxStatus?: string | null;
  signoff?: string | null;
}

const VIEWS: readonly ConsoleView[] = [
  "overview",
  "run",
  "inbox",
  "mytasks",
  "trace",
  "workflow",
  "evidence",
  "settings",
  "workspace",
  "chat",
];

const TABS: readonly RunTab[] = ["dag", "nodes", "evidence", "timeline"];

export function parseConsoleHash(hash: string): ConsoleLocation {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(raw);
  const viewParam = params.get("view");
  const run = params.get("run") || null;
  const tabParam = params.get("tab");
  const view = VIEWS.includes(viewParam as ConsoleView)
    ? (viewParam as ConsoleView)
    : !viewParam && run
      ? "run"
      : "overview";
  const location: ConsoleLocation = {
    view,
    run,
    node: params.get("node") || null,
    tab: TABS.includes(tabParam as RunTab) ? (tabParam as RunTab) : "dag",
  };
  if (view === "inbox") {
    const issue = params.get("issue")?.trim();
    const status = params.get("status")?.trim();
    const signoff = params.get("signoff")?.trim();
    if (issue) location.inboxIssue = issue;
    if (status) location.inboxStatus = status;
    if (signoff) location.signoff = signoff;
  }
  if (view === "workspace") {
    const q = params.get("q")?.trim();
    if (q) location.q = q;
    const status = params.get("status")?.trim();
    if (status && status !== "all") location.status = status;
    const project = params.get("project")?.trim();
    if (project && project !== "all") location.project = project;
    const page = Number.parseInt(params.get("page") ?? "", 10);
    if (Number.isFinite(page) && page > 1) location.page = page;
  }
  return location;
}

export function buildConsoleHash(location: Partial<ConsoleLocation>): string {
  const params = new URLSearchParams();
  params.set("view", location.view ?? "overview");
  if (location.run) params.set("run", location.run);
  if (location.node) params.set("node", location.node);
  if (location.tab && location.tab !== "dag") params.set("tab", location.tab);
  if (location.view === "workspace") {
    const q = location.q?.trim();
    if (q) params.set("q", q);
    if (location.status && location.status !== "all") params.set("status", location.status);
    if (location.project && location.project !== "all") {
      params.set("project", location.project);
    }
    if (location.page && location.page > 1) params.set("page", String(location.page));
  }
  if (location.view === "inbox") {
    const issue = location.inboxIssue?.trim();
    const status = location.inboxStatus?.trim();
    const signoff = location.signoff?.trim();
    if (issue) params.set("issue", issue);
    if (issue && status) params.set("status", status);
    if (issue && signoff) params.set("signoff", signoff);
  }
  return `#${params.toString()}`;
}

export function resolveInitialLocation(hash: string, initialRun?: string | null): ConsoleLocation {
  const parsed = parseConsoleHash(hash);
  if (parsed.view === "overview" && initialRun) {
    return { ...parsed, view: "run", run: initialRun };
  }
  return parsed;
}
