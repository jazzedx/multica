import { create } from "zustand";
import { issueRouteRef, paths } from "../paths";
import type { InboxItem } from "../types";

/** Which kind of inbox event an in-app notice stands for. */
export type InAppNoticeKind =
  | "agent_reply"
  | "mentioned"
  | "task_failed"
  | "agent_question";

/**
 * One entry of the in-app notice panel. Built from an `inbox:new` item when
 * the app is in the foreground; it lives only in memory and never stands in
 * for the inbox row (unread state stays on the inbox itself).
 */
export interface InAppNotice {
  /** Inbox item id — the dedupe key. */
  id: string;
  workspaceId: string;
  /** Source workspace slug, required to build the deep link. */
  workspaceSlug: string;
  /** Issue id — the merge key for repeated replies on the same issue. */
  issueId: string;
  issueIdentifier: string | null;
  issueTitle: string;
  kind: InAppNoticeKind;
  actorType: InboxItem["actor_type"];
  actorId: string | null;
  /** Plain-text summary; rendered truncated. */
  body: string;
  commentId: string | null;
  /** Pre-built target address, including `#comment-<id>` when known. */
  href: string;
  /** Enqueue time (ms epoch), used for the relative timestamp. */
  receivedAt: number;
  /** How many replies were merged into this entry; 1 for the first. */
  updates: number;
  /** Failures and questions wait for the user instead of auto-dismissing. */
  sticky: boolean;
}

export const MAX_VISIBLE_NOTICES = 3;
export const MAX_STORED_NOTICES = 20;
export const NOTICE_AUTO_DISMISS_MS = 8000;

interface InAppNoticeState {
  /** Index 0 is the newest entry. */
  notices: InAppNotice[];
  enqueue: (notice: InAppNotice) => void;
  /** Fill in the issue's identifier/title once the issue is known. */
  resolveIssue: (issueId: string, identifier: string, title?: string) => void;
  dismiss: (id: string) => void;
  dismissAll: () => void;
}

function trimNotices(notices: InAppNotice[]): InAppNotice[] {
  const next = [...notices];
  while (next.length > MAX_STORED_NOTICES) {
    // Drop the oldest non-sticky entry first; only when everything is sticky
    // does the oldest sticky entry go.
    let index = -1;
    for (let i = next.length - 1; i >= 0; i -= 1) {
      if (!next[i]!.sticky) {
        index = i;
        break;
      }
    }
    if (index === -1) index = next.length - 1;
    next.splice(index, 1);
  }
  return next;
}

export const useInAppNoticeStore = create<InAppNoticeState>((set) => ({
  notices: [],
  enqueue: (notice) =>
    set((state) => {
      // A replayed item (reconnect) must not pop a second notice.
      if (state.notices.some((existing) => existing.id === notice.id)) {
        return state;
      }
      const merged = state.notices.find((existing) => existing.issueId === notice.issueId);
      let next: InAppNotice[];
      if (merged) {
        next = [
          {
            ...notice,
            updates: merged.updates + 1,
            sticky: merged.sticky || notice.sticky,
          },
          ...state.notices.filter((existing) => existing.id !== merged.id),
        ];
      } else {
        next = [notice, ...state.notices];
      }
      return { notices: trimNotices(next) };
    }),
  resolveIssue: (issueId, identifier, title) =>
    set((state) => {
      let changed = false;
      const notices = state.notices.map((notice) => {
        if (notice.issueId !== issueId) return notice;
        if (
          notice.issueIdentifier === identifier &&
          (title === undefined || notice.issueTitle === title)
        ) {
          return notice;
        }
        changed = true;
        const base = paths
          .workspace(notice.workspaceSlug)
          .issueDetail(issueRouteRef({ id: notice.issueId, identifier }));
        return {
          ...notice,
          issueIdentifier: identifier,
          issueTitle: title ?? notice.issueTitle,
          href: notice.commentId ? `${base}#comment-${notice.commentId}` : base,
        };
      });
      return changed ? { notices } : state;
    }),
  dismiss: (id) =>
    set((state) =>
      state.notices.some((notice) => notice.id === id)
        ? { notices: state.notices.filter((notice) => notice.id !== id) }
        : state,
    ),
  dismissAll: () =>
    set((state) => (state.notices.length === 0 ? state : { notices: [] })),
}));

export function enqueueInAppNotice(notice: InAppNotice): void {
  useInAppNoticeStore.getState().enqueue(notice);
}

export function resolveInAppNoticeIssue(
  issueId: string,
  identifier: string,
  title?: string,
): void {
  useInAppNoticeStore.getState().resolveIssue(issueId, identifier, title);
}

export function dismissInAppNotice(id: string): void {
  useInAppNoticeStore.getState().dismiss(id);
}

export function dismissAllInAppNotices(): void {
  useInAppNoticeStore.getState().dismissAll();
}
