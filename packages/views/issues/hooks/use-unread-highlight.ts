import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppForeground } from "../../common/use-app-foreground";
import type { UnreadHighlightOptions } from "../components/unread-highlight";
import { UNREAD_HIGHLIGHT_MS } from "../utils/unread-landing";

interface UnreadVisit {
  issueId: string;
  /** Null until the reader has had the app in front of them. */
  expiresAt: number | null;
  /** Null until the opening landing is on screen. */
  ids: ReadonlySet<string> | null;
  /** Expired or dismissed; a later landing must not bring the highlight back. */
  ended: boolean;
}

/**
 * The 60-second unread highlight of one visit to an issue (VTX-242).
 *
 * The page owns the only expiry timer. The highlighted rows cannot: they are
 * virtualized, can be folded away, and a run that left no comment renders no
 * countdown at all. The 60 seconds start when the app is first in the
 * foreground, as marking the issue read does, so an issue opened in a
 * background tab still shows its highlight when the reader gets there.
 */
export function useUnreadHighlight(
  issueId: string,
  /** The issue opened with an unread mark that points at something to read. */
  active: boolean,
): { highlight: UnreadHighlightOptions | null; show: (ids: ReadonlySet<string>) => void } {
  const foreground = useAppForeground();
  const [visit, setVisit] = useState<UnreadVisit | null>(null);
  const update = useCallback(
    (patch: (visit: UnreadVisit) => UnreadVisit) =>
      setVisit((prev) =>
        patch(prev?.issueId === issueId ? prev : { issueId, expiresAt: null, ids: null, ended: false }),
      ),
    [issueId],
  );

  // The web issue route reuses the page across issues; every visit starts over.
  useEffect(() => setVisit(null), [issueId]);
  useEffect(() => {
    if (!active || !foreground) return;
    const expiresAt = Date.now() + UNREAD_HIGHLIGHT_MS;
    update((prev) => (prev.expiresAt === null ? { ...prev, expiresAt } : prev));
  }, [active, foreground, update]);

  const end = useCallback(() => update((prev) => (prev.ended ? prev : { ...prev, ended: true })), [update]);
  const show = useCallback(
    (ids: ReadonlySet<string>) => update((prev) => (prev.ids ? prev : { ...prev, ids })),
    [update],
  );

  const current = visit?.issueId === issueId ? visit : null;
  const expiresAt = current?.expiresAt ?? null;
  const ended = current?.ended ?? false;
  const ids = current?.ids ?? null;
  useEffect(() => {
    if (expiresAt === null || ended) return;
    const timer = window.setTimeout(end, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt, ended, end]);

  const highlight = useMemo(
    () => (ids && !ended ? { ids, expiresAt, onDismiss: end } : null),
    [ids, ended, expiresAt, end],
  );
  return { highlight, show };
}
