import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import { renderWithI18n } from "../test/i18n";
import { FeedbackHubPage } from "./feedback-hub-page";

const member = vi.hoisted(() => ({ role: "member" }));
vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => member,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));
const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@multica/core/config", () => ({ useFeatureEnabled: () => flag.on }));
const nav = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replaceSearch: undefined as undefined | ((next: URLSearchParams) => void),
}));
vi.mock("../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "UTC" }));
vi.mock("../navigation", () => ({
  useNavigation: () => ({ searchParams: nav.searchParams, replaceSearch: nav.replaceSearch }),
  AppLink: "a",
}));

vi.mock("../layout/collection-page", () => ({
  CollectionPageState: ({ description, actions }: { description?: ReactNode; actions?: ReactNode }) => (
    <div role="alert">{description}{actions}</div>
  ),
}));
vi.mock("./feedback-scene-catalog", () => ({ useFeedbackSceneCatalog: () => ({ sceneLineFor: () => "" }) }));
const handover = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./feedback-handover", () => ({ openExperienceFeedbackHandover: handover.open }));
vi.mock("./feedback-create-dialog", () => ({
  FeedbackCreateDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog">create-dialog</div> : null),
}));
const detailSheet = vi.hoisted(() => ({ props: null as null | { refId: string | null; initialTab?: string } }));
vi.mock("./feedback-detail-sheet", () => ({
  FeedbackDetailSheet: (props: { refId: string | null; initialTab?: string }) => {
    detailSheet.props = props;
    return null;
  },
}));
vi.mock("./feedback-workflow-dialog", () => ({
  FeedbackWorkflowDialog: ({
    row,
    open,
    onTransitionStatus,
  }: {
    row: { status: string } | null;
    open: boolean;
    onTransitionStatus?: (choice: { to_status: string; action: string }) => void;
  }) =>
    open && row ? (
      <div role="dialog" aria-label="workflow">
        current {row.status}
        <button onClick={() => onTransitionStatus?.({ to_status: "in_progress", action: "start_progress" })}>
          workflow-start-progress
        </button>
      </div>
    ) : null,
}));
vi.mock("./feedback-decline-confirm", () => ({
  FeedbackDeclineConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: (note: string) => void }) =>
    open ? <button onClick={() => onConfirm("Out of scope")}>decline-with-reason</button> : null,
}));
vi.mock("@multica/ui/components/ui/number-flow", () => ({
  NumberFlow: ({ value }: { value: number }) => <span>{value}</span>,
}));
const verifyRow = vi.hoisted(() => ({
  id: "fb-9",
  display_id: "VERT-BUG-9",
  type_key: "problem",
  status: "awaiting_verification",
}));
vi.mock("./feedback-list", () => ({
  ExperienceFeedbackList: ({
    footer,
    rows,
    onTransitionStatus,
    onViewWorkflow,
    onHandover,
    onOpenComments,
    handoverPending,
  }: {
    footer: ReactNode;
    rows: unknown[];
    onTransitionStatus: (row: unknown, choice: { to_status: string; action: string }) => void;
    onViewWorkflow: (row: unknown) => void;
    onHandover: (row: unknown) => void;
    onOpenComments: (row: unknown) => void;
    handoverPending?: boolean;
  }) => (
    <>
      {footer}
      <button onClick={() => onOpenComments(verifyRow)}>row-open-comments</button>
      <button disabled={handoverPending} onClick={() => onHandover(verifyRow)}>
        row-handover
      </button>
      {rows[0] ? <button onClick={() => onViewWorkflow(rows[0])}>row-view-workflow</button> : null}
      <button onClick={() => onTransitionStatus(verifyRow, { to_status: "declined", action: "decline" })}>
        row-decline
      </button>
      <button onClick={() => onTransitionStatus(verifyRow, { to_status: "closed", action: "verify_pass" })}>
        row-verify-pass
      </button>
      <button onClick={() => onTransitionStatus(verifyRow, { to_status: "in_progress", action: "verify_reject" })}>
        row-verify-reject
      </button>
    </>
  ),
}));
vi.mock("../common/table-pager", () => ({
  TablePager: ({ total, onPageChange }: { total: number; onPageChange: (page: number) => void }) => (
    <button onClick={() => onPageChange(2)}>Total {total}</button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.searchParams = new URLSearchParams();
  nav.replaceSearch = undefined;
  flag.on = true;
});

function renderHub(
  role: string,
  pending = 23,
  verify = 2,
  canManage = role === "owner" || role === "admin",
  hubSlug?: string,
) {
  member.role = role;
  const summary = {
    all: 40, accepted_bucket: 10, closed_bucket: 7,
    pending_for_admin: pending, needs_verify_for_reporter: verify,
    can_manage: canManage, hub_workspace_slug: hubSlug,
  };
  const requests: URLSearchParams[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/summary")) return Response.json(summary);
    requests.push(searchParams);
    const total = searchParams.get("view") === "pending_admin" ? summary.pending_for_admin
      : searchParams.get("view") === "needs_verify" ? summary.needs_verify_for_reporter : 40;
    return Response.json({ items: [], total });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(<QueryClientProvider client={client}><FeedbackHubPage /></QueryClientProvider>, { locale: "zh-Hans" });
  return { client, summary, last: () => Object.fromEntries(requests.at(-1) ?? []) };
}

describe("Feedback hub action cards", () => {
  it.each(["owner", "admin"])("separates pending status from assigned work for %s", async (role) => {
    const { last } = renderHub(role);
    const pending = await screen.findByRole("button", { name: "待受理 23" });
    fireEvent.click(screen.getByRole("button", { name: "已闭环/未接纳 7" }));
    await userEvent.click(screen.getByRole("combobox", { name: "反馈类型" }));
    await userEvent.click(await screen.findByRole("option", { name: "问题单" }));
    fireEvent.change(screen.getByLabelText("搜索标题"), { target: { value: "old" } });
    await waitFor(() => expect(last()).toMatchObject({ q: "old", bucket: "closed", type_key: "problem" }));
    fireEvent.click(await screen.findByText("Total 40"));
    await waitFor(() => expect(last().page).toBe("2"));

    fireEvent.click(pending);
    await screen.findByText("Total 23");
    expect(last()).toEqual({ view: "pending_admin", page: "1", page_size: "20", sort: "created_at", order: "desc" });
    expect(pending).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("搜索标题")).toHaveValue("");
    expect(screen.getByLabelText("反馈类型")).toHaveTextContent("全部");

    fireEvent.click(screen.getByRole("button", { name: "待我验证 2" }));
    await screen.findByText("Total 2");
    expect(last().view).toBe("needs_verify");
    expect(last()).not.toHaveProperty("statuses");
    expect(pending).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "全部 40" }));
    await screen.findByText("Total 40");
    expect(last()).not.toHaveProperty("view");
    expect(last()).not.toHaveProperty("statuses");
  });

  it("filters only through the count cards, not the old view dropdown", async () => {
    renderHub("admin");
    await screen.findByText("Total 40");
    expect(screen.queryByRole("combobox", { name: "只看" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "反馈类型" })).toBeInTheDocument();
  });

  it("hides the admin card for members and refreshes the reporter count down to zero", async () => {
    const { client, summary, last } = renderHub("member", 5, 1);
    fireEvent.click(await screen.findByRole("button", { name: "待我验证 1" }));
    await screen.findByText("Total 1");
    expect(screen.queryByText("待受理")).toBeNull();
    summary.needs_verify_for_reporter = 0;
    await client.invalidateQueries({ queryKey: experienceFeedbackKeys.all("ws") });
    const card = await screen.findByRole("button", { name: "待我验证 0" });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(last().view).toBe("needs_verify");
    expect(screen.queryByText("Total 1")).toBeNull();
  });

  it("follows the server's can_manage, not the workspace role", async () => {
    renderHub("owner", 4, 0, false);
    await screen.findByText("Total 40");
    expect(screen.queryByRole("button", { name: /待受理/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "只看" })).toBeNull();
    cleanup();

    const { last } = renderHub("member", 4, 0, true);
    fireEvent.click(await screen.findByRole("button", { name: "待受理 4" }));
    await waitFor(() => expect(last().view).toBe("pending_admin"));
  });

  it("points a visiting hub member to the hub", async () => {
    renderHub("member", 0, 0, false, "vertex-ai");
    const link = await screen.findByRole("link", { name: "前往反馈中心" });
    expect(link).toHaveAttribute("href", "/vertex-ai/feedback");
    cleanup();

    renderHub("member", 0, 0, false);
    await screen.findByText("Total 40");
    expect(screen.queryByRole("link", { name: "前往反馈中心" })).toBeNull();
  });

  it.each([
    ["全部 40", {}],
    ["处理中 10", { bucket: "accepted" }],
    ["已闭环/未接纳 7", { bucket: "closed" }],
    ["待受理 23", { view: "pending_admin" }],
    ["待我验证 2", { view: "needs_verify" }],
  ])("clears the filters when the %s card is clicked", async (card, want) => {
    nav.searchParams = new URLSearchParams("type=problem&status=pending&q=crash");
    const { last } = renderHub("admin");
    await waitFor(() => expect(last()).toMatchObject({ type_key: "problem", q: "crash" }));
    fireEvent.click(await screen.findByRole("button", { name: card }));
    await waitFor(() =>
      expect(last()).toEqual({ ...want, page: "1", page_size: "20", sort: "created_at", order: "desc" }),
    );
  });

  it("keeps both empty queues selectable for an admin", async () => {
    const { last } = renderHub("admin", 0, 0);
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "待受理 0" }));
    await waitFor(() => expect(last().view).toBe("pending_admin"));
    fireEvent.click(screen.getByRole("button", { name: "待我验证 0" }));
    await waitFor(() => expect(last().view).toBe("needs_verify"));
  });
});

describe("Feedback hub verification from the status cell", () => {
  function recordTransitions() {
    const posts: string[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(new URL(url).pathname);
        return Response.json({});
      }
      return inner(url, init);
    });
    return posts;
  }

  it("asks for confirmation before verify_pass closes the feedback", async () => {
    renderHub("member");
    const posts = recordTransitions();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "row-verify-pass" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "继续" }));
    await waitFor(() => expect(posts).toEqual(["/api/workspaces/ws/experience-feedback/VERT-BUG-9/transitions"]));
  });

  it("sends the decline reason as the transition note", async () => {
    renderHub("admin");
    await screen.findByText("Total 40");
    const bodies: unknown[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({});
      }
      return inner(url, init);
    });
    fireEvent.click(screen.getByRole("button", { name: "row-decline" }));
    fireEvent.click(await screen.findByRole("button", { name: "decline-with-reason" }));
    await waitFor(() => expect(bodies).toEqual([{ action: "decline", to_status: "declined", note: "Out of scope" }]));
  });

  it("keeps the decline dialog, and its reason, open when the decline fails", async () => {
    renderHub("admin");
    await screen.findByText("Total 40");
    const inner = globalThis.fetch;
    let posts = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts += 1;
        return Response.json({ error: "unavailable" }, { status: 503 });
      }
      return inner(url, init);
    });
    toasts.error.mockReset();
    fireEvent.click(screen.getByRole("button", { name: "row-decline" }));
    fireEvent.click(await screen.findByRole("button", { name: "decline-with-reason" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(posts).toBe(1);
    expect(screen.getByRole("button", { name: "decline-with-reason" })).toBeInTheDocument();
  });

  it("closes the decline dialog once the decline lands", async () => {
    renderHub("admin");
    await screen.findByText("Total 40");
    recordTransitions();
    fireEvent.click(screen.getByRole("button", { name: "row-decline" }));
    fireEvent.click(await screen.findByRole("button", { name: "decline-with-reason" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "decline-with-reason" })).toBeNull());
  });

  it("opens the detail on its verification section for verify_reject", async () => {
    renderHub("member");
    const posts = recordTransitions();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "row-verify-reject" }));
    await waitFor(() => expect(detailSheet.props).toMatchObject({ refId: "VERT-BUG-9", initialTab: "comments" }));
    expect(posts).toEqual([]);
  });

  it("opens the detail on its comments tab from the comment count", async () => {
    renderHub("member");
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "row-open-comments" }));
    await waitFor(() => expect(detailSheet.props).toMatchObject({ refId: "VERT-BUG-9", initialTab: "comments" }));
  });
});

describe("Feedback hub stale state", () => {
  it("steps back to the last page when rows leave a later page", async () => {
    const { last } = renderHub("member");
    fireEvent.click(await screen.findByText("Total 40"));
    await waitFor(() => expect(last().page).toBe("2"));
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const response = await inner(url, init);
      if (new URL(url).pathname.endsWith("/summary")) return response;
      return Response.json({ items: [], total: 15 });
    });
    fireEvent.click(screen.getByRole("button", { name: "全部 40" }));
    fireEvent.click(await screen.findByText("Total 15"));
    await waitFor(() => expect(last().page).toBe("1"));
  });

  it("refreshes the list and says why when a transition hits a conflict", async () => {
    renderHub("member");
    await screen.findByText("Total 40");
    let listReads = 0;
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ error: "stale" }, { status: 409 });
      if (!new URL(url).pathname.endsWith("/summary")) listReads += 1;
      return inner(url, init);
    });
    toasts.error.mockReset();
    fireEvent.click(screen.getByRole("button", { name: "row-verify-pass" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "继续" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining("刚被他人更新")));
    await waitFor(() => expect(listReads).toBeGreaterThan(0));
  });
});

describe("Feedback hub list errors", () => {
  function failLists(fail: { now: boolean }) {
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (fail.now && !new URL(url).pathname.endsWith("/summary")) {
        return Response.json({ error: "boom" }, { status: 500 });
      }
      return inner(url, init);
    });
  }

  it("keeps the toolbar and an open dialog when a refetch fails", async () => {
    const { client } = renderHub("member");
    const fail = { now: false };
    failLists(fail);
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "新建反馈" }));
    await screen.findByText("create-dialog");

    fail.now = true;
    await client.invalidateQueries({ queryKey: experienceFeedbackKeys.all("ws") });
    await waitFor(() => expect(client.getQueryCache().findAll({ predicate: (q) => q.state.status === "error" })).not.toHaveLength(0));
    expect(screen.getByText("create-dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("搜索标题")).toBeInTheDocument();
    expect(screen.getByText("Total 40")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the hub is off in plain words, without the flag key", () => {
    flag.on = false;
    renderHub("member");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("此服务器未开启体验反馈。");
    expect(alert.textContent).not.toContain("experience_feedback");
    expect(within(screen.getByRole("banner")).getByRole("heading", { level: 1 })).toHaveTextContent("体验反馈");
  });

  it("names itself in the shared page header, which carries the way back to the nav", async () => {
    renderHub("member");
    const header = screen.getByRole("banner");
    expect(header).toHaveAttribute("data-mc", "page-header");
    expect(within(header).getByRole("heading", { level: 1 })).toHaveTextContent("体验反馈");
    expect(document.querySelector('[data-slot="page-intro"]')).toHaveAttribute("data-feature", "feedback");
    await screen.findByText("Total 40");
  });

  it("shows the error inside the table with a way out of the filters", async () => {
    renderHub("member");
    const fail = { now: false };
    failLists(fail);
    await screen.findByText("Total 40");
    fail.now = true;
    fireEvent.change(screen.getByLabelText("搜索标题"), { target: { value: "old" } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("列表加载失败");
    expect(screen.getByLabelText("搜索标题")).toBeInTheDocument();
    fail.now = false;
    fireEvent.click(within(alert).getByRole("button", { name: "清除筛选" }));
    await screen.findByText("Total 40");
    expect(screen.getByLabelText("搜索标题")).toHaveValue("");
  });
});

describe("Feedback hub status-flow dialog", () => {
  it("shows the row's status after a transition, not the one it opened with", async () => {
    const { client } = renderHub("admin");
    // Let the first load settle so the invalidation below refetches through
    // this test's stub instead of deduping onto the in-flight initial requests.
    await screen.findByText("Total 40");
    const row = {
      id: "fb-3", display_id: "VERT-BUG-3", type_key: "problem", title: "T",
      scene_key: "boards.task", status: "accepted", updated_at: "2026-01-01",
    };
    const posts: string[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)).action);
        row.status = "in_progress";
        return Response.json(row);
      }
      if (pathname.endsWith("/experience-feedback")) return Response.json({ items: [row], total: 1 });
      return inner(url, init);
    });
    await client.invalidateQueries({ queryKey: experienceFeedbackKeys.all("ws") });
    fireEvent.click(await screen.findByRole("button", { name: "row-view-workflow" }));
    const dialog = await screen.findByRole("dialog", { name: "workflow" });
    expect(dialog).toHaveTextContent("current accepted");

    fireEvent.click(within(dialog).getByRole("button", { name: "workflow-start-progress" }));
    await waitFor(() => expect(posts).toEqual(["start_progress"]));
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "workflow" })).toHaveTextContent("current in_progress"),
    );
  });
});

describe("Feedback hub URL state", () => {
  it.each([
    ["bucket", "accepted", "Total 40"],
    ["view", "needs_verify", "Total 2"],
  ])("clears %s=%s together with the filter chips and returns to page one", async (key, value, total) => {
    const urls: string[] = [];
    nav.searchParams = new URLSearchParams({
      [key]: value,
      type: "problem",
      link_status: "done",
      q: "crash",
    });
    nav.replaceSearch = (next) => urls.push(next.toString());
    const { last } = renderHub("member");
    fireEvent.click(await screen.findByText(total));
    await waitFor(() =>
      expect(last()).toMatchObject({
        [key]: value,
        type_key: "problem",
        linked_issue_statuses: "done",
        q: "crash",
        page: "2",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "清空全部" }));
    await waitFor(() => expect(last().page).toBe("1"));
    expect(last()).toEqual({ page: "1", page_size: "20", sort: "created_at", order: "desc" });
    expect(urls.at(-1)).toBe("");
    expect(screen.getByRole("button", { name: "全部 40" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("combobox", { name: "只看" })).toBeNull();
    expect(screen.getByLabelText("反馈类型")).toHaveTextContent("全部");
    expect(screen.getByLabelText("搜索标题")).toHaveValue("");
    expect(screen.queryByLabelText("当前筛选条件")).toBeNull();
  });

  it("reopens the quick view and bucket a copied link carries", async () => {
    const urls: string[] = [];
    nav.searchParams = new URLSearchParams("view=needs_verify&type=problem");
    nav.replaceSearch = (next) => urls.push(next.toString());
    const { last } = renderHub("member");
    await screen.findByText("Total 2");
    expect(last()).toMatchObject({ view: "needs_verify", type_key: "problem" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "待我验证 2" })).toHaveAttribute("aria-pressed", "true"),
    );
    expect(urls).not.toHaveLength(0);
    expect(urls.every((url) => new URLSearchParams(url).get("view") === "needs_verify")).toBe(true);
    cleanup();

    urls.length = 0;
    nav.searchParams = new URLSearchParams("bucket=closed");
    renderHub("member");
    await waitFor(() => expect(screen.getByRole("button", { name: "已闭环/未接纳 7" })).toHaveAttribute("aria-pressed", "true"));
    expect(urls).not.toHaveLength(0);
    expect(urls.every((url) => new URLSearchParams(url).get("bucket") === "closed")).toBe(true);
    cleanup();

    urls.length = 0;
    nav.searchParams = new URLSearchParams("view=closed");
    const closed = renderHub("member");
    await waitFor(() => expect(closed.last().bucket).toBe("closed"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "已闭环/未接纳 7" })).toHaveAttribute("aria-pressed", "true"),
    );
    expect(urls).not.toHaveLength(0);
    expect(urls.every((url) => new URLSearchParams(url).get("bucket") === "closed")).toBe(true);
  });

  it("keeps a linked intake queue until the summary allows it", async () => {
    const urls: string[] = [];
    nav.searchParams = new URLSearchParams("view=pending_admin");
    nav.replaceSearch = (next) => urls.push(next.toString());
    const { last } = renderHub("member", 4, 0, true);
    await screen.findByText("Total 4");
    expect(last().view).toBe("pending_admin");
    expect(urls).not.toHaveLength(0);
    expect(urls.every((url) => url === "view=pending_admin")).toBe(true);
  });

  it("ignores unknown views and buckets", async () => {
    nav.searchParams = new URLSearchParams("view=bogus&bucket=nope");
    const { last } = renderHub("member");
    await screen.findByText("Total 40");
    expect(last()).not.toHaveProperty("view");
    expect(last()).not.toHaveProperty("bucket");
  });
});

describe("Feedback hub handover", () => {
  it("opens one handover at a time and disables the action meanwhile", async () => {
    let finish = () => {};
    handover.open.mockReset();
    handover.open.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    renderHub("admin");
    await screen.findByText("Total 40");
    const button = screen.getByRole("button", { name: "row-handover" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(handover.open).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button).toBeDisabled());
    finish();
    await waitFor(() => expect(button).toBeEnabled());
  });
});
