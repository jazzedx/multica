/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { useOpsBoard } from "./use-ops-board";
import { assessOpsServer, buildAlertGroups } from "./ops-board-model";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/api", () => ({ api: { request: vi.fn() } }));

afterEach(() => {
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
