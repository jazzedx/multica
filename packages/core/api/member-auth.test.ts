// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./client";
import { setApiRequestObserver } from "./request-observer";

it("sends recovery credentials only in same-origin POST bodies and requires an empty success response", async () => {
  page("https://app.test");
  const client = new ApiClient("");
  const observer = { onStart: vi.fn(), onEnd: vi.fn() };
  setApiRequestObserver(observer);
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const email = "member@example.test";
  await client.requestPasswordReset(email);
  await client.confirmPasswordReset(email, "314159", "new password");
  await expect(client.requestPasswordReset(email)).rejects.toThrow();
  await expect(client.confirmPasswordReset(email, "314159", "new password")).rejects.toThrow();
  expect(fetch).toHaveBeenNthCalledWith(2, new URL("https://app.test/auth/password/reset/confirm"), expect.objectContaining({
    method: "POST", mode: "same-origin", redirect: "error", body: JSON.stringify({ email, code: "314159", new_password: "new password" }),
  }));
  expect(observer.onStart).not.toHaveBeenCalled();
});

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
  const result = await client.loginWithPassword("member", "first passphrase");
  expect(result?.user.id).toBe("member");
  expect(result?.user).not.toHaveProperty("unexpected");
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
    expect(options).toMatchObject({
      method: "POST", cache: "no-store", redirect: "error", credentials: "same-origin",
      mode: "same-origin", referrerPolicy: "strict-origin",
    });
  }
  expect(fetch.mock.calls[2]?.[1].headers).toMatchObject({ "X-CSRF-Token": "example" });
  expect(observer.onStart).not.toHaveBeenCalled();
  expect(observer.onEnd).not.toHaveBeenCalled();
  observer.refuse.mockReturnValueOnce("writes disabled");
  await expect(client.loginWithPassword("member", "first passphrase")).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("returns the new account and its generated credential separately", async () => {
  page("https://app.test");
  const client = new ApiClient("");
  const observer = { onStart: vi.fn(), onEnd: vi.fn() };
  setApiRequestObserver(observer);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    user: { id: "member", extra: "private" }, temporary_password: "generated",
  }, { status: 201 })));
  const result = await client.startPasswordLogin("member");
  expect(result).toMatchObject({ kind: "registered", user: { id: "member" }, temporary: "generated" });
  if (result.kind === "registered") {
    expect(result.user).not.toHaveProperty("temporary_password");
    expect(result.user).not.toHaveProperty("extra");
  }
  expect(observer.onStart).not.toHaveBeenCalled();
  expect(observer.onEnd).not.toHaveBeenCalled();
});

it.each([
  { user: null, must_change_password: true, temporary_password: "generated" },
  { user: { id: "" }, temporary_password: "generated" },
  { user: { id: "member" }, temporary_password: "" },
  { user: { id: "member" } },
])("rejects incomplete account creation responses", async (body) => {
  page("https://app.test");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body, { status: 201 })));
  await expect(new ApiClient("").startPasswordLogin("member")).rejects.toThrow(/Invalid/);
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
    .mockResolvedValueOnce(Response.json({ must_change_password: true }))
    .mockResolvedValueOnce(Response.json({ user: { id: "member" } }));
  vi.stubGlobal("fetch", fetch);
  expect(await client.startPasswordLogin("member")).toEqual({ kind: "first-change", temporary: "generated" });
  expect(await client.startPasswordLogin("member")).toEqual({ kind: "existing" });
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

it("keeps the authenticated session when a password change is recommended", async () => {
  page("https://app.test");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ user: { id: "member" }, must_change_password: true })));
  expect(await new ApiClient("").loginWithPassword("member", "issued")).toMatchObject({
    user: { id: "member" }, mustChangePassword: true,
  });
});

it("uses a browser session for member codes and rejects incomplete responses", async () => {
  page("https://app.test");
  const client = new ApiClient("");
  const observer = { onStart: vi.fn(), onEnd: vi.fn() };
  setApiRequestObserver(observer);
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ message: "Verification code sent" }))
    .mockResolvedValueOnce(Response.json({ user: { id: "member" }, must_change_password: false }))
    .mockResolvedValueOnce(Response.json({ user: { id: "member" } }));
  vi.stubGlobal("fetch", fetch);
  await client.sendMemberCode("member@example.test");
  await expect(client.verifyMemberCode("member@example.test", "123456")).resolves.toMatchObject({ user: { id: "member" }, mustChangePassword: false });
  await expect(client.verifyMemberCode("member@example.test", "123456")).rejects.toThrow();
  for (const [, options] of fetch.mock.calls) {
    expect(options).toMatchObject({
      credentials: "same-origin", redirect: "error", mode: "same-origin",
      referrerPolicy: "strict-origin",
    });
  }
  expect(observer.onStart).not.toHaveBeenCalled();
});
