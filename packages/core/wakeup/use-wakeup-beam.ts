import { useCallback, useEffect } from "react";
import { beamKey, type WakeupBeamScope } from "./wakeup-beam";
import { useWakeupBeamStore } from "./wakeup-beam-store";

export interface UseWakeupBeamArgs {
  scope: WakeupBeamScope;
  id: string;
  fireId: string | null;
}

export interface WakeupBeamState {
  lit: boolean;
  dismiss: () => void;
  acknowledge: () => void;
}

/**
 * Decides whether the composer for `scope`/`id` should show the wakeup beam:
 * lit when a wakeup fire newer than the locally acknowledged one exists.
 * The first sight of an object records the current fire as the baseline so
 * historical wakeups never light up after an upgrade.
 */
export function useWakeupBeam(args: UseWakeupBeamArgs): WakeupBeamState {
  const key = args.id ? beamKey(args.scope, args.id) : "";
  const entry = useWakeupBeamStore((s) => (key ? s.acked[key] : undefined));
  const acknowledge = useCallback(() => {
    if (key && args.fireId) useWakeupBeamStore.getState().acknowledge(key, args.fireId);
  }, [key, args.fireId]);
  // Record the baseline as soon as the object is first seen, even when no
  // wakeup has fired yet (fireId null): a wakeup firing later is new and
  // lights up. Opening an object that already has a fire id records that id
  // as the baseline, so historical wakeups never light up.
  useEffect(() => {
    if (key && !entry) useWakeupBeamStore.getState().baseline(key, args.fireId);
  }, [key, args.fireId, entry]);
  const lit = !!key && !!args.fireId && !!entry && entry.fireId !== args.fireId;
  return { lit, dismiss: acknowledge, acknowledge };
}
