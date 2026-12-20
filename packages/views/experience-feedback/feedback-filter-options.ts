"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import {
  ME_FILTER,
  UNASSIGNED_FILTER,
} from "@multica/core/experience-feedback/filters";
import { experienceFeedbackReportersOptions } from "@multica/core/experience-feedback/queries";
import { humanMembers } from "@multica/core/workspace/members";
import { useT } from "../i18n";
import type { FeedbackFilterOption } from "./feedback-filter-controls";

/**
 * Member and agent choices for the submitter / handler filters. Queries only
 * run while a picker is open (or a chip needs a name), so the list page's
 * first paint stays as light as before.
 */
export function useFeedbackFilterOptions(wsId: string, enabled: boolean) {
  const { t } = useT("issues");
  const archived = t(($) => $.source_context.author_archived);
  const me = t(($) => $.feedback_ui.filter.me);
  const unassigned = t(($) => $.feedback_ui.filter.unassigned);
  const membersGroup = t(($) => $.feedback_ui.filter.group_members);
  const agentsGroup = t(($) => $.feedback_board.agent_label);
  const { data: members } = useQuery({
    ...memberListOptions(wsId),
    enabled: enabled && !!wsId,
  });
  const { data: agents } = useQuery({
    ...agentListOptions(wsId),
    enabled: enabled && !!wsId,
  });
  // Hub feedback is reported from other workspaces whose people are usually
  // not members here; the server lists them so they can be picked and named.
  const { data: reporters } = useQuery({
    ...experienceFeedbackReportersOptions(wsId),
    enabled: enabled && !!wsId,
  });

  return useMemo(() => {
    const memberRows = Array.isArray(members) ? members : [];
    const agentRows = Array.isArray(agents) ? agents : [];
    const humans = humanMembers(memberRows);
    const memberIds = new Set(humans.map((m) => m.user_id));
    const outsideReporters = (Array.isArray(reporters) ? reporters : []).filter(
      (r) => !memberIds.has(r.id),
    );
    const meOption: FeedbackFilterOption = { value: ME_FILTER, label: me };
    const submitterOptions: FeedbackFilterOption[] = [
      meOption,
      ...humans.map((m) => ({ value: m.user_id, label: m.name || m.email || m.user_id })),
      ...outsideReporters.map((r) => ({ value: r.id, label: r.name || r.id })),
    ];
    const assigneeOptions: FeedbackFilterOption[] = [
      meOption,
      { value: UNASSIGNED_FILTER, label: unassigned },
      ...humans.map((m) => ({
        value: m.user_id,
        label: m.name || m.email || m.user_id,
        group: membersGroup,
      })),
      ...agentRows
        .filter((a) => !a.archived_at)
        .map((a) => ({ value: a.id, label: a.name, group: agentsGroup })),
      // Historical feedback remains searchable after its handler is archived.
      ...agentRows
        .filter((a) => a.archived_at)
        .map((a) => ({ value: a.id, label: a.name, group: archived })),
    ];
    const names = new Map<string, string>();
    for (const m of humans) names.set(m.user_id, m.name || m.email || m.user_id);
    for (const a of agentRows) names.set(a.id, a.name);
    for (const r of outsideReporters) if (r.name) names.set(r.id, r.name);
    const nameOf = (id: string) => names.get(id) ?? id;
    return { submitterOptions, assigneeOptions, nameOf };
  }, [members, agents, reporters, archived, me, unassigned, membersGroup, agentsGroup]);
}
