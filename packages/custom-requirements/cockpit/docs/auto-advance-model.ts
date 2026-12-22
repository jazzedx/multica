import {
  ANALYSIS_GATE_SHORT_LABELS,
  ANALYSIS_GATE_TITLES,
  nextAnalysisGate,
  type AnalysisGateId,
} from "../../lifecycle";

/**
 * MULT-191 自动推进刹车 model. The brake never lets auto-advance cross a
 * human gate (G2–G5); the stop gate is derived from the real requirement
 * timeline gate records. Only the user preference (enabled/paused) is
 * persisted locally; gate state always comes from server data.
 */

export interface AutoAdvancePreference {
  enabled: boolean;
  paused: boolean;
}

export const DEFAULT_AUTO_ADVANCE_PREFERENCE: AutoAdvancePreference = Object.freeze({
  enabled: true,
  paused: false,
});

interface StorageReader {
  getItem(key: string): string | null;
}

interface StorageWriter {
  setItem(key: string, value: string): void;
}

export function autoAdvanceStorageKey(wsId: string, projectId: string): string {
  return `multica:docs:auto-advance:${encodeURIComponent(wsId)}:${encodeURIComponent(projectId)}`;
}

export function parseAutoAdvancePreference(raw: string | null | undefined): AutoAdvancePreference {
  if (!raw) return { ...DEFAULT_AUTO_ADVANCE_PREFERENCE };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { ...DEFAULT_AUTO_ADVANCE_PREFERENCE };
    }
    const record = parsed as Record<string, unknown>;
    return {
      enabled: typeof record.enabled === "boolean" ? record.enabled : true,
      paused: typeof record.paused === "boolean" ? record.paused : false,
    };
  } catch {
    return { ...DEFAULT_AUTO_ADVANCE_PREFERENCE };
  }
}

export function serializeAutoAdvancePreference(preference: AutoAdvancePreference): string {
  return JSON.stringify({ enabled: preference.enabled, paused: preference.paused });
}

export function readAutoAdvancePreference(
  storage: StorageReader | null | undefined,
  key: string,
): AutoAdvancePreference {
  if (!storage) return { ...DEFAULT_AUTO_ADVANCE_PREFERENCE };
  try {
    return parseAutoAdvancePreference(storage.getItem(key));
  } catch {
    return { ...DEFAULT_AUTO_ADVANCE_PREFERENCE };
  }
}

export function writeAutoAdvancePreference(
  storage: StorageWriter | null | undefined,
  key: string,
  preference: AutoAdvancePreference,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, serializeAutoAdvancePreference(preference));
  } catch {
    // Storage may be unavailable (private mode/quota); the in-memory state
    // still reflects the current choice for this session.
  }
}

export type AutoAdvanceTimelineStatus = "loading" | "error" | "forbidden" | "ready";

export type AutoAdvancePhase =
  | "idle"
  | "loading"
  | "unavailable"
  | "disabled"
  | "paused"
  | "waiting_human"
  | "completed";

export interface DeriveAutoAdvanceInput {
  preference: AutoAdvancePreference;
  hasRequirement: boolean;
  timelineStatus: AutoAdvanceTimelineStatus;
  approvedGates: readonly string[];
}

export interface AutoAdvanceState {
  phase: AutoAdvancePhase;
  /** Next human gate where auto-advance must stop; never crossed automatically. */
  stopGate: AnalysisGateId | null;
  gateCode: string | null;
  gateTitle: string | null;
  /** True only while auto-advance is active and stopped at the next human gate. */
  awaitingHuman: boolean;
  /** True when the toggle is on, not paused and waiting at the next gate. */
  active: boolean;
}

export function gateCodeFor(gateId: AnalysisGateId): string {
  return ANALYSIS_GATE_SHORT_LABELS[gateId];
}

export function deriveAutoAdvanceState(input: DeriveAutoAdvanceInput): AutoAdvanceState {
  const empty = {
    stopGate: null,
    gateCode: null,
    gateTitle: null,
    awaitingHuman: false,
    active: false,
  } as const;
  if (!input.hasRequirement) return { ...empty, phase: "idle" };
  if (input.timelineStatus === "loading") return { ...empty, phase: "loading" };
  if (input.timelineStatus !== "ready") return { ...empty, phase: "unavailable" };
  const stopGate = nextAnalysisGate(input.approvedGates);
  if (!stopGate) return { ...empty, phase: "completed" };
  const gateCode = gateCodeFor(stopGate);
  const gateTitle = ANALYSIS_GATE_TITLES[stopGate];
  const phase: AutoAdvancePhase = !input.preference.enabled
    ? "disabled"
    : input.preference.paused
      ? "paused"
      : "waiting_human";
  return {
    phase,
    stopGate,
    gateCode,
    gateTitle,
    awaitingHuman: phase === "waiting_human",
    active: phase === "waiting_human",
  };
}
