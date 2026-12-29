"use client";

import { useCallback, useEffect, useState } from "react";
import { useRestoredViewState, useViewStateWriter } from "../../platform";

/**
 * A surface's search text, kept across leaving the surface and coming back
 * (opening a result, then Back) the way its scroll offset is. `entryKey` names
 * the exact list the text belongs to; the route alone does not, because the
 * built-in and saved views of one page share it. The text is view state of
 * this browser tab only: it is never part of a saved view. Without a key the
 * text lives as long as the component.
 */
export function useRestoredIssueSearch(entryKey: string | null) {
  const saved = useRestoredViewState(entryKey ?? "");
  const write = useViewStateWriter();
  const seed = { entryKey, value: entryKey === null ? "" : (saved ?? "") };
  const [stored, setStored] = useState(seed);
  // Another list opened without a remount: start from that list's own text,
  // before anything reads the previous one's.
  const current = stored.entryKey === entryKey ? stored : seed;
  if (current !== stored) setStored(current);

  const setSearch = useCallback(
    (value: string) => {
      setStored({ entryKey, value });
      if (entryKey !== null) write(entryKey, value.trim() ? value : undefined);
    },
    [entryKey, write],
  );

  return [current.value, setSearch] as const;
}

/**
 * The trimmed search the server query uses. Typing is debounced; the text a
 * list opens with is not, so its first request is already filtered.
 */
export function useDebouncedIssueSearch(value: string, entryKey: string | null, delayMs = 250) {
  const next = value.trim();
  const [debounced, setDebounced] = useState({ entryKey, value: next });
  // Clearing search restores the cached unfiltered window immediately.
  const current = debounced.entryKey !== entryKey || (!next && debounced.value)
    ? { entryKey, value: next }
    : debounced;
  if (current !== debounced) setDebounced(current);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebounced((old) => (old.value === next && old.entryKey === entryKey ? old : { entryKey, value: next })),
      delayMs,
    );
    return () => window.clearTimeout(timer);
  }, [delayMs, entryKey, next]);

  return current.value;
}
