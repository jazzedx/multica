import type {
  ConsoleNode,
  ConsoleStation,
  InboxEscalation,
  InboxSignoff,
  InboxSnapshot,
  InboxStuck,
} from "./model";

export const INBOX_SLA_HOURS = 24;
export const INBOX_SLA_SECONDS = 24 * 60 * 60;

export interface InboxSummary {
  total: number;
  signoff: number;
  stuck: number;
  escalation: number;
  overdueStuck: number;
  longestWaitSeconds: number | null;
  avgWaitSeconds: number | null;
}

export function resolveWaitedSeconds(input: {
  waitingSince?: string | null;
  waitedSeconds?: number | null;
  now?: number;
}): number | null {
  const now = input.now ?? Date.now();
  const candidates: number[] = [];
  if (typeof input.waitingSince === "string" && input.waitingSince.trim()) {
    const started = Date.parse(input.waitingSince);
    if (Number.isFinite(started) && Number.isFinite(now)) {
      candidates.push(Math.max(0, Math.round((now - started) / 1000)));
    }
  }
  if (
    typeof input.waitedSeconds === "number" &&
    Number.isFinite(input.waitedSeconds) &&
    input.waitedSeconds >= 0
  ) {
    candidates.push(Math.round(input.waitedSeconds));
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}

export function isInboxOverdue(waitedSeconds: number | null | undefined): boolean {
  return (
    typeof waitedSeconds === "number" &&
    Number.isFinite(waitedSeconds) &&
    waitedSeconds > INBOX_SLA_SECONDS
  );
}

function waitedForSignoff(item: InboxSignoff, now: number): number | null {
  return resolveWaitedSeconds({ waitingSince: item.waiting_since, now });
}

function waitedForEscalation(item: InboxEscalation, now: number): number | null {
  return resolveWaitedSeconds({ waitingSince: item.waiting_since, now });
}

function waitedForStuck(item: InboxStuck, now: number): number | null {
  return resolveWaitedSeconds({
    waitingSince: item.waiting_since,
    waitedSeconds: item.waited_seconds,
    now,
  });
}

export function summarizeInbox(
  inbox: InboxSnapshot | null | undefined,
  now: number = Date.now(),
): InboxSummary {
  if (!inbox) {
    return {
      total: 0,
      signoff: 0,
      stuck: 0,
      escalation: 0,
      overdueStuck: 0,
      longestWaitSeconds: null,
      avgWaitSeconds: null,
    };
  }
  const signoffs = Array.isArray(inbox.waiting_signoffs) ? inbox.waiting_signoffs : [];
  const stuckItems = Array.isArray(inbox.stuck) ? inbox.stuck : [];
  const escalations = Array.isArray(inbox.escalations) ? inbox.escalations : [];
  const waits: number[] = [];
  for (const item of signoffs) {
    const waited = waitedForSignoff(item, now);
    if (waited !== null) waits.push(waited);
  }
  for (const item of escalations) {
    const waited = waitedForEscalation(item, now);
    if (waited !== null) waits.push(waited);
  }
  let overdueStuck = 0;
  for (const item of stuckItems) {
    const waited = waitedForStuck(item, now);
    if (waited !== null) waits.push(waited);
    if (isInboxOverdue(waited)) overdueStuck += 1;
  }
  const longestWaitSeconds = waits.length > 0 ? Math.max(...waits) : null;
  const avgWaitSeconds =
    waits.length > 0 ? Math.round(waits.reduce((sum, value) => sum + value, 0) / waits.length) : null;
  return {
    total: signoffs.length + stuckItems.length + escalations.length,
    signoff: signoffs.length,
    stuck: stuckItems.length,
    escalation: escalations.length,
    overdueStuck,
    longestWaitSeconds,
    avgWaitSeconds,
  };
}

export type StuckOwnerSource =
  | "takeover_actor"
  | "node_assignee"
  | "task_run_agent"
  | "station_handler"
  | "run_initiator"
  | "unassigned";

export interface StuckOwner {
  source: StuckOwnerSource;
  descriptor: string;
  label: string;
}

export interface StuckGuidance {
  why: string;
  nextOwner: StuckOwner;
  nextStep: string;
}

const PLACEHOLDER_OWNERS = new Set(["", "未指派", "—", "-", "--"]);

function cleanOwner(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return PLACEHOLDER_OWNERS.has(trimmed) ? "" : trimmed;
}

export function resolveStuckOwner(input: {
  item: InboxStuck;
  node?: Pick<ConsoleNode, "assignee"> | null;
  station?: Pick<ConsoleStation, "name" | "handler_type" | "handler_id"> | null;
  runInitiator?: string | null;
}): StuckOwner {
  const { item, node, station, runInitiator } = input;
  const takeoverActor = item.followup?.active ? cleanOwner(item.followup.actor) : "";
  if (takeoverActor) {
    return { source: "takeover_actor", descriptor: "人工接管人", label: takeoverActor };
  }
  const nodeAssignee = cleanOwner(node?.assignee);
  if (nodeAssignee) {
    return { source: "node_assignee", descriptor: "节点负责人", label: nodeAssignee };
  }
  const taskRunAgent = cleanOwner(item.latest_task_run?.agent_name);
  if (taskRunAgent) {
    return { source: "task_run_agent", descriptor: "执行 Agent", label: taskRunAgent };
  }
  const handlerType = station?.handler_type?.trim() ?? "";
  const handlerId = station?.handler_id?.trim() ?? "";
  const stationName = cleanOwner(station?.name);
  if ((handlerType === "member" || handlerType === "agent") && handlerId && stationName) {
    return { source: "station_handler", descriptor: "工位负责人", label: stationName };
  }
  const initiator = cleanOwner(runInitiator);
  if (initiator) {
    return { source: "run_initiator", descriptor: "运行发起人", label: initiator };
  }
  return { source: "unassigned", descriptor: "未指派", label: "请先在 Issue 指派负责人" };
}

export function stuckNextStep(item: InboxStuck): string {
  switch (item.kind) {
    case "blocked":
      return "先确认阻塞原因并处理；可恢复推进或退回修改到流程工位，无需继续时终止运行。";
    case "evidence_pending":
      return "证据已到达，重新处理后由控制循环使用现有证据判门推进。";
    case "dispatched_no_evidence":
      return "先确认执行 Agent 是否仍在运行；必要时重新派发，或转人工接管后补齐证据。";
    case "evidence_chain_invalid":
      return "先核对证据链与校验失败原因，再转人工接管或重新派发补齐证据。";
    default:
      return "核对卡住原因后选择重新派发、转人工接管或终止运行。";
  }
}

export function describeStuckGuidance(input: {
  item: InboxStuck;
  node?: Pick<ConsoleNode, "assignee"> | null;
  station?: Pick<ConsoleStation, "name" | "handler_type" | "handler_id"> | null;
  runInitiator?: string | null;
}): StuckGuidance {
  return {
    why: input.item.reason.trim() || "—",
    nextOwner: resolveStuckOwner(input),
    nextStep: stuckNextStep(input.item),
  };
}
