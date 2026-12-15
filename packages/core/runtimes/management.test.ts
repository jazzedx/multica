// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RuntimeDevice } from "../types";
import { EMPTY_RUNTIME } from "./schema";
import {
  agentAccessDecision,
  agentHasComposioOverlay,
  canCommandRuntimeAsOwner,
  canManageAgentAccess,
  canManageRuntimeAsOwner,
} from "./management";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function runtime(overrides: Partial<RuntimeDevice>): RuntimeDevice {
  return { ...EMPTY_RUNTIME, id: "r", owner_id: OTHER, runtime_mode: "local", ...overrides };
}

const selfHosted = runtime({
  machine: { kind: "self_hosted", kind_source: "service_account", labels: [] },
});
const personal = runtime({
  machine: { kind: "personal", kind_source: "default", labels: [] },
});

describe("canManageRuntimeAsOwner", () => {
  it("lets admins manage self-hosted machines", () => {
    expect(canManageRuntimeAsOwner({ runtime: selfHosted, userId: ME, isAdmin: true })).toBe(true);
    expect(canManageRuntimeAsOwner({ runtime: selfHosted, userId: ME, isAdmin: false })).toBe(false);
  });

  it("keeps personal computers with their owner", () => {
    expect(canManageRuntimeAsOwner({ runtime: personal, userId: ME, isAdmin: true })).toBe(false);
    expect(canManageRuntimeAsOwner({ runtime: personal, userId: OTHER, isAdmin: false })).toBe(true);
    expect(canManageRuntimeAsOwner({ runtime: runtime({}), userId: ME, isAdmin: true })).toBe(false);
  });

  it("never treats a vendor-hosted runtime as self-hosted", () => {
    const vendor = { ...selfHosted, runtime_mode: "cloud" as const };
    expect(canManageRuntimeAsOwner({ runtime: vendor, userId: ME, isAdmin: true })).toBe(false);
  });

  it("refuses an anonymous viewer on an ownerless runtime", () => {
    expect(
      canManageRuntimeAsOwner({ runtime: runtime({ owner_id: null }), userId: null, isAdmin: false }),
    ).toBe(false);
  });
});

describe("canManageAgentAccess", () => {
  it("admits the agent owner and admins on self-hosted machines only", () => {
    expect(canManageAgentAccess({ hasComposioOverlay: false, agentOwnerId: ME, runtime: personal, userId: ME, isAdmin: false })).toBe(true);
    expect(canManageAgentAccess({ hasComposioOverlay: false, agentOwnerId: OTHER, runtime: selfHosted, userId: ME, isAdmin: true })).toBe(true);
    expect(canManageAgentAccess({ hasComposioOverlay: false, agentOwnerId: OTHER, runtime: personal, userId: ME, isAdmin: true })).toBe(false);
    expect(canManageAgentAccess({ hasComposioOverlay: false, agentOwnerId: OTHER, runtime: null, userId: ME, isAdmin: true })).toBe(false);
    expect(canManageAgentAccess({ hasComposioOverlay: false, agentOwnerId: OTHER, runtime: selfHosted, userId: ME, isAdmin: false })).toBe(false);
  });

  it("never lets the runtime owner change a teammate's agent", () => {
    expect(canManageAgentAccess({ hasComposioOverlay: false, agentOwnerId: ME, runtime: personal, userId: OTHER, isAdmin: false })).toBe(false);
  });

  it("keeps an agent that mounts its owner's Composio apps with its owner", () => {
    expect(canManageAgentAccess({ hasComposioOverlay: true, agentOwnerId: OTHER, runtime: selfHosted, userId: ME, isAdmin: true })).toBe(false);
    expect(canManageAgentAccess({ hasComposioOverlay: true, agentOwnerId: ME, runtime: selfHosted, userId: ME, isAdmin: false })).toBe(true);
  });
});

describe("agentAccessDecision", () => {
  it("names the Composio overlay only when it is the one thing in an admin's way", () => {
    expect(agentAccessDecision({ hasComposioOverlay: true, agentOwnerId: OTHER, runtime: selfHosted, userId: ME, isAdmin: true })).toBe("composio_owner_only");
    expect(agentAccessDecision({ hasComposioOverlay: true, agentOwnerId: OTHER, runtime: personal, userId: ME, isAdmin: true })).toBe("denied");
    expect(agentAccessDecision({ hasComposioOverlay: true, agentOwnerId: OTHER, runtime: selfHosted, userId: ME, isAdmin: false })).toBe("denied");
    expect(agentAccessDecision({ hasComposioOverlay: true, agentOwnerId: ME, runtime: selfHosted, userId: ME, isAdmin: true })).toBe("allowed");
    expect(agentAccessDecision({ hasComposioOverlay: false, agentOwnerId: OTHER, runtime: selfHosted, userId: ME, isAdmin: true })).toBe("allowed");
  });
});

describe("agentHasComposioOverlay", () => {
  it("reads the allowlist for the owner and the redaction flag for others", () => {
    expect(agentHasComposioOverlay({ composio_toolkit_allowlist: ["github"] })).toBe(true);
    expect(agentHasComposioOverlay({ composio_toolkit_allowlist_redacted: true })).toBe(true);
    expect(agentHasComposioOverlay({ composio_toolkit_allowlist: [] })).toBe(false);
    expect(agentHasComposioOverlay({})).toBe(false);
  });
});

describe("canCommandRuntimeAsOwner", () => {
  it("requires an admin to be able to use a private self-hosted machine", () => {
    const privateSelfHosted = { ...selfHosted, visibility: "private" as const, shared_with: [] };
    expect(canCommandRuntimeAsOwner({ runtime: privateSelfHosted, userId: ME, isAdmin: true })).toBe(false);
    expect(
      canCommandRuntimeAsOwner({ runtime: { ...privateSelfHosted, shared_with: [ME] }, userId: ME, isAdmin: true }),
    ).toBe(true);
    expect(canCommandRuntimeAsOwner({ runtime: { ...selfHosted, visibility: "public" }, userId: ME, isAdmin: true })).toBe(true);
  });

  it("keeps the runtime owner's commands on their own machine", () => {
    expect(canCommandRuntimeAsOwner({ runtime: { ...personal, visibility: "private" }, userId: OTHER, isAdmin: false })).toBe(true);
  });
});
