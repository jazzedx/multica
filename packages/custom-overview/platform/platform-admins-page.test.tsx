// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const request = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return {
    ...actual,
    api: { request },
  };
});
vi.mock("@multica/core/workspace/avatar-url", () => ({ resolvePublicFileUrl: () => undefined }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@multica/views/i18n", () => ({
  useT: () => ({
    t: (selector: (s: unknown) => string) =>
      selector(new Proxy({}, { get: (_, key) => String(key) })),
    i18n: {},
  }),
}));
vi.mock("@multica/ui/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/ui/icons")>();
  return { ...actual, Shield: () => null, Loader2: () => null };
});

import { PlatformAdminsPage } from "./platform-admins-page";

const root = {
  user_id: "u-root",
  name: "Root",
  email: "root@example.test",
  avatar_url: null,
  source: "root",
  appointed_by: null,
  appointed_at: null,
  removable: false,
};
const appointed = {
  user_id: "u-2",
  name: "Li Si",
  email: "li@example.test",
  avatar_url: null,
  source: "appointed",
  appointed_by: "u-root",
  appointed_at: "2026-12-24T00:00:00Z",
  removable: true,
};

function page(children: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  );
}

function answer(admins: unknown, users: unknown[] = []) {
  request.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === "PUT" || init?.method === "DELETE") return {};
    if (path.startsWith("/api/platform/users")) return { users };
    return admins;
  });
}

beforeEach(() => {
  request.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(cleanup);

it("opens a confirmation dialog on remove and sends nothing until confirmed", async () => {
  answer({ admins: [root, appointed], can_manage: true, is_platform_admin: true });
  render(page(<PlatformAdminsPage />) as never);

  await waitFor(() => expect(screen.getByTestId("platform-admins-list")).toBeTruthy());
  expect(screen.getByTestId("platform-admin-u-root")).toBeTruthy();
  expect(screen.queryByTestId("platform-admin-remove-u-root")).toBeNull();

  fireEvent.click(screen.getByTestId("platform-admin-remove-u-2"));
  await waitFor(() => expect(screen.getByTestId("platform-admin-remove-dialog")).toBeTruthy());
  expect(request).not.toHaveBeenCalledWith("/api/global-admins/u-2", { method: "DELETE" });

  fireEvent.click(screen.getByTestId("platform-admin-remove-confirm"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith("/api/global-admins/u-2", { method: "DELETE" }),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByTestId("platform-admin-remove-dialog")).toBeNull());
});

it("cancels the removal without sending a request", async () => {
  answer({ admins: [root, appointed], can_manage: true, is_platform_admin: true });
  render(page(<PlatformAdminsPage />) as never);

  await waitFor(() => expect(screen.getByTestId("platform-admin-remove-u-2")).toBeTruthy());
  fireEvent.click(screen.getByTestId("platform-admin-remove-u-2"));
  await waitFor(() => expect(screen.getByTestId("platform-admin-remove-dialog")).toBeTruthy());

  fireEvent.click(screen.getByRole("button", { name: "remove_confirm_cancel" }));
  await waitFor(() => expect(screen.queryByTestId("platform-admin-remove-dialog")).toBeNull());
  expect(request).not.toHaveBeenCalledWith("/api/global-admins/u-2", { method: "DELETE" });
});

it("closes the dialog and reports failure when removal fails", async () => {
  request.mockImplementation(async (_path: string, init?: { method?: string }) => {
    if (init?.method === "DELETE") throw new Error("nope");
    return { admins: [root, appointed], can_manage: true, is_platform_admin: true };
  });
  render(page(<PlatformAdminsPage />) as never);

  await waitFor(() => expect(screen.getByTestId("platform-admin-remove-u-2")).toBeTruthy());
  fireEvent.click(screen.getByTestId("platform-admin-remove-u-2"));
  await waitFor(() => expect(screen.getByTestId("platform-admin-remove-dialog")).toBeTruthy());
  fireEvent.click(screen.getByTestId("platform-admin-remove-confirm"));

  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByTestId("platform-admin-remove-dialog")).toBeNull());
  expect(screen.getByTestId("platform-admin-u-2")).toBeTruthy();
});

it("shows the readonly notice without a search box to a platform admin who is not a root", async () => {
  answer({ admins: [root], can_manage: false, is_platform_admin: true });
  render(page(<PlatformAdminsPage />) as never);

  await waitFor(() => expect(screen.getByTestId("platform-admins-readonly")).toBeTruthy());
  expect(screen.queryByTestId("platform-admins-appoint")).toBeNull();
});

it("shows the forbidden state to a plain member", async () => {
  answer({ admins: [], can_manage: false, is_platform_admin: false });
  render(page(<PlatformAdminsPage />) as never);

  await waitFor(() => expect(screen.getByTestId("platform-admins-forbidden")).toBeTruthy());
});

it("searches any instance user and appoints one", async () => {
  answer(
    { admins: [root], can_manage: true, is_platform_admin: true },
    [{ id: "u-3", name: "Wang Wu", email: "ww@example.test", avatar_url: null, is_platform_admin: false, is_root: false }],
  );
  render(page(<PlatformAdminsPage />) as never);
  await waitFor(() => expect(screen.getByTestId("platform-admins-appoint")).toBeTruthy());

  fireEvent.change(screen.getByTestId("platform-admins-search"), { target: { value: "wang" } });
  await waitFor(() => expect(screen.getByTestId("platform-user-u-3")).toBeTruthy(), { timeout: 3000 });

  fireEvent.click(screen.getByTestId("platform-user-appoint-u-3"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith("/api/global-admins/u-3", { method: "PUT" }),
  );
});

it("drops its own page header and scroll chrome when embedded as a settings tab", async () => {
  answer({ admins: [root, appointed], can_manage: true, is_platform_admin: true });
  render(page(<PlatformAdminsPage embedded />) as never);

  await waitFor(() => expect(screen.getByTestId("platform-admins-list")).toBeTruthy());
  expect(screen.queryByRole("banner")).toBeNull();
  expect(screen.getByTestId("platform-admins-subtitle")).toBeTruthy();
});
