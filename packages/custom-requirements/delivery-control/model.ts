import type { Issue, IssuePriority, IssueStatusCategory } from "@multica/core/types";

export type DeliveryTab = "overview" | "requirements";
export type PhaseId = "discovery" | "development" | "release" | "archive";
export type PhaseIcon = "check" | "code" | "launch" | "report";
export type RequirementGroupId = "human" | "ai" | "milestone" | "abnormal" | "terminal";
export type RequirementPriority = "必达" | "期望" | "可选" | "未设置";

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

export interface Requirement {
  id: string;
  title: string;
  group: RequirementGroupId;
  status: string;
  priority: RequirementPriority;
  /** Where clicking the row navigates; omitted when the row is not linked. */
  href?: string;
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

export function requirementFromIssue(issue: Issue): Requirement {
  const statusName = issue.status_name?.trim();
  return {
    id: issue.identifier || issue.id,
    title: issue.title,
    group: requirementGroupOf(issue),
    status: statusName || issue.status,
    priority: requirementPriorityOf(issue.priority),
  };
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
