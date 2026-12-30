import { useSyncExternalStore } from "react";
import type { AnnotationComposerSlot } from "./annotation-composer";

/**
 * The thread annotations owned by a `CommentCard` when its inline reply box is
 * hidden in favor of the docked composer at the bottom of the issue page.
 * Keyed by the thread draft key so the docked composer renders the same
 * pending annotation editor and can edit saved markers.
 */
export interface ThreadAnnotationSlot {
  composer?: AnnotationComposerSlot;
  editAnnotation: (id: string, scrollToSource?: boolean) => boolean;
}

const slots = new Map<string, ThreadAnnotationSlot>();
const listeners = new Map<string, Set<() => void>>();

export function publishThreadAnnotationSlot(draftKey: string, slot: ThreadAnnotationSlot | null): void {
  if (slot) slots.set(draftKey, slot);
  else slots.delete(draftKey);
  for (const listener of listeners.get(draftKey) ?? []) listener();
}

function subscribe(draftKey: string, listener: () => void): () => void {
  const set = listeners.get(draftKey) ?? new Set<() => void>();
  set.add(listener);
  listeners.set(draftKey, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(draftKey);
  };
}

/** Returns the mounted thread annotation slot for `draftKey`, if any. */
export function useThreadAnnotationSlot(draftKey: string | undefined): ThreadAnnotationSlot | null {
  return useSyncExternalStore(
    (listener) => (draftKey ? subscribe(draftKey, listener) : () => {}),
    () => (draftKey ? slots.get(draftKey) ?? null : null),
    () => null,
  );
}
