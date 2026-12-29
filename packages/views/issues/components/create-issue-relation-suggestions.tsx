"use client";

import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { useIssueCreateSettingsStore } from "@multica/core/issues/stores/issue-create-settings-store";
import type { IssueRelationSuggestion } from "@multica/core/types";
import { useIssueRelationSuggestions } from "./use-issue-relation-suggestions";
import {
  IssueRelationSuggestionPanel,
  type PendingIssueRelation,
} from "./issue-relation-suggestion-panel";

/**
 * The create-issue form's relation suggestions (VTX-447). Subscribes to the
 * draft store on its own so typing in the title does not re-render the
 * editor-bearing form; the hook debounces the lookup.
 */
export function CreateIssueRelationSuggestions({
  useDraft = useIssueDraftStore,
  workspaceId,
  projectId,
  parentIssueId,
  attachmentIds,
  pending,
  onLink,
  onUnlink,
  onClear,
  onView,
  onAppend,
  className,
}: {
  useDraft?: typeof useIssueDraftStore;
  workspaceId: string;
  projectId?: string | null;
  parentIssueId?: string | null;
  attachmentIds: readonly string[];
  pending: readonly PendingIssueRelation[];
  onLink: (item: IssueRelationSuggestion) => void;
  onUnlink: (issueId: string) => void;
  onClear: () => void;
  onView: (item: IssueRelationSuggestion) => void;
  onAppend: (item: IssueRelationSuggestion) => void;
  className?: string;
}) {
  const title = useDraft((s) => s.draft.title);
  const description = useDraft((s) => s.draft.description);
  const showRelationSuggestions = useIssueCreateSettingsStore((s) => s.showRelationSuggestions);
  const suggestions = useIssueRelationSuggestions({
    workspaceId,
    input: { title, description, attachmentIds, projectId, parentIssueId },
    enabled: showRelationSuggestions,
  });
  if (!showRelationSuggestions) return null;
  return (
    <IssueRelationSuggestionPanel
      className={className}
      items={suggestions.items}
      loading={suggestions.loading}
      failed={suggestions.failed}
      pending={pending}
      onView={onView}
      onAppend={onAppend}
      onLink={onLink}
      onUnlink={onUnlink}
      onIgnore={() => {
        suggestions.dismiss();
        onClear();
      }}
    />
  );
}
