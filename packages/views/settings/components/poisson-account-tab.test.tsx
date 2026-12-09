// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { api, ApiError } from "@multica/core/api";
import enSettings from "../../locales/en/settings.json";
import { PoissonAccountSection } from "./poisson-account-tab";

vi.mock("@multica/core/api", async (original) => ({ ...(await original<typeof import("@multica/core/api")>()), api: { poissonAccountConfigured: vi.fn(), savePoissonAccount: vi.fn(), removePoissonAccount: vi.fn() } }));
const auth = vi.hoisted(() => ({ user: { id: "test-member" } as { id: string } | null, status: "authenticated" }));
vi.mock("@multica/core/auth", () => {
  const getState = () => auth;
  return { useAuthStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) };
});

afterEach(() => { cleanup(); vi.resetAllMocks(); auth.user = { id: "test-member" }; auth.status = "authenticated"; });

function setup() {
  const client = new QueryClient();
  const view = render(<PoissonAccountSection />, {
    wrapper: ({ children }) => (
      <I18nProvider locale="en" resources={{ en: { settings: enSettings } }}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </I18nProvider>
    ),
  });
  return { client, rerender: view.rerender };
}

it("saves and revokes a personal account without displaying or caching either password", async () => {
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(false);
  const { client } = setup();
  await screen.findByText("No Poisson domain account configured", { selector: "span" });
  const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save().disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Domain username"), { target: { value: "test-user" } });
  const input = screen.getByLabelText<HTMLInputElement>("Domain password");
  expect(input.type).toBe("password");
  fireEvent.change(input, { target: { value: "synthetic-first" } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await screen.findByText("Configured", { selector: "span" });
  expect(api.savePoissonAccount).toHaveBeenLastCalledWith("test-user", "synthetic-first");
  expect(input.value).toBe("");
  expect(document.body.textContent).not.toContain("synthetic-first");
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(client.getQueryData(["poisson-account", "test-member"])).toBe(true);

  // Configured: masked placeholders, Save stays disabled until the form changes.
  expect(screen.getByText("Account management")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Domain username").placeholder).toBe("••••••••");
  expect(screen.getByLabelText<HTMLInputElement>("Domain password").placeholder).toBe("••••••••");
  expect(save().disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Domain username"), { target: { value: "test-user" } });
  fireEvent.change(screen.getByLabelText("Domain password"), { target: { value: "synthetic-second" } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await screen.findByText("Configured", { selector: "span" });
  expect(api.savePoissonAccount).toHaveBeenLastCalledWith("test-user", "synthetic-second");
  expect(document.body.textContent).not.toContain("synthetic-second");

  fireEvent.click(screen.getByRole("button", { name: "Revoke access" }));
  expect(api.removePoissonAccount).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm revocation" }));
  await screen.findByText("No Poisson domain account configured", { selector: "span" });
  expect(api.removePoissonAccount).toHaveBeenCalledTimes(1);
});

it("hides form controls when status is unavailable and keeps upstream errors private", async () => {
  vi.mocked(api.poissonAccountConfigured).mockRejectedValue(new Error("synthetic-error-secret"));
  setup();
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Domain password")).toBeNull();
  expect(document.body.textContent).not.toContain("synthetic-error-secret");
});


it("waits for the user before querying personal account status", async () => {
  auth.user = null;
  auth.status = "authenticating";
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(false);
  const { rerender } = setup();
  expect(screen.getByRole("status")).toHaveTextContent(enSettings.poisson.loading);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.poissonAccountConfigured).not.toHaveBeenCalled();
  auth.user = { id: "test-member" };
  auth.status = "authenticated";
  rerender(<PoissonAccountSection />);
  expect(await screen.findByRole("button", { name: "Save" })).toBeVisible();
  expect(api.poissonAccountConfigured).toHaveBeenCalledTimes(1);
});

it.each([
  [new ApiError("private", 401, ""), "session_required"],
  [new ApiError("private", 403, ""), "session_required"],
  [new ApiError("private", 0, "", { code: "secure_browser_required" }), "session_required"],
  [new ApiError("private", 503, ""), "unavailable"],
  [new ApiError("private", 502, ""), "load_failed"],
  [new TypeError("private"), "load_failed"],
] as const)("shows the recovery action for %s and reloads the status", async (error, key) => {
  vi.mocked(api.poissonAccountConfigured).mockRejectedValueOnce(error).mockResolvedValueOnce(false);
  setup();
  expect(await screen.findByRole("alert")).toHaveTextContent(enSettings.poisson[key]);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText(enSettings.poisson.empty, { selector: "span" })).toBeVisible();
  expect(api.poissonAccountConfigured).toHaveBeenCalledTimes(2);
});


it("shows the browser-session guidance when a protected account update is refused", async () => {
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(true);
  vi.mocked(api.removePoissonAccount).mockRejectedValue(new ApiError("private", 0, "", { code: "secure_browser_required" }));
  setup();
  fireEvent.click(await screen.findByRole("button", { name: "Revoke access" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm revocation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(enSettings.poisson.session_required);
  expect(screen.getByText(enSettings.poisson.connected, { selector: "span" })).toBeVisible();
});
