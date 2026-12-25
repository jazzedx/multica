// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseWithFallback } from "../api/schema";
import { WorkspaceMachineSchema } from "./machine-schema";
import { AgentRuntimeSchema, EMPTY_RUNTIME } from "./schema";

describe("runtime sharing response contract", () => {
  it("preserves grants from a new server and defaults missing grants to empty", () => {
    const member = "11111111-1111-4111-8111-111111111111";
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", shared_with: [member] }).shared_with).toEqual([member]);
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w" }).shared_with).toEqual([]);
  });
  it.each([null, "all", [123], ["not-a-uuid"]])("fails closed for malformed grants: %j", (shared_with) => {
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", shared_with }).shared_with).toEqual([]);
  });
  it("falls back safely for a malformed runtime", () => {
    expect(parseWithFallback({ id: 123 }, AgentRuntimeSchema, EMPTY_RUNTIME, { endpoint: "test" })).toEqual(EMPTY_RUNTIME);
  });
});

describe("runtime concurrency cap response contract", () => {
  it("preserves a cap from a new server", () => {
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", max_concurrent_tasks: 2 }).max_concurrent_tasks).toBe(2);
  });
  it("treats an older server that omits the field as no cap", () => {
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w" }).max_concurrent_tasks).toBeNull();
  });
  it("keeps an explicit null as no cap", () => {
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", max_concurrent_tasks: null }).max_concurrent_tasks).toBeNull();
  });
  it.each(["2", 1.5, true, {}, [1]])("degrades a malformed cap to no cap without dropping the runtime: %j", (max_concurrent_tasks) => {
    const parsed = AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", name: "Claude", max_concurrent_tasks });
    expect(parsed.max_concurrent_tasks).toBeNull();
    expect(parsed.name).toBe("Claude");
  });
});

describe("runtime machine response contract", () => {
  it("preserves a machine from a new server", () => {
    const machine = { kind: "self_hosted", kind_source: "override", labels: ["ci", "gpu"] };
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", machine }).machine).toEqual(machine);
  });
  it("treats an older server that omits the field as a personal computer", () => {
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w" }).machine).toEqual({
      kind: "personal",
      kind_source: "default",
      labels: [],
    });
  });
  it("degrades unknown enums and malformed labels without dropping the runtime", () => {
    const parsed = AgentRuntimeSchema.parse({
      id: "r",
      workspace_id: "w",
      name: "Claude",
      machine: { kind: "datacenter", kind_source: "daemon", labels: "ci" },
    });
    expect(parsed.machine).toEqual({ kind: "personal", kind_source: "default", labels: [] });
    expect(parsed.name).toBe("Claude");
  });
  it.each([null, "self_hosted", 1])("falls back for a malformed machine: %j", (machine) => {
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", machine }).machine.kind).toBe("personal");
  });
  it("reads the member that connects a self-hosted machine and drops a malformed one", () => {
    const machine = { kind: "self_hosted", kind_source: "override", labels: [], connected_by: "user-a" };
    expect(AgentRuntimeSchema.parse({ id: "r", workspace_id: "w", machine }).machine.connected_by).toBe("user-a");
    const malformed = AgentRuntimeSchema.parse({
      id: "r",
      workspace_id: "w",
      machine: { ...machine, connected_by: 7 },
    }).machine;
    expect(malformed.connected_by).toBeUndefined();
    expect(malformed.kind).toBe("self_hosted");
  });
});

describe("workspace machine update response", () => {
  it("reads the kind-change hints", () => {
    const parsed = WorkspaceMachineSchema.parse({
      daemon_id: "d",
      kind: "self_hosted",
      kind_source: "override",
      labels: [],
      service_account_required: true,
      shared_definition_agents: 2,
    });
    expect(parsed.service_account_required).toBe(true);
    expect(parsed.shared_definition_agents).toBe(2);
  });
  it("keeps the update when an older server omits the hints or sends malformed ones", () => {
    const base = { daemon_id: "d", kind: "self_hosted", kind_source: "override", labels: [] };
    const older = WorkspaceMachineSchema.parse(base);
    expect(older.service_account_required ?? false).toBe(false);
    expect(older.shared_definition_agents ?? 0).toBe(0);
    const malformed = WorkspaceMachineSchema.parse({
      ...base,
      service_account_required: "yes",
      shared_definition_agents: -1,
    });
    expect(malformed.service_account_required).toBe(false);
    expect(malformed.shared_definition_agents).toBe(0);
    expect(malformed.kind).toBe("self_hosted");
  });
});
