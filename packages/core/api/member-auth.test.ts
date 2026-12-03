// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./client";
import { setApiRequestObserver } from "./request-observer";

function page(url: string, secure = url.startsWith("https:")) {
  vi.stubGlobal("window", { location: new URL(url), isSecureContext: secure });
}

afterEach(() => {
  setApiRequestObserver(null);
  vi.unstubAllGlobals();
  document.cookie = "multica_csrf=; Max-Age=0";
});

it.each([
  ["http://stage.test", "http://stage.test", false, false],
  ["http://stage.test", "http://stage.test", "true", false],
  ["http://stage.test", "http://stage.test", true, true],
  ["http://stage.test", "http://stage.test:8080", true, false],
  ["http://stage.test", "https://stage.test", true, false],
  ["https://app.test", "http://app.test", true, false],
  ["https://app.test", "https://other.test", true, false],
  ["https://app.test", "https://app.test", false, true],
  ["https://app.test", "https://app.test", true, true],
] as const)("checks the configured connection %s / %s (opt-in %s)", async (origin, base, flag, allowed) => {
  page(origin);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ password_auth: true, password_http_allowed: flag }));
  vi.stubGlobal("fetch", fetch);
  const client = new ApiClient(base);
  await client.getConfig();
  fetch.mockClear().mockResolvedValueOnce(new Response(null, { status: 204 }));
  const request = client.activatePassword("sample", "one-time", "sample passphrase");
  if (allowed) await expect(request).resolves.toBeUndefined();
  else await expect(request).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(allowed ? 1 : 0);
});

it("sends each credential in a POST body, bypasses recording and projects the login response", async () => {
  page("https://app.test");
  const client = new ApiClient("");
  const observer = { refuse: vi.fn(), onStart: vi.fn(), onEnd: vi.fn() };
  setApiRequestObserver(observer);
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ user: { id: "member", unexpected: "omit" }, token: "omit" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await client.activatePassword("member", "one-time", "first passphrase");
  const user = await client.loginWithPassword("member", "first passphrase");
  expect(user?.id).toBe("member");
  expect(user).not.toHaveProperty("unexpected");
  await expect(client.changePassword("first passphrase", "second passphrase")).rejects.toThrow();
  document.cookie = "multica_csrf=example";
  await client.changePassword("first passphrase", "second passphrase");
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    "https://app.test/auth/password/activate", "https://app.test/auth/password/login", "https://app.test/api/me/password",
  ]);
  expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body))).toEqual([
    { identifier: "member", activation: "one-time", new_password: "first passphrase" },
    { identifier: "member", password: "first passphrase" },
    { current_password: "first passphrase", new_password: "second passphrase" },
  ]);
  for (const [, options] of fetch.mock.calls) {
    expect(options).toMatchObject({ method: "POST", cache: "no-store", redirect: "error", credentials: "same-origin" });
  }
  expect(fetch.mock.calls[2]?.[1].headers).toMatchObject({ "X-CSRF-Token": "example" });
  expect(observer.onStart).not.toHaveBeenCalled();
  expect(observer.onEnd).not.toHaveBeenCalled();
  observer.refuse.mockReturnValueOnce("writes disabled");
  await expect(client.loginWithPassword("member", "first passphrase")).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("recognizes first-login responses and keeps temporary credentials out of recording", async () => {
  page("https://app.test");
  const client = new ApiClient("");
  const observer = { onStart: vi.fn(), onEnd: vi.fn() };
  setApiRequestObserver(observer);
  const fresh = { must_change_password: true, temporary_password: "generated" };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(fresh, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ must_change_password: false }))
    .mockResolvedValueOnce(Response.json(fresh))
    .mockResolvedValueOnce(Response.json({ must_change_password: true, user: { id: "ignore" } }))
    .mockResolvedValueOnce(Response.json({ user: { id: "member" } }));
  vi.stubGlobal("fetch", fetch);
  expect(await client.startPasswordLogin("member")).toBe("generated");
  expect(await client.startPasswordLogin("member")).toBeNull();
  await expect(client.startPasswordLogin("member")).rejects.toThrow();
  expect(await client.loginWithPassword("member", "generated")).toBeNull();
  expect((await client.finishFirstPassword("member", "generated", "permanent")).id).toBe("member");
  expect(JSON.parse(fetch.mock.calls[4]?.[1].body)).toEqual({ identifier: "member", current_password: "generated", new_password: "permanent" });
  for (const [url, options] of fetch.mock.calls) {
    expect(url.search).toBe("");
    expect(options).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error" });
  }
  expect(observer.onStart).not.toHaveBeenCalled();
  expect(observer.onEnd).not.toHaveBeenCalled();
});
