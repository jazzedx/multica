// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { api, ApiError } from "@multica/core/api";
import enCommon from "../../locales/en/common.json";
import enSettings from "../../locales/en/settings.json";
import { PersonalAccountSection, personalAccountErrorKey } from "./personal-account-section";

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: { personalAccountStatus: vi.fn(), savePersonalAccount: vi.fn(), removePersonalAccount: vi.fn() },
}));
const auth = vi.hoisted(() => ({ user: { id: "test-member" } as { id: string } | null, status: "authenticated" }));
vi.mock("@multica/core/auth", () => {
  const getState = () => auth;
  return { useAuthStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) };
});

const copy = enSettings.connected_apps.personal_account;

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  auth.user = { id: "test-member" };
  auth.status = "authenticated";
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<PersonalAccountSection />, {
    wrapper: ({ children }) => (
      <I18nProvider locale="en" resources={{ en: { common: enCommon, settings: enSettings } }}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </I18nProvider>
    ),
  });
  return { client, rerender: view.rerender };
}

it("saves, replaces and clears the personal account without displaying or caching the password", async () => {
  vi.mocked(api.personalAccountStatus).mockResolvedValue({ configured: false, username: "" });
  vi.mocked(api.savePersonalAccount).mockResolvedValue();
  vi.mocked(api.removePersonalAccount).mockResolvedValue();
  const { client } = setup();

  expect(await screen.findByText(copy.empty)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: copy.manage }));
  const username = await screen.findByLabelText<HTMLInputElement>(copy.username);
  const password = screen.getByLabelText<HTMLInputElement>(copy.password);
  expect(password.type).toBe("password");
  expect((screen.getByRole("button", { name: copy.save }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(username, { target: { value: "domain-user" } });
  fireEvent.change(password, { target: { value: "synthetic-first" } });
  fireEvent.click(screen.getByRole("button", { name: copy.save }));

  await waitFor(() => expect(api.savePersonalAccount).toHaveBeenCalledWith("domain-user", "synthetic-first"));
  expect(await screen.findByText(copy.configured.replace("{{username}}", "domain-user"))).toBeVisible();
  expect(document.body.textContent).not.toContain("synthetic-first");
  expect(client.getQueryData(["personal-account", "test-member"])).toEqual({ configured: true, username: "domain-user" });

  fireEvent.click(screen.getByRole("button", { name: copy.replace }));
  expect(await screen.findByLabelText<HTMLInputElement>(copy.username)).toHaveValue("domain-user");
  fireEvent.change(screen.getByLabelText(copy.password), { target: { value: "synthetic-second" } });
  fireEvent.click(screen.getByRole("button", { name: copy.save }));
  await waitFor(() => expect(api.savePersonalAccount).toHaveBeenLastCalledWith("domain-user", "synthetic-second"));
  expect(document.body.textContent).not.toContain("synthetic-second");

  fireEvent.click(screen.getByRole("button", { name: copy.remove }));
  expect(api.removePersonalAccount).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: copy.remove_confirm }));
  await waitFor(() => expect(api.removePersonalAccount).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(copy.empty)).toBeVisible();
});

it("hides the form when status is unavailable and keeps upstream errors private", async () => {
  vi.mocked(api.personalAccountStatus).mockRejectedValue(new Error("synthetic-error-secret"));
  setup();
  expect(await screen.findByRole("alert")).toHaveTextContent(copy.load_failed);
  expect(screen.queryByRole("button", { name: copy.manage })).toBeNull();
  expect(document.body.textContent).not.toContain("synthetic-error-secret");
});

it("waits for the user before querying the personal account", async () => {
  auth.user = null;
  auth.status = "authenticating";
  vi.mocked(api.personalAccountStatus).mockResolvedValue({ configured: false, username: "" });
  const { rerender } = setup();
  expect(screen.getByRole("status")).toHaveTextContent(copy.loading);
  expect(api.personalAccountStatus).not.toHaveBeenCalled();
  auth.user = { id: "test-member" };
  auth.status = "authenticated";
  rerender(<PersonalAccountSection />);
  expect(await screen.findByText(copy.empty)).toBeVisible();
  expect(api.personalAccountStatus).toHaveBeenCalledTimes(1);
});

it.each([
  [new ApiError("private", 401, ""), "session_required"],
  [new ApiError("private", 403, ""), "session_required"],
  [new ApiError("private", 0, "", { code: "secure_browser_required" }), "session_required"],
  [new ApiError("private", 503, ""), "unavailable"],
  [new ApiError("private", 502, ""), "load_failed"],
  [new TypeError("private"), "load_failed"],
] as const)("shows the recovery action for %s and reloads the status", async (error, key) => {
  vi.mocked(api.personalAccountStatus).mockRejectedValueOnce(error).mockResolvedValueOnce({ configured: false, username: "" });
  setup();
  expect(await screen.findByRole("alert")).toHaveTextContent(copy[key]);
  fireEvent.click(screen.getByRole("button", { name: copy.retry }));
  expect(await screen.findByText(copy.empty)).toBeVisible();
  expect(api.personalAccountStatus).toHaveBeenCalledTimes(2);
});

it("shows the browser-session guidance when a protected update is refused", async () => {
  vi.mocked(api.personalAccountStatus).mockResolvedValue({ configured: true, username: "domain-user" });
  vi.mocked(api.removePersonalAccount).mockRejectedValue(new ApiError("private", 0, "", { code: "secure_browser_required" }));
  setup();
  fireEvent.click(await screen.findByRole("button", { name: copy.remove }));
  fireEvent.click(await screen.findByRole("button", { name: copy.remove_confirm }));
  expect(await screen.findByRole("alert")).toHaveTextContent(copy.session_required);
  expect(screen.getByText(copy.configured.replace("{{username}}", "domain-user"))).toBeVisible();
});

it("maps errors for callers", () => {
  expect(personalAccountErrorKey(new ApiError("x", 503, ""), "failed")).toBe("unavailable");
  expect(personalAccountErrorKey(new ApiError("x", 500, ""), "failed")).toBe("failed");
});
