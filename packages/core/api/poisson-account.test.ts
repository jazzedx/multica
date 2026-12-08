// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "./client";
import { setApiRequestObserver } from "./request-observer";

afterEach(() => { setApiRequestObserver(null); vi.unstubAllGlobals(); });

function page(protocol: string) {
  vi.stubGlobal("window", { location: { protocol, href: `${protocol}//app.example.test/` } });
}

it("requires HTTPS on both ends and rejects bearer sessions before sending", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  for (const [scheme, apiUrl, bearer] of [["http:", "https://api.example.test", ""], ["https:", "http://api.example.test", ""], ["https:", "https://api.example.test", "synthetic"]] as const) {
    page(scheme);
    const client = new ApiClient(apiUrl); client.setToken(bearer || null);
    await expect(client.savePoissonAccount("sample", "synthetic-password")).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each([401, 403, 500, 502, 503])("preserves HTTP %i without exposing the personal account response", async (status) => {
  page("https:");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private-response-detail", { status })));
  const client = new ApiClient("https://api.example.test");
  const error = await client.poissonAccountConfigured().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status, body: undefined });
  expect(String(error)).not.toContain("private-response-detail");
});

it("identifies local browser-session requirements without sending a request", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const client = new ApiClient("https://api.example.test");
  page("http:");
  const localFailure = { name: "ApiError", status: 0, body: { code: "secure_browser_required" } };
  await expect(client.poissonAccountConfigured()).rejects.toMatchObject(localFailure);
  page("https:");
  await expect(client.removePoissonAccount()).rejects.toMatchObject(localFailure);
  client.setToken("synthetic");
  await expect(client.poissonAccountConfigured()).rejects.toMatchObject(localFailure);
  expect(fetch).not.toHaveBeenCalled();
});

it("fails closed for malformed status and never forwards secret bodies to request observers", async () => {
  page("https:");
  const observer = { onStart: vi.fn(), onEnd: vi.fn() }; setApiRequestObserver(observer);
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ configured: "invalid", password: "synthetic-secret" }))).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  const client = new ApiClient("https://api.example.test");
  await expect(client.poissonAccountConfigured()).rejects.toThrow("status unavailable");
  document.cookie = "multica_csrf=synthetic";
  try { await client.savePoissonAccount("synthetic-user", "synthetic-secret"); } finally { document.cookie = "multica_csrf=; Max-Age=0"; }
  expect(fetch.mock.calls[1]?.[1]).toMatchObject({ redirect: "error", credentials: "include", cache: "no-store", headers: { "X-CSRF-Token": "synthetic" } });
  expect(observer.onStart).not.toHaveBeenCalled();
});
