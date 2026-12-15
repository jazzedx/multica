import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { api } from "../api";
import { serverListOptions } from "./queries";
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
