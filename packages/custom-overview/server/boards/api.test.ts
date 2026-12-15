// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { BoardsApi } from "./api";
import { injectSnapshot } from "./inject";

const setup = () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const warnings: string[] = [];
  const api = new BoardsApi(
    {
      workspaceId: "example",
      token: null,
      sessionCookie: "test",
      serverUrl: "https://example.invalid",
      refreshSeconds: 0,
    },
    warnings,
  );
  return { api, fetch, warnings };
};
const issue = {
  id: "one",
  number: 1,
  identifier: "WS-1",
  title: "A",
  status: "future-state",
  created_at: "2026-01-01T00:00:00Z",
};
afterEach(() => vi.unstubAllGlobals());

it("uses totals or legacy has_more and preserves an unfamiliar status", async () => {
  const { api, fetch, warnings } = setup();
  fetch
    .mockResolvedValueOnce(Response.json({ issues: [issue], has_more: true }))
    .mockResolvedValueOnce(Response.json({ issues: [{ ...issue, id: "two", number: 2 }], total: 2 }));
  expect((await api.issues()).map((row) => row.id)).toEqual(["one", "two"]);
  expect(fetch.mock.calls[1]?.[0]).toContain("offset=1");
  expect(warnings).toEqual([]);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    headers: { Cookie: "multica_auth=test", "X-Workspace-ID": "example" },
    cache: "no-store",
    redirect: "error",
  });
});
it("flags a repeated page and refuses malformed required data", async () => {
  const { api, fetch, warnings } = setup();
  fetch
    .mockResolvedValueOnce(Response.json({ issues: [issue], total: 5 }))
    .mockResolvedValueOnce(Response.json({ issues: [issue], total: 5 }))
    .mockResolvedValueOnce(Response.json({ issues: [{ ...issue, id: null }], total: 1 }));
  expect(await api.issues()).toHaveLength(1);
  expect(warnings).toHaveLength(1);
  await expect(api.issues()).rejects.toThrow("Invalid board response");
});
it("omits deleted comments and flags incomplete history without exposing error responses", async () => {
  const { api, fetch, warnings } = setup();
  const event = { id: "x", type: "comment", created_at: issue.created_at };
  fetch
    .mockResolvedValueOnce(
      Response.json([event, { ...event, id: "y", deleted_at: issue.created_at }], {
        headers: { "x-timeline-truncated": "activity" },
      }),
    )
    .mockResolvedValueOnce(new Response("Unexpected internal details", { status: 403 }));
  expect(await api.timeline("one")).toEqual([event]);
  expect(warnings).toHaveLength(1);
  await expect(api.timeline("two")).rejects.toThrow(/^Board query failed \(403\)$/);
});
it("keeps user-provided text in the JSON block and rejects a missing template", () => {
  const marker = '<script id="snapshot" type="application/json">';
  const data = { title: "Closing </script> and " + String.fromCharCode(96) };
  const result = injectSnapshot(marker + "null</script>", data);
  expect(result.match(/<\/script>/g)).toHaveLength(1);
  expect(JSON.parse(result.slice(marker.length, -9))).toEqual(data);
  expect(() => injectSnapshot("", data)).toThrow("snapshot marker");
});
