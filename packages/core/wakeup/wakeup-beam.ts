import type { AgentTask, ChatWakeup } from "../types";

export type WakeupBeamScope = "issue" | "chat";

export function beamKey(scope: WakeupBeamScope, id: string): string {
  return `${scope}:${id}`;
}

/** Latest run started by a member wakeup (not a platform system rule). */
export function latestIssueWakeupFireId(tasks: readonly AgentTask[] | undefined): string | null {
  let best: AgentTask | null = null;
  for (const task of tasks ?? []) {
    if (!task.wakeup_id || task.wakeup_system_rule) continue;
    if (!best || (task.created_at ?? "") > (best.created_at ?? "")) best = task;
  }
  return best?.id ?? null;
}

/** Most recently fired chat wakeup; prefers its run id, else wakeup id + fire time. */
export function latestChatWakeupFireId(wakeups: readonly ChatWakeup[] | undefined): string | null {
  let best: ChatWakeup | null = null;
  for (const wakeup of wakeups ?? []) {
    if (!wakeup.last_fired_at) continue;
    if (!best || wakeup.last_fired_at > best.last_fired_at!) best = wakeup;
  }
  if (!best) return null;
  return best.last_task_id ?? `${best.id}:${best.last_fired_at}`;
}
