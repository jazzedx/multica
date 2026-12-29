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
  { user_id: "u-3", name: "Wang Wu", email: "wang@example.test", role: "member", binding_status: "bound" },
];

const groups = [
  { id: "g-1", name: "告警值班", member_ids: ["u-1"] },
  { id: "g-2", name: "Vertex小队", member_ids: ["u-2"] },
  { id: "g-3", name: "PM组", member_ids: ["u-3"] },
];

const now = new Date();
const pad = (n: number) => String(n).padStart(2, "0");
const todayISO = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T09:52:00`;

const writeConfig = {
  access: "write",
  is_global_admin: true,
  can_manage_global_admins: false,
  installation: { status: "active", sender: "real", app_id: "app-1", has_secret: true },
  workspaces: [
    { id: "ws-1", name: "Vertex-AI", slug: "vertex-ai" },
    { id: "ws-2", name: "Harness", slug: "harness" },
  ],
  policies: [
    {
      id: "p-1",
      event: "ops_alert",
      min_level: "warning",
      frequency: "dedupe_2h",
      enabled: true,
      condition: { field: "level", operator: "gte", value: "warning" },
      recipient_ids: [],
      group_ids: ["g-1"],
    },
    {
      id: "p-2",
      event: "blocked_task",
      min_level: null,
      frequency: "once",
      enabled: true,
      condition: null,
      recipient_ids: [],
      group_ids: ["g-2", "g-3"],
    },
  ],
  members,
  groups,
  event_rules: [
    {
      event: "ops_alert",
      enabled: true,
      conditions: [
        { field: "level", label: "级别", type: "enum", values: ["info", "warning", "critical"], operators: ["gte", "eq"] },
      ],
      title_template: "【Multica通知】您有一条{事件名}",
      body_template: "{工作区}·{场景}·{对象}{告警项}\n{明细}\n详细请访问：{站点}",
    },
    {
      event: "blocked_task",
      enabled: true,
      conditions: [],
      title_template: "【Multica通知】您有一条{事件名}",
      body_template: "{工作区}·任务 {任务号}·{标题}\n详细请访问：{站点}",
    },
  ],
  deliveries: [
    {
      id: "d-1",
      queue_id: "q-1",
      event: "ops_alert",
      recipient_id: "u-2",
      recipient_name: "Li Si",
      status: "sent",
      code: "0",
      message: "cad-parasolid-actor-06 磁盘 99%",
      attempts: 1,
      next_attempt_at: null,
      delivered_at: todayISO,
      created_at: todayISO,
    },
    {
      id: "d-2",
      queue_id: "q-2",
      event: "blocked_task",
      recipient_id: "u-1",
      recipient_name: "Zhang San",
      status: "retrying",
      code: "",
      message: "VTX-414 进入阻塞",
      attempts: 0,
      next_attempt_at: null,
      delivered_at: null,
      created_at: todayISO,
    },
    {
      id: "d-3",
      queue_id: "q-3",
      event: "ops_alert",
      recipient_id: "u-3",
      recipient_name: "Wang Wu",
      status: "failed",
      code: "60007",
      message: "d4-cad-ai-agent-08 CPU",
      attempts: 2,
      next_attempt_at: null,
      delivered_at: null,
      created_at: todayISO,
    },
    {
      id: "d-4",
      queue_id: "q-4",
      event: "ops_alert",
      recipient_id: "u-1",
      recipient_name: "Zhang San",
      status: "expired",
      code: "",
      message: "d4-ai-multiagent-01 内存 92%",
      attempts: 1,
      next_attempt_at: null,
      delivered_at: null,
      created_at: todayISO,
    },
  ],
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
    if (init?.method === "PUT") return { policies: [], groups: [], event_rules: [] };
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

it("renders the five tabs and the read-only policy table without dropdowns or switches", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-page")).toBeTruthy());
  for (const tab of ["connect", "policies", "events", "groups", "log"]) {
    expect(screen.getByTestId(`welink-tab-${tab}`)).toBeTruthy();
  }
  expect(screen.getByTestId("welink-notify-connected-badge").textContent).toBe("Connected");
  expect(screen.getByTestId("welink-policy-table")).toBeTruthy();
  // Display state: plain text and read-only chips only.
  expect(screen.getByTestId("welink-policy-row-p-1").textContent).toContain("Operations alerts");
  expect(screen.getByTestId("welink-policy-row-p-1").textContent).toContain("Dedupe same key 2h");
  expect(screen.getByTestId("welink-policy-groups-p-2").textContent).toContain("Vertex小队");
  expect(screen.getByTestId("welink-policy-groups-p-2").textContent).toContain("PM组");
  expect(screen.queryByTestId("welink-policy-edit-event")).toBeNull();
  expect(screen.queryByTestId("welink-policy-edit-enabled")).toBeNull();
  expect(document.querySelector("[data-slot=switch]")).toBeNull();
});

it("edits a policy inline, picks groups and saves the whole policy list", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-policy-edit-p-1")).toBeTruthy());

  await userEvent.click(screen.getByTestId("welink-policy-edit-p-1"));
  expect(screen.getByTestId("welink-policy-edit-condition").textContent).toContain("Level ≥ Warning");

  await userEvent.click(screen.getByTestId("welink-policy-edit-groups"));
  await userEvent.click(await screen.findByTestId("welink-policy-group-option-g-2"));
  await userEvent.click(screen.getByTestId("welink-policy-edit-enabled"));
  await userEvent.click(screen.getByTestId("welink-policy-save"));

  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/policies",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const call = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/policies")!;
  const body = JSON.parse(call[1].body as string);
  expect(body.workspace_id).toBe("ws-1");
  expect(body.policies).toEqual([
    {
      event: "ops_alert",
      min_level: "warning",
      frequency: "dedupe_2h",
      enabled: false,
      condition: { field: "level", operator: "gte", value: "warning" },
      recipient_ids: [],
      group_ids: ["g-1", "g-2"],
    },
    {
      event: "blocked_task",
      min_level: null,
      frequency: "once",
      enabled: true,
      condition: null,
      recipient_ids: [],
      group_ids: ["g-2", "g-3"],
    },
  ]);
});

it("creates a new policy as an inline row and cancels it", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-policy-new")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-policy-new"));
  expect(screen.getByTestId("welink-policy-edit-event")).toBeTruthy();
  await userEvent.click(screen.getByTestId("welink-policy-cancel"));
  expect(screen.queryByTestId("welink-policy-edit-event")).toBeNull();
});

it("hides write actions from a read-only workspace admin", async () => {
  answer({ ...writeConfig, access: "read", is_global_admin: false });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-read-only")).toBeTruthy());
  expect(screen.getByTestId("welink-notify-read-only").textContent).toContain("Read-only");
  expect(screen.queryByTestId("welink-policy-new")).toBeNull();
  expect(screen.queryByTestId("welink-policy-edit-p-1")).toBeNull();
  expect(screen.queryByTestId("welink-tab-connect")).toBeNull();
});

it("shows the no-access state when the server refuses", async () => {
  answer(new Error("forbidden"));
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-forbidden")).toBeTruthy());
});

it("renders the events accordion with condition schema and templates, and saves a rule", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-events")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-events"));

  expect(screen.getByTestId("welink-event-card-ops_alert")).toBeTruthy();
  expect(screen.getByTestId("welink-event-card-blocked_task")).toBeTruthy();
  expect(screen.getByTestId("welink-condition-row-ops_alert-0").textContent).toContain("Level");
  expect(screen.getByTestId("welink-condition-row-ops_alert-0").textContent).toContain("{Info, Warning, Critical}");
  expect(screen.getByTestId("welink-event-conditions-empty-blocked_task")).toBeTruthy();
  expect(screen.queryByTestId("welink-event-add")).toBeNull();
  expect(screen.queryByTestId("welink-event-delete")).toBeNull();

  const title = screen.getByTestId("welink-template-title-ops_alert");
  await userEvent.clear(title);
  await userEvent.type(title, "Alert rule");
  await userEvent.click(screen.getByTestId("welink-event-save-ops_alert"));

  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/event-rules",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const call = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/event-rules")!;
  const body = JSON.parse(call[1].body as string);
  expect(body.workspace_id).toBe("ws-1");
  expect(body.rules[0].event).toBe("ops_alert");
  expect(body.rules[0].title_template).toBe("Alert rule");
});

it("creates a recipient group from the dialog and saves it", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-groups")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-groups"));

  expect(screen.getByTestId("welink-group-g-1").textContent).toContain("告警值班");
  await userEvent.click(screen.getByTestId("welink-group-new"));
  await userEvent.type(screen.getByTestId("welink-group-name-input"), "平台运维");
  await userEvent.click(screen.getByTestId("welink-group-member-u-2"));
  await userEvent.click(screen.getByTestId("welink-group-submit"));

  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/groups",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const call = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/groups")!;
  const body = JSON.parse(call[1].body as string);
  expect(body.groups.map((group: { name: string }) => group.name)).toContain("平台运维");
  expect(body.groups.find((group: { name: string }) => group.name === "平台运维").member_ids).toEqual(["u-2"]);
});

it("renders KPI cards and the minimal delivery status set with group chips", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-log")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-log"));

  expect(screen.getByTestId("welink-log-kpi-sent").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-kpi-failed").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-kpi-queued").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-kpi-expired").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-status-d-1").textContent).toBe("Sent");
  expect(screen.getByTestId("welink-log-status-d-2").textContent).toBe("Queued");
  expect(screen.getByTestId("welink-log-status-d-3").textContent).toBe("Failed");
  expect(screen.getByTestId("welink-log-status-d-4").textContent).toBe("Expired");
  expect(screen.getByTestId("welink-log-groups-d-1").textContent).toContain("Vertex小队");
  expect(screen.getByTestId("welink-log-row-d-3").textContent).toContain("Code 60007");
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
    return { ...writeConfig, installation, policies: [], deliveries: [] };
  });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-connect")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-connect"));
  expect(screen.getByTestId("welink-app-access-status").textContent).toBe("Not connected");

  await userEvent.type(screen.getByTestId("welink-app-id-input"), "app-1");
  await userEvent.type(screen.getByTestId("welink-app-secret-input"), "secret-1");
  await userEvent.click(screen.getByTestId("welink-app-save"));
  await waitFor(() => expect(screen.getByTestId("welink-app-access-notice")).toBeTruthy());

  await userEvent.click(screen.getByTestId("welink-app-test"));
  await waitFor(() => expect(screen.getByTestId("welink-app-access-status").textContent).toBe("Connected"));
});
