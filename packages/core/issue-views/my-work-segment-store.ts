"use client";

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { MyWorkSegment } from "./builtin-issue-views";

/**
 * The My work relation segment each workspace is showing. Client state only:
 * not persisted, so reopening the app lands on the default "all" segment.
 */
interface MyWorkSegmentState {
  byWs: Record<string, MyWorkSegment>;
  set: (wsId: string, segment: MyWorkSegment) => void;
}

const store = createStore<MyWorkSegmentState>((set) => ({
  byWs: {},
  set: (wsId, segment) =>
    set((state) => ({ byWs: { ...state.byWs, [wsId]: segment } })),
}));

export const getMyWorkSegment = (wsId: string): MyWorkSegment =>
  store.getState().byWs[wsId] ?? "all";

export const setMyWorkSegment = (wsId: string, segment: MyWorkSegment): void => {
  store.getState().set(wsId, segment);
};

export function useMyWorkSegment(wsId: string): MyWorkSegment {
  return useStore(store, (state) => state.byWs[wsId] ?? "all");
}
