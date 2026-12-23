"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, ListTodo } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  formatDuration,
  formatRelative,
  runDisplayKeyById,
  type ConsoleSnapshot,
  type MyTaskItem,
} from "./model";
import { buttonClass, headingClass, MonoTag, Panel, PanelHeader, subTextClass, TonePill } from "./primitives";
import type { Tone } from "./model";

const KIND_TONE: Record<MyTaskItem["action_kind"], Tone> = {
  signoff: "amber",
  execute: "indigo",
  fix: "red",
  wait: "gray",
};

const KIND_LABEL: Record<MyTaskItem["action_kind"], string> = {
  signoff: CONSOLE_COPY.myTasksKindSignoff,
  execute: CONSOLE_COPY.myTasksKindExecute,
  fix: CONSOLE_COPY.myTasksKindFix,
  wait: CONSOLE_COPY.myTasksKindWait,
};

const STATUS_TONE: Record<MyTaskItem["status"], Tone> = {
  passed: "green",
  failed: "red",
  blocked: "red",
  running: "indigo",
  pending: "gray",
  cancelled: "gray",
};

interface MyTaskGroup {
  key: string;
  assignee: string;
  assigneeType: MyTaskItem["assignee_type"];
  tasks: MyTaskItem[];
}

function issueHref(identifier: string): string {
  const slug =
    typeof window !== "undefined"
      ? window.location.pathname.split("/").filter(Boolean)[0] ?? ""
      : "";
  const encoded = encodeURIComponent(identifier);
  return slug ? `/${slug}/issues/${encoded}` : `/issues/${encoded}`;
}

function groupTasks(tasks: readonly MyTaskItem[]): MyTaskGroup[] {
  const byKey = new Map<string, MyTaskGroup>();
  for (const task of tasks) {
    const key = `${task.assignee_type}:${task.assignee}`;
    const existing = byKey.get(key);
    if (existing) existing.tasks.push(task);
    else {
      byKey.set(key, {
        key,
        assignee: task.assignee,
        assigneeType: task.assignee_type,
        tasks: [task],
      });
    }
  }
  return [...byKey.values()].sort(
    (left, right) =>
      right.tasks.length - left.tasks.length || left.assignee.localeCompare(right.assignee),
  );
}

function assigneeTypeLabel(type: MyTaskItem["assignee_type"]): string {
  if (type === "member") return "成员";
  if (type === "agent") return "Agent";
  return "未指派";
}

export function MyTasksView({
  snapshot,
  onOpenRun,
}: {
  snapshot: ConsoleSnapshot;
  onOpenRun: (nodeId: string, runId: string) => void;
}) {
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const tasks = useMemo(() => snapshot.my_tasks ?? [], [snapshot.my_tasks]);
  const groups = useMemo(() => groupTasks(tasks), [tasks]);
  const visibleGroups = useMemo(
    () => (assigneeFilter === "all" ? groups : groups.filter((group) => group.key === assigneeFilter)),
    [groups, assigneeFilter],
  );

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={headingClass}>{CONSOLE_COPY.myTasksTitle}</h1>
          <p className={cn("mt-1 max-w-[760px]", subTextClass)}>{CONSOLE_COPY.myTasksSubtitle}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setAssigneeFilter("all")}
            aria-pressed={assigneeFilter === "all"}
            className={cn(buttonClass.base, buttonClass.small, assigneeFilter === "all" ? buttonClass.primary : buttonClass.default)}
          >
            {CONSOLE_COPY.filterAll}
          </button>
          {groups.map((group) => (
            <button
              key={group.key}
              type="button"
              onClick={() => setAssigneeFilter(group.key)}
              aria-pressed={assigneeFilter === group.key}
              className={cn(
                buttonClass.base,
                buttonClass.small,
                assigneeFilter === group.key ? buttonClass.primary : buttonClass.default,
              )}
            >
              {`${group.assignee} · ${group.tasks.length}`}
            </button>
          ))}
        </div>
      </div>

      {tasks.length === 0 ? (
        <Panel className="p-8 text-center">
          <ListTodo className="mx-auto size-6 text-[#cbd5e1]" aria-hidden="true" />
          <div className="mt-2 text-[13px] font-bold text-[#0f172a]">{CONSOLE_COPY.myTasksEmptyTitle}</div>
          <p className="mt-1 text-[12px] text-[#64748b]">{CONSOLE_COPY.myTasksEmptyHint}</p>
        </Panel>
      ) : (
        <div className="space-y-3">
          {visibleGroups.map((group) => (
            <div key={group.key} data-assignee-group={group.assignee}>
              <Panel className="overflow-hidden">
                <PanelHeader
                  title={
                    <span className="flex items-center gap-2">
                      <span>{group.assignee}</span>
                      <TonePill tone={group.assigneeType === "unassigned" ? "gray" : "indigo"} className="px-1.5 text-[10px]">
                        {assigneeTypeLabel(group.assigneeType)}
                      </TonePill>
                    </span>
                  }
                  subtitle={CONSOLE_COPY.myTasksGroupCount(group.tasks.length)}
                />
                <div className="divide-y divide-[#eef2f7]">
                  {group.tasks.map((task) => (
                    <article key={task.id} className="px-4 py-3" data-my-task-id={task.id}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <MonoTag>{task.issue_identifier}</MonoTag>
                          <TonePill tone={STATUS_TONE[task.status]} className="px-1.5 text-[10px]">
                            {task.status_label}
                          </TonePill>
                          <TonePill tone={KIND_TONE[task.action_kind]} className="px-1.5 text-[10px]">
                            {KIND_LABEL[task.action_kind]}
                          </TonePill>
                        </div>
                        <div className="mt-1 text-[13px] font-bold text-[#0f172a]">{task.issue_title}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#64748b]">
                          <span>{`${CONSOLE_COPY.myTasksStation}：${task.station_name || task.station_key}`}</span>
                          <span aria-hidden="true">{"·"}</span>
                          <span>
                            {task.waiting_seconds !== null
                              ? `${CONSOLE_COPY.myTasksWaiting(formatDuration(task.waiting_seconds))} · ${formatRelative(task.waiting_since)}`
                              : CONSOLE_COPY.myTasksNoReason}
                          </span>
                          <span aria-hidden="true">{"·"}</span>
                          <span className="font-mono">
                            {runDisplayKeyById(snapshot, task.run_id)}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <a
                          href={issueHref(task.issue_identifier)}
                          className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
                        >
                          {CONSOLE_COPY.myTasksOpenIssue}
                        </a>
                        <button
                          type="button"
                          onClick={() => onOpenRun(task.node_id, task.run_id)}
                          className={cn(buttonClass.base, buttonClass.small, buttonClass.primary)}
                        >
                          {CONSOLE_COPY.myTasksOpenRun}
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 grid gap-2 min-[1180px]:grid-cols-2">
                      <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5">
                        <div className="text-[10px] text-[#94a3b8]">{CONSOLE_COPY.myTasksReason}</div>
                        <div className="mt-0.5 flex items-start gap-1.5 text-[11.5px] text-[#334155]">
                          {task.reason ? (
                            <AlertTriangle className="mt-0.5 size-3 shrink-0 text-[#d97706]" aria-hidden="true" />
                          ) : null}
                          <span className="break-words">{task.reason || CONSOLE_COPY.myTasksNoReason}</span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5">
                        <div className="text-[10px] text-[#94a3b8]">{CONSOLE_COPY.myTasksNextAction}</div>
                        <div className="mt-0.5 text-[11.5px] font-semibold text-[#334155]">{task.next_action}</div>
                        <div className="mt-0.5 break-words text-[10.5px] text-[#64748b]">{task.next_action_detail}</div>
                      </div>
                    </div>
                    </article>
                  ))}
                </div>
              </Panel>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
