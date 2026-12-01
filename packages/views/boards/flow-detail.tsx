"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { Lock, Users } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import type { CollaborationIssue, CollaborationRun } from "@multica/core/collaboration";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { ActorAvatar } from "../common/actor-avatar";
import { useT } from "../i18n";
import { StatusIcon } from "../issues/components/status-icon";
import { useStatusLabel } from "../issues/utils/status-label";
import { AppLink } from "../navigation";
import {
  NO_REQUESTER,
  NO_SQUAD,
  runFlowState,
  type CollaborationIndex,
  type FlowAgentNode,
  type FlowIssueNode,
  type FlowMemberNode,
  type FlowModel,
  type FlowRestrictedNode,
  type FlowSquadNode,
} from "./boards-model";
import { useBoardsT } from "./i18n";
import { RequesterMark } from "./requester-mark";
import { FLOW_STATE_CLASS, RunList } from "./run-list";

/** Rows shown before a list says how many it left out. */
const LIST_LIMIT = 10;

const noSquadName = () => null;

/**
 * What the picked node stands for: a requester's issues, an issue's runs, an
 * agent's runs, a squad's agents and issues, the issues behind an outcome,
 * the runs on issues the viewer may not see. With nothing picked and a
 * requester filter on, that requester's open issues. Renders nothing when
 * neither is on the picture.
 */
export function FlowDetail({
  model,
  index,
  selected,
  requester = null,
  squadName = noSquadName,
}: {
  model: FlowModel;
  index: CollaborationIndex;
  selected: string | null;
  /** The requester filter, where the picture has one. */
  requester?: string | null;
  squadName?: (squadId: string) => string | null;
}) {
  const { t } = useBoardsT();
  const node = selected ? model.nodes.find((candidate) => candidate.id === selected) : undefined;
  const nameOfSquad = (squadId: string) =>
    squadId === NO_SQUAD ? t(($) => $.no_squad) : (squadName(squadId) ?? t(($) => $.unknown_squad));
  // Where no column says who asked, each issue in a list does.
  const marked = !model.columns.includes("requesters");

  let body: ReactNode = null;
  if (!node) {
    if (requester) {
      const open = model.nodes.flatMap((candidate) =>
        candidate.kind === "issue" && candidate.requester === requester ? [candidate.issue] : [],
      );
      body = <RequesterDetail requester={requester} issues={open} index={index} />;
    }
  } else if (node.kind === "requester") {
    body = <RequesterDetail requester={node.requester} issues={node.issues} index={index} />;
  } else if (node.kind === "issue") {
    body = <IssueDetail node={node} index={index} />;
  } else if (node.kind === "restricted") {
    body = <RestrictedDetail node={node} />;
  } else if (node.kind === "agent") {
    body = <AgentDetail node={node} index={index} squad={nameOfSquad(node.squadId)} marked={marked} />;
  } else if (node.kind === "member") {
    body = <MemberDetail node={node} />;
  } else if (node.kind === "squad") {
    body = (
      <SquadDetail
        node={node}
        index={index}
        name={nameOfSquad(node.squadId)}
        linked={node.squadId !== NO_SQUAD && squadName(node.squadId) !== null}
      />
    );
  } else if (node.kind === "outcome") {
    body = (
      <>
        <h3 className="text-body font-medium">{t(($) => $.outcome[node.outcome])}</h3>
        <IssueList issues={node.issues} index={index} marked={marked} />
      </>
    );
  }
  if (!body) return null;
  // Remounting per target replays the entry fade, so a new pick reads as new.
  return (
    <div key={node?.id ?? `requester:${requester}`} className="animate-inbox-enter-fade space-y-3">
      {body}
    </div>
  );
}

function RequesterName({ requester }: { requester: string }) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  return (
    <>
      <RequesterMark requester={requester} />
      <span className="min-w-0 truncate">
        {requester === NO_REQUESTER ? t(($) => $.automation) : getActorName("member", requester)}
      </span>
    </>
  );
}

function RequesterDetail({
  requester,
  issues,
  index,
}: {
  requester: string;
  issues: CollaborationIssue[];
  index: CollaborationIndex;
}) {
  return (
    <>
      <h3 className="flex min-w-0 items-center gap-1.5 text-body font-medium">
        <RequesterName requester={requester} />
      </h3>
      <IssueList issues={issues} index={index} />
    </>
  );
}

function IssueDetail({ node, index }: { node: FlowIssueNode; index: CollaborationIndex }) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const { issue } = node;
  const blockers = issue.blocked_by.flatMap((id) => index.issueById.get(id) ?? []);
  const fact = "flex min-h-6 items-center gap-2";
  const term = "w-24 shrink-0 truncate text-muted-foreground";
  const value = "flex min-w-0 flex-1 flex-wrap items-center gap-1.5";
  return (
    <>
      <div className="space-y-1">
        <div className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          <BoardStatusIcon status={issue.status} />
          <BoardIssueLink issue={issue} />
          <span className="min-w-0 truncate">{statusLabel(issue.status)}</span>
        </div>
        <h3 className="line-clamp-2 text-body font-medium">{issue.title}</h3>
      </div>
      <dl className="space-y-1 text-caption">
        <div className={fact}>
          <dt className={term}>{t(($) => $.columns.requesters)}</dt>
          <dd className={value}>
            <RequesterName requester={node.requester} />
          </dd>
        </div>
        {node.waiting ? (
          <div className={fact}>
            <dt className={term}>{t(($) => $.detail.waiting_for)}</dt>
            <dd className={value}>
              {/* A blocker outside the snapshot has no name here, only a count. */}
              {blockers.length > 0
                ? blockers.map((blocker) => <BoardIssueLink key={blocker.id} issue={blocker} />)
                : issue.blocked_count}
            </dd>
          </div>
        ) : null}
      </dl>
      <BoardRunList runs={node.runs} lead={(run) => <RunAgent run={run} />} />
    </>
  );
}

/** Who ran and how it went; what it was about is not the viewer's to see. */
function RestrictedDetail({ node }: { node: FlowRestrictedNode }) {
  const { t } = useBoardsT();
  return (
    <>
      <div className="space-y-1">
        <h3 className="flex min-w-0 items-center gap-1.5 text-body font-medium">
          <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{t(($) => $.restricted_issues.title)}</span>
        </h3>
        <p className="text-caption text-muted-foreground">{t(($) => $.restricted_issues.hint)}</p>
      </div>
      <BoardRunList runs={node.runs} lead={(run) => <RunAgent run={run} />} />
    </>
  );
}

function AgentDetail({
  node,
  index,
  squad,
  marked,
}: {
  node: FlowAgentNode;
  index: CollaborationIndex;
  squad: string;
  marked: boolean;
}) {
  const { t } = useBoardsT();
  const { t: tSquads } = useT("squads");
  const { getActorName } = useActorName();
  const paths = useWorkspacePaths();
  const name = getActorName("agent", node.agentId);
  return (
    <>
      <div className="space-y-1">
        <h3 className="flex min-w-0 items-center gap-1.5 text-body font-medium">
          <ActorAvatar actorType="agent" actorId={node.agentId} size="sm" showStatusDot profileLink={false} />
          <AppLink
            href={paths.agentDetail(node.agentId)}
            title={t(($) => $.detail.open_agent)}
            newTabTitle={name}
            className="min-w-0 truncate transition-colors hover:text-brand"
          >
            {name}
          </AppLink>
        </h3>
        {node.roster ? (
          // On the squad's own graph the squad goes without saying; the
          // agent's place in it does not.
          <p className="truncate text-caption text-muted-foreground">
            {[node.leader ? t(($) => $.leader) : tSquads(($) => $.member_type.agent), node.roster.role]
              .filter(Boolean)
              .join(" · ")}
          </p>
        ) : node.guest ? (
          <p className="truncate text-caption text-muted-foreground">{t(($) => $.detail.guest)}</p>
        ) : (
          <p className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
            <Users aria-hidden="true" className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{squad}</span>
            {node.leader ? <span className="shrink-0">· {t(($) => $.leader)}</span> : null}
          </p>
        )}
      </div>
      <BoardRunList runs={node.runs} lead={(run) => <RunIssue run={run} index={index} marked={marked} />} />
    </>
  );
}

function MemberDetail({ node }: { node: FlowMemberNode }) {
  const { t } = useT("squads");
  const { getActorName } = useActorName();
  return (
    <div className="space-y-1">
      <h3 className="flex min-w-0 items-center gap-1.5 text-body font-medium">
        <ActorAvatar actorType="member" actorId={node.memberId} size="sm" showStatusDot profileLink={false} />
        <span className="min-w-0 truncate">{getActorName("member", node.memberId)}</span>
      </h3>
      <p className="truncate text-caption text-muted-foreground">
        {[t(($) => $.member_type.member), node.role].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}

function SquadDetail({
  node,
  index,
  name,
  linked,
}: {
  node: FlowSquadNode;
  index: CollaborationIndex;
  name: string;
  /** The squad is one the viewer can open. */
  linked: boolean;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  const paths = useWorkspacePaths();
  const issues: CollaborationIssue[] = [];
  for (const run of node.runs) {
    const issue = run.restricted ? undefined : index.issueById.get(run.issue_id);
    if (issue && !issues.includes(issue)) issues.push(issue);
  }
  return (
    <>
      <h3 className="flex min-w-0 items-center gap-1.5 text-body font-medium">
        <Users aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        {!linked ? (
          <span className="min-w-0 truncate">{name}</span>
        ) : (
          <AppLink
            href={paths.squadDetail(node.squadId)}
            title={t(($) => $.detail.open_squad)}
            newTabTitle={name}
            className="min-w-0 truncate transition-colors hover:text-brand"
          >
            {name}
          </AppLink>
        )}
      </h3>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-caption">
        <dt className="truncate text-muted-foreground">{t(($) => $.detail.open_issues)}</dt>
        <dd className="text-right tabular-nums">{node.open}</dd>
        <dt className="truncate text-muted-foreground">{t(($) => $.outcome.attention)}</dt>
        <dd className={cn("text-right tabular-nums", node.attention > 0 && "text-destructive")}>{node.attention}</dd>
        <dt className="truncate text-muted-foreground">{t(($) => $.detail.failed_runs)}</dt>
        <dd className="text-right tabular-nums">
          {node.failedRuns}/{node.runs.length}
        </dd>
        <dt className="truncate text-muted-foreground">{t(($) => $.detail.internal_handoffs)}</dt>
        <dd className="text-right tabular-nums">{node.internalHandoffs}</dd>
      </dl>
      <section className="space-y-1">
        <h4 className="text-caption font-medium text-muted-foreground">{t(($) => $.detail.agents)}</h4>
        <ul className="m-0 list-none space-y-1 p-0 text-caption">
          {node.agents.map((agentId) => (
            <li key={agentId} className="flex min-h-6 min-w-0 items-center gap-1.5">
              <ActorAvatar actorType="agent" actorId={agentId} size="xs" showStatusDot profileLink={false} />
              <AppLink
                href={paths.agentDetail(agentId)}
                newTabTitle={getActorName("agent", agentId)}
                className="min-w-0 truncate transition-colors hover:text-brand"
              >
                {getActorName("agent", agentId)}
              </AppLink>
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                {t(($) => $.counts.runs, { count: node.runs.filter((run) => run.agent_id === agentId).length })}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <IssueList issues={issues} index={index} />
    </>
  );
}

/**
 * A list of runs for a board: what is still going first, then what failed,
 * then the rest, each newest first; and a way to see the ones a short list
 * leaves out.
 */
export function BoardRunList({
  runs,
  lead,
}: {
  runs: CollaborationRun[];
  lead: (run: CollaborationRun) => ReactNode;
}) {
  const { t } = useBoardsT();
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const ordered = useMemo(() => {
    const rank = (run: CollaborationRun) => {
      const state = runFlowState(run.status);
      return state === "running" ? 0 : state === "queued" ? 1 : state === "failed" ? 2 : 3;
    };
    // Stable, so the newest-first order the caller gave holds within a rank.
    return [...runs].sort((a, b) => rank(a) - rank(b));
  }, [runs]);
  return (
    // Focusable only from code: the button that shows the rest goes away
    // when pressed, and focus stays on the list it opened.
    <div ref={list} tabIndex={-1} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <RunList
        runs={ordered}
        lead={lead}
        limit={all ? Number.POSITIVE_INFINITY : undefined}
        more={() => (
          <button
            type="button"
            className="rounded-sm text-caption text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              setAll(true);
              list.current?.focus();
            }}
          >
            {t(($) => $.detail.show_all_runs, { count: runs.length })}
          </button>
        )}
      />
    </div>
  );
}

/** Who a run was: the agent. */
function RunAgent({ run }: { run: CollaborationRun }) {
  const { getActorName } = useActorName();
  return (
    <>
      <ActorAvatar actorType="agent" actorId={run.agent_id} size="xs" profileLink={false} />
      <span className="min-w-0 truncate">{getActorName("agent", run.agent_id)}</span>
    </>
  );
}

/** What a run is on: its issue, or that the viewer may not see it. */
function RunIssue({ run, index, marked = false }: { run: CollaborationRun; index: CollaborationIndex; marked?: boolean }) {
  const { t } = useBoardsT();
  const issue = run.restricted ? undefined : index.issueById.get(run.issue_id);
  if (!issue) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Lock aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{t(($) => $.restricted)}</span>
      </span>
    );
  }
  return (
    <>
      <BoardIssueLink issue={issue} />
      {marked ? <RequesterMark requester={index.requesterByIssue.get(issue.id) ?? NO_REQUESTER} /> : null}
      <span className="min-w-0 truncate">{issue.title}</span>
    </>
  );
}

export function BoardIssueLink({ issue }: { issue: Pick<CollaborationIssue, "id" | "identifier"> }) {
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

export function BoardStatusIcon({ status, className }: { status: string; className?: string }) {
  const wsId = useWorkspaceId();
  const { colorOf, iconOf, categoryOf } = useIssueStatuses(wsId);
  return (
    <StatusIcon
      status={status}
      color={colorOf(status)}
      icon={iconOf(status)}
      category={categoryOf(status)}
      className={cn("h-3.5 w-3.5 shrink-0", className)}
    />
  );
}

function IssueList({
  issues,
  index,
  marked = false,
}: {
  issues: CollaborationIssue[];
  index: CollaborationIndex;
  /** Each row says who asked for its issue. */
  marked?: boolean;
}) {
  const { t } = useBoardsT();
  if (issues.length === 0) return null;
  const hidden = issues.length - LIST_LIMIT;
  return (
    <section className="space-y-1">
      <h4 className="text-caption font-medium text-muted-foreground">{t(($) => $.detail.issues)}</h4>
      <ul className="m-0 list-none space-y-1 p-0 text-caption">
        {issues.slice(0, LIST_LIMIT).map((issue) => {
          const state = index.stateByIssue.get(issue.id);
          return (
            <li key={issue.id} className="flex min-h-6 min-w-0 items-center gap-1.5">
              <BoardStatusIcon status={issue.status} />
              <BoardIssueLink issue={issue} />
              <span className="min-w-0 flex-1 truncate">{issue.title}</span>
              {state === "running" || state === "queued" ? (
                <span className={cn("shrink-0", FLOW_STATE_CLASS[state])}>{t(($) => $.state[state])}</span>
              ) : state === "failed" ? (
                // Failed here means it needs someone: a failed run, or a block.
                <span className={cn("shrink-0", FLOW_STATE_CLASS.failed)}>{t(($) => $.outcome.attention)}</span>
              ) : null}
              {marked ? <RequesterMark requester={index.requesterByIssue.get(issue.id) ?? NO_REQUESTER} /> : null}
            </li>
          );
        })}
        {hidden > 0 ? <li className="text-muted-foreground">{t(($) => $.counts.more, { count: hidden })}</li> : null}
      </ul>
    </section>
  );
}
