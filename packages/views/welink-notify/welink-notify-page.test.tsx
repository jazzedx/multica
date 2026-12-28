import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../navigation";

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

import { WelinkNotifyPage } from "./welink-notify-page";

const members = [
  { user_id: "u-1", name: "Zhang San", email: "zhang@example.test", role: "member", binding_status: "unbound" },
  { user_id: "u-2", name: "Li Si", email: "li@example.test", role: "admin", binding_status: "bound" },
];

const writeConfig = {
  access: "write",
  is_global_admin: true,
  can_manage_global_admins: false,
  installation: { status: "not_connected", sender: "disabled" },
  workspaces: [
    { id: "ws-1", name: "Vertex-AI", slug: "vertex-ai" },
    { id: "ws-2", name: "Harness", slug: "harness" },
  ],
  policies: [
    { event: "ops_alert", min_level: "warning", recipient_ids: ["u-1"] },
    { event: "blocked_task", min_level: null, recipient_ids: ["u-2"] },
  ],
  members,
  deliveries: [],
};

function withQueries(children: React.ReactNode) {
  const adapter: NavigationAdapter = {
    back: () => {},
    pathname: "/acme/settings/welink",
    push: () => {},
    replace: () => {},
    searchParams: new URLSearchParams(),
    hash: "",
    getShareableUrl: (path) => path,
  };
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NavigationProvider value={adapter}>{children}</NavigationProvider>
    </QueryClientProvider>
  );
}

function answer(config: unknown | Error) {
  request.mockImplementation(async (_path: string, init?: { method?: string }) => {
    if (init?.method === "PUT") return { policies: [] };
    if (config instanceof Error) throw config;
    return config;
  });
}

beforeEach(() => {
  request.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(cleanup);

it("shows the not-connected banner, both event rows and saves the policy", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-page")).toBeTruthy());
  expect(screen.getByTestId("welink-notify-not-connected")).toBeTruthy();
  expect(screen.getByTestId("welink-event-ops_alert")).toBeTruthy();
  expect(screen.getByTestId("welink-event-blocked_task")).toBeTruthy();
  expect(screen.getByTestId("welink-notify-workspace-select")).toBeTruthy();

  await userEvent.click(screen.getByTestId("welink-notify-save"));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    "/api/welink/notify/policies",
    expect.objectContaining({ method: "PUT" }),
  ));
  const body = JSON.parse(request.mock.calls.find((call) => call[1]?.method === "PUT")![1].body as string);
  expect(body.workspace_id).toBe("ws-1");
  expect(body.policies).toEqual([
    { event: "ops_alert", min_level: "warning", recipient_ids: ["u-1"] },
    { event: "blocked_task", min_level: null, recipient_ids: ["u-2"] },
  ]);
});

it("marks unbound recipients with a warning", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-event-ops_alert-unbound-warning")).toBeTruthy());
  expect(screen.getByTestId("welink-event-ops_alert-unbound-warning").textContent).toContain("Zhang San");
  expect(screen.queryByTestId("welink-event-blocked_task-unbound-warning")).toBeNull();
});

it("hides the save button and shows the read-only notice for a workspace admin", async () => {
  answer({ ...writeConfig, access: "read", is_global_admin: false });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-read-only")).toBeTruthy());
  expect(screen.queryByTestId("welink-notify-save")).toBeNull();
});

it("shows the no-access state when the server refuses", async () => {
  answer(new Error("forbidden"));
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-forbidden")).toBeTruthy());
});

it("shows the empty delivery log", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-deliveries-empty")).toBeTruthy());
});

it("shows the connected state and the mock delivery rows truthfully", async () => {
  answer({
    ...writeConfig,
    installation: { status: "not_connected", sender: "mock" },
    deliveries: [
      {
        id: "d-1",
        queue_id: "q-1",
        event: "ops_alert",
        recipient_id: "u-1",
        recipient_name: "Zhang San",
        status: "sent",
        code: "0",
        message: null,
        attempts: 1,
        next_attempt_at: null,
        delivered_at: "2026-12-25T06:00:00Z",
        created_at: "2026-12-25T06:00:00Z",
      },
      {
        id: "d-2",
        queue_id: "q-2",
        event: "blocked_task",
        recipient_id: "u-2",
        recipient_name: "Li Si",
        status: "retrying",
        code: "48503",
        message: "frequency limit",
        attempts: 2,
        next_attempt_at: "2026-12-25T07:00:00Z",
        delivered_at: null,
        created_at: "2026-12-25T06:01:00Z",
      },
      {
        id: "d-3",
        queue_id: "q-3",
        event: "blocked_task",
        recipient_id: "u-1",
        recipient_name: "Zhang San",
        status: "expired",
        code: "",
        message: "TTL 已过期，不再补发",
        attempts: 1,
        next_attempt_at: null,
        delivered_at: null,
        created_at: "2026-12-25T04:00:00Z",
      },
      {
        id: "d-4",
        queue_id: "q-4",
        event: "ops_alert",
        recipient_id: "u-2",
        recipient_name: "Li Si",
        status: "failed",
        code: "51019",
        message: "not followed",
        attempts: 1,
        next_attempt_at: null,
        delivered_at: null,
        created_at: "2026-12-25T03:00:00Z",
      },
    ],
  });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-connected")).toBeTruthy());
  expect(screen.queryByTestId("welink-notify-not-connected")).toBeNull();
  expect(screen.getByTestId("welink-notify-connected").textContent).toContain("Mock upstream");
  expect(screen.getByTestId("welink-delivery-d-1").getAttribute("data-status")).toBe("sent");
  expect(screen.getByTestId("welink-delivery-status-d-2").textContent).toBe("Backoff retry");
  expect(screen.getByTestId("welink-delivery-d-2").textContent).toContain("Next attempt");
  expect(screen.getByTestId("welink-delivery-d-3").getAttribute("data-status")).toBe("expired");
  expect(screen.getByTestId("welink-delivery-d-3").textContent).toContain("TTL expired");
  expect(screen.getByTestId("welink-delivery-d-4").getAttribute("data-status")).toBe("failed");
  expect(screen.getByTestId("welink-delivery-d-4").textContent).toContain("51019");
});

it("warns about recipients that failed to follow the app", async () => {
  answer({
    ...writeConfig,
    members: [
      { ...members[0], binding_status: "needs_follow" },
      members[1],
    ],
  });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-event-ops_alert-needs-follow-warning")).toBeTruthy());
  expect(screen.getByTestId("welink-event-ops_alert-needs-follow-warning").textContent).toContain("Zhang San");
});

it("lets a platform admin save app credentials and run the connection test", async () => {
  const installation = { status: "not_connected", sender: "real", app_id: "", has_secret: false };
  request.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path === "/api/welink/notify/installation" && init?.method === "PUT") {
      installation.app_id = "app-1";
      installation.has_secret = true;
      return { status: "not_connected", app_id: "app-1", has_secret: true, sender: "real", rotated: false };
    }
    if (path === "/api/welink/notify/installation/test") {
      installation.status = "active";
      return { status: "active", app_id: "app-1", has_secret: true, sender: "real" };
    }
    if (init?.method === "PUT") return { policies: [] };
    return { ...writeConfig, installation };
  });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-app-access")).toBeTruthy());
  expect(screen.getByTestId("welink-app-access-status").textContent).toBe("Not connected");
  expect(screen.getByTestId("welink-app-access").textContent).toContain("Instance-wide · shared by all workspaces");

  await userEvent.type(screen.getByTestId("welink-app-id-input"), "app-1");
  await userEvent.type(screen.getByTestId("welink-app-secret-input"), "secret-1");
  await userEvent.click(screen.getByTestId("welink-app-save"));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    "/api/welink/notify/installation",
    expect.objectContaining({ method: "PUT" }),
  ));
  const saveCall = request.mock.calls.find((call) => call[0] === "/api/welink/notify/installation")!;
  expect(JSON.parse(saveCall[1].body as string)).toEqual({ app_id: "app-1", app_secret: "secret-1" });
  await waitFor(() => expect(screen.getByTestId("welink-app-access-notice")).toBeTruthy());

  await userEvent.click(screen.getByTestId("welink-app-test"));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    "/api/welink/notify/installation/test",
    expect.objectContaining({ method: "POST" }),
  ));
  await waitFor(() => expect(screen.getByTestId("welink-app-access-status").textContent).toBe("Connected"));
});

it("stacks each credential label above its input with a gap", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-app-id-input")).toBeTruthy());

  for (const id of ["welink-app-id", "welink-app-secret"]) {
    const input = screen.getByTestId(`${id}-input`);
    const label = document.querySelector(`label[for="${id}"]`);
    expect(label).toBeTruthy();
    const field = input.parentElement;
    expect(field).toBe(label!.parentElement);
    // The label is inline by default, so `space-y-*` margins did not apply and
    // it sat flush against the input; a column flex wrapper stacks them.
    expect(field!.className).toContain("flex-col");
    expect(field!.className).toContain("gap-1");
  }
});

it("hides the credential inputs from a read-only viewer", async () => {
  answer({
    ...writeConfig,
    access: "read",
    is_global_admin: false,
    installation: { status: "not_connected", sender: "real", app_id: "app-1", has_secret: true },
  });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-app-access-read-only")).toBeTruthy());
  expect(screen.queryByTestId("welink-app-id-input")).toBeNull();
  expect(screen.queryByTestId("welink-app-secret-input")).toBeNull();
  expect(screen.queryByTestId("welink-app-save")).toBeNull();
  expect(screen.queryByTestId("welink-app-test")).toBeNull();
});
