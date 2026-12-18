"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { defaultStorage } from "../../platform/storage";

interface SquadComputerPreferences {
  defaults: Record<string, string>;
  remember: (scope: string, runtimeId: string | null) => void;
}

// Store only an explicit preference. Ownership and availability are checked
// against the current account's runtime list on every new binding.
export const useSquadComputerStore = create<SquadComputerPreferences>()(
  persist(
    (set) => ({
      defaults: {},
      remember: (scope, runtimeId) => set(({ defaults }) => {
        const next = { ...defaults };
        if (runtimeId) next[scope] = runtimeId;
        else delete next[scope];
        return { defaults: next };
      }),
    }),
    {
      name: "multica_squad_computers",
      storage: createJSONStorage(() => defaultStorage),
      partialize: ({ defaults }) => ({ defaults }),
    },
  ),
);
