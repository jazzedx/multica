import { useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { issueUnreadKeys, issueUnreadOptions } from "@multica/core/issues/unread";
import type { IssueUnread } from "@multica/core/types";

/**
 * The unread mark an issue had at the moment it was opened (VTX-242).
 *
 * Viewing an issue clears its unread mark right away
 * (`useMarkIssueReadWhileViewing`), so the unread landing and its 60-second
 * highlight cannot read the live query after that: they use this snapshot,
 * taken on the first render the list is available and kept for the whole
 * visit to the issue. `openedAt` is when that snapshot was taken — the
 * countdown starts from opening the issue, not from when the landing settles.
 *
 * The web issue route reuses one mounted component across issues, so the
 * snapshot is keyed by issue id and starts over when the issue changes.
 */
export function useOpenUnreadMark(
  wsId: string,
  issueId: string,
): { mark: IssueUnread | null; openedAt: number } {
  const qc = useQueryClient();
  const queryKey = issueUnreadKeys.all(wsId);
  const snapshotRef = useRef<{ issueId: string; mark: IssueUnread | null; openedAt: number } | null>(null);
  if (snapshotRef.current?.issueId !== issueId) snapshotRef.current = null;
  const waitingForList = !!wsId && !!issueId && snapshotRef.current === null;
  const { data: list } = useQuery({
    ...issueUnreadOptions(wsId),
    enabled: waitingForList,
  });
  if (!snapshotRef.current && issueId) {
    const source = list ?? qc.getQueryData<IssueUnread[]>(queryKey);
    if (source) {
      snapshotRef.current = {
        issueId,
        mark: source.find((item) => item.issue_id === issueId) ?? null,
        openedAt: Date.now(),
      };
    }
  }
  const snapshot = snapshotRef.current;
  return useMemo(
    () => ({ mark: snapshot?.mark ?? null, openedAt: snapshot?.openedAt ?? Date.now() }),
    [snapshot],
  );
}
