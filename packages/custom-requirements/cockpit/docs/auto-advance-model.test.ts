// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTO_ADVANCE_PREFERENCE,
  autoAdvanceStorageKey,
  deriveAutoAdvanceState,
  gateCodeFor,
  parseAutoAdvancePreference,
  readAutoAdvancePreference,
  serializeAutoAdvancePreference,
  writeAutoAdvancePreference,
} from "./auto-advance-model";

function memoryStorage(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
}

describe("MULT-191 自动推进刹车模型", () => {
  it("defaults to auto-advance enabled and not paused, and recovers from malformed storage", () => {
    expect(DEFAULT_AUTO_ADVANCE_PREFERENCE).toEqual({ enabled: true, paused: false });
    expect(parseAutoAdvancePreference(null)).toEqual({ enabled: true, paused: false });
    expect(parseAutoAdvancePreference("")).toEqual({ enabled: true, paused: false });
    expect(parseAutoAdvancePreference("not-json")).toEqual({ enabled: true, paused: false });
    expect(parseAutoAdvancePreference('{"enabled":"yes","paused":1}')).toEqual({
      enabled: true,
      paused: false,
    });
    expect(parseAutoAdvancePreference('{"enabled":false,"paused":true}')).toEqual({
      enabled: false,
      paused: true,
    });
  });

  it("round-trips the preference through storage keyed by workspace and project", () => {
    const key = autoAdvanceStorageKey("ws-1", "p1");
    expect(key).toBe(autoAdvanceStorageKey("ws-1", "p1"));
    expect(key).not.toBe(autoAdvanceStorageKey("ws-2", "p1"));
    const storage = memoryStorage();
    expect(readAutoAdvancePreference(storage, key)).toEqual({ enabled: true, paused: false });
    writeAutoAdvancePreference(storage, key, { enabled: true, paused: true });
    expect(storage.entries.get(key)).toBe(serializeAutoAdvancePreference({ enabled: true, paused: true }));
    expect(readAutoAdvancePreference(storage, key)).toEqual({ enabled: true, paused: true });
    expect(readAutoAdvancePreference(null, key)).toEqual({ enabled: true, paused: false });
  });

  it("ignores storage access errors without losing default behavior", () => {
    const broken = {
      getItem: () => {
        throw new Error("storage denied");
      },
      setItem: () => {
        throw new Error("storage denied");
      },
    };
    expect(readAutoAdvancePreference(broken, "k")).toEqual({ enabled: true, paused: false });
    expect(() =>
      writeAutoAdvancePreference(broken, "k", { enabled: false, paused: false }),
    ).not.toThrow();
  });

  it("stays idle without a requirement and reports loading/unavailable timeline states", () => {
    expect(
      deriveAutoAdvanceState({
        preference: DEFAULT_AUTO_ADVANCE_PREFERENCE,
        hasRequirement: false,
        timelineStatus: "ready",
        approvedGates: [],
      }),
    ).toMatchObject({ phase: "idle", stopGate: null, awaitingHuman: false, active: false });

    expect(
      deriveAutoAdvanceState({
        preference: DEFAULT_AUTO_ADVANCE_PREFERENCE,
        hasRequirement: true,
        timelineStatus: "loading",
        approvedGates: [],
      }),
    ).toMatchObject({ phase: "loading", stopGate: null });

    for (const status of ["error", "forbidden"] as const) {
      expect(
        deriveAutoAdvanceState({
          preference: DEFAULT_AUTO_ADVANCE_PREFERENCE,
          hasRequirement: true,
          timelineStatus: status,
          approvedGates: ["gate_2"],
        }),
      ).toMatchObject({ phase: "unavailable", stopGate: null, awaitingHuman: false });
    }
  });

  it("stops before the next human gate in G2→G5 order and never skips a gate", () => {
    const ready = (approvedGates: readonly string[]) =>
      deriveAutoAdvanceState({
        preference: DEFAULT_AUTO_ADVANCE_PREFERENCE,
        hasRequirement: true,
        timelineStatus: "ready",
        approvedGates,
      });

    expect(ready([])).toMatchObject({
      phase: "waiting_human",
      stopGate: "gate_2",
      gateCode: "G2",
      gateTitle: "G2 范围确认",
      awaitingHuman: true,
      active: true,
    });
    expect(ready(["gate_2"])).toMatchObject({
      phase: "waiting_human",
      stopGate: "gate_3",
      gateCode: "G3",
      gateTitle: "G3 PRD 确认",
    });
    expect(ready(["gate_2", "gate_3"])).toMatchObject({
      stopGate: "gate_4",
      gateTitle: "G4 设计确认",
    });
    expect(ready(["gate_2", "gate_3", "gate_4"])).toMatchObject({
      stopGate: "gate_5",
      gateTitle: "G5 契约确认",
    });
    // Out-of-order gate comments cannot let auto-advance skip G2.
    expect(ready(["gate_3", "gate_4"])).toMatchObject({ stopGate: "gate_2" });
    expect(ready(["gate_2", "gate_3", "gate_4", "gate_5"])).toMatchObject({
      phase: "completed",
      stopGate: null,
      gateCode: null,
      gateTitle: null,
      awaitingHuman: false,
      active: false,
    });
  });

  it("pauses, disables and resumes without losing the real stop gate", () => {
    const state = (preference: { enabled: boolean; paused: boolean }) =>
      deriveAutoAdvanceState({
        preference,
        hasRequirement: true,
        timelineStatus: "ready",
        approvedGates: ["gate_2"],
      });

    expect(state({ enabled: true, paused: true })).toMatchObject({
      phase: "paused",
      stopGate: "gate_3",
      gateCode: "G3",
      gateTitle: "G3 PRD 确认",
      awaitingHuman: false,
      active: false,
    });
    expect(state({ enabled: false, paused: false })).toMatchObject({
      phase: "disabled",
      stopGate: "gate_3",
      awaitingHuman: false,
      active: false,
    });
    // Turning the toggle off wins over a stale paused flag until re-enabled.
    expect(state({ enabled: false, paused: true })).toMatchObject({
      phase: "disabled",
      stopGate: "gate_3",
    });
    expect(state({ enabled: true, paused: false })).toMatchObject({
      phase: "waiting_human",
      stopGate: "gate_3",
      active: true,
    });
    expect(gateCodeFor("gate_5")).toBe("G5");
  });
});
