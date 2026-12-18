"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import {
  ME_FILTER,
  UNASSIGNED_FILTER,
} from "@multica/core/experience-feedback/filters";
import type { FeedbackFilterOption } from "./feedback-filter-controls";

/**
 * Member and agent choices for the submitter / handler filters. Queries only
 * run while a picker is open (or a chip needs a name), so the list page's
 * first paint stays as light as before.
 */
export function useFeedbackFilterOptions(wsId: string, enabled: boolean) {
  const { data: members } = useQuery({
    ...memberListOptions(wsId),
    enabled: enabled && !!wsId,
  });
  const { data: agents } = useQuery({
    ...agentListOptions(wsId),
    enabled: enabled && !!wsId,
  });

  const memberRows = Array.isArray(members) ? members : [];
  const agentRows = Array.isArray(agents) ? agents : [];

  return useMemo(() => {
    const humans = memberRows.filter((m) => m.kind !== "service");
    const meOption: FeedbackFilterOption = { value: ME_FILTER, label: "我" };
    const submitterOptions: FeedbackFilterOption[] = [
      meOption,
      ...humans.map((m) => ({ value: m.user_id, label: m.name || m.email || m.user_id })),
    ];
    const assigneeOptions: FeedbackFilterOption[] = [
      meOption,
      { value: UNASSIGNED_FILTER, label: "未分配" },
      ...humans.map((m) => ({
        value: m.user_id,
        label: m.name || m.email || m.user_id,
        group: "成员",
      })),
      ...agentRows
        .filter((a) => !a.archived_at)
        .map((a) => ({ value: a.id, label: a.name, group: "智能体" })),
    ];
    const names = new Map<string, string>();
    for (const m of humans) names.set(m.user_id, m.name || m.email || m.user_id);
    for (const a of agentRows) names.set(a.id, a.name);
    const nameOf = (id: string) => names.get(id) ?? id;
    return { submitterOptions, assigneeOptions, nameOf };
  }, [memberRows, agentRows]);
}
