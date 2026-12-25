import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { FeedbackHubPage } from "./feedback-hub-page";

const nav = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replaceSearch: vi.fn(),
}));

vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ role: "member", userId: "me-user" }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/config", () => ({ useFeatureEnabled: () => true }));
vi.mock("../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "Asia/Shanghai" }));
vi.mock("../navigation", () => ({
  useNavigation: () => ({ searchParams: nav.searchParams, replaceSearch: nav.replaceSearch }),
}));
vi.mock("../layout/collection-page", () => ({ CollectionPageState: () => null }));
vi.mock("./feedback-scene-catalog", () => ({ useFeedbackSceneCatalog: () => ({}) }));
vi.mock("./feedback-handover", () => ({ openExperienceFeedbackHandover: vi.fn() }));
vi.mock("./feedback-create-dialog", () => ({ FeedbackCreateDialog: () => null }));
vi.mock("./feedback-detail-sheet", () => ({ FeedbackDetailSheet: () => null }));
vi.mock("./feedback-workflow-dialog", () => ({ FeedbackWorkflowDialog: () => null }));
vi.mock("./feedback-decline-confirm", () => ({ FeedbackDeclineConfirmDialog: () => null }));
vi.mock("@multica/ui/components/ui/number-flow", () => ({
  NumberFlow: ({ value }: { value: number }) => <span>{value}</span>,
}));
vi.mock("./feedback-list", () => ({
  ExperienceFeedbackList: ({ footer, submitterFilter }: { footer: ReactNode; submitterFilter?: { onChange: (next: string[]) => void } }) => (
    <div>
      <button onClick={() => submitterFilter?.onChange(["me"])}>pick-me-submitter</button>
      {footer}
    </div>
  ),
}));
vi.mock("../common/table-pager", () => ({
  TablePager: ({ total }: { total: number }) => <span>Total {total}</span>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.searchParams = new URLSearchParams();
  nav.replaceSearch.mockReset();
});

function renderHub(search = "", summaryOverrides: Record<string, unknown> = {}) {
  nav.searchParams = new URLSearchParams(search);
  const requests: URLSearchParams[] = [];
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    paths.push(pathname);
    if (pathname.endsWith("/summary")) {
      return Response.json({
        all: 40,
        accepted_bucket: 10,
        closed_bucket: 7,
        pending_for_admin: 0,
        needs_verify_for_reporter: 0,
        ...summaryOverrides,
      });
    }
    if (pathname.endsWith("/members")) {
      return Response.json([{ id: "m1", workspace_id: "ws", user_id: "u1", role: "member", name: "张三", email: "z@example.test", created_at: "" }]);
    }
    if (pathname.endsWith("/experience-feedback/reporters")) {
      return Response.json({ items: [{ id: "u1", name: "张三" }, { id: "u9", name: "李四" }] });
    }
    if (pathname.endsWith("/agents")) {
      return Response.json([{ id: "a1", name: "小明", archived_at: "2026-01-01T00:00:00Z" }]);
    }
    if (pathname.endsWith("/issue-statuses")) {
      return Response.json({
        statuses: [
          { id: "s1", workspace_id: "ws", key: "in_progress", name: "In Progress", category: "started", color: "#000", position: 1, created_at: "", updated_at: "" },
          { id: "s2", workspace_id: "ws", key: "done", name: "Done", category: "done", color: "#000", position: 2, created_at: "", updated_at: "" },
        ],
      });
    }
    requests.push(searchParams);
    return Response.json({ items: [], total: 40 });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(<QueryClientProvider client={client}><FeedbackHubPage /></QueryClientProvider>, { locale: "zh-Hans" });
  return { last: () => Object.fromEntries(requests.at(-1) ?? []), paths };
}

describe("Feedback hub filter model", () => {
  it("restores filters from the URL on first load", async () => {
    const { last } = renderHub("submitter=me&assignee=unassigned&status=pending&type=problem&q=crash&from=2026-12-01&to=2026-12-18&link_status=done,in_review");
    await waitFor(() =>
      expect(last()).toMatchObject({
        submitter_ids: "me",
        assignee_ids: "unassigned",
        statuses: "pending",
        type_key: "problem",
        q: "crash",
        created_from: "2026-11-30T16:00:00.000Z",
        created_to: "2026-12-18T16:00:00.000Z",
        linked_issue_statuses: "done,in_review",
      }),
    );
  });

  it("keeps plain days in the URL and the filter chip", async () => {
    renderHub("from=2026-12-01&to=2026-12-18");
    expect(await screen.findByText(/2026-12-01.*2026-12-18/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "pick-me-submitter" }));
    await waitFor(() => {
      const params = nav.replaceSearch.mock.calls.at(-1)?.[0] as URLSearchParams;
      expect([params.get("from"), params.get("to")]).toEqual(["2026-12-01", "2026-12-18"]);
    });
  });

  it("writes active filters into the URL", async () => {
    renderHub();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "pick-me-submitter" }));
    await waitFor(() => {
      const params = nav.replaceSearch.mock.calls.at(-1)?.[0] as URLSearchParams;
      expect(params.get("submitter")).toBe("me");
    });
  });

  it("opens the advanced filter popover anchored to the filter button and applies a combination", async () => {
    const { last } = renderHub();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "高级筛选" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByText("问题单"));
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(last()).toMatchObject({ type_key: "problem" }));
  });

  it("names status choices like the list's status pills", async () => {
    const { last } = renderHub();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "高级筛选" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByText("已拒绝")).toBeNull();
    fireEvent.click(dialog.getByText("未接纳"));
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(last()).toMatchObject({ statuses: "declined" }));
  });

  it("finds a submitter and a handler by pinyin, and offers no agents as handlers", async () => {
    const { last, paths } = renderHub();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "高级筛选" }));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.change(sheet.getByLabelText("搜索提交人"), { target: { value: "zhangsan" } });
    fireEvent.change(sheet.getByLabelText("搜索处理人"), { target: { value: "xiaoming" } });
    // Only the submitter list has matches: 小明 is an agent.
    fireEvent.click(await sheet.findByText("张三"));
    expect(sheet.queryByText("小明")).toBeNull();
    fireEvent.change(sheet.getByLabelText("搜索处理人"), { target: { value: "zhangsan" } });
    await waitFor(() => expect(sheet.getAllByText("张三")).toHaveLength(2));
    fireEvent.click(sheet.getAllByText("张三")[1]!);
    fireEvent.click(sheet.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(last()).toMatchObject({ submitter_ids: "u1", assignee_ids: "u1" }));
    expect(paths.some((path) => path.endsWith("/agents"))).toBe(false);
  });

  it("names the chip of a reporter from another workspace", async () => {
    const { last } = renderHub("submitter=u9");
    await waitFor(() => expect(last().submitter_ids).toBe("u9"));
    expect(await screen.findByText(/李四/)).toBeInTheDocument();
    expect(screen.queryByText(/u9/)).toBeNull();
  });

  it("lists reporters from other workspaces as submitter choices", async () => {
    renderHub();
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "高级筛选" }));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.change(sheet.getByLabelText("搜索提交人"), { target: { value: "李" } });
    expect(await sheet.findByText("李四")).toBeInTheDocument();
    // A reporter who is also a member is listed once among the submitters;
    // the other 张三 is the handler choice.
    fireEvent.change(sheet.getByLabelText("搜索提交人"), { target: { value: "张" } });
    await waitFor(() => expect(sheet.getAllByText("张三")).toHaveLength(2));
  });

  it("keeps only the latest choice when a personal view and a column target the same person field", async () => {
    const { last } = renderHub("submitter=u1&assignee=a1");
    await waitFor(() => expect(last().submitter_ids).toBe("u1"));
    await userEvent.click(screen.getByRole("combobox", { name: "只看" }));
    await userEvent.click(await screen.findByRole("option", { name: "我提交的" }));
    await waitFor(() => expect(last()).toMatchObject({ view: "mine_submitted", assignee_ids: "a1" }));
    expect(last()).not.toHaveProperty("submitter_ids");
    fireEvent.click(screen.getByRole("button", { name: "pick-me-submitter" }));
    await waitFor(() => expect(last()).toMatchObject({ submitter_ids: "me", assignee_ids: "a1" }));
    expect(last()).not.toHaveProperty("view");
  });

  it("filters by linked task status from the advanced filter without touching the feedback status filter", async () => {
    const { last } = renderHub("status=closed");
    await waitFor(() => expect(last().statuses).toBe("closed"));
    fireEvent.click(screen.getByRole("button", { name: /高级筛选/ }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(await dialog.findByText("Done"));
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() =>
      expect(last()).toMatchObject({ statuses: "closed", linked_issue_statuses: "done" }),
    );
    expect(screen.getByRole("button", { name: /移除筛选：关联任务状态/ })).toBeInTheDocument();
  });

  it("clears every filter from the active filter chips", async () => {
    const { last } = renderHub("submitter=me&type=problem");
    await waitFor(() => expect(last().submitter_ids).toBe("me"));
    fireEvent.click(screen.getByRole("button", { name: "清空全部" }));
    await waitFor(() => {
      expect(last()).not.toHaveProperty("submitter_ids");
      expect(last()).not.toHaveProperty("type_key");
    });
  });

  it("labels the workspace filter with the same wording as the rest of the app", async () => {
    const { last } = renderHub("", {
      sources: [
        { workspace_id: "ws-inteplm", name: "IntePLM-v20产品", slug: "inteplm-v20", count: 5 },
        { workspace_id: "ws-hub", name: "Vertex-AI", slug: "vertex-ai", count: 45 },
      ],
    });
    const trigger = await screen.findByRole("combobox", { name: "工作区" });
    expect(screen.queryByRole("combobox", { name: "来源" })).toBeNull();
    expect(trigger).toHaveTextContent("全部");
    await userEvent.click(trigger);
    const option = await screen.findByRole("option", { name: "IntePLM-v20产品 (5)" });
    expect(option).toBeInTheDocument();
    const panel = option.closest("[data-slot='select-content']");
    expect(panel?.className).toContain("w-max");
    expect(panel?.className).toContain("max-w-(--available-width)");
    await userEvent.click(option);
    await waitFor(() => expect(last().source_workspace_id).toBe("ws-inteplm"));
    expect(await screen.findByRole("button", { name: "移除筛选：工作区：IntePLM-v20产品 (5)" })).toBeInTheDocument();
    expect(screen.queryByText(/来源：/)).toBeNull();
  });

  it("names the workspace section of the advanced filter", async () => {
    renderHub("", {
      sources: [{ workspace_id: "ws-inteplm", name: "IntePLM-v20产品", slug: "inteplm-v20", count: 5 }],
    });
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "高级筛选" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("工作区")).toBeInTheDocument();
    expect(dialog.queryByText("来源")).toBeNull();
  });

  it("lets the advanced filter select 全部 for the workspace", async () => {
    const { last } = renderHub("source=ws-inteplm", {
      sources: [
        { workspace_id: "ws-inteplm", name: "IntePLM-v20产品", slug: "inteplm-v20", count: 5 },
        { workspace_id: "ws-other", name: "Another", slug: "another", count: 2 },
      ],
    });
    await waitFor(() => expect(last().source_workspace_id).toBe("ws-inteplm"));
    fireEvent.click(screen.getByRole("button", { name: /高级筛选/ }));
    const dialog = within(await screen.findByRole("dialog"));
    const workspaceSection = dialog.getByText("工作区").closest("section")!;
    const allLabel = within(workspaceSection).getByText("全部").closest("label")!;
    expect(allLabel.querySelector('[role="checkbox"]')).toHaveAttribute("data-unchecked");
    fireEvent.click(allLabel);
    expect(allLabel.querySelector('[role="checkbox"]')).not.toHaveAttribute("data-unchecked");
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(last()).not.toHaveProperty("source_workspace_id"));
  });

  it("keeps 全部 checked in the advanced workspace filter when no workspace is picked", async () => {
    renderHub("", {
      sources: [{ workspace_id: "ws-inteplm", name: "IntePLM-v20产品", slug: "inteplm-v20", count: 5 }],
    });
    await screen.findByText("Total 40");
    fireEvent.click(screen.getByRole("button", { name: "高级筛选" }));
    const dialog = within(await screen.findByRole("dialog"));
    const workspaceSection = dialog.getByText("工作区").closest("section")!;
    const allLabel = within(workspaceSection).getByText("全部").closest("label")!;
    expect(allLabel.querySelector('[role="checkbox"]')).not.toHaveAttribute("data-unchecked");
    fireEvent.click(allLabel);
    expect(allLabel.querySelector('[role="checkbox"]')).not.toHaveAttribute("data-unchecked");
  });
});
