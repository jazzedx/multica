"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { collaborationOptions, type Collaboration, type CollaborationWindow } from "@multica/core/collaboration";
import type { Squad, SquadMember } from "@multica/core/types";
import { squadListOptions, squadMemberStatusOptions, workspaceKeys } from "@multica/core/workspace/queries";
import {
  buildSquadFlowModel,
  indexCollaboration,
  type CollaborationIndex,
  type FlowRosterMember,
  type SquadFlowModel,
} from "./boards-model";

/** A squad's run graph and what the viewer has picked on it. */
export interface SquadFlow {
  status: "loading" | "error" | "ready";
  /** The previous window's snapshot is on screen while the next one loads. */
  refreshing: boolean;
  retry: () => void;
  /** The squad's snapshot, read once; null until it has loaded. */
  index: CollaborationIndex | null;
  squadId: string;
  /** Null until the squad is known, and for one that cannot be read. */
  name: string | null;
  leaderId: string;
  roster: FlowRosterMember[];
  /** Every open issue drawn, none folded away: what a selection is looked up in. */
  full: SquadFlowModel | null;
  /** A requester id from `full.requesters`, or null for everyone. */
  requester: string | null;
  setRequester: (requester: string | null) => void;
  /** A node id on `full`. */
  selected: string | null;
  /** Selecting the selected node again clears it. */
  select: (id: string | null) => void;
}

/**
 * One squad's snapshot for `windowHours`, drawn on the roster the squad page
 * lists. It does not keep the snapshot live: the page that mounts it already
 * does, for every snapshot of the workspace.
 */
export function useSquadFlow({
  wsId,
  squadId,
  windowHours,
}: {
  wsId: string;
  squadId: string;
  windowHours: CollaborationWindow;
}): SquadFlow {
  const [pickedRequester, setPickedRequester] = useState<string | null>(null);
  const [pickedNode, setPickedNode] = useState<string | null>(null);

  const squads = useQuery(squadListOptions(wsId));
  const listed = squads.data?.find((entry) => entry.id === squadId);
  // The list leaves archived squads out; their runs are still theirs to show.
  const unlisted = squads.isSuccess && !listed;
  const single = useQuery<Squad>({
    queryKey: [...workspaceKeys.squads(wsId), squadId],
    queryFn: () => api.getSquad(squadId),
    enabled: !!wsId && !!squadId && unlisted,
  });
  const squad = listed ?? (unlisted ? single.data : undefined);
  const leaderId = squad?.leader_id;

  const membersQuery = useQuery<SquadMember[]>({
    queryKey: [...workspaceKeys.squads(wsId), squadId, "members"],
    queryFn: () => api.listSquadMembers(squadId),
    enabled: !!wsId && !!squadId,
  });
  const members = membersQuery.data;
  const { data: statuses } = useQuery(squadMemberStatusOptions(wsId, squadId));

  const query = useQuery({
    ...collaborationOptions(wsId, windowHours, squadId),
    enabled: !!wsId && !!squadId && !!leaderId,
    // Switching the window keeps the graph in place until the new one arrives.
    placeholderData: (previous: Collaboration | undefined) => previous,
  });

  const roster = useMemo<FlowRosterMember[]>(() => {
    const presence = new Map((statuses?.members ?? []).map((entry) => [entry.member_id, entry.status]));
    return (members ?? []).map((member) => ({
      type: member.member_type,
      id: member.member_id,
      role: member.role ?? "",
      presence: presence.get(member.member_id) ?? null,
    }));
  }, [members, statuses]);

  const snapshot = query.data ?? null;
  const index = useMemo(() => (snapshot ? indexCollaboration(snapshot) : null), [snapshot]);
  // Without the roster every agent would be drawn as a guest of its own squad.
  const full = useMemo(
    () =>
      index && leaderId && members
        ? buildSquadFlowModel(index, { squadId, leaderId, members: roster, maxIssues: Number.POSITIVE_INFINITY })
        : null,
    [index, squadId, leaderId, members, roster],
  );

  // A pick outlives the data it was made on: a requester whose issues all
  // closed, or a node that left the window, reads as no pick.
  const requester = pickedRequester && full?.requesters.some((entry) => entry.id === pickedRequester) ? pickedRequester : null;
  const selected = pickedNode && full?.nodes.some((node) => node.id === pickedNode) ? pickedNode : null;

  const setRequester = useCallback((next: string | null) => {
    setPickedRequester(next);
    setPickedNode(null);
  }, []);
  const select = useCallback((id: string | null) => setPickedNode((current) => (current === id ? null : id)), []);

  const { refetch: refetchSquads } = squads;
  const { refetch: refetchSingle } = single;
  const { refetch: refetchMembers, isError: membersFailed } = membersQuery;
  const { refetch } = query;
  const known = !!leaderId;
  const retry = useCallback(() => {
    if (!known) void (unlisted ? refetchSingle() : refetchSquads());
    if (membersFailed) void refetchMembers();
    if (known) void refetch();
  }, [known, unlisted, membersFailed, refetchSingle, refetchSquads, refetchMembers, refetch]);

  const failed = squads.isError || single.isError || membersQuery.isError || query.isError;
  return {
    status: full ? "ready" : failed ? "error" : "loading",
    refreshing: !!full && !!query.isPlaceholderData,
    retry,
    index,
    squadId,
    name: squad?.name ?? null,
    leaderId: leaderId ?? "",
    roster,
    full,
    requester,
    setRequester,
    selected,
    select,
  };
}
