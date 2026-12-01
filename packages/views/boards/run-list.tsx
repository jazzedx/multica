"use client";

import type { ReactNode } from "react";
import { Wrench } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationRun } from "@multica/core/collaboration";
import type { AgentTask } from "@multica/core/types";
import { useActorName } from "@multica/core/workspace/hooks";
import { failureReasonLabel } from "../agents/components/tabs/task-failure";
import { TranscriptButton } from "../common/task-transcript/transcript-button";
import { useT, useTimeAgo } from "../i18n";
import { runFlowState, type FlowState } from "./boards-model";
import { useBoardsT } from "./i18n";

/** Rows shown before the list says how many it left out. */
const LIST_LIMIT = 8;

export const FLOW_STATE_CLASS: Record<FlowState, string> = {
  running: "text-brand",
  queued: "text-warning",
  failed: "text-destructive",
  done: "text-muted-foreground",
  idle: "text-muted-foreground",
};

/** The transcript dialog reads a task; a snapshot's run carries what it needs. */
function runAsTask(run: CollaborationRun): AgentTask {
  return {
    id: run.id,
    agent_id: run.agent_id,
    runtime_id: run.runtime_id,
    issue_id: run.issue_id,
    status: run.status as AgentTask["status"],
    priority: 0,
    dispatched_at: null,
    started_at: run.started_at,
    completed_at: run.completed_at,
    result: null,
    error: null,
    failure_reason: run.failure_reason ?? "",
    created_at: run.created_at,
    is_leader_task: run.is_leader_task,
    transcript_purged_at: run.transcript_purged_at,
    transcript_purged_by: run.transcript_purged_by,
  };
}

/**
 * Runs in the order given, each led by whatever the caller says it is about:
 * how it went, what it is doing or why it failed, when, and its transcript.
 */
export function RunList({
  runs,
  lead,
  limit = LIST_LIMIT,
  more,
  heading,
}: {
  runs: CollaborationRun[];
  lead: (run: CollaborationRun) => ReactNode;
  /** Replaces the list's own "Runs" title. */
  heading?: ReactNode;
  /** Rows shown before the list says how many it left out. */
  limit?: number;
  /** Replaces the line that says how many were left out, e.g. with a way to show them. */
  more?: (hidden: number) => ReactNode;
}) {
  const { t } = useBoardsT();
  const { t: tAgents } = useT("agents");
  const { getActorName } = useActorName();
  const timeAgo = useTimeAgo();
  if (runs.length === 0) return null;
  const hidden = runs.length - limit;
  return (
    <section className="space-y-1">
      <h3 className="text-caption font-medium text-muted-foreground">{heading ?? t(($) => $.tasks.columns.runs)}</h3>
      <ul className="m-0 list-none divide-y p-0">
        {runs.slice(0, limit).map((run) => {
          const state = runFlowState(run.status);
          const failure = state === "failed" && run.failure_reason ? failureReasonLabel(run.failure_reason, tAgents) : null;
          const label =
            run.status === "cancelled" ? t(($) => $.state.cancelled) : t(($) => $.state[state]);
          return (
            <li key={run.id} data-run={run.id} className="flex items-center gap-1.5 py-1.5">
              <div className="min-w-0 flex-1 space-y-0.5 text-caption">
                <div className="flex min-w-0 items-center gap-1.5">
                  {lead(run)}
                  <span className={cn("ml-auto shrink-0", FLOW_STATE_CLASS[state])}>{label}</span>
                </div>
                <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  {run.tool_calls > 0 ? (
                    <>
                      <Wrench
                        aria-label={t(($) => $.detail.tool_calls, { count: run.tool_calls })}
                        className="size-3 shrink-0"
                      />
                      <span className="shrink-0 tabular-nums">{run.tool_calls}</span>
                      {run.last_tool ? <span className="min-w-0 truncate font-mono">{run.last_tool}</span> : null}
                    </>
                  ) : null}
                  {failure ? <span className="min-w-0 truncate">{failure}</span> : null}
                  <span className="ml-auto shrink-0">{timeAgo(run.completed_at ?? run.started_at ?? run.created_at)}</span>
                </div>
              </div>
              {run.runtime_id ? (
                <TranscriptButton
                  task={runAsTask(run)}
                  agentName={getActorName("agent", run.agent_id)}
                  isLive={state === "running"}
                  title={t(($) => $.detail.view_transcript)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        more ? (
          more(hidden)
        ) : (
          <p className="text-caption text-muted-foreground">{t(($) => $.counts.more, { count: hidden })}</p>
        )
      ) : null}
    </section>
  );
}
