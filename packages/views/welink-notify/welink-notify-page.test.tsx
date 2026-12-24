import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";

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
  installation: { status: "not_connected" },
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
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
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
