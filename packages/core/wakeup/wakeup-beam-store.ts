import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createWorkspaceAwareStorage, registerForWorkspaceRehydration } from "../platform/workspace-storage";
import { defaultStorage } from "../platform/storage";

export interface WakeupBeamAck {
  fireId: string;
  at: number;
}

export const MAX_ACKED_ENTRIES = 200;

interface WakeupBeamStore {
  acked: Record<string, WakeupBeamAck>;
  /** Record that the user has seen this wakeup fire for the keyed object. */
  acknowledge: (key: string, fireId: string) => void;
  /**
   * Record the first-sight baseline for the keyed object. `fireId` may be
   * null: the object was opened before any wakeup had fired, so the next
   * non-empty fire id counts as new and lights up.
   */
  baseline: (key: string, fireId: string | null) => void;
}

function pruneAcked(acked: Record<string, WakeupBeamAck>): Record<string, WakeupBeamAck> {
  const keys = Object.keys(acked);
  if (keys.length <= MAX_ACKED_ENTRIES) return acked;
  const sorted = keys.sort((a, b) => acked[a]!.at - acked[b]!.at);
  const next = { ...acked };
  for (const key of sorted.slice(0, keys.length - MAX_ACKED_ENTRIES)) {
    delete next[key];
  }
  return next;
}

export const useWakeupBeamStore = create<WakeupBeamStore>()(
  persist(
    (set) => ({
      acked: {},
      acknowledge: (key, fireId) =>
        set((s) => {
          if (!key || !fireId) return s;
          const existing = s.acked[key];
          if (existing && existing.fireId === fireId) return s;
          return {
            acked: pruneAcked({ ...s.acked, [key]: { fireId, at: Date.now() } }),
          };
        }),
      baseline: (key, fireId) =>
        set((s) => {
          if (!key || key in s.acked) return s;
          return {
            acked: pruneAcked({ ...s.acked, [key]: { fireId: fireId ?? "", at: Date.now() } }),
          };
        }),
    }),
    {
      name: "multica_wakeup_beam",
      storage: createJSONStorage(() => createWorkspaceAwareStorage(defaultStorage)),
    },
  ),
);

registerForWorkspaceRehydration(() => useWakeupBeamStore.persist.rehydrate());
