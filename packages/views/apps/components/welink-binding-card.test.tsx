import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";

const request = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return {
    ...actual,
    api: new Proxy(
      {},
      {
        get: (_, name) => {
          if (name === "request") return request;
          if (name === "getBaseUrl") return () => "https://example.test";
          return async () => [];
        },
      },
    ),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("sonner", () => ({ toast }));

import { WelinkBindingCard } from "./welink-binding-card";

const adapter: NavigationAdapter = {
  back: () => {},
  pathname: "/acme/apps",
  push: () => {},
  replace: () => {},
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (path) => path,
};

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <NavigationProvider value={adapter}>
        <WelinkBindingCard />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  request.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(cleanup);

it("explains the unavailable state when the app is not connected", async () => {
  request.mockResolvedValue({ status: "unbound", welink_user_id: "", source: "", bound_at: null, available: false });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-card")).toBeTruthy());
  expect(screen.getByTestId("welink-bind-card").textContent).toContain("Not connected");
  expect(screen.queryByTestId("welink-bind-connect")).toBeNull();
  expect(screen.queryByTestId("welink-bind-employee")).toBeNull();
});

it("starts the OAuth flow and shows the QR dialog", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") {
      return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    }
    return { status: "unbound", welink_user_id: "", source: "", bound_at: null, available: true };
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-connect")).toBeTruthy());
  // The card action matches the compact size of the other apps' directory cards.
  expect(screen.getByTestId("welink-bind-connect").getAttribute("data-size")).toBe("xs");
  await userEvent.click(screen.getByTestId("welink-bind-connect"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("/api/welink/bind/begin", expect.objectContaining({ method: "POST" }));
  expect(screen.getByTestId("welink-bind-qr-dialog").textContent).toContain("Open the authorization page");
});

it("shows the bound account and unbinds it", async () => {
  let bound = true;
  request.mockImplementation(async (_path: string, init?: { method?: string }) => {
    if (init?.method === "DELETE") {
      bound = false;
      return { status: "unbound", welink_user_id: "", source: "", bound_at: null, available: true };
    }
    return bound
      ? { status: "bound", welink_user_id: "wl-user-42", source: "oauth", bound_at: "2026-12-25T06:00:00Z", available: true }
      : { status: "unbound", welink_user_id: "", source: "", bound_at: null, available: true };
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-status").textContent).toContain("Bound"));
  expect(screen.getByTestId("welink-bind-status").textContent).not.toContain("wl-user-42");
  // The unbind action is a bordered outline button, matching the other app
  // account actions rather than a bare text ghost button.
  const unbindButton = screen.getByTestId("welink-bind-unbind");
  expect(unbindButton.getAttribute("data-variant")).toBe("outline");
  expect(unbindButton.getAttribute("data-size")).toBe("xs");
  expect(unbindButton.className).toContain("text-destructive");
  await userEvent.click(unbindButton);
  // Unbinding affects every workspace, so the confirmation explains it first.
  await waitFor(() => expect(screen.getByTestId("welink-bind-unbind-confirm")).toBeTruthy());
  expect(screen.getByText(/every workspace/i)).toBeTruthy();
  await userEvent.click(screen.getByTestId("welink-bind-unbind-confirm"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("/api/welink/bind", expect.objectContaining({ method: "DELETE" })));
  await waitFor(() => expect(screen.getByTestId("welink-bind-status").textContent).toContain("Not bound"));
});

it("shows the delivery-failed state for a needs_follow binding", async () => {
  request.mockResolvedValue({
    status: "needs_follow",
    welink_user_id: "wl-user-42",
    source: "oauth",
    bound_at: "2026-12-25T06:00:00Z",
    available: true,
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-status").textContent).toBe("Delivery failed before"));
  expect(screen.getByTestId("welink-bind-reconnect")).toBeTruthy();
  expect(screen.getByTestId("welink-bind-reconnect").getAttribute("data-size")).toBe("xs");
});

it("binds through the employee-number fallback", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/employee-no") {
      return { status: "bound", welink_user_id: "wl-emp-7", source: "employee_no", bound_at: "2026-12-25T06:00:00Z", available: true };
    }
    if (path === "/api/welink/bind/begin") {
      return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    }
    return { status: "unbound", welink_user_id: "", source: "", bound_at: null, available: true };
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-connect")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-connect"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-employee"));
  await userEvent.type(screen.getByTestId("welink-employee-input"), "E001");
  await userEvent.click(screen.getByTestId("welink-employee-submit"));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    "/api/welink/bind/employee-no",
    expect.objectContaining({ method: "POST" }),
  ));
  const call = request.mock.calls.find((c) => c[0] === "/api/welink/bind/employee-no")!;
  expect(JSON.parse(call[1].body as string)).toEqual({ employee_no: "E001" });
});

it("closes the dialog and toasts when the scan binds while it is open", async () => {
  let bound = false;
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") {
      return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    }
    return bound
      ? { status: "bound", welink_user_id: "wl-user-9", source: "lightapp", bound_at: "2026-12-28T11:07:17Z", available: true }
      : { status: "unbound", welink_user_id: "", source: "", bound_at: null, available: true };
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-connect")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-connect"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  bound = true; // the phone-side scan lands; the open dialog's poll must notice
  await waitFor(() => expect(screen.queryByTestId("welink-bind-qr-dialog")).toBeNull(), { timeout: 9000 });
  expect(toast.success).toHaveBeenCalled();
}, 15000);

it("warns that rebinding replaces the existing binding for every workspace", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") {
      return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    }
    return { status: "bound", welink_user_id: "wl-user-42", source: "oauth", bound_at: "2026-12-25T06:00:00Z", available: true };
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-rebind")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-rebind"));
  await waitFor(() => expect(screen.getByTestId("welink-rebind-warning")).toBeTruthy());
  expect(screen.getByTestId("welink-rebind-warning").textContent).toContain("every workspace");
  expect(screen.getByTestId("welink-rebind-warning").textContent).toContain("current binding");
});

function boundBinding(overrides: Record<string, unknown> = {}) {
  return {
    status: "bound",
    welink_user_id: "wl-user-42",
    source: "oauth",
    bound_at: "2026-12-25T06:00:00Z",
    updated_at: "2026-12-25T06:00:00Z",
    available: true,
    ...overrides,
  };
}

it("does not close a rebind dialog just because the old binding is still bound", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    return boundBinding();
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-rebind")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-rebind"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  // Several poll cycles see the unchanged old binding; the dialog stays open.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 8800));
  });
  expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
  // Employee-number input is not cleared or interrupted by polling.
  await userEvent.click(screen.getByTestId("welink-tab-employee"));
  await userEvent.type(screen.getByTestId("welink-employee-input"), "E009");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 4200));
  });
  expect((screen.getByTestId("welink-employee-input") as HTMLInputElement).value).toBe("E009");
  expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy();
  // Cancel keeps the old binding untouched.
  await userEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
  await waitFor(() => expect(screen.queryByTestId("welink-bind-qr-dialog")).toBeNull());
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByTestId("welink-bind-status").textContent).toContain("Bound");
}, 30000);

it("closes and toasts once when a same-account reauthorization moves the binding version", async () => {
  let version = "2026-12-25T06:00:00Z";
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    return boundBinding({ updated_at: version, bound_at: version });
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-rebind")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-rebind"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  version = "2026-12-31T09:00:00Z";
  await waitFor(() => expect(screen.queryByTestId("welink-bind-qr-dialog")).toBeNull(), { timeout: 7000 });
  await new Promise((resolve) => setTimeout(resolve, 4200));
  expect(toast.success).toHaveBeenCalledTimes(1);
}, 15000);

it("closes and toasts once when a rebind switches to a different WeLink account", async () => {
  let welinkUser = "wl-user-42";
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    return boundBinding({ welink_user_id: welinkUser });
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-rebind")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-rebind"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  welinkUser = "wl-user-77";
  await waitFor(() => expect(screen.queryByTestId("welink-bind-qr-dialog")).toBeNull(), { timeout: 7000 });
  expect(toast.success).toHaveBeenCalledTimes(1);
}, 15000);

it("keeps the old binding and the dialog open when an employee-number rebind fails", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    if (path === "/api/welink/bind/employee-no") throw new Error("employee number not found");
    return boundBinding();
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-rebind")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-rebind"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-employee"));
  await userEvent.type(screen.getByTestId("welink-employee-input"), "E404");
  await userEvent.click(screen.getByTestId("welink-employee-submit"));
  await waitFor(() => expect(screen.getByText("employee number not found")).toBeTruthy());
  expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByTestId("welink-bind-status").textContent).toContain("Bound");
});

it("keeps the old binding when an employee-number rebind returns the unchanged binding", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    if (path === "/api/welink/bind/employee-no") return boundBinding();
    return boundBinding();
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-rebind")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-rebind"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-employee"));
  await userEvent.type(screen.getByTestId("welink-employee-input"), "E009");
  await userEvent.click(screen.getByTestId("welink-employee-submit"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  expect(toast.success).not.toHaveBeenCalled();
  expect((screen.getByTestId("welink-employee-input") as HTMLInputElement).value).toBe("E009");
});

it("ignores a poll result that resolves after the dialog was reopened", async () => {
  let resolveStale: ((value: unknown) => void) | null = null;
  let statusCalls = 0;
  request.mockImplementation(async (path: string) => {
    if (path === "/api/welink/bind/begin") return { authorize_url: "https://open.welink.huaweicloud.com/oauth2/v1/authorize?client_id=app-1&state=s" };
    statusCalls += 1;
    // 1: card query, 2: dialog 1 baseline, 3: dialog 1 poll, 4: dialog 2 baseline
    if (statusCalls === 3) return new Promise((resolve) => { resolveStale = resolve; });
    if (statusCalls >= 4) return boundBinding({ updated_at: "2026-12-25T06:00:00Z", bound_at: "2026-12-25T06:00:00Z" });
    return { status: "unbound", welink_user_id: "", source: "", bound_at: null, updated_at: null, available: true };
  });
  renderCard();
  await waitFor(() => expect(screen.getByTestId("welink-bind-connect")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-bind-connect"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  await waitFor(() => expect(resolveStale).not.toBeNull(), { timeout: 7000 });
  await userEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
  await waitFor(() => expect(screen.queryByTestId("welink-bind-qr-dialog")).toBeNull());
  // The card's cached query is still unbound; reopening takes a new baseline
  // (call 4) which already reports the old bound row.
  await userEvent.click(screen.getByTestId("welink-bind-connect"));
  await waitFor(() => expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy());
  await waitFor(() => expect(statusCalls).toBeGreaterThanOrEqual(4));
  // The stale response from the old session now reports a new bound version.
  await act(async () => {
    resolveStale?.(boundBinding({ updated_at: "2026-12-31T10:00:00Z", bound_at: "2026-12-31T10:00:00Z" }));
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  expect(screen.getByTestId("welink-bind-qr-dialog")).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
}, 15000);
