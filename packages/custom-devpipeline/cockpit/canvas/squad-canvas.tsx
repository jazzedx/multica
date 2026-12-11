"use client";

import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useWorkspacePresenceMap } from "@multica/core/agents/use-agent-presence";
import type { IssueWorkflow, Squad, SquadMemberStatus } from "@multica/core/types";
import { useActorName } from "@multica/core/workspace/hooks";
import { COCKPIT_COPY } from "../copy";
import { CanvasView, type CanvasNodeLabel, type CanvasViewState } from "./canvas-view";
import { buildCanvasGraph, latestCanvasAction, type CanvasNode } from "./model";
import {
  canvasRunsOptions,
  canvasSquadStatusOptions,
  canvasSquadsOptions,
  canvasTaskMessagesOptions,
  canvasTimelineOptions,
} from "./queries";

export interface SquadCanvasProps {
  wsId: string;
  /** The selected task; null while the queue has none. */
  issueId: string | null;
  /** The column the task sits on. */
  statusKey: string | null;
  workflow: IssueWorkflow;
  /** Column name from the status catalog. */
  labelOf: (statusKey: string) => string;
}

/** The squad and role the platform records for an agent, as one line. */
function roleOf(node: CanvasNode, squads: readonly Squad[]): string | null {
  if (node.kind !== "agent" || !node.squadId) return null;
  const squad = squads.find((candidate) => candidate.id === node.squadId);
  if (!squad) return null;
  const member = squad.member_preview?.find(
    (candidate) => candidate.member_type === "agent" && candidate.member_id === node.refId,
  );
  // The preview is optional; a run that says it was the leader's still names it.
  const role = member?.role ?? (node.isLeader ? "leader" : null);
  return role ? `${squad.name}${COCKPIT_COPY.separator}${role}` : squad.name;
}

/**
 * The collaboration canvas for the selected task. It reads the platform's own
 * records — the task's runs and timeline, the squads' member status, workspace
 * presence — and draws them; it decides nothing about who should do what.
 */
export function SquadCanvas({ wsId, issueId, statusKey, workflow, labelOf }: SquadCanvasProps) {
  const { getActorName } = useActorName();
  const presence = useWorkspacePresenceMap(wsId);

  const runsQuery = useQuery(canvasRunsOptions(issueId ?? ""));
  const timelineQuery = useQuery(canvasTimelineOptions(issueId ?? ""));
  const squadsQuery = useQuery(canvasSquadsOptions(wsId));

  const runs = runsQuery.data ?? [];
  const timeline = timelineQuery.data ?? [];
  const squads = squadsQuery.data ?? [];

  // Only the squads this task actually involved are asked for, so the canvas
  // subscribes to nothing the task never touched.
  const squadIds: string[] = [];
  for (const run of runs) if (run.squad_id) squadIds.push(run.squad_id);
  const currentStep = workflow.steps.find((step) => step.status_key === statusKey);
  if (currentStep?.handler.type === "squad" && currentStep.handler.id) {
    squadIds.push(currentStep.handler.id);
  }
  const uniqueSquadIds = [...new Set(squadIds)];
  const statusQueries = useQueries({
    queries: uniqueSquadIds.map((squadId) => canvasSquadStatusOptions(wsId, squadId)),
  });

  const squadStatus = new Map<string, readonly SquadMemberStatus[]>();
  uniqueSquadIds.forEach((squadId, index) => {
    const members = statusQueries[index]?.data?.members;
    if (members) squadStatus.set(squadId, members);
  });

  const graph = buildCanvasGraph({
    workflow,
    statusKey: statusKey ?? "",
    runs,
    timeline,
    squadStatus,
    presence: presence.byAgent,
  });

  // The selection belongs to the task it was made on: switching tasks shows
  // the new task's canvas without a node pressed.
  const [selection, setSelection] = useState<{ issueId: string; nodeId: string } | null>(null);
  const selectedNodeId = selection && selection.issueId === issueId ? selection.nodeId : null;
  const selectedNode =
    graph.lanes.flatMap((lane) => lane.nodes).find((node) => node.id === selectedNodeId) ?? null;

  const messagesQuery = useQuery(canvasTaskMessagesOptions(selectedNode?.latestTaskId ?? null));
  const action = selectedNode
    ? latestCanvasAction({ node: selectedNode, messages: messagesQuery.data ?? [], timeline })
    : null;

  const state: CanvasViewState = !issueId ? "no_issue" : runsQuery.isPending ? "loading" : "ready";

  function resolveNode(node: CanvasNode): CanvasNodeLabel {
    return { name: getActorName(node.kind, node.refId), role: roleOf(node, squads) };
  }

  return (
    <CanvasView
      graph={graph}
      state={state}
      labelOf={labelOf}
      resolveNode={resolveNode}
      selectedNodeId={selectedNodeId}
      onSelect={(nodeId) => setSelection({ issueId: issueId ?? "", nodeId })}
      action={action}
    />
  );
}
