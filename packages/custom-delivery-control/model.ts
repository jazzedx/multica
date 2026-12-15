export type DeliveryTab = "overview" | "requirements";
export type PhaseId = "requirements" | "development" | "release" | "retrospective";
export type PhaseIcon = "check" | "code" | "launch" | "report";
export type RequirementGroupId = "human" | "ai" | "milestone" | "abnormal" | "terminal";
export type RequirementPriority = "必达" | "期望" | "可选";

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
}

export interface DeliveryMetric {
  label: string;
  value: string;
  color: string;
  bars: readonly number[];
}

export const DELIVERY_METRICS: readonly DeliveryMetric[] = [
  { label: "需求总数", value: "7", color: "#47d7ff", bars: [0.38, 0.66, 0.5, 0.84, 0.7, 1] },
  { label: "等待人类", value: "2", color: "#f7bf65", bars: [0.38, 0.66, 0.5, 1] },
  { label: "AI 执行中", value: "3", color: "#a78bfa", bars: [0.38, 0.66, 1] },
];

export const DELIVERY_PHASES: readonly DeliveryPhase[] = [
  { id: "requirements", label: "需求", detail: "2 条等待人类", count: "7", icon: "check", color: "#52e0ad", active: true },
  { id: "development", label: "研发", detail: "3 条 AI 执行中", count: "3", icon: "code", color: "#47d7ff", active: false },
  { id: "release", label: "上线", detail: "1 条部署中", count: "1", icon: "launch", color: "#f7bf65", active: false },
  { id: "retrospective", label: "复盘", detail: "暂无", count: "—", icon: "report", color: "#a78bfa", active: false },
];

export const OVERVIEW_STEPS: readonly OverviewStep[] = [
  { name: "调研", tag: "参考调研模板", icon: "check", neutral: false },
  { name: "分析", tag: "与用户需要成环", icon: "analysis", neutral: true },
  { name: "需求基线", tag: "产出产物清单", icon: "code", neutral: true },
];

export const REQUIREMENT_GROUPS: readonly RequirementGroup[] = [
  { id: "human", name: "等待人类", caption: "待基线确认 / 验收待定", color: "#f7bf65" },
  { id: "ai", name: "AI 执行中", caption: "研发中 / 交付中 / 部署中", color: "#47d7ff" },
  { id: "milestone", name: "结果里程碑", caption: "已验收 / 已交付 / 已部署 / 上线确认", color: "#52e0ad" },
  { id: "abnormal", name: "异常", caption: "暂停 / 返回待处理 / 已回滚", color: "#f87171" },
  { id: "terminal", name: "终态", caption: "已终止", color: "#64748b" },
];

export const REQUIREMENTS: readonly Requirement[] = [
  { id: "REQ-0241", title: "跨端消息已读同步", group: "human", status: "待基线确认", priority: "必达" },
  { id: "REQ-0238", title: "移动端通知栏点击跳转", group: "human", status: "验收待定", priority: "必达" },
  { id: "REQ-0235", title: "需求池字段与看板筛选对齐", group: "ai", status: "研发中", priority: "期望" },
  { id: "REQ-0230", title: "看板筛选性能优化", group: "ai", status: "部署中", priority: "必达" },
  { id: "REQ-0221", title: "需求覆盖率统计接入", group: "milestone", status: "上线确认", priority: "必达" },
  { id: "REQ-0218", title: "登录态同步异常修复", group: "abnormal", status: "暂停", priority: "必达" },
  { id: "REQ-0203", title: "旧版埋点清洗", group: "terminal", status: "已终止", priority: "可选" },
];

/** Requirements grouped in the mockup's fixed order, skipping empty groups. */
export function getGroupedRequirements(
  requirements: readonly Requirement[] = REQUIREMENTS,
  groups: readonly RequirementGroup[] = REQUIREMENT_GROUPS,
): { group: RequirementGroup; rows: Requirement[] }[] {
  return groups
    .map((group) => ({ group, rows: requirements.filter((row) => row.group === group.id) }))
    .filter((entry) => entry.rows.length > 0);
}

/** Number of requirements in a group, used by the list header count. */
export function countRequirements(
  group: RequirementGroupId,
  requirements: readonly Requirement[] = REQUIREMENTS,
): number {
  return requirements.filter((row) => row.group === group).length;
}

/** Resolve the `?tab` query value to a known console tab. */
export function tabFromParam(value: string | null | undefined): DeliveryTab {
  return value === "requirements" ? "requirements" : "overview";
}
