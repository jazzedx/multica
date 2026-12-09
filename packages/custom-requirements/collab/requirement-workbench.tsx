"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  childIssuesOptions,
  issueDetailOptions,
  issueTasksOptions,
  issueTimelineOptions,
  useCreateComment,
} from "@multica/core/issues";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { TimelineEntry } from "@multica/core/types";
import { AlertCircle, Loader2 } from "@multica/ui/icons";
import { firstDocMention } from "../pipeline/model";
import { COLLAB_COPY } from "./copy";
import { defaultFlow, flowConfigComment, gateDecisionComment, parseFlowConfig } from "./config";
import { currentStepId } from "./network";
import { buildSnapshot, type CollabRunSource } from "./runtime";
import type { ChatMessage } from "./panels";
import type { CollabDirectory, CollabFlowConfig, DispatchPort } from "./types";
import { unavailableDispatchPort } from "./types";
import { CollabWorkbench } from "./workbench";
import {
  initialWorkbenchState,
  workbenchReducer,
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
  title: string;
  status: string;
  assignee_id: string | null;
  assignee_type: string | null;
}

const MARKER_COMMENT = /<!--[\s\S]*?-->/g;
const NO_RUNS: readonly CollabRunSource[] = [];

/** What a person reads of a comment: its text, without the machine markers. */
function chatMessages(timeline: readonly TimelineEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const entry of timeline) {
    if (entry.type !== "comment") continue;
    const text = (entry.content ?? "").replace(MARKER_COMMENT, "").trim();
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface RequirementWorkbenchProps {
  issueId: string;
  /**
   * The dispatch adapter. Without one the page reports every dispatch as
   * unavailable; it never shows a dispatch as accepted that was not.
   */
  dispatchPort?: DispatchPort;
}

/**
 * The collaboration workbench for one requirement issue. It reads the issue,
 * its timeline, sub-issues, runs and the workspace directory, and hands them
 * to a session that keeps the workbench state in the pure reducer and runs
 * the effects the reducer asks for.
 */
export function RequirementWorkbench({ issueId, dispatchPort }: RequirementWorkbenchProps) {
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const issue = useQuery(issueDetailOptions(wsId, issueId));
  const timeline = useQuery(issueTimelineOptions(issueId));
  const children = useQuery(childIssuesOptions(wsId, issueId));
  const runs = useQuery(issueTasksOptions(issueId, true));
  const agents = useQuery(agentListOptions(wsId));
  const members = useQuery(memberListOptions(wsId));
  const squads = useQuery(squadListOptions(wsId));
  const createComment = useCreateComment(issueId);
  const port = useMemo(
    () => dispatchPort ?? unavailableDispatchPort(COLLAB_COPY.load.noAdapter),
    [dispatchPort],
  );
  const issueHref = useCallback(
    (child: ChildIssueRow) => paths.issueDetail(issueRouteRef(child)),
    [paths],
  );
  const refresh = useCallback(
    () => Promise.all([timeline.refetch(), children.refetch(), runs.refetch()]).then(() => undefined),
    [timeline, children, runs],
  );
  // The member list only names people; a workspace that does not return it
  // still gets a workbench, with agents and squads resolved by id.
  const memberRows = useMemo(() => members.data ?? (members.error ? [] : undefined), [members.data, members.error]);

  const directory = useMemo<CollabDirectory>(
    () => ({
      agents: (agents.data ?? [])
        .filter((agent) => !agent.archived_at)
        .map((agent) => ({ id: agent.id, name: agent.name, systemKey: agent.system_key })),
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
  const persisted = useMemo(
    () => parseFlowConfig(timeline.data ?? []) ?? defaultFlow(directory),
    [timeline.data, directory],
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
  if (!issue.data || !timeline.data || !children.data || !agents.data || !squads.data || !memberRows) {
    return (
      <p className="flex items-center gap-2 p-6 text-label text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        {COLLAB_COPY.load.loading}
      </p>
    );
  }

  const briefDoc = firstDocMention(issue.data.description);
  const brief = briefDoc ? { title: briefDoc.title, href: paths.docDetail(briefDoc.id) } : null;

  return (
    <WorkbenchSession
      key={issueId}
      issueId={issueId}
      issueKey={issue.data.identifier}
      directory={directory}
      persisted={persisted}
      timeline={timeline.data}
      childIssues={children.data}
      runs={runs.data ?? NO_RUNS}
      brief={brief}
      docHref={paths.docDetail}
      issueHref={issueHref}
      port={port}
      post={createComment.mutateAsync}
      refresh={refresh}
    />
  );
}

interface SessionProps {
  issueId: string;
  issueKey: string;
  directory: CollabDirectory;
  /** The configuration as saved on the issue when the session opened. */
  persisted: CollabFlowConfig;
  timeline: readonly TimelineEntry[];
  childIssues: readonly ChildIssueRow[];
  runs: readonly CollabRunSource[];
  brief: { title: string; href: string } | null;
  docHref: (id: string) => string;
  issueHref: (child: ChildIssueRow) => string;
  port: DispatchPort;
  post: (input: { content: string }) => Promise<unknown>;
  refresh: () => Promise<void>;
}

type Send = (action: WorkbenchAction) => void;

/** One mounted session: its state, the effects it runs, and the squad rosters it shows. */
function WorkbenchSession({
  issueId,
  issueKey,
  directory,
  persisted,
  timeline,
  childIssues,
  runs,
  brief,
  docHref,
  issueHref,
  port,
  post,
  refresh,
}: SessionProps) {
  const squadIds = useMemo(
    () => [
      ...new Set(
        persisted.steps
          .map((step) => (step.handler?.kind === "squad" ? step.handler.id : null))
          .filter((id): id is string => id !== null),
      ),
    ],
    [persisted],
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
  const fullDirectory = useMemo<CollabDirectory>(() => {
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

  const link = useMemo(
    () => ({
      doc: docHref,
      issue: (id: string) => {
        const child = childIssues.find((candidate) => candidate.id === id);
        return child ? issueHref(child) : id;
      },
    }),
    [docHref, childIssues, issueHref],
  );
  const [state, setState] = useState(() =>
    initialWorkbenchState({
      config: persisted,
      currentStepId: currentStepId(
        persisted,
        buildSnapshot({ config: persisted, comments: timeline, childIssues, runs, directory, link }),
      ),
      rootIssueId: issueId,
      rootIssueKey: issueKey,
      briefTitle: brief?.title ?? null,
    }),
  );
  // The latest state is read outside React's render cycle, so two actions in
  // quick succession (a double click) reduce one after the other.
  const latest = useRef(state);
  latest.current = state;

  const snapshot = useMemo(
    () =>
      buildSnapshot({
        config: state.config,
        comments: timeline,
        childIssues,
        runs,
        directory: fullDirectory,
        link,
      }),
    [state.config, timeline, childIssues, runs, fullDirectory, link],
  );
  const messages = useMemo(() => chatMessages(timeline), [timeline]);

  const runEffect = useCallback(
    async (effect: WorkbenchEffect, send: Send) => {
      switch (effect.type) {
        case "save_config":
          try {
            await post({ content: flowConfigComment(effect.config) });
            await refresh();
            send({ type: "save_settled", ok: true, error: null });
          } catch (error) {
            send({ type: "save_settled", ok: false, error: errorText(error) });
          }
          return;
        case "dispatch": {
          // An adapter that throws leaves the outcome unknown. That is
          // reported as uncertain, so the step is checked before anyone
          // dispatches it again.
          const stepId = effect.command.source_step;
          try {
            send({ type: "dispatch_settled", stepId, result: await port.dispatch(effect.command) });
          } catch (error) {
            send({
              type: "dispatch_settled",
              stepId,
              result: {
                accepted: false,
                dispatch_key: effect.command.dispatch_key,
                code: "uncertain",
                message: errorText(error),
              },
            });
          }
          return;
        }
        case "send_chat": {
          // The selected node travels with the message as a quoted line.
          const quote = effect.context ? `${COLLAB_COPY.chat.quotePrefix}${effect.context}\n\n` : "";
          try {
            await post({ content: `${quote}${effect.text}` });
            send({ type: "chat_settled", ok: true, error: null, text: effect.text });
          } catch (error) {
            send({ type: "chat_settled", ok: false, error: errorText(error), text: effect.text });
          }
          return;
        }
        case "decide_gate":
          try {
            await post({ content: gateDecisionComment(effect.stepId, effect.decision, effect.note) });
            await refresh();
            send({ type: "gate_settled", stepId: effect.stepId, ok: true, error: null });
          } catch (error) {
            send({ type: "gate_settled", stepId: effect.stepId, ok: false, error: errorText(error) });
          }
          return;
      }
    },
    [post, refresh, port],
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

  return (
    <CollabWorkbench
      state={state}
      snapshot={snapshot}
      directory={fullDirectory}
      currentStepId={currentStepId(state.config, snapshot)}
      comments={messages}
      dispatch={send}
      brief={brief}
    />
  );
}
