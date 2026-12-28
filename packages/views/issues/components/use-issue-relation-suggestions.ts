"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { IssueRelationSuggestion } from "@multica/core/types";
import { useDebouncedValue } from "../../common/use-debounced-value";

export interface IssueRelationSuggestionInput {
  title: string;
  description: string;
  attachmentIds: readonly string[];
  projectId?: string | null;
  parentIssueId?: string | null;
  excludeIssueId?: string | null;
}

/**
 * Async "possibly related tasks" lookup for the create-issue forms (VTX-447).
 * Debounces input, cancels the previous request, and stays silent on failure:
 * a suggestion is never allowed to block creating the issue.
 */
export function useIssueRelationSuggestions({
  workspaceId,
  input,
  enabled = true,
}: {
  workspaceId: string;
  input: IssueRelationSuggestionInput;
  enabled?: boolean;
}) {
  const title = input.title.trim();
  const description = input.description.trim();
  const attachmentIds = input.attachmentIds;
  const hasEnoughInput = title.length >= 2 || description.length >= 10 || attachmentIds.length > 0;
  const key = useMemo(
    () =>
      JSON.stringify([
        title.slice(0, 200),
        description.slice(0, 200),
        [...attachmentIds].sort(),
        input.projectId ?? null,
        input.parentIssueId ?? null,
        input.excludeIssueId ?? null,
      ]),
    [title, description, attachmentIds, input.projectId, input.parentIssueId, input.excludeIssueId],
  );
  const debouncedKey = useDebouncedValue(key, 500, enabled && hasEnoughInput);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const active = enabled && hasEnoughInput && debouncedKey === key && dismissedKey !== key;
  const query = useQuery({
    queryKey: ["issue-relation-suggestions", workspaceId, debouncedKey],
    queryFn: ({ signal }) =>
      api.suggestIssueRelations(
        workspaceId,
        {
          title,
          description,
          attachment_ids: [...attachmentIds],
          project_id: input.projectId ?? null,
          parent_issue_id: input.parentIssueId ?? null,
          exclude_issue_id: input.excludeIssueId ?? null,
        },
        signal,
      ),
    enabled: active,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

  // A new draft input re-enables suggestions after a dismissal.
  useEffect(() => {
    if (dismissedKey !== null && dismissedKey !== key) setDismissedKey(null);
  }, [dismissedKey, key]);

  const items: IssueRelationSuggestion[] =
    active && !query.isFetching && !query.isError && query.data ? query.data.items : [];
  const showLoading = active && query.isFetching;
  return {
    items,
    loading: showLoading,
    failed: active && !query.isFetching && query.isError,
    dismiss: () => setDismissedKey(key),
    inputKey: key,
  };
}
