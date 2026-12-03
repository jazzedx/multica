// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { api } from "@multica/core/api";
import enSettings from "../../locales/en/settings.json";
import { PoissonAccountTab } from "./poisson-account-tab";

vi.mock("@multica/core/api", () => ({ api: { poissonAccountConfigured: vi.fn(), savePoissonAccount: vi.fn(), removePoissonAccount: vi.fn() } }));
vi.mock("@multica/core/auth", () => {
  const getState = () => ({ user: { id: "test-member" } });
  return { useAuthStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) };
});

afterEach(() => { cleanup(); vi.resetAllMocks(); });

function setup() {
  const client = new QueryClient();
  render(<I18nProvider locale="en" resources={{ en: { settings: enSettings } }}><QueryClientProvider client={client}><PoissonAccountTab /></QueryClientProvider></I18nProvider>);
  return client;
}

it("saves and revokes a personal account without displaying or caching either password", async () => {
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(false);
  const client = setup();
  await screen.findByText("No Poisson domain account configured");
  const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save().disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Domain username"), { target: { value: "test-user" } });
  const input = screen.getByLabelText<HTMLInputElement>("Domain password");
  expect(input.type).toBe("password");
  fireEvent.change(input, { target: { value: "synthetic-first" } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await screen.findByText("Configured");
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
  await screen.findByText("Configured");
  expect(api.savePoissonAccount).toHaveBeenLastCalledWith("test-user", "synthetic-second");
  expect(document.body.textContent).not.toContain("synthetic-second");

  fireEvent.click(screen.getByText("Revoke access"));
  expect(api.removePoissonAccount).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Confirm revocation"));
  await screen.findByText("No Poisson domain account configured");
  expect(api.removePoissonAccount).toHaveBeenCalledTimes(1);
});

it("hides form controls when status is unavailable and keeps upstream errors private", async () => {
  vi.mocked(api.poissonAccountConfigured).mockRejectedValue(new Error("synthetic-error-secret"));
  setup();
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Domain password")).toBeNull();
  expect(document.body.textContent).not.toContain("synthetic-error-secret");
});
