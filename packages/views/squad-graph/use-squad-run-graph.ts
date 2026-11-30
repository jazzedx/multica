"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  squadGraphOptions,
  useSquadGraphLive,
  type SquadGraph,
  type SquadGraphWindow,
} from "@multica/core/squads";
import { useActorName } from "@multica/core/workspace/hooks";
import type { SquadMember, SquadMemberStatus } from "@multica/core/types";
import { buildSquadGraphModel, type SquadGraphMemberInput, type SquadGraphModel } from "./squad-graph-model";

/**
 * A squad's run graph and what the viewer has picked on it. The squad page
 * owns one, so the graph in the body and the selection in the side panel
 * read the same thing.
 */
export interface SquadRunGraph {
  status: "loading" | "error" | "ready";
  /** The previous window's snapshot is on screen while the next one loads. */
  refreshing: boolean;
  retry: () => void;
  graph: SquadGraph | null;
  leaderId: string;
  roster: SquadGraphMemberInput[];
  /** Every open issue drawn, none folded away: what a selection is looked up in. */
  full: SquadGraphModel | null;
  windowHours: SquadGraphWindow;
  setWindowHours: (hours: SquadGraphWindow) => void;
  /** A requester id from `full.requesters`, or null for everyone. */
  requester: string | null;
  setRequester: (requester: string | null) => void;
  /** A node id on `full`. */
  selected: string | null;
  /** Selecting the selected node again clears it. */
  select: (id: string | null) => void;
}

export function useSquadRunGraph({
  wsId,
  squadId,
  leaderId,
  members,
  memberStatusById,
}: {
  wsId: string;
  squadId: string;
  /** Undefined until the squad has loaded. */
  leaderId: string | undefined;
  members: SquadMember[];
  memberStatusById: Map<string, SquadMemberStatus>;
}): SquadRunGraph {
  const [windowHours, setWindowHours] = useState<SquadGraphWindow>(24);
  const [pickedRequester, setPickedRequester] = useState<string | null>(null);
  const [pickedNode, setPickedNode] = useState<string | null>(null);
  const { getActorName } = useActorName();

  const query = useQuery({
    ...squadGraphOptions(wsId, squadId, windowHours),
    enabled: !!wsId && !!squadId && !!leaderId,
    // Switching the window keeps the graph in place until the new one arrives.
    placeholderData: (previous: SquadGraph | undefined) => previous,
  });
  useSquadGraphLive(wsId, squadId);

  const roster = useMemo<SquadGraphMemberInput[]>(
    () =>
      members.map((member) => ({
        type: member.member_type,
        id: member.member_id,
        name: getActorName(member.member_type, member.member_id),
        role: member.role ?? "",
        presence: memberStatusById.get(member.member_id)?.status ?? null,
      })),
    [members, memberStatusById, getActorName],
  );

  const graph = query.data ?? null;
  const full = useMemo(
    () =>
      graph && leaderId
        ? buildSquadGraphModel({ graph, leaderId, members: roster, maxIssues: Number.POSITIVE_INFINITY })
        : null,
    [graph, leaderId, roster],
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
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    status: graph ? "ready" : query.isError ? "error" : "loading",
    refreshing: !!graph && !!query.isPlaceholderData,
    retry,
    graph,
    leaderId: leaderId ?? "",
    roster,
    full,
    windowHours,
    setWindowHours,
    requester,
    setRequester,
    selected,
    select,
  };
}
