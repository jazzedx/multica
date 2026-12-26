import { useCallback, useEffect } from "react";
import { beamKey, type WakeupBeamScope } from "./wakeup-beam";
import { useWakeupBeamStore } from "./wakeup-beam-store";

export interface UseWakeupBeamArgs {
  scope: WakeupBeamScope;
  id: string;
  fireId: string | null;
  /**
   * Whether the wakeup source data has loaded for this object. The baseline
   * is only recorded once loaded, so a not-yet-loaded null fireId is never
   * mistaken for "no wakeups yet" and historical wakeups stay dark.
   * Defaults to true for callers that already hold the data synchronously.
   */
  loaded?: boolean;
}

export interface WakeupBeamState {
  lit: boolean;
  dismiss: () => void;
  acknowledge: () => void;
}

/**
 * Decides whether the composer for `scope`/`id` should show the wakeup beam:
 * lit when a wakeup fire newer than the locally acknowledged one exists.
 * The first sight of a loaded object records the current fire as the
 * baseline so historical wakeups never light up after an upgrade; an object
 * whose data is still loading records no baseline yet.
 */
export function useWakeupBeam(args: UseWakeupBeamArgs): WakeupBeamState {
  const key = args.id ? beamKey(args.scope, args.id) : "";
  const entry = useWakeupBeamStore((s) => (key ? s.acked[key] : undefined));
  const acknowledge = useCallback(() => {
    if (key && args.fireId) useWakeupBeamStore.getState().acknowledge(key, args.fireId);
  }, [key, args.fireId]);
  // Record the baseline as soon as the object's data is loaded, even when no
  // wakeup has fired yet (fireId null): a wakeup firing later is new and
  // lights up. Loading data that already has a fire id records that id as the
  // baseline, so historical wakeups never light up.
  const loaded = args.loaded !== false;
  useEffect(() => {
    if (key && loaded && !entry) useWakeupBeamStore.getState().baseline(key, args.fireId);
  }, [key, loaded, args.fireId, entry]);
  const lit = !!key && !!args.fireId && !!entry && entry.fireId !== args.fireId;
  return { lit, dismiss: acknowledge, acknowledge };
}
