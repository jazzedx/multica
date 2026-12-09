"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  childIssuesOptions,
  issueDetailOptions,
  issueTimelineOptions,
  useCreateComment,
} from "@multica/core/issues";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { TimelineEntry } from "@multica/core/types";
import { AlertCircle, Loader2 } from "@multica/ui/icons";
import { firstDocMention } from "../pipeline/model";
import { createMulticaDispatchAdapter, createCoreApiGateway, type MulticaCollabAdapter } from "../dispatch";
import { COLLAB_COPY } from "./copy";
import type { RunFacts } from "./contract";
import { errorText, runWorkbenchEffect } from "./workbench-effects";
import { projectCollabGraph } from "./projection";
import { createDefaultCollabSetup } from "./template";
import type { SquadHandoffFact } from "../dispatch/facts";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";
import type { ChatMessage } from "./panels";
import { CollabWorkbench } from "./workbench";
import {
  initialWorkbenchState,
  workbenchReducer,
  type FlowPosition,
  type WorkbenchAction,
  type WorkbenchEffect,
} from "./workbench-state";

interface SquadMemberRow {
  member_type: "member" | "agent";
  member_id: string;
  role: string;
}

interface ChildIssueRow {
  id: string;
  identifier: string;
}

/** What a person reads of a comment: its text, without the machine markers. */
const MARKER_COMMENT = /<!--[\s\S]*?-->/g;
/** The platform's own note prefix: a note is stored like any comment and never starts a run. */
const NOTE = "/note";
const NO_HANDOFFS: readonly SquadHandoffFact[] = [];

const EMPTY_FACTS: RunFacts = {
  currentStep: null,
  approvedGates: [],
  acceptedSteps: [],
  tasks: [],
  returns: [],
  artifacts: [],
};

/** What a person reads of a comment: its text, without the machine markers. */
function chatMessages(timeline: readonly TimelineEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const entry of timeline) {
    if (entry.type !== "comment") continue;
    const text = (entry.content ?? "").replace(MARKER_COMMENT, "").replace(NOTE, "").trim();
    if (!text) continue;
    messages.push({
      id: entry.id,
      author:
        entry.actor_name ?? (entry.actor_type === "agent" ? COLLAB_COPY.network.agent : COLLAB_COPY.inputs.unknown),
      at: entry.created_at.slice(11, 16),
      text,
    });
  }
  return messages.slice(-30);
}

export interface RequirementWorkbenchProps {
  issueId: string;
}

/**
 * The collaboration workbench for one requirement issue. One MULT-32 adapter
 * is created over the workspace's API client and every dispatch, step entry,
 * acceptance and return goes through it; the components only read the facts it
 * collected.
 */
export function RequirementWorkbench({ issueId }: RequirementWorkbenchProps) {
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const issue = useQuery(issueDetailOptions(wsId, issueId));
  const timeline = useQuery(issueTimelineOptions(issueId));
  const children = useQuery(childIssuesOptions(wsId, issueId));
  const agents = useQuery(agentListOptions(wsId));
  const members = useQuery(memberListOptions(wsId));
  const squads = useQuery(squadListOptions(wsId));
  const createComment = useCreateComment(issueId);
  // The member list only names people; a workspace that does not return it
  // still gets a workbench, with agents and squads resolved by id.
  const memberRows = useMemo(() => members.data ?? (members.error ? [] : undefined), [members.data, members.error]);

  const directory = useMemo<WorkbenchDirectory>(
    () => ({
      agents: (agents.data ?? [])
        .filter((agent) => !agent.archived_at)
        .map((agent) => ({ id: agent.id, name: agent.name, system_key: agent.system_key })),
      members: (memberRows ?? []).map((member) => ({ id: member.id, name: member.name })),
      squads: (squads.data ?? [])
        .filter((squad) => !squad.archived_at)
        .map((squad) => ({
          id: squad.id,
          name: squad.name,
          leaderId: squad.leader_id,
          members: (squad.member_preview ?? []).map((member) => ({
            kind: member.member_type,
            id: member.member_id,
            role: member.role,
          })),
        })),
    }),
    [agents.data, memberRows, squads.data],
  );

  const failed = issue.error ?? timeline.error ?? children.error;
  if (failed) {
    return (
      <p className="flex items-center gap-2 p-6 text-label text-destructive" role="alert">
        <AlertCircle className="size-4 shrink-0" />
        {COLLAB_COPY.load.failed}
        {errorText(failed)}
      </p>
    );
  }
  if (!issue.data || !agents.data || !squads.data || !memberRows) {
    return (
      <p className="flex items-center gap-2 p-6 text-label text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        {COLLAB_COPY.load.loading}
      </p>
    );
  }

  // The default template binds its human roles to the person who raised the
  // requirement, by the member row the directory lists.
  const requester =
    issue.data.creator_type === "member"
      ? (memberRows.find((member) => member.id === issue.data.creator_id || member.user_id === issue.data.creator_id)
          ?.id ?? issue.data.creator_id)
      : null;
  const briefDoc = firstDocMention(issue.data.description);
  const brief = briefDoc ? { title: briefDoc.title, href: paths.docDetail(briefDoc.id) } : null;

  return (
    <WorkbenchSession
      key={issueId}
      wsId={wsId}
      issueId={issueId}
      issueKey={issue.data.identifier}
      directory={directory}
      requesterId={requester}
      timeline={timeline.data ?? []}
      childIssues={children.data ?? []}
      brief={brief}
      docHref={paths.docDetail}
      issueHref={(child: ChildIssueRow) => paths.issueDetail(issueRouteRef(child))}
      post={createComment.mutateAsync}
    />
  );
}

interface SessionProps {
  wsId: string;
  issueId: string;
  issueKey: string;
  directory: WorkbenchDirectory;
  requesterId: string | null;
  timeline: readonly TimelineEntry[];
  childIssues: readonly ChildIssueRow[];
  brief: { title: string; href: string } | null;
  docHref: (id: string) => string;
  issueHref: (child: ChildIssueRow) => string;
  post: (input: { content: string }) => Promise<unknown>;
}

type Send = (action: WorkbenchAction) => void;

/** One mounted session: its state, the adapter it dispatches through and the effects it runs. */
function WorkbenchSession({
  wsId,
  issueId,
  issueKey,
  directory,
  requesterId,
  timeline,
  childIssues,
  brief,
  docHref,
  issueHref,
  post,
}: SessionProps) {
  const setup = useMemo(
    () =>
      createDefaultCollabSetup(
        {
          members: directory.members.map((member) => ({ id: member.id })),
          agents: directory.agents.map((agent) => ({ id: agent.id, name: agent.name, system_key: agent.system_key })),
          squads: directory.squads.map((squad) => ({
            id: squad.id,
            leader_id: squad.leaderId,
            members: squad.members.map((member) => ({ member_type: member.kind, member_id: member.id })),
          })),
        },
        { requesterId },
      ),
    [directory, requesterId],
  );
  const squadIds = useMemo(
    () => [
      ...new Set([
        ...setup.config.steps.flatMap((step) => (step.handler?.kind === "squad" ? [step.handler.id] : [])),
        ...(setup.squad.squad ? [setup.squad.squad.id] : []),
      ]),
    ],
    [setup],
  );
  // The list endpoint carries only a member preview; the full roster is read
  // for each squad the flow can route to.
  const rosters = useQuery({
    queryKey: ["workspaces", "collab", "squad-members", squadIds] as const,
    queryFn: async () => {
      const entries = await Promise.all(
        squadIds.map(async (squadId) => [squadId, await api.listSquadMembers(squadId)] as const),
      );
      return Object.fromEntries(entries) as Record<string, SquadMemberRow[]>;
    },
    enabled: squadIds.length > 0,
  });
  const fullDirectory = useMemo<WorkbenchDirectory>(() => {
    const roster = rosters.data;
    if (!roster) return directory;
    return {
      ...directory,
      squads: directory.squads.map((squad) => {
        const rows = roster[squad.id];
        return rows
          ? { ...squad, members: rows.map((row) => ({ kind: row.member_type, id: row.member_id, role: row.role })) }
          : squad;
      }),
    };
  }, [directory, rosters.data]);

  const [state, setState] = useState(() =>
    initialWorkbenchState({
      config: setup.config,
      rootIssueId: issueId,
      rootIssueKey: issueKey,
      briefTitle: brief?.title ?? null,
    }),
  );
  // The latest state and facts are read outside React's render cycle, so two
  // actions in quick succession (a double click) reduce one after the other.
  const latest = useRef(state);
  latest.current = state;
  const configRef = useRef(state.config);
  configRef.current = state.config;
  const positionRef = useRef<FlowPosition>({ currentStep: null, approvedGates: [] });

  const adapter = useMemo<MulticaCollabAdapter>(
    () => createMulticaDispatchAdapter(createCoreApiGateway(api, wsId), { config: () => configRef.current }),
    [wsId],
  );
  const [factsTick, setFactsTick] = useState(0);
  const facts = useQuery({
    queryKey: ["workspaces", "collab", "facts", wsId, issueId, factsTick] as const,
    queryFn: () => adapter.collectFacts(issueId),
  });
  const refreshFacts = useCallback(() => setFactsTick((tick) => tick + 1), []);

  const linkOf = useMemo(() => {
    const byId = new Map(childIssues.map((child) => [child.id, child]));
    return (childId: string | null) => {
      const child = childId ? byId.get(childId) : undefined;
      return child ? { identifier: child.identifier, href: issueHref(child) } : undefined;
    };
  }, [childIssues, issueHref]);

  const snapshot = useMemo<WorkbenchSnapshot>(() => {
    const collected = facts.data ?? { ...EMPTY_FACTS, handoffs: NO_HANDOFFS };
    const taskLinks: Record<string, { identifier: string; href: string }> = {};
    for (const task of collected.tasks) {
      const link = linkOf(task.record.child_issue_id);
      if (link) taskLinks[task.record.dispatch_key] = link;
    }
    return {
      config: state.config,
      squad: setup.squad,
      squadLeaders: Object.fromEntries(fullDirectory.squads.map((squad) => [squad.id, squad.leaderId])),
      facts: {
        currentStep: collected.currentStep,
        approvedGates: collected.approvedGates,
        acceptedSteps: collected.acceptedSteps,
        tasks: collected.tasks,
        returns: collected.returns,
        artifacts: collected.artifacts,
      },
      handoffs: collected.handoffs,
      taskLinks,
      docHref: (docId?: string) => (docId ? docHref(docId) : null),
    };
  }, [state.config, setup.squad, fullDirectory, facts.data, linkOf, docHref]);
  const graph = useMemo(() => projectCollabGraph(snapshot), [snapshot]);
  const messages = useMemo(() => chatMessages(timeline), [timeline]);
  const factsError = facts.error;

  // Every write the workbench makes goes through the adapter; the runner
  // only sequences the calls and reports what came back.
  const runEffect = useCallback(
    async (effect: WorkbenchEffect, send: Send) => {
      await runWorkbenchEffect(
        effect,
        {
          adapter,
          rootIssueId: issueId,
          post,
          config: () => configRef.current,
          position: () => positionRef.current,
        },
        send,
      );
      if (effect.type !== "send_chat") refreshFacts();
    },
    [adapter, issueId, post, refreshFacts],
  );

  // An effect settles by sending another action (`dispatch_settled`, ...), so
  // the effect receives this same `send` instead of reaching for state itself.
  const send = useCallback<Send>(
    (action) => {
      const next = workbenchReducer(latest.current, action);
      latest.current = next.state;
      setState(next.state);
      for (const effect of next.effects) void runEffect(effect, send);
    },
    [runEffect],
  );

  // Where the flow stands guards every dispatch, so the reducer is told as
  // soon as the adapter's facts arrive.
  const collected = facts.data;
  useEffect(() => {
    if (!collected) return;
    const position: FlowPosition = { currentStep: collected.currentStep, approvedGates: collected.approvedGates };
    positionRef.current = position;
    send({ type: "sync_position", position });
  }, [collected, send]);

  return (
    <>
      {factsError ? (
        <p className="flex items-center gap-2 text-label text-destructive" role="alert">
          <AlertCircle className="size-4 shrink-0" />
          {COLLAB_COPY.load.failedFacts}
          {errorText(factsError)}
        </p>
      ) : null}
      <CollabWorkbench
        state={state}
        graph={graph}
        snapshot={snapshot}
        directory={fullDirectory}
        comments={messages}
        dispatch={send}
        brief={brief}
        setupIssues={setup.issues}
      />
    </>
  );
}
