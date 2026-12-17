import type { Issue, IssuePriority, IssueStatusCategory, Label } from "@multica/core/types";
import type {
  LifecycleStageKey,
  RequirementLifecycleState,
  RequirementOrigin,
  RequirementWorkbenchSlice,
  StageAvailability,
} from "../lifecycle";
import type {
  RequirementSourceTrace,
  RequirementStartPhase,
  RequirementType,
} from "../model";

export type DeliveryTab = "overview" | "requirements";
export type PhaseId = "discovery" | "development" | "release" | "archive";
export type PhaseIcon = "check" | "code" | "launch" | "report";
export type RequirementGroupId = "human" | "ai" | "milestone" | "abnormal" | "terminal";
export type RequirementPriority = "必达" | "期望" | "可选" | "未设置";
export type SpecStatus = "missing" | "draft" | "clarifying" | "finalized";

export interface DeliveryPhase {
  id: PhaseId;
  label: string;
  detail: string;
  count: string;
  icon: PhaseIcon;
  color: string;
  active: boolean;
}

export interface OverviewStep {
  name: string;
  tag: string;
  icon: "check" | "analysis" | "code";
  neutral: boolean;
}

export interface RequirementGroup {
  id: RequirementGroupId;
  name: string;
  caption: string;
  color: string;
}

export interface SliceProgress {
  done: number;
  total: number;
}

export type RequirementTodo =
  | { kind: "gate"; text: string }
  | { kind: "clarification"; text: string }
  | { kind: "question"; text: string; blocking: boolean };

export interface RequirementProjectionContext {
  /** Child ticket completion for this Epic, from the workspace child-progress map. */
  slices?: SliceProgress;
  statusNames?: Readonly<Record<string, string>>;
  /** Status keys the workspace workflow treats as human gates (collab gate keys). */
  gateKeys?: ReadonlySet<string>;
}

export interface Requirement {
  id: string;
  /** Underlying issue UUID; the stable key a blueprint contract links back to. */
  issueId?: string;
  title: string;
  group: RequirementGroupId;
  /** Raw workflow status key when the projection still has it. */
  statusKey?: string;
  status: string;
  priority: RequirementPriority;
  /** Whether the Epic body is a finalized spec, still clarifying, draft or absent. */
  specStatus: SpecStatus;
  /** Unresolved questions parsed from the Epic body's open-question section. */
  openQuestions: number;
  /** Child tickets finished out of all slices attached to this Epic. */
  slices: SliceProgress;
  /** Explicit human todos projected from collab gates, triage labels and open questions. */
  todos: RequirementTodo[];
  /** Where clicking the row navigates; omitted when the row is not linked. */
  href?: string;
  /** MULT-92: persisted requirement kind and start phase. */
  requirementType?: RequirementType;
  startPhase?: RequirementStartPhase;
  /** MULT-92: derived lifecycle view (never persisted). */
  lifecycle?: RequirementLifecycleState;
  lifecycleLabel?: string;
  lifecycleStage?: LifecycleStageKey | null;
  lifecycleStages?: StageAvailability[];
  /** Blocking is an orthogonal marker, not a lifecycle state. */
  blocked?: boolean;
  /** Number of five-stage slots counted for this requirement. */
  progressDenominator?: number;
  /** Source workbench: pool, 分析通过, or 工程师直接输入. */
  origin?: RequirementOrigin;
  /** Workbench slices this requirement appears in. */
  workbenchSlices?: RequirementWorkbenchSlice[];
  sourceTrace?: RequirementSourceTrace;
  /** Project the requirement belongs to (from issue.project_id); absent for legacy rows. */
  projectId?: string | null;
}

export interface OpenQuestionItem {
  text: string;
  blocking: boolean;
}

export interface RequirementTodoEntry {
  key: string;
  requirement: Requirement;
  todo: RequirementTodo;
}

export const OVERVIEW_STEPS: readonly OverviewStep[] = [
  { name: "调研", tag: "参考调研模板", icon: "check", neutral: false },
  { name: "分析", tag: "与用户需要合成", icon: "analysis", neutral: true },
  { name: "需求基线", tag: "产出产物清单", icon: "code", neutral: true },
];

export const REQUIREMENT_GROUPS: readonly RequirementGroup[] = [
  { id: "human", name: "等待人类", caption: "待基线确认 / 验收待定", color: "#f7bf65" },
  { id: "ai", name: "AI 执行中", caption: "研发中 / 交付中 / 部署中", color: "#47d7ff" },
  { id: "milestone", name: "结果里程碑", caption: "已验证 / 已交付 / 已部署 / 上线确认", color: "#52e0ad" },
  { id: "abnormal", name: "异常", caption: "暂停 / 返回待处理 / 已驳回", color: "#f87171" },
  { id: "terminal", name: "终态", caption: "已终止", color: "#64748b" },
];

const PHASE_META: Record<
  PhaseId,
  { label: string; detail: string; icon: PhaseIcon; color: string }
> = {
  discovery: { label: "需求", detail: "等待人类 / 需求池", icon: "check", color: "#52e0ad" },
  development: { label: "研发", detail: "AI 执行中", icon: "code", color: "#47d7ff" },
  release: { label: "上线", detail: "结果里程碑", icon: "launch", color: "#f7bf65" },
  archive: { label: "归档", detail: "异常 / 终态", icon: "report", color: "#a78bfa" },
};

/** Requirements grouped in the mockup's fixed order, skipping empty groups. */
export function getGroupedRequirements(
  requirements: readonly Requirement[],
  groups: readonly RequirementGroup[] = REQUIREMENT_GROUPS,
): { group: RequirementGroup; rows: Requirement[] }[] {
  return groups
    .map((group) => ({ group, rows: requirements.filter((row) => row.group === group.id) }))
    .filter((entry) => entry.rows.length > 0);
}

/** Number of requirements in a group, used by the list header count. */
export function countRequirements(
  group: RequirementGroupId,
  requirements: readonly Requirement[],
): number {
  return requirements.filter((row) => row.group === group).length;
}

const BUILTIN_STATUS_CATEGORY: Record<string, IssueStatusCategory> = {
  backlog: "unstarted",
  todo: "unstarted",
  in_progress: "started",
  in_review: "started",
  blocked: "started",
  done: "done",
  cancelled: "closed",
};

const ABNORMAL_STATUS_NAME = /暂停|阻塞|异常|驳回|回滚/;
const TERMINAL_STATUS_NAME = /终止|取消/;
const HUMAN_GATE_STATUS_NAME = /确认|验收|待定|评审/;

function isHumanGateStatus(status: string, statusName: string): boolean {
  const normalized = status.toLowerCase();
  return (
    status === "in_review" ||
    status.startsWith("gate_") ||
    normalized.includes("confirm") ||
    normalized.includes("review") ||
    HUMAN_GATE_STATUS_NAME.test(statusName)
  );
}

/**
 * Which delivery bucket a requirement sits in, derived from its status
 * category and the human-gate naming the seeded pipelines use. Unknown
 * statuses fall back to "waiting on a human" so nothing disappears.
 */
export function requirementGroupOf(
  issue: Pick<Issue, "status" | "status_category" | "status_name">,
): RequirementGroupId {
  const status = issue.status;
  const statusName = issue.status_name?.trim() ?? "";
  if (status === "blocked" || ABNORMAL_STATUS_NAME.test(statusName)) return "abnormal";
  if (status === "cancelled" || TERMINAL_STATUS_NAME.test(statusName)) return "terminal";
  const category = issue.status_category ?? BUILTIN_STATUS_CATEGORY[status] ?? null;
  if (category === "closed") return "terminal";
  if (category === "done") return "milestone";
  if (category === "unstarted" || category === null) return "human";
  if (isHumanGateStatus(status, statusName)) return "human";
  return "ai";
}

export function requirementPriorityOf(priority: IssuePriority): RequirementPriority {
  switch (priority) {
    case "urgent":
    case "high":
      return "必达";
    case "medium":
      return "期望";
    case "low":
      return "可选";
    default:
      return "未设置";
  }
}

const READY_SPEC_LABELS = ["ready-for-agent", "ready-for-human"] as const;
const NEEDS_INFO_LABEL = "needs-info";
const CLARIFICATION_TODO_TEXT = "等待补充信息";

const QUESTION_HEADING = /^(#{1,6})\s*开放问题/;
const MARKDOWN_HEADING = /^(#{1,6})\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/;
const CHECKBOX = /^\[( |x|X)\]\s*(.*)$/;
const RESOLVED_MARK = /^\[(?:已解决|已确认|已定|resolved)\]\s*/i;
const NON_BLOCKING_MARK = /\[(?:非阻塞|不阻塞|non-blocking)\]/i;
const BLOCKING_MARK = /阻塞|blocking/i;
const LEADING_QUESTION_MARK = /^\[(?:阻塞|非阻塞|不阻塞|blocking|non-blocking)\]\s*/i;

/**
 * Unresolved questions listed under the Epic body's `开放问题` section (the
 * research-synthesis template writes `- [阻塞] <问题>（建议拍板角色：）`).
 * Checked checkboxes and items marked resolved are skipped.
 */
export function parseOpenQuestions(description: string | null | undefined): OpenQuestionItem[] {
  if (!description) return [];
  const questions: OpenQuestionItem[] = [];
  let inSection = false;
  let headingLevel = 0;
  for (const rawLine of description.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const heading = MARKDOWN_HEADING.exec(trimmed);
    if (!inSection) {
      const questionHeading = QUESTION_HEADING.exec(trimmed);
      if (questionHeading) {
        inSection = true;
        headingLevel = questionHeading[1]?.length ?? 2;
      }
      continue;
    }
    if (heading && (heading[1]?.length ?? 0) <= headingLevel) {
      inSection = false;
      continue;
    }
    if (heading) continue;
    const item = LIST_ITEM.exec(rawLine);
    if (!item) continue;
    let text = item[1]?.trim() ?? "";
    const checkbox = CHECKBOX.exec(text);
    if (checkbox) {
      if ((checkbox[1] ?? " ").toLowerCase() === "x") continue;
      text = (checkbox[2] ?? "").trim();
    }
    if (!text || RESOLVED_MARK.test(text)) continue;
    const blocking = !NON_BLOCKING_MARK.test(text) && BLOCKING_MARK.test(text);
    const cleaned = text.replace(LEADING_QUESTION_MARK, "").trim();
    if (!cleaned) continue;
    questions.push({ text: cleaned, blocking });
  }
  return questions;
}

function labelNamesOf(labels: readonly Label[] | undefined): Set<string> {
  return new Set((labels ?? []).map((label) => label.name.trim()));
}

/**
 * Spec state of a requirement Epic: the tracker's triage labels decide
 * finalization (`ready-for-agent` / `ready-for-human`) and open clarification
 * (`needs-info` or an unresolved blocking question); a non-empty Epic body
 * without either is a draft.
 */
export function specStatusOf(
  issue: Pick<Issue, "description" | "labels">,
  questions: readonly OpenQuestionItem[] = parseOpenQuestions(issue.description),
): SpecStatus {
  const names = labelNamesOf(issue.labels);
  if (names.has(NEEDS_INFO_LABEL) || questions.some((question) => question.blocking)) {
    return "clarifying";
  }
  if (READY_SPEC_LABELS.some((name) => names.has(name))) return "finalized";
  return (issue.description ?? "").trim() ? "draft" : "missing";
}

export function requirementFromIssue(
  issue: Issue,
  context: RequirementProjectionContext = {},
): Requirement {
  const statusName = issue.status_name?.trim();
  const questions = parseOpenQuestions(issue.description);
  const names = labelNamesOf(issue.labels);
  const slices = context.slices
    ? { done: Math.max(0, context.slices.done), total: Math.max(0, context.slices.total) }
    : { done: 0, total: 0 };
  const todos: RequirementTodo[] = [];
  if (context.gateKeys?.has(issue.status)) {
    const gateTitle = context.statusNames?.[issue.status]?.trim() || statusName || issue.status;
    todos.push({ kind: "gate", text: gateTitle });
  }
  if (names.has(NEEDS_INFO_LABEL)) {
    todos.push({ kind: "clarification", text: CLARIFICATION_TODO_TEXT });
  }
  for (const question of questions) {
    todos.push({ kind: "question", text: question.text, blocking: question.blocking });
  }
  const row: Requirement = {
    id: issue.identifier || issue.id,
    issueId: issue.id,
    title: issue.title,
    group: requirementGroupOf(issue),
    statusKey: issue.status,
    status: statusName || issue.status,
    priority: requirementPriorityOf(issue.priority),
    specStatus: specStatusOf(issue, questions),
    openQuestions: questions.length,
    slices,
    todos,
  };
  if (issue.project_id) row.projectId = issue.project_id;
  return row;
}

/** Explicit human todos across the loaded requirements, in row order. */
export function getRequirementTodos(requirements: readonly Requirement[]): RequirementTodoEntry[] {
  const entries: RequirementTodoEntry[] = [];
  for (const requirement of requirements) {
    requirement.todos.forEach((todo, index) => {
      entries.push({ key: `${requirement.id}:${todo.kind}:${index}`, requirement, todo });
    });
  }
  return entries;
}

/** The four-phase track, counting each phase from the loaded requirements. */
export function buildDeliveryPhases(requirements: readonly Requirement[]): DeliveryPhase[] {
  const countOf = (...groups: RequirementGroupId[]) =>
    groups.reduce((total, group) => total + countRequirements(group, requirements), 0);
  const phases: { id: PhaseId; count: number }[] = [
    { id: "discovery", count: countOf("human") },
    { id: "development", count: countOf("ai") },
    { id: "release", count: countOf("milestone") },
    { id: "archive", count: countOf("abnormal", "terminal") },
  ];
  return phases.map(({ id, count }) => {
    const meta = PHASE_META[id];
    return {
      id,
      label: meta.label,
      detail: meta.detail,
      count: count > 0 ? String(count) : "—",
      icon: meta.icon,
      color: meta.color,
      active: id === "discovery",
    };
  });
}

export interface MikaRuntimeCandidate {
  id: string;
  status?: string;
  provider?: string;
}

/**
 * The runtime Mika bootstraps on when a requirement chat starts: an online
 * runtime first, skipping the cloud provider the product keeps off agents.
 */
export function pickDefaultMikaRuntime(
  runtimes: readonly MikaRuntimeCandidate[],
): string | null {
  const usable = runtimes.filter((runtime) => runtime.provider !== "qoder_cloud");
  const online = usable.find((runtime) => runtime.status === "online");
  return online?.id ?? usable[0]?.id ?? null;
}

/** Resolve the `?tab` query value to a known console tab. */
export function tabFromParam(value: string | null | undefined): DeliveryTab {
  return value === "requirements" ? "requirements" : "overview";
}
