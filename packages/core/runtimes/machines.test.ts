// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RuntimeDevice } from "../types";
import { EMPTY_RUNTIME } from "./schema";
import { isRuntimeInMineScope, normalizeMachineLabels } from "./machines";
import { isSelfHostedRuntime, runtimeMachineInfo } from "./management";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function runtime(overrides: Partial<RuntimeDevice>): RuntimeDevice {
  return { ...EMPTY_RUNTIME, id: "r", owner_id: OTHER, ...overrides };
}

const selfHosted = { kind: "self_hosted", kind_source: "override", labels: [] } as const;

describe("runtime machine helpers", () => {
  it("reads a missing machine as a personal computer", () => {
    expect(runtimeMachineInfo(runtime({}))).toEqual({ kind: "personal", kind_source: "default", labels: [] });
    expect(isSelfHostedRuntime(runtime({}))).toBe(false);
  });

  it("never treats a vendor-hosted cloud runtime as a self-hosted machine", () => {
    expect(isSelfHostedRuntime(runtime({ machine: { ...selfHosted, labels: [] } }))).toBe(true);
    expect(isSelfHostedRuntime(runtime({ runtime_mode: "cloud", machine: { ...selfHosted, labels: [] } }))).toBe(false);
  });

  it("puts my runtimes and usable self-hosted machines in the mine scope", () => {
    expect(isRuntimeInMineScope(runtime({ owner_id: ME }), ME)).toBe(true);
    expect(isRuntimeInMineScope(runtime({ visibility: "public" }), ME)).toBe(false);
    expect(
      isRuntimeInMineScope(runtime({ visibility: "public", machine: { ...selfHosted, labels: [] } }), ME),
    ).toBe(true);
    expect(
      isRuntimeInMineScope(runtime({ visibility: "private", machine: { ...selfHosted, labels: [] } }), ME),
    ).toBe(false);
    expect(
      isRuntimeInMineScope(
        runtime({ visibility: "private", shared_with: [ME], machine: { ...selfHosted, labels: [] } }),
        ME,
      ),
    ).toBe(true);
    expect(isRuntimeInMineScope(runtime({}), null)).toBe(true);
  });

  it("normalizes labels like the server", () => {
    expect(normalizeMachineLabels([" ci ", "", "CI", "Windows", "windows", "调度"])).toEqual(["ci", "Windows", "调度"]);
  });
});
