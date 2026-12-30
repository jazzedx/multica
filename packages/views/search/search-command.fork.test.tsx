import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCommandBarContextStore, useSearchStore, type CommandBarContext } from "@multica/core/command-bar";
import { configStore } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { I18nProvider } from "@multica/core/i18n/react";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses/queries";
import { createQueryClient } from "@multica/core/query-client";
import { agentListOptions } from "@multica/core/workspace/queries";
import { toast } from "sonner";
import { RESOURCES } from "../locales";
import enAgents from "../locales/en/agents.json";
import { SearchCommand } from "./search-command";

// Fork palette behaviour: the registry-backed Go to group, the feature map
// command and the feedback command's hub naming.

const state = vi.hoisted(() => ({
  role: "member" as string,
  push: vi.fn(),
  openModal: vi.fn(),
  featureMapOpen: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    getBaseUrl: () => "http://localhost",
    getInboxUnreadSummary: async () => [],
    listWorkspaces: async () => [],
    listMembers: async () => [],
    search: async () => ({ issues: [], projects: [], total: 0 }),
  },
}));
vi.mock("@multica/core", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", async (importOriginal) => {
  const auth = { user: { id: "u1", name: "Me", email: "me@example.com" } };
  return {
    ...(await importOriginal<typeof import("@multica/core/auth")>()),
    useAuthStore: Object.assign((selector?: (s: typeof auth) => unknown) => (selector ? selector(auth) : auth), {
      getState: () => auth,
    }),
  };
});
vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));
vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: state.role, member: null, isLoading: false }),
  useIsGuest: () => state.role === "guest",
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog([]),
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
  };
});
vi.mock("@multica/core/modals", async (importOriginal) => {
  const store = { open: state.openModal };
  return {
    ...(await importOriginal<typeof import("@multica/core/modals")>()),
    useModalStore: Object.assign((selector?: (s: typeof store) => unknown) => (selector ? selector(store) : store), {
      getState: () => store,
    }),
  };
});
vi.mock("../navigation/context", () => {
  const adapter = () => ({
    push: state.push,
    pathname: "/acme/issues",
    getShareableUrl: (path: string) => path,
  });
  return { useNavigation: adapter, useOptionalNavigation: adapter };
});
vi.mock("../common/use-composio-available", () => ({ useComposioAvailable: () => false }));
vi.mock("@multica/ui/components/common/theme-provider", () => ({
  useTheme: () => ({ theme: "system", setTheme: vi.fn() }),
}));
vi.mock("./issue-shortcuts", () => ({ IssueShortcuts: () => null }));
vi.mock("../feature-map/feature-map-dialog", () => ({
  FeatureMapDialog: ({ open }: { open: boolean }) => {
    if (open) state.featureMapOpen();
    return open ? <div role="dialog" aria-label="feature-map" /> : null;
  },
}));

function renderPalette(locale: "en" | "zh-Hans" = "en", agents?: unknown[]) {
  const qc = createQueryClient();
  if (agents) qc.setQueryData(agentListOptions("ws-1").queryKey, agents as never);
  useSearchStore.setState({ open: true });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale} resources={{ [locale]: RESOURCES[locale] }}>
        <SearchCommand />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function type(text: string) {
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: text } });
}

/** Option rows under the group headed `heading`, by accessible text. */
function groupRows(heading: string): string[] {
  const group = screen.queryAllByRole("group").find((node) => node.getAttribute("aria-labelledby") &&
    document.getElementById(node.getAttribute("aria-labelledby")!)?.textContent === heading);
  if (!group) return [];
  return within(group).queryAllByRole("option").map((row) => row.textContent ?? "");
}

/** Every option row's text, in every group. */
function allRows(): string[] {
  return screen.queryAllByRole("option").map((row) => row.textContent ?? "");
}

const GO_TO = "Go to";

beforeEach(() => {
  state.role = "member";
  state.push.mockReset();
  state.openModal.mockReset();
  state.featureMapOpen.mockReset();
});

afterEach(() => {
  cleanup();
  useSearchStore.setState({ open: false });
  configStore.getState().setFeatureFlags({});
});

describe("palette feedback command", () => {
  it("keeps the upstream label with the feedback hub off", () => {
    renderPalette();
    type("feedback");
    expect(screen.getByRole("option", { name: /^Send feedback$/ })).toBeInTheDocument();
  });

  it("is named after the hub with the flag on and opens the same modal slot", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderPalette();
    type("feedback");
    const row = screen.getByRole("option", { name: /^Send to Feedback hub$/ });
    act(() => fireEvent.click(row));
    expect(state.openModal).toHaveBeenCalledWith("feedback");
  });
});

describe("palette Go to group", () => {
  it("finds a Boards row by its current name and shows its purpose", () => {
    renderPalette();
    type("usage & cost");
    const rows = groupRows(GO_TO);
    expect(rows[0]).toMatch(/^Usage & cost/);
    expect(rows[0]).toContain("How many tokens agents used");
  });

  it("finds Boards rows by legacy names and by the other language's name", () => {
    renderPalette();
    type("token usage");
    expect(groupRows(GO_TO)[0]).toMatch(/^Usage & cost/);
    type("主任务");
    expect(groupRows(GO_TO)[0]).toMatch(/^Task breakdown/);
    type("用量与成本");
    expect(groupRows(GO_TO)[0]).toMatch(/^Usage & cost/);
  });

  it("finds Settings tabs in either language", () => {
    renderPalette("zh-Hans");
    type("标签");
    expect(groupRows("前往").some((row) => row.startsWith("标签"))).toBe(true);
    cleanup();
    renderPalette();
    type("labels");
    expect(groupRows(GO_TO).some((row) => row.startsWith("Labels"))).toBe(true);
  });

  it("navigates to the destination", () => {
    renderPalette();
    type("token usage");
    const group = screen.getAllByRole("group").find((node) =>
      within(node).queryByRole("option", { name: /^Usage & cost/ }),
    )!;
    act(() => fireEvent.click(within(group).getByRole("option", { name: /^Usage & cost/ })));
    expect(state.push).toHaveBeenCalledWith("/acme/overview?board=usage");
  });

  it("offers member chat history to admins only", () => {
    renderPalette();
    // The legacy name still finds it.
    type("all chat history");
    expect(groupRows(GO_TO).some((row) => row.startsWith("Member chats"))).toBe(false);
    cleanup();
    state.role = "admin";
    renderPalette();
    type("all chat history");
    expect(groupRows(GO_TO)[0]).toMatch(/^Member chats/);
  });

  it("offers the feedback hub only with its flag on", () => {
    renderPalette();
    type("feedback hub");
    expect(groupRows(GO_TO).some((row) => row.startsWith("Feedback hub"))).toBe(false);
    cleanup();
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderPalette();
    type("feedback hub");
    expect(groupRows(GO_TO)[0]).toMatch(/^Feedback hub/);
  });

  it("lists a destination the Pages group already has once, under Pages, with the registry's keywords", () => {
    renderPalette();
    // "Repositories" and "Code activity" are old names of the pipeline board.
    type("repos");
    expect(allRows().filter((row) => row.startsWith("Code pipeline"))).toHaveLength(1);
    expect(groupRows(GO_TO).some((row) => row.startsWith("Code pipeline"))).toBe(true);
    // A legacy name that only the registry knows still finds the board row.
    type("流水线看板");
    expect(allRows().filter((row) => row.startsWith("Code pipeline"))).toHaveLength(1);
    type("项目交付");
    expect(groupRows("Pages").some((row) => row.startsWith("Project delivery"))).toBe(true);
    expect(groupRows(GO_TO).some((row) => row.startsWith("Project delivery"))).toBe(false);
  });

  it("gives a Pages row the registry's icon for the same destination", () => {
    renderPalette();
    type("project delivery");
    const row = screen.getAllByRole("option").find((node) => node.textContent === "Project delivery");
    const icon = row?.querySelector("svg")?.getAttribute("class") ?? "";
    // The Boards panel and feature map draw Project delivery with Package,
    // not the Overview's LayoutDashboard.
    expect(icon).toMatch(/icon-package/);
    expect(icon).not.toMatch(/layout-dashboard/);
  });

  it("lists a space's destinations when the space or section name is typed", () => {
    renderPalette("zh-Hans");
    type("看板");
    const rows = groupRows("前往");
    // Boards whose own names do not contain the word still show.
    expect(rows.some((row) => row.startsWith("运维看板"))).toBe(true);
    expect(rows.some((row) => /^(平台管理|项目交付|交付效率|任务拆解|智能体协作|小队动态|任务时间线|代码流水线|用量与成本)/.test(row))).toBe(true);
    expect(rows.length).toBeGreaterThan(1);
    // A row that matched on its own name stays ahead of place matches.
    expect(rows[0]).toMatch(/^(AI 协同交付看板|硅基人看板|运维看板)/);
    type("基础设施");
    expect(groupRows("前往").some((row) => row.startsWith("中转站"))).toBe(true);
  });

  it("keeps rows that match on their own words ahead of a whole space", () => {
    renderPalette();
    // "settings" is both the Settings space and a keyword of General; the
    // space must not push General out of the five rows.
    type("settings");
    const rows = groupRows(GO_TO);
    expect(rows[0]).toMatch(/^General/);
    expect(rows.length).toBe(5);
  });

  it("shows at most five Go to rows", () => {
    renderPalette();
    type("settings");
    expect(groupRows(GO_TO).length).toBeLessThanOrEqual(5);
  });
});

describe("palette feature map command", () => {
  it("opens the feature map by its name or a keyword", () => {
    renderPalette("zh-Hans");
    type("在哪");
    act(() => fireEvent.click(screen.getByRole("option", { name: /^功能地图$/ })));
    expect(state.featureMapOpen).toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "feature-map" })).toBeInTheDocument();
  });

  it("is found by English keywords", () => {
    renderPalette();
    type("where");
    expect(screen.getByRole("option", { name: /^Feature map$/ })).toBeInTheDocument();
  });
});

describe("palette for guests", () => {
  it("still offers the feature map (it shows a guest's own pages)", () => {
    state.role = "guest";
    renderPalette();
    type("feature map");
    expect(screen.getByRole("option", { name: /^Feature map$/ })).toBeInTheDocument();
  });

  it("offers only the pages a guest can open", () => {
    state.role = "guest";
    renderPalette();
    type("servers");
    expect(allRows().some((row) => row.startsWith("Servers"))).toBe(false);
    type("docs");
    expect(groupRows("Pages")).not.toContain("Docs");
    type("projects");
    expect(allRows().filter((row) => row.startsWith("Projects"))).toHaveLength(1);
    type("inbox");
    expect(groupRows("Pages")).toContain("Inbox");
  });

  it("keeps the upstream label for a guest even with the hub on", () => {
    state.role = "guest";
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderPalette();
    type("feedback");
    expect(screen.getByRole("option", { name: /^Send feedback$/ })).toBeInTheDocument();
  });
});

describe("palette commands on a shared agent somebody else wrote", () => {
  const source = {
    id: "source", workspace_id: "ws-1", name: "Reviewer", owner_id: "author", archived_at: null,
    runtime_id: "rt-author", runtime_bound: true, share_definition: true, permission_mode: "public_to",
    invocation_targets: [{ target_type: "workspace", target_id: "ws-1" }],
  };
  const copy = {
    ...source, id: "copy", name: "Reviewer · Me", owner_id: "u1", runtime_id: "rt-me", share_definition: false,
    definition_source_id: "source", permission_mode: "private", invocation_targets: [],
  };
  const choose = enAgents.definition;
  const denied = enAgents.detail.dm_no_permission_toast;

  function openOn(agents: unknown[], subject: unknown = source) {
    const error = vi.spyOn(toast, "error").mockReturnValue("");
    error.mockClear();
    useCommandBarContextStore.getState().register("agent-page", { kind: "agent", agent: subject } as CommandBarContext);
    renderPalette("en", agents);
    return error;
  }
  const run = (name: string) => act(() => fireEvent.click(screen.getByRole("option", { name })));

  afterEach(() => useCommandBarContextStore.getState().unregister("agent-page"));

  it("chats with and assigns to the member's own copy", () => {
    const error = openOn([source, copy]);
    run("New chat with Reviewer");
    expect(state.push).toHaveBeenCalledWith("/acme/chat?agent=copy");
    act(() => useSearchStore.setState({ open: true }));
    run("Assign an issue to Reviewer...");
    act(() => fireEvent.click(screen.getAllByRole("option")[0]!));
    expect(state.openModal).toHaveBeenCalledWith("create-issue", { assignee_type: "agent", assignee_id: "copy" });
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    ["there is no copy", [source], choose.choose],
    ["the copy has no computer", [source, { ...copy, runtime_id: "", runtime_bound: false }], choose.choose_runtime],
    ["the agent is not shared with the member", [{ ...source, invocation_targets: [] }], denied],
  ])("says what is missing when %s", (_, agents, text) => {
    const error = openOn(agents, agents[0]);
    run("New chat with Reviewer");
    expect(error).toHaveBeenLastCalledWith(text);
    act(() => useSearchStore.setState({ open: true }));
    run("Assign an issue to Reviewer...");
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenLastCalledWith(text);
    expect(state.push).not.toHaveBeenCalled();
    expect(state.openModal).not.toHaveBeenCalled();
  });
});
