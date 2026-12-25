import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { api } from "../api";
import { buildDeploymentsOptions, issueOwnersOptions, serverListOptions } from "./queries";
vi.mock("../api", () => ({ api: { request: vi.fn() } }));
it("reads every server page and deduplicates IDs that move between pages", async () => {
  const row = (id: number) => ({
    id: String(id),
    name: `Server ${id}`,
    protocol: "ssh",
    host: "host",
    port: 22,
  });
  const request = vi
    .mocked(api.request)
    .mockResolvedValueOnce(Array.from({ length: 256 }, (_, i) => row(i)))
    .mockResolvedValueOnce([row(255), row(256)]);
  const rows = await new QueryClient().fetchQuery(serverListOptions("ws"));
  expect(rows).toHaveLength(257);
  expect(rows.at(-1)?.id).toBe("256");
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/api/workspaces/ws/servers?limit=256&offset=0",
    "/api/workspaces/ws/servers?limit=256&offset=256",
  ]);
});

it("isolates malformed samples, discards unknown fields and keeps inventory caches separate", async () => {
  const row = { id: "A", name: "A", protocol: "ssh", host: "test", port: 22 };
  const sample = { status: "available", sampled_at: new Date().toISOString(), cpu_percent: 98, extra: "discard" };
  const response = [
    { ...row, sample },
    { ...row, id: "B", sample: { ...sample, cpu_percent: -8 } },
    { ...row, id: "C", sample: { ...sample, sampled_at: "not-a-date" } },
    { ...row, id: "D", sample: null },
    { ...row, id: "E", sample: { ...sample, status: "future" } },
  ];
  const request = vi.mocked(api.request).mockReset().mockResolvedValue(response);
  const client = new QueryClient();
  const rows = await client.fetchQuery(serverListOptions("ws", true));
  expect(rows.map((r) => r.sample?.cpu_percent)).toEqual([98, undefined, undefined, undefined, undefined]);
  expect(rows[0]?.sample).not.toHaveProperty("extra");
  const ordinary = await client.fetchQuery(serverListOptions("ws"));
  expect(ordinary[0]).not.toHaveProperty("sample");
  expect(request).toHaveBeenCalledTimes(2);
  client.clear();
});

it("stops when a server repeats a full page instead of returning the next page", async () => {
  const page = Array.from({ length: 256 }, (_, i) => ({
    id: String(i), name: "Test", protocol: "ssh", host: "test", port: 22,
  }));
  const request = vi.mocked(api.request).mockReset().mockResolvedValue(page);
  const client = new QueryClient();
  await expect(client.fetchQuery(serverListOptions("ws", true))).rejects.toThrow("did not advance");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[0]).toContain("offset=256&include_samples=true");
  client.clear();
});

it("posts the identifiers for an owner lookup and survives a malformed answer", async () => {
  const request = vi
    .mocked(api.request)
    .mockReset()
    .mockResolvedValueOnce({ owners: [{ identifier: "VTX-1", issue_id: "i-1", owner_id: "u-1" }] })
    .mockResolvedValueOnce({ owners: "nope" });
  const owners = await new QueryClient().fetchQuery(issueOwnersOptions("ws", ["VTX-1"]));
  expect(owners).toEqual([{ identifier: "VTX-1", issue_id: "i-1", owner_id: "u-1" }]);
  expect(request.mock.calls[0]?.[0]).toBe("/api/workspaces/ws/issue-owners");
  expect(request.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: '{"identifiers":["VTX-1"]}' });
  expect(await new QueryClient().fetchQuery(issueOwnersOptions("ws", ["VTX-2"]))).toEqual([]);
});

it("reads the current build and survives a backend that omits or garbles it", async () => {
  const live = { id: "b-1", version: "v0.12.3", status: "succeeded", started_at: "2026-12-01T00:00:00Z" };
  const request = vi
    .mocked(api.request)
    .mockReset()
    .mockResolvedValueOnce({ build_deployments: [], current_build: live })
    .mockResolvedValueOnce({ build_deployments: [live] })
    .mockResolvedValueOnce({ build_deployments: [live], current_build: "nope" });
  const load = () => new QueryClient().fetchQuery(buildDeploymentsOptions("ws"));
  expect((await load()).current_build).toMatchObject(live);
  for (const answer of [await load(), await load()]) {
    expect(answer.current_build).toBeNull();
    expect(answer.build_deployments).toHaveLength(1);
  }
  expect(request).toHaveBeenCalledTimes(3);
});

it("scopes the build list to the selected repository", async () => {
  const request = vi.mocked(api.request).mockReset().mockResolvedValue({ build_deployments: [] });
  const client = new QueryClient();
  await client.fetchQuery(buildDeploymentsOptions("ws"));
  await client.fetchQuery(buildDeploymentsOptions("ws", 20, "repo-b"));
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/api/workspaces/ws/build-deployments?limit=100",
    "/api/workspaces/ws/build-deployments?limit=20&repository_id=repo-b",
  ]);
  expect(buildDeploymentsOptions("ws").queryKey).not.toEqual(
    buildDeploymentsOptions("ws", 20, "repo-b").queryKey,
  );
  client.clear();
});
