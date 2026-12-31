import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../navigation";

const request = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const rosterRows = vi.hoisted(() => ({ value: [] as unknown[][] }));

vi.mock("read-excel-file/universal-single-thread", () => ({
  default: async () => [{ sheet: "Sheet1", data: rosterRows.value }],
}));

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
  { user_id: "u-4", name: "Zhao Liu", email: "zhao@example.test", role: "member", binding_status: "bound" },
];

const groups = [
  { id: "g-1", name: "告警值班", member_ids: ["u-1"] },
  { id: "g-2", name: "Vertex小队", member_ids: ["u-2"] },
  { id: "g-3", name: "PM组", member_ids: ["u-3"] },
];

const now = new Date();
const pad = (n: number) => String(n).padStart(2, "0");
const todayISO = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T09:52:00`;

const opsTemplate = {
  title: "【Multica通知】您有一条{事件名}",
  body: ["{工作区} · {场景} · {对象}", "{告警项}", "{明细}", "详细请访问: {站点}"],
  variables: ["工作区", "事件名", "场景", "对象", "告警项", "明细", "站点"],
};
const blockedTemplate = {
  title: "【Multica通知】您有一条{事件名}",
  body: ["{工作区} · 任务 {任务号} · {标题}", "详细请访问: {站点}"],
  variables: ["工作区", "事件名", "任务号", "标题", "站点"],
};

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
      condition: { level: { op: ">=", val: "warning" } },
      frequency: { dedupe_window: "2h" },
      recipient_group_ids: ["g-1"],
      enabled: true,
      sort_order: 0,
      min_level: "warning",
      recipient_ids: ["u-1"],
    },
    {
      id: "p-2",
      event: "blocked_task",
      condition: {},
      frequency: { dedupe_window: "once" },
      recipient_group_ids: ["g-2", "g-3"],
      enabled: true,
      sort_order: 1,
      min_level: null,
      recipient_ids: ["u-2", "u-3"],
    },
  ],
  members,
  groups,
  events: [
    { event: "ops_alert", label: "Operations alerts", source: "采样告警 · 每 60s 评估", scene: "运维看板", template: opsTemplate },
    { event: "blocked_task", label: "Blocked tasks", source: "状态转换 · 进入阻塞时", scene: "阻塞任务", template: blockedTemplate },
  ],
  templates: [
    { event: "ops_alert", ...opsTemplate },
    { event: "blocked_task", ...blockedTemplate },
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
      message: null,
      last_error: null,
      title: "【Multica通知】您有一条运维告警",
      content: "cad-parasolid-actor-06 磁盘 99%",
      attempts: 1,
      next_attempt_at: null,
      delivered_at: todayISO,
      created_at: todayISO,
      updated_at: todayISO,
    },
    {
      id: "d-2",
      queue_id: "q-2",
      event: "blocked_task",
      recipient_id: "u-1",
      recipient_name: "Zhang San",
      status: "pending",
      code: "",
      message: null,
      last_error: null,
      title: "【Multica通知】您有一条阻塞任务",
      content: "VTX-414 进入阻塞",
      attempts: 0,
      next_attempt_at: null,
      delivered_at: null,
      created_at: todayISO,
      updated_at: todayISO,
    },
    {
      id: "d-3",
      queue_id: "q-3",
      event: "ops_alert",
      recipient_id: "u-3",
      recipient_name: "Wang Wu",
      status: "failed",
      code: "60007",
      message: "not followed",
      last_error: "not followed",
      title: "【Multica通知】您有一条运维告警",
      content: "d4-cad-ai-agent-08 CPU",
      attempts: 2,
      next_attempt_at: null,
      delivered_at: null,
      created_at: todayISO,
      updated_at: todayISO,
    },
    {
      id: "d-4",
      queue_id: "q-4",
      event: "ops_alert",
      recipient_id: "u-1",
      recipient_name: "Zhang San",
      status: "expired",
      code: "",
      message: null,
      last_error: null,
      title: "【Multica通知】您有一条运维告警",
      content: "d4-ai-multiagent-01 内存 92%",
      attempts: 1,
      next_attempt_at: null,
      delivered_at: null,
      created_at: todayISO,
      updated_at: todayISO,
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
    if (init?.method === "PUT") return { policies: [], groups: [], templates: [] };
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

it("renders the five tabs and the display-state policy table without dropdowns or switches", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-page")).toBeTruthy());
  for (const tab of ["connect", "policies", "events", "groups", "log"]) {
    expect(screen.getByTestId(`welink-tab-${tab}`)).toBeTruthy();
  }
  expect(screen.getByTestId("welink-tab-events").textContent).toContain("Notification templates");
  expect(screen.getByTestId("welink-notify-connected-badge").textContent).toBe("Connected");
  expect(screen.getByTestId("welink-notify-page")).toBeTruthy();
  // Display state: plain text and read-only chips only.
  expect(screen.getByTestId("welink-policy-row-p-1").textContent).toContain("Operations alerts");
  expect(screen.getByTestId("welink-policy-row-p-1").textContent).toContain("Warning alert");
  expect(screen.getByTestId("welink-policy-row-p-1").textContent).toContain("Dedupe same key 2h");
  expect(screen.getByTestId("welink-policy-row-p-2").textContent).toContain("Vertex小队");
  expect(screen.getByTestId("welink-policy-row-p-2").textContent).toContain("PM组");
  expect(screen.queryByTestId("welink-policy-edit-event")).toBeNull();
  expect(screen.queryByTestId("welink-policy-edit-enabled")).toBeNull();
  expect(document.querySelector("[data-slot=switch]")).toBeNull();
});

it("edits a policy inline, picks groups and saves the whole policy list in the new contract", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-policy-edit-p-1")).toBeTruthy());

  await userEvent.click(screen.getByTestId("welink-policy-edit-p-1"));
  expect(screen.getByTestId("welink-policy-edit-condition").textContent).toContain("Warning alert");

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
      id: "p-1",
      event: "ops_alert",
      condition: { level: { op: ">=", val: "warning" } },
      frequency: { dedupe_window: "2h" },
      recipient_group_ids: ["g-1", "g-2"],
      enabled: false,
      sort_order: 0,
    },
    {
      id: "p-2",
      event: "blocked_task",
      condition: {},
      frequency: { dedupe_window: "once" },
      recipient_group_ids: ["g-2", "g-3"],
      enabled: true,
      sort_order: 1,
    },
  ]);
});

it("creates a new policy as an inline row and cancels it", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-policy-new")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-policy-new"));
  expect(screen.getByTestId("welink-policy-edit-event")).toBeTruthy();
  // A new ops alert policy starts on the ops default window, not "once".
  expect(screen.getByTestId("welink-policy-edit-frequency").textContent).toContain("Dedupe same key 2h");
  // The unsaved row does not borrow a recent delivery time from the event.
  const newRow = screen.getByTestId(/^welink-policy-row-new-/);
  expect(newRow.textContent).not.toContain("09:52");
  expect(newRow.textContent).toContain("—");
  // Agent notifications are not policy events.
  await userEvent.click(screen.getByTestId("welink-policy-edit-event"));
  expect(await screen.findByRole("option", { name: "Operations alerts" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Blocked tasks" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Agent notifications" })).toBeNull();
  await userEvent.click(screen.getByTestId("welink-policy-cancel"));
  expect(screen.queryByTestId("welink-policy-edit-event")).toBeNull();
});

it("hides write actions when the server grants read-only access", async () => {
  answer({ ...writeConfig, access: "read", is_global_admin: false });
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-read-only")).toBeTruthy());
  expect(screen.getByTestId("welink-notify-read-only").textContent).toContain("Read-only");
  expect(screen.queryByTestId("welink-policy-new")).toBeNull();
  expect(screen.queryByTestId("welink-policy-edit-p-1")).toBeNull();
  expect(screen.queryByTestId("welink-tab-connect")).toBeNull();
});

it("lets a non-platform workspace admin manage policies, templates and groups without the connect tab", async () => {
  const workspaceAdminConfig = {
    ...writeConfig,
    access: "write",
    is_global_admin: false,
    workspaces: [{ id: "ws-1", name: "Vertex-AI", slug: "vertex-ai" }],
  };
  answer(workspaceAdminConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-policy-edit-p-1")).toBeTruthy());
  // No read-only notice, no platform-only connect tab, and the selector holds
  // only the workspace the caller administers.
  expect(screen.queryByTestId("welink-notify-read-only")).toBeNull();
  expect(screen.queryByTestId("welink-tab-connect")).toBeNull();
  expect(screen.getByTestId("welink-notify-workspace-select").textContent).toContain("Vertex-AI");
  expect(screen.getByTestId("welink-policy-new")).toBeTruthy();

  // Policies: edit and save.
  await userEvent.click(screen.getByTestId("welink-policy-edit-p-1"));
  await userEvent.click(screen.getByTestId("welink-policy-edit-enabled"));
  await userEvent.click(screen.getByTestId("welink-policy-save"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/policies",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const policyCall = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/policies")!;
  expect(JSON.parse(policyCall[1].body as string).workspace_id).toBe("ws-1");

  // Templates: the fields are editable and the save action is offered.
  await userEvent.click(screen.getByTestId("welink-tab-events"));
  const title = screen.getByTestId("welink-template-title-ops_alert") as HTMLInputElement;
  expect(title.disabled).toBe(false);
  await userEvent.clear(title);
  await userEvent.type(title, "Workspace alert");
  await userEvent.click(screen.getByTestId("welink-event-save-ops_alert"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/templates",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const templateCall = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/templates")!;
  const templateBody = JSON.parse(templateCall[1].body as string);
  expect(templateBody.workspace_id).toBe("ws-1");
  expect(templateBody.templates[0].title).toBe("Workspace alert");

  // Groups: create and edit actions are offered.
  await userEvent.click(screen.getByTestId("welink-tab-groups"));
  expect(screen.getByTestId("welink-group-new")).toBeTruthy();
  expect(screen.getByTestId("welink-group-edit-g-1")).toBeTruthy();
  expect(screen.getByTestId("welink-group-delete-g-1")).toBeTruthy();
});

it("shows the no-access state when the server refuses", async () => {
  answer(new Error("forbidden"));
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-notify-forbidden")).toBeTruthy());
});

it("renders the notification template tab without trigger conditions and saves a template", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-events")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-events"));

  expect(screen.getByTestId("welink-templates-tab")).toBeTruthy();
  expect(screen.getByTestId("welink-event-card-ops_alert")).toBeTruthy();
  expect(screen.getByTestId("welink-event-card-blocked_task")).toBeTruthy();
  // Trigger-condition UI and the event-level enable switch are gone.
  expect(screen.queryByTestId("welink-condition-row-ops_alert-0")).toBeNull();
  expect(screen.queryByTestId("welink-condition-add-ops_alert")).toBeNull();
  expect(screen.queryByTestId("welink-event-enabled-ops_alert")).toBeNull();
  expect(document.querySelector("[data-slot=switch]")).toBeNull();
  // Accordion subtitle is the localized "from ..." copy, not "source: ...".
  expect(screen.getByTestId("welink-event-card-ops_alert").textContent).toContain("From the ops board");
  expect(screen.getByTestId("welink-event-card-ops_alert").textContent).not.toContain("source:");

  const title = screen.getByTestId("welink-template-title-ops_alert");
  await userEvent.clear(title);
  await userEvent.type(title, "Alert rule");
  await userEvent.click(screen.getByTestId("welink-event-save-ops_alert"));

  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/templates",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const call = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/templates")!;
  const body = JSON.parse(call[1].body as string);
  expect(body.workspace_id).toBe("ws-1");
  expect(body.templates[0].event).toBe("ops_alert");
  expect(body.templates[0].title).toBe("Alert rule");
  expect(body.templates[0].body).toEqual(opsTemplate.body);
  expect(body.templates[0].enabled).toBeUndefined();
});

it("creates a recipient group from the dialog and saves it", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-groups")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-groups"));

  expect(screen.getByTestId("welink-group-g-1").textContent).toContain("告警值班");
  await userEvent.click(screen.getByTestId("welink-group-new"));
  await userEvent.type(screen.getByTestId("welink-group-name-input"), "平台运维");
  await userEvent.click(screen.getByTestId("welink-group-member-u-4"));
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
  expect(body.groups.find((group: { name: string }) => group.name === "平台运维").member_ids).toEqual(["u-4"]);
});

it("creates a group robot recipient group with a WeLink webhook", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-groups")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-groups"));
  await userEvent.click(screen.getByTestId("welink-group-new"));
  await userEvent.type(screen.getByTestId("welink-group-name-input"), "告警群机器人");
  await userEvent.click(screen.getByTestId("welink-group-mode-webhook"));
  const webhookInput = screen.getByTestId("welink-group-webhook-input");
  expect(webhookInput.getAttribute("placeholder")).toBeNull();
  await userEvent.type(
    webhookInput,
    "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=group-token&channel=standard",
  );
  await userEvent.click(screen.getByTestId("welink-group-submit"));

  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/groups",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const call = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/groups")!;
  const body = JSON.parse(call[1].body as string);
  const saved = body.groups.find((group: { name: string }) => group.name === "告警群机器人");
  expect(saved.member_ids).toEqual([]);
  expect(saved.webhook_url).toBe(
    "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=group-token&channel=standard",
  );
});

it("uploads a group roster Excel, selects accounts to @, and saves them", async () => {
  rosterRows.value = [
    ["群组", "账号", "工号", "中文名", "英文名", "昵称", "部门"],
    ["杨荣锋,廖子杰,郑聪", "2r56cmn29hdw@57bb962c04", "13311", "杨荣锋", "yangrongfeng", "", "CAD产品部"],
    ["杨荣锋,廖子杰,郑聪", "4mi7bd1an3r1@57bb962c04", "15140", "廖子杰", "liaozijie", "", "CAD产品部"],
  ];
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-groups")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-groups"));
  await userEvent.click(screen.getByTestId("welink-group-new"));
  await userEvent.type(screen.getByTestId("welink-group-name-input"), "告警群");
  await userEvent.click(screen.getByTestId("welink-group-mode-webhook"));
  await userEvent.type(
    screen.getByTestId("welink-group-webhook-input"),
    "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=t&channel=standard",
  );
  await userEvent.upload(
    screen.getByTestId("welink-group-roster-input") as HTMLInputElement,
    new File(["x"], "roster.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId("welink-group-roster-row-2r56cmn29hdw@57bb962c04")).toBeTruthy(),
  );
  expect(screen.getByTestId("welink-group-roster-row-2r56cmn29hdw@57bb962c04").textContent).toContain(
    "杨荣锋",
  );
  await userEvent.click(screen.getByTestId("welink-group-roster-member-2r56cmn29hdw@57bb962c04"));
  await userEvent.click(screen.getByTestId("welink-group-submit"));

  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/welink/notify/groups",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  const call = request.mock.calls.find((entry) => entry[0] === "/api/welink/notify/groups")!;
  const body = JSON.parse(call[1].body as string);
  const saved = body.groups.find((group: { name: string }) => group.name === "告警群");
  expect(saved.roster).toHaveLength(2);
  expect(saved.roster[0].account).toBe("2r56cmn29hdw@57bb962c04");
  expect(saved.at_accounts).toEqual(["2r56cmn29hdw@57bb962c04"]);
});

it("disables members that already belong to another recipient group", async () => {
  answer(writeConfig);
  renderWithI18n(withQueries(<WelinkNotifyPage />));
  await waitFor(() => expect(screen.getByTestId("welink-tab-groups")).toBeTruthy());
  await userEvent.click(screen.getByTestId("welink-tab-groups"));
  await userEvent.click(screen.getByTestId("welink-group-new"));

  const taken = screen.getByTestId("welink-group-member-u-1") as HTMLButtonElement;
  expect(taken.disabled).toBe(true);
  expect(taken.textContent).toContain("Currently in 告警值班");
  await userEvent.click(taken);
  expect(taken.getAttribute("aria-checked")).toBe("false");
  expect((screen.getByTestId("welink-group-member-u-4") as HTMLButtonElement).disabled).toBe(false);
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
