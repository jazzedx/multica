/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { useOpsBoard } from "./use-ops-board";
import { assessOpsServer, buildAlertGroups } from "./ops-board-model";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
const access = vi.hoisted(() => ({ role: "member" }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => access }));
vi.mock("@multica/core/api", () => ({ api: { request: vi.fn() } }));

afterEach(() => {
  access.role = "member";
  cleanup();
  vi.resetAllMocks();
});

function renderOps() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return renderHook(useOpsBoard, {
    wrapper: ({ children }: { children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

it.each(["member", "owner"])("only shows relay details to administrators (%s)", async (role) => {
  access.role = role;
  const sample = { status: "available", cpu_percent: 12 };
  const host = { protocol: "ssh", host: "host", port: 22, relay_id: "station" };
  vi.mocked(api.request).mockImplementation(async (path) => path.includes("servers?")
    ? [{ ...host, id: "a", name: "A", sample }, { ...host, id: "b", name: "B" }]
    : sample);
  const { result } = renderOps();
  await waitFor(() => expect(result.current.servers).toHaveLength(2));
  expect(result.current.servers.map((server) => server.relay)).toEqual([role === "owner", role === "owner"]);
});

it("retains alerts while a single host fails, retries and fails again", async () => {
  const stamp = "2026-08-01T00:00:00Z";
  let fail = true;
  const request = vi.mocked(api.request).mockImplementation(async (path) => {
    if (path.includes("servers?")) {
      return ["A", "B", "C"].map((id) => ({ id, name: id, protocol: "ssh", host: "host", port: 22 }));
    }
    if (fail && path.endsWith("/B/sample")) throw new Error("offline");
    return { status: "available", cpu_percent: path.endsWith("/A/sample") ? 98 : 12, sampled_at: stamp };
  });
  const { result } = renderOps();
  await waitFor(() => expect(result.current.servers).toHaveLength(2));
  expect(result.current.isError).toBe(false);
  expect(result.current.total).toBe(3);
  expect(result.current.failures.map((row) => row.id)).toEqual(["B"]);
  const alerts = buildAlertGroups(result.current.servers.map((s) => assessOpsServer(s, Date.now())));
  expect(alerts.map((g) => g.server.name)).toEqual(["A"]);
  fail = false;
  const before = request.mock.calls.length;
  await act(() => result.current.retryServer("B"));
  await waitFor(() => expect(result.current.failures).toHaveLength(0));
  expect(result.current.servers).toHaveLength(3);
  expect(request.mock.calls.slice(before).map(([path]) => path)).toEqual(["/api/workspaces/ws/servers/B/sample"]);
  fail = true;
  await act(() => result.current.refetch());
  await waitFor(() => expect(result.current.failures[0]?.lastSuccess).toEqual(stamp));
  expect(result.current.servers.map((row) => row.id)).toEqual(["A", "C"]);
});

it("reserves the whole-page error for failure to load the inventory", async () => {
  vi.mocked(api.request).mockRejectedValue(new Error("inventory error"));
  const { result } = renderOps();
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.servers).toEqual([]);
});
const cached = (id: string, cpu = 14) => ({
  id, name: id, protocol: "ssh", host: "test", port: 22,
  sample: { status: "available", sampled_at: new Date().toISOString(), cpu_percent: cpu },
});

it("uses one request for 50 cached hosts and replaces all results on refresh", async () => {
  let cpu = 98;
  const request = vi.mocked(api.request).mockImplementation(async () =>
    Array.from({ length: 50 }, (_, i) => cached(String(i), i === 49 ? cpu : 12)),
  );
  const { result } = renderOps();
  await waitFor(() => expect(result.current.servers).toHaveLength(50));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toContain("&include_samples=true");
  expect(result.current.servers.at(-1)?.sample.cpu_percent).toBe(98);
  cpu = 22;
  await act(() => result.current.refetch());
  await waitFor(() => expect(result.current.servers.at(-1)?.sample.cpu_percent).toBe(22));
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.current.failures).toEqual([]);
});

it("fetches only missing hosts and keeps their readings with the right host after reordering", async () => {
  let phase = 0;
  const request = vi.mocked(api.request).mockImplementation(async (path) => {
    if (path.includes("servers?")) {
      if (phase === 0) return [cached("A"), { ...cached("B"), sample: { status: "incompatible" } }, cached("C")];
      if (phase === 1) return [cached("C"), cached("B"), { ...cached("A"), sample: undefined }];
      return [cached("B"), cached("A")];
    }
    if (path.endsWith("/B/sample")) throw new Error("offline");
    return cached("A", 97).sample;
  });
  const { result } = renderOps();
  await waitFor(() => expect(result.current.failures[0]?.id).toBe("B"));
  expect(result.current.servers.map((s) => s.id)).toEqual(["A", "C"]);
  phase = 1;
  await act(() => result.current.refetch());
  await waitFor(() => expect(result.current.servers).toHaveLength(3));
  expect(result.current.servers.find((s) => s.id === "A")?.sample.cpu_percent).toBe(97);
  expect(result.current.failures).toEqual([]);
  phase = 2;
  await act(() => result.current.refetch());
  await waitFor(() => expect(result.current.servers.map((s) => s.id)).toEqual(["B", "A"]));
  expect(request.mock.calls.map(([path]) => path).filter((path) => path.endsWith("/sample"))).toEqual([
    "/api/workspaces/ws/servers/B/sample",
    "/api/workspaces/ws/servers/A/sample",
  ]);
});
