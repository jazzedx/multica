"use client";

import type { ReactNode } from "react";
import { Lock, Wrench } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { SquadGraphIssue, SquadGraphRun } from "@multica/core/squads";
import type { AgentTask } from "@multica/core/types";
import { useActorName } from "@multica/core/workspace/hooks";
import { ActorAvatar } from "../common/actor-avatar";
import { TranscriptButton } from "../common/task-transcript/transcript-button";
import { useT, useTimeAgo } from "../i18n";
import { StatusIcon } from "../issues/components/status-icon";
import { useStatusLabel } from "../issues/utils/status-label";
import { AppLink } from "../navigation";
import { useSquadGraphT } from "./i18n";
import { RequesterMark } from "./squad-graph-canvas";
import {
  NO_REQUESTER,
  runFlowState,
  type SquadActorNode,
  type SquadFlowState,
  type SquadGraphModel,
  type SquadIssueNode,
  type SquadOutcomeNode,
  type SquadRestrictedNode,
} from "./squad-graph-model";

/** Rows shown before a list says how many it left out. */
const LIST_LIMIT = 8;

const STATE_CLASS: Record<SquadFlowState, string> = {
  running: "text-brand",
  queued: "text-warning",
  failed: "text-destructive",
  done: "text-muted-foreground",
  idle: "text-muted-foreground",
};

/**
 * What the picked node stands for: an issue's runs, an agent's queue, the
 * issues behind an outcome, the runs on issues the viewer may not see. With only a requester picked, their open issues.
 * Renders nothing when neither is picked.
 */
export function SquadGraphDetail({
  model,
  selected,
  requester,
}: {
  model: SquadGraphModel;
  selected: string | null;
  requester: string | null;
}) {
  const node = selected ? model.nodes.find((candidate) => candidate.id === selected) : undefined;
  // Remounting per target replays the entry fade, so a new pick reads as new.
  let body: ReactNode = null;
  if (node?.kind === "issue") body = <IssueDetail node={node} model={model} />;
  else if (node?.kind === "restricted") body = <RestrictedDetail node={node} />;
  else if (node?.kind === "actor") body = <ActorDetail node={node} model={model} />;
  else if (node?.kind === "outcome") body = <OutcomeDetail node={node} model={model} />;
  else if (requester) body = <RequesterDetail requester={requester} model={model} />;
  if (!body) return null;
  return (
    <div key={node?.id ?? `requester:${requester}`} className="animate-inbox-enter-fade space-y-3">
      {body}
    </div>
  );
}

function IssueDetail({ node, model }: { node: SquadIssueNode; model: SquadGraphModel }) {
  const { t } = useSquadGraphT();
  const { getActorName } = useActorName();
  const { issue } = node;
  const blockers = issue.blocked_by.map((id) => model.issueById.get(id)).filter((entry) => !!entry);
  return (
    <>
      <IssueHeading issue={issue} />
      <dl className="space-y-1 text-caption">
        <Fact label={t(($) => $.requester.label)}>
          <RequesterName requester={node.requester} />
        </Fact>
        {node.waiting ? (
          <Fact label={t(($) => $.detail.waiting_for)}>
            {blockers.length > 0
              ? blockers.map((blocker) => <IssueLink key={blocker.id} issue={blocker} />)
              : issue.blocked_count}
          </Fact>
        ) : null}
      </dl>
      <RunList
        runs={node.runs}
        lead={(run) => (
          <>
            <ActorAvatar actorType="agent" actorId={run.agent_id} size="xs" profileLink={false} />
            <span className="min-w-0 truncate">{getActorName("agent", run.agent_id)}</span>
          </>
        )}
      />
    </>
  );
}

/** Who ran and how it went; what it was about is not the viewer's to see. */
function RestrictedDetail({ node }: { node: SquadRestrictedNode }) {
  const { t } = useSquadGraphT();
  const { getActorName } = useActorName();
  return (
    <>
      <div className="space-y-1">
        <RestrictedLabel className="text-label font-medium" />
        <p className="text-caption text-muted-foreground">{t(($) => $.restricted.hint)}</p>
      </div>
      <RunList
        runs={node.runs}
        lead={(run) => (
          <>
            <ActorAvatar actorType="agent" actorId={run.agent_id} size="xs" profileLink={false} />
            <span className="min-w-0 truncate">{getActorName("agent", run.agent_id)}</span>
          </>
        )}
      />
    </>
  );
}

function RestrictedLabel({ className }: { className?: string }) {
  const { t } = useSquadGraphT();
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{t(($) => $.restricted.title)}</span>
    </span>
  );
}

function ActorDetail({ node, model }: { node: SquadActorNode; model: SquadGraphModel }) {
  const { t } = useT("squads");
  const paths = useWorkspacePaths();
  const { actor } = node;
  // What is in flight leads; the rest stays newest first.
  const runs = [...node.runs].sort((a, b) => Number(inFlight(b)) - Number(inFlight(a)));
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <ActorAvatar actorType={actor.type} actorId={actor.id} size="sm" showStatusDot profileLink={false} />
        <div className="min-w-0">
          {actor.type === "agent" ? (
            <AppLink
              href={paths.agentDetail(actor.id)}
              newTabTitle={actor.name}
              className="block truncate text-label font-medium hover:underline"
            >
              {actor.name}
            </AppLink>
          ) : (
            <p className="truncate text-label font-medium">{actor.name}</p>
          )}
          <p className="truncate text-caption text-muted-foreground">
            {[
              node.leader ? t(($) => $.members_tab.leader_chip) : t(($) => $.member_type[actor.type]),
              actor.role,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>
      {actor.type === "agent" ? (
        <RunList
          runs={runs}
          lead={(run) => {
            if (run.restricted) return <RestrictedLabel className="text-muted-foreground" />;
            const issue = model.issueById.get(run.issue_id);
            return (
              <>
                {issue ? <IssueLink issue={issue} /> : null}
                <RequesterMark requester={model.requesterByIssue.get(run.issue_id) ?? NO_REQUESTER} />
                <span className="min-w-0 truncate text-muted-foreground">{issue?.title}</span>
              </>
            );
          }}
        />
      ) : null}
    </>
  );
}

function OutcomeDetail({ node, model }: { node: SquadOutcomeNode; model: SquadGraphModel }) {
  const { t } = useSquadGraphT();
  return (
    <>
      <p className="text-label font-medium">{t(($) => $.outcome[node.outcome])}</p>
      <IssueList issues={node.issues} model={model} />
    </>
  );
}

function RequesterDetail({ requester, model }: { requester: string; model: SquadGraphModel }) {
  const open = model.nodes.filter((node): node is SquadIssueNode => node.kind === "issue" && node.requester === requester);
  return (
    <>
      <div className="flex min-w-0 items-center gap-2 text-label font-medium">
        <RequesterName requester={requester} />
      </div>
      <IssueList issues={open.map((node) => node.issue)} model={model} states={new Map(open.map((node) => [node.issue.id, node.state]))} />
    </>
  );
}

function IssueHeading({ issue }: { issue: SquadGraphIssue }) {
  const wsId = useWorkspaceId();
  const { colorOf, iconOf, categoryOf } = useIssueStatuses(wsId);
  const statusLabel = useStatusLabel(wsId);
  return (
    <div className="space-y-1">
      <div className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        <StatusIcon
          status={issue.status}
          color={colorOf(issue.status)}
          icon={iconOf(issue.status)}
          category={categoryOf(issue.status)}
          className="h-3.5 w-3.5 shrink-0"
        />
        <IssueLink issue={issue} />
        <span className="min-w-0 truncate">{statusLabel(issue.status)}</span>
      </div>
      <p className="line-clamp-2 text-label font-medium">{issue.title}</p>
    </div>
  );
}

function IssueLink({ issue }: { issue: Pick<SquadGraphIssue, "id" | "identifier"> }) {
  const paths = useWorkspacePaths();
  return (
    <AppLink
      href={paths.issueDetail(issueRouteRef(issue))}
      newTabTitle={issue.identifier}
      className="shrink-0 tabular-nums text-muted-foreground transition-colors hover:text-foreground"
    >
      {issue.identifier}
    </AppLink>
  );
}

function RequesterName({ requester }: { requester: string }) {
  const { t } = useSquadGraphT();
  const { getActorName } = useActorName();
  return (
    <>
      <RequesterMark requester={requester} />
      <span className="min-w-0 truncate">
        {requester === NO_REQUESTER ? t(($) => $.requester.automation) : getActorName("member", requester)}
      </span>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-6 items-center gap-2">
      <dt className="w-24 shrink-0 truncate text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</dd>
    </div>
  );
}

function IssueList({
  issues,
  model,
  states,
}: {
  issues: SquadGraphIssue[];
  model: SquadGraphModel;
  /** Flow state per issue id, where the list is of open issues. */
  states?: Map<string, SquadFlowState>;
}) {
  const { t } = useSquadGraphT();
  const hidden = issues.length - LIST_LIMIT;
  return (
    <ul className="m-0 list-none space-y-1 p-0 text-caption">
      {issues.slice(0, LIST_LIMIT).map((issue) => {
        const state = states?.get(issue.id);
        return (
          <li key={issue.id} className="flex min-h-6 min-w-0 items-center gap-1.5">
            <IssueLink issue={issue} />
            <span className="min-w-0 flex-1 truncate">{issue.title}</span>
            {state && state !== "idle" ? (
              <span className={cn("shrink-0", STATE_CLASS[state])}>{t(($) => $.state[state])}</span>
            ) : null}
            {states ? null : <RequesterMark requester={model.requesterByIssue.get(issue.id) ?? NO_REQUESTER} />}
          </li>
        );
      })}
      {hidden > 0 ? <li className="text-muted-foreground">{t(($) => $.more, { count: hidden })}</li> : null}
    </ul>
  );
}

const inFlight = (run: SquadGraphRun) => {
  const state = runFlowState(run.status);
  return state === "running" || state === "queued";
};

/** The transcript dialog reads a task; a graph run carries what it needs. */
function runAsTask(run: SquadGraphRun): AgentTask {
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
  };
}

function RunList({ runs, lead }: { runs: SquadGraphRun[]; lead: (run: SquadGraphRun) => ReactNode }) {
  const { t } = useSquadGraphT();
  const { getActorName } = useActorName();
  const timeAgo = useTimeAgo();
  if (runs.length === 0) return null;
  const hidden = runs.length - LIST_LIMIT;
  return (
    <section className="space-y-1">
      <h3 className="text-caption font-medium text-muted-foreground">{t(($) => $.detail.runs)}</h3>
      <ul className="m-0 list-none divide-y p-0">
        {runs.slice(0, LIST_LIMIT).map((run) => {
          const state = runFlowState(run.status);
          const label =
            run.status === "cancelled" ? t(($) => $.state.cancelled) : t(($) => $.state[state]);
          return (
            <li key={run.id} data-run={run.id} className="flex items-center gap-1.5 py-1.5">
              <div className="min-w-0 flex-1 space-y-0.5 text-caption">
                <div className="flex min-w-0 items-center gap-1.5">
                  {lead(run)}
                  <span className={cn("ml-auto shrink-0", STATE_CLASS[state])}>{label}</span>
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
        <p className="text-caption text-muted-foreground">{t(($) => $.more, { count: hidden })}</p>
      ) : null}
    </section>
  );
}
