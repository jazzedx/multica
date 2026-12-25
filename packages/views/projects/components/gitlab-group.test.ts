// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { checkoutRepo, discoverGroup, resolveGroup } from "./gitlab-group";

const base = "https://git.example.test:8443";
const connection = {
  id: "git", workspace_id: "ws", provider: "gitlab" as const, instance_url: base,
  account_login: "", webhook_url: "", webhook_path: "", created_at: "",
};
const source = { base, connectionId: "git", group: "org/dev" };

function respond(...responses: unknown[]) {
  setApiInstance(new ApiClient("https://example.test"));
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json(responses.shift()));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

afterEach(() => vi.unstubAllGlobals());

describe("GitLab group imports", () => {
  it("only resolves a trusted instance and keeps nested groups and the port", () => {
    expect(resolveGroup(base + "/groups/org/dev/-/projects", [connection])).toEqual(source);
    for (const url of [
      "http://git.example.test:8443/team", "https://git.example.test/team", "https://other.example.test/team",
      base + "/team/app.git", base + "/team?token=x", base + "/team/../other", base + "/team/%2e%2e",
    ]) expect(resolveGroup(url, [connection])).toBeNull();
  });

  it("paginates the group, rejects shared outsiders and preserves distinct same-name repositories", async () => {
    const project = (path: string) => ({ path_with_namespace: path, default_branch: "dev" });
    const fetcher = respond(
      { status: 200, headers: { "X-Next-Page": "2" }, body: [project("org/dev/api"), project("org/devops/api")] },
      { status: 200, body: [project("org/dev/api"), project("org/dev/sub/api"), project("org/dev/../app")] },
      { status: 200, body: [project("org/dev/api"), project("org/dev/sub/api")] },
    );
    expect((await discoverGroup("ws", source, true)).map((r) => r.url)).toEqual([
      base + "/org/dev/api.git", base + "/org/dev/sub/api.git",
    ]);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1].body))).toMatchObject({
      host: "git", method: "GET", path: "groups/org%2Fdev/projects?include_subgroups=true&with_shared=false&per_page=100&page=2",
    });
    expect(await discoverGroup("ws", source, false)).toHaveLength(1);
  });

  it("never treats malformed responses, denied access or a plain directory listing as success", async () => {
    respond({ status: 200, body: [{ path_with_namespace: 4 }] }, { status: 403 }, { id: "job", status: "completed", listing: {} });
    await expect(discoverGroup("ws", source, true)).rejects.toThrow();
    await expect(discoverGroup("ws", source, true)).rejects.toMatchObject({ status: 403 });
    await expect(checkoutRepo("rt", source, { path: "org/dev/api", url: "", branch: "dev" }, "/work")).rejects.toThrow();
  });

  it("passes the checkout outcome and the server's error code through as codes", async () => {
    respond(
      { id: "job", status: "completed", listing: { checkout_status: "skipped", checkout_code: "up_to_date", detail: "reworded" } },
      { id: "job", status: "failed", error: "reworded", error_code: "machine_update_required" },
      { id: "job", status: "failed", error: "machine update required" },
    );
    const repo = { path: "org/dev/api", url: "", branch: "dev" };
    expect((await checkoutRepo("rt", source, repo, "/work")).checkout_code).toBe("up_to_date");
    await expect(checkoutRepo("rt", source, repo, "/work")).rejects.toMatchObject({
      name: "CheckoutError", code: "machine_update_required",
    });
    // Without a code the message text alone decides nothing.
    await expect(checkoutRepo("rt", source, repo, "/work")).rejects.toMatchObject({ code: undefined });
  });

  it("sends a scoped checkout and waits for the individual result", async () => {
    const fetcher = respond({ id: "job", status: "pending" }, {
      id: "job", status: "completed", listing: { checkout_status: "skipped", detail: "local changes preserved" },
    });
    const result = await checkoutRepo("rt", source, { path: "org/dev/api", url: "", branch: "dev" }, "/work");
    expect(result.checkout_status).toBe("skipped");
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({
      connection_id: "git", repository: "org/dev/api", branch: "dev", path: "/work",
    });
    expect(fetcher.mock.calls[1]![0]).toContain("/runtimes/rt/directories/job");
  });
});
