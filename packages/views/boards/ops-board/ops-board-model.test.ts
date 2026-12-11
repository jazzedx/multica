// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  assessOpsServer,
  buildAlertGroups,
  isBusinessService,
  listSamplePortRows,
  groupSamplePortRows,
  sortedPortOwnersForRow,
  opsAlerts,
  realMounts,
} from "./ops-board-model";
import type { OpsServerInput } from "./ops-board-model";

const NOW = Date.parse("2026-12-09T18:30:00+08:00");

const baseServer = (over: Partial<OpsServerInput>): OpsServerInput => ({
  id: "x",
  name: "test-host",
  relay: false,
  sample: {
    status: "available",
    sampled_at: "2026-12-09T18:30:00+08:00",
    last_success_at: "2026-12-09T18:30:00+08:00",
    cpu_percent: 10,
    load_average: null,
    memory: { total_bytes: 100, used_bytes: 20 },
    storage: [{ mount: "/", total_bytes: 100, used_bytes: 10 }],
    containers: [],
    services: [],
    ports: [],
  },
  ...over,
});

describe("ops-board-model", () => {
  it("drops docker overlay mounts", () => {
    const mounts = realMounts([
      { mount: "/", total_bytes: 1, used_bytes: 0 },
      { mount: "/data/docker/overlay2/abc/merged", total_bytes: 1, used_bytes: 0 },
    ]);
    expect(mounts.map((m: { mount: string }) => m.mount)).toEqual(["/"]);
  });

  it("treats cloud-init failure as system-only", () => {
    expect(isBusinessService("cloud-init.service")).toBe(false);
    expect(isBusinessService("redis-server.service")).toBe(true);
  });

  it("ranks redis failure as bad severity", () => {
    const assessed = assessOpsServer(
      baseServer({
        sample: {
          ...baseServer({}).sample,
          services: [
            {
              name: "redis-server.service",
              state: "failed",
              health: "unhealthy",
              sampled_at: "2026-12-09T18:30:00+08:00",
              ports: [],
            },
          ],
        },
      }),
      NOW,
    );
    expect(assessed.severity).toBe("bad");
    expect(opsAlerts(assessed).some((a) => a.what === "biz_failed")).toBe(true);
  });

  it("uses lost severity for stale samples", () => {
    const assessed = assessOpsServer(
      baseServer({
        sample: {
          ...baseServer({}).sample,
          status: "stale",
          reason: "connection_refused",
        },
      }),
      NOW,
    );
    expect(assessed.severity).toBe("lost");
  });

  it("dedupes port listeners and maps service owners", () => {
    const rows = listSamplePortRows({
      status: "available",
      sampled_at: "",
      last_success_at: "",
      cpu_percent: null,
      load_average: null,
      memory: null,
      storage: [],
      containers: [],
      services: [
        {
          name: "redis-server.service",
          state: "active",
          health: "unknown",
          ports: [{ port: 6379, protocol: "tcp", address: "0.0.0.0" }],
        },
      ],
      ports: [
        { port: 6379, protocol: "tcp", address: "0.0.0.0" },
        { port: 6379, protocol: "tcp", address: "0.0.0.0" },
        { port: 53, protocol: "udp", address: "*" },
      ],
    });
    expect(rows).toHaveLength(2);
    const redis = rows.find((r) => r.port === 6379);
    expect(redis?.owners).toContain("redis-server.service");
  });

  it("merges same port and protocol across listen addresses", () => {
    const groups = groupSamplePortRows({
      status: "available",
      sampled_at: "",
      last_success_at: "",
      cpu_percent: null,
      load_average: null,
      memory: null,
      storage: [],
      containers: [],
      services: [],
      ports: [
        { port: 3000, protocol: "tcp", address: "0.0.0.0" },
        { port: 3000, protocol: "tcp", address: "::" },
        { port: 5432, protocol: "tcp", address: "127.0.0.1" },
      ],
    });
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.port === 3000)?.addresses).toHaveLength(2);
  });

  it("prefers multica units over nginx for the same port binding", () => {
    const sample = {
      status: "available" as const,
      sampled_at: "",
      last_success_at: "",
      cpu_percent: null,
      load_average: null,
      memory: null,
      storage: [],
      containers: [],
      services: [
        {
          name: "nginx.service",
          state: "active",
          health: "unknown",
          ports: [{ port: 80, protocol: "tcp", address: "0.0.0.0" }],
        },
        {
          name: "multica-relay-accept-demo-nginx.service",
          state: "active",
          health: "unknown",
          ports: [{ port: 80, protocol: "tcp", address: "*" }],
        },
      ],
      ports: [{ port: 80, protocol: "tcp", address: "0.0.0.0" }],
    };
    const [row] = listSamplePortRows(sample);
    expect(sortedPortOwnersForRow(sample, row!)[0]).toContain("multica");
  });

  it("sorts alert groups with bad before warn", () => {
    const a = assessOpsServer(baseServer({ id: "a", name: "a-host" }), NOW);
    const b = assessOpsServer(
      baseServer({
        id: "b",
        name: "b-host",
        sample: { ...baseServer({}).sample, cpu_percent: 95 },
      }),
      NOW,
    );
    const groups = buildAlertGroups([a, b]);
    expect(groups[0]?.server.name).toBe("b-host");
  });
});