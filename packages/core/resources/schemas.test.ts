// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  serverSchema,
  sampleSchema,
  changesSchema,
  diffSchema,
  issueOwnersSchema,
} from "./schemas";

describe("workspace resources", () => {
  it("reads per-server agent access and falls back for older or unknown values", () => {
    const base = { id: "s", name: "n", protocol: "ssh", host: "h", port: 22 };
    expect(serverSchema.parse(base)).toMatchObject({ agent_access: "all", allowed_agent_ids: [] });
    expect(
      serverSchema.parse({ ...base, agent_access: "selected", allowed_agent_ids: ["a"] }),
    ).toMatchObject({ agent_access: "selected", allowed_agent_ids: ["a"] });
    expect(
      serverSchema.parse({ ...base, agent_access: "future", allowed_agent_ids: "bad" }),
    ).toMatchObject({ agent_access: "selected", allowed_agent_ids: [] });
  });
  it("keeps unknown metrics distinct from zero and preserves stale samples", () => {
    const sample = sampleSchema.parse({
      status: "stale",
      cpu_percent: 0,
      last_success_at: "2026-01-01T00:00:00Z",
    });
    expect(sample.cpu_percent).toBe(0);
    expect(sample.memory).toBeNull();
    expect(sample.load_average).toBeNull();
    const load_average = { one: 0, five: 0.2, fifteen: 1.1 };
    expect(
      sampleSchema.parse({
        load_average,
        services_available: false,
        ports_available: false,
      }),
    ).toMatchObject({
      load_average,
      services_available: false,
      ports_available: false,
    });
    expect(sample.services).toEqual([]);
    expect(sample.last_success_at).toBe("2026-01-01T00:00:00Z");
    expect(sampleSchema.parse({ status: "future" }).status).toBe("unknown");
  });
  it("parses docker containers and defaults a missing list", () => {
    const sample = sampleSchema.parse({
      containers_available: true,
      containers: [
        { id: "abc", name: "gitea-runner", image: "gitea/runner", state: "running", status: "Up 2 days" },
        { name: "legacy" },
      ],
    });
    expect(sample.containers).toEqual([
      { id: "abc", name: "gitea-runner", image: "gitea/runner", state: "running", status: "Up 2 days" },
      { id: "", name: "legacy", image: "", state: "unknown", status: "" },
    ]);
    expect(sample.containers_available).toBe(true);
    expect(sampleSchema.parse({ status: "available" }).containers).toEqual([]);
  });
  it("strips unexpected credentials from server summaries", () => {
    const server = serverSchema.parse({
      id: "s",
      name: "build",
      protocol: "ssh",
      host: "host",
      port: 22,
      secret: "fixture",
    });
    expect(server).not.toHaveProperty("secret");
    expect(server.relay_id).toBeNull();
    expect(
      serverSchema.parse({ ...server, relay_id: "relay-1" }).relay_id,
    ).toBe("relay-1");
    expect(
      serverSchema.parse({ ...server, relay_id: null }).relay_id,
    ).toBeNull();
    expect(serverSchema.safeParse({ ...server, relay_id: 42 }).success).toBe(
      false,
    );
    expect(serverSchema.safeParse({ id: "s" }).success).toBe(false);
  });
  it("rejects unusable commit and diff payloads", () => {
    expect(changesSchema.safeParse({ commit: {}, files: [] }).success).toBe(
      false,
    );
    expect(diffSchema.safeParse({ patch: null }).success).toBe(false);
  });
  it("keeps well-formed issue owners and drops malformed rows", () => {
    const parsed = issueOwnersSchema.parse({
      owners: [
        { identifier: "VTX-1", issue_id: "i-1", owner_id: "u-1" },
        { identifier: "VTX-2", issue_id: "i-2", owner_id: null },
        { identifier: "VTX-3" },
        { issue_id: "broken" },
        "junk",
      ],
    });
    expect(parsed.owners).toEqual([
      { identifier: "VTX-1", issue_id: "i-1", owner_id: "u-1" },
      { identifier: "VTX-2", issue_id: "i-2", owner_id: null },
      { identifier: "VTX-3", issue_id: "", owner_id: null },
    ]);
    expect(issueOwnersSchema.parse({}).owners).toEqual([]);
  });
});
