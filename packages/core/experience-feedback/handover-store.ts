import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { defaultStorage } from "../platform/storage";

// Older entries are dropped past this many workspace/type pairs so the saved
// map stays small.
const MAX_REMEMBERED = 60;

function handoverKey(workspaceId: string, typeKey: string): string {
  return `${workspaceId}:${typeKey}`;
}

interface FeedbackHandoverState {
  /** Project a feedback handover last created its task in, per workspace and feedback type. */
  lastProject: Record<string, string>;
  remember: (workspaceId: string, typeKey: string, projectId: string | null) => void;
}

// A personal routing habit, saved on this device: the next handover of the
// same feedback type preselects the project the person picked last time.
export const useFeedbackHandoverStore = create<FeedbackHandoverState>()(
  persist(
    (set) => ({
      lastProject: {},
      remember: (workspaceId, typeKey, projectId) =>
        set((state) => {
          const key = handoverKey(workspaceId, typeKey);
          if ((state.lastProject[key] ?? null) === projectId) return state;
          const { [key]: _previous, ...rest } = state.lastProject;
          const next = projectId ? { ...rest, [key]: projectId } : rest;
          return { lastProject: Object.fromEntries(Object.entries(next).slice(-MAX_REMEMBERED)) };
        }),
    }),
    {
      name: "multica_feedback_handover_project",
      storage: createJSONStorage(() => defaultStorage),
      partialize: ({ lastProject }) => ({ lastProject }),
      merge: (persisted, current) => {
        const saved =
          persisted && typeof persisted === "object" && "lastProject" in persisted ? persisted.lastProject : null;
        const lastProject: Record<string, string> = {};
        if (saved && typeof saved === "object") {
          for (const [key, id] of Object.entries(saved)) if (typeof id === "string" && id) lastProject[key] = id;
        }
        return { ...current, lastProject };
      },
    },
  ),
);

export function rememberedFeedbackHandoverProject(workspaceId: string, typeKey: string): string | null {
  return useFeedbackHandoverStore.getState().lastProject[handoverKey(workspaceId, typeKey)] ?? null;
}
