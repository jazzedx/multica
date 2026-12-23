// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console/git";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import { RUN_STATUS_LABEL } from "./model";
import {
  WORKSPACE_ENDPOINT,
  type WorkspaceEnvelopeAvailable,
  type WorkspaceWorkItem,
} from "./workspace-model";

vi.mock("@multica/views/navigation", () => ({
  AppLink: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const WS_COPY = CONSOLE_COPY.workspacePage;
const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));

const apiMock = vi.hoisted(() => ({
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: apiMock.request },
}));

function workItem(overrides: Partial<WorkspaceWorkItem>): WorkspaceWorkItem {
  return {
    id: "i1",
    identifier: "MULT-1",
    title: "修复登录问题",
    status: "in_progress",
    status_name: "",
    status_category: "started",
    priority: "high",
    assignee_type: "member",
    assignee_id: "u1",
    assignee_name: "XHB",
    project_id: "p1",
    project_title: "流水线定制",
    parent_id: null,
    parent_identifier: null,
    created_at: "2026-12-16T12:00:00.000Z",
    updated_at: "2026-12-21T11:00:00.000Z",
    url: "/pipeline/issues/MULT-1",
    ...overrides,
  };
}

function envelope(overrides: Partial<WorkspaceEnvelopeAvailable> = {}): WorkspaceEnvelopeAvailable {
  return {
    available: true,
    workspace: { id: "ws-1", name: "流水线定制", slug: "pipeline", issue_prefix: "MULT" },
    generated_at: "2026-12-21T12:00:00.000Z",
    metrics: {
      total: 3,
      projects: 2,
      in_progress: 1,
      done: 1,
      not_started: 1,
      closed: 0,
      updated_last_7d: 2,
      by_category: { unstarted: 1, started: 1, done: 1, closed: 0 },
    },
    projects: [
      {
        id: "p1",
        key: "p1",
        title: "流水线定制",
        total: 2,
        done: 1,
        in_progress: 1,
        not_started: 0,
        closed: 0,
        progress: 50,
      },
      {
        id: "p2",
        key: "p2",
        title: "线性研发流水线",
        total: 1,
        done: 0,
        in_progress: 0,
        not_started: 1,
        closed: 0,
        progress: 0,
      },
      {
        id: null,
        key: "unassigned",
        title: "未归属项目",
        total: 0,
        done: 0,
        in_progress: 0,
        not_started: 0,
        closed: 0,
        progress: 0,
      },
    ],
    list: {
      items: [
        workItem({}),
        workItem({
          id: "i2",
          identifier: "MULT-2",
          title: "需求评审",
          status: "done",
          status_category: "done",
          assignee_type: "agent",
          assignee_id: "a1",
          assignee_name: "DeveloperBot",
          project_id: "p2",
          project_title: "线性研发流水线",
          url: "/pipeline/issues/MULT-2",
        }),
        workItem({
          id: "i3",
          identifier: "MULT-3",
          title: "积压需求",
          status: "backlog",
          status_category: "unstarted",
          assignee_type: null,
          assignee_id: null,
          assignee_name: null,
          project_id: null,
          project_title: "未归属项目",
          parent_id: "i1",
          parent_identifier: "MULT-1",
          url: "/pipeline/issues/MULT-3",
        }),
      ],
      total: 3,
      page: 1,
      page_size: 25,
      total_pages: 1,
      has_more: false,
    },
    filters: { q: "", status: "all", project: "all", page: 1, page_size: 25 },
    total_all: 3,
    truncated: false,
    ...overrides,
  };
}

function workspaceUrls(): string[] {
  return apiMock.request.mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.startsWith(WORKSPACE_ENDPOINT));
}

function liveSnapshot() {
  if (!demoEnvelope.available) throw new Error("demo snapshot unavailable");
  const snapshot = demoEnvelope.snapshot;
  const firstRun = snapshot.runs[0];
  const firstNode = snapshot.nodes[0];
  if (!firstRun || !firstNode) throw new Error("demo run/node missing");
  return {
    available: true as const,
    snapshot: {
      ...snapshot,
      source: { ...snapshot.source, mode: "live" as const },
      runs: [
        {
          ...firstRun,
          id: "run-root-1",
          title: "登录问题整改",
          status: "waiting_confirmation" as const,
          status_reason: "等待人工签认",
          updated_at: "2026-12-21T13:00:00.000Z",
          root_issue: {
            ...firstRun.root_issue,
            id: "i1",
            identifier: "MULT-1",
            title: "修复登录问题",
          },
          node_ids: [],
        },
        {
          ...firstRun,
          id: "run-node-3",
          title: "需求评审流水线",
          status: "in_progress" as const,
          status_reason: "控制循环推进中",
          updated_at: "2026-12-21T12:30:00.000Z",
          root_issue: {
            ...firstRun.root_issue,
            id: "root-other",
            identifier: "MULT-999",
            title: "其他根工作项",
          },
          node_ids: ["node-3"],
        },
      ],
      nodes: [
        ...snapshot.nodes,
        {
          ...firstNode,
          id: "node-3",
          key: "node-3",
          identifier: "MULT-3",
          title: "积压需求",
          deps: [],
          fix_node_ids: [],
          fix_of: null,
          evidence_ids: [],
        },
      ],
    },
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PipelineConsolePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiMock.request.mockReset();
  apiMock.request.mockImplementation(async (url: unknown) => {
    const raw = String(url);
    if (raw.startsWith(WORKSPACE_ENDPOINT)) return envelope();
    return demoEnvelope;
  });
  window.history.replaceState(null, "", "/acme/cockpit/pipeline");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("workspace view", () => {
  it("shows real workspace metrics, projects and work items with links", async () => {
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();

    expect(await screen.findByRole("heading", { level: 1, name: WS_COPY.title })).toBeTruthy();
    expect(screen.getByText(WS_COPY.realDataNote)).toBeTruthy();
    expect(screen.getByText(WS_COPY.metricTotal)).toBeTruthy();
    expect(screen.getByText("项目 2 个")).toBeTruthy();
    expect(screen.getByText(WS_COPY.distributionTitle)).toBeTruthy();
    expect(screen.getByText(WS_COPY.listTitle)).toBeTruthy();
    expect(screen.queryByText(CONSOLE_COPY.demoBannerTitle)).toBeNull();

    const row = screen.getByRole("link", { name: WS_COPY.openIssueLabel("MULT-1") });
    expect(row.getAttribute("href")).toBe("/pipeline/issues/MULT-1");
    expect(screen.getByText("XHB")).toBeTruthy();
    expect(screen.getByText("DeveloperBot")).toBeTruthy();
    expect(screen.getByText("未分配")).toBeTruthy();
    expect(screen.getByText(WS_COPY.parentHint("MULT-1"))).toBeTruthy();
    expect(screen.getByText(WS_COPY.distributionProgress(1, 2))).toBeTruthy();

    const projectButton = screen.getByRole("button", { name: /线性研发流水线/ });
    expect(projectButton.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getAllByTitle(WS_COPY.pipelineUnknownHint)).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /查看运行/ })).toBeNull();
  });

  it("navigates from the sidebar and restores filters from the URL hash", async () => {
    renderPage();
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.navWorkspace }));
    await screen.findByRole("heading", { level: 1, name: WS_COPY.title });
    expect(window.location.hash).toBe("#view=workspace");
    expect(workspaceUrls().some((url) => url === WORKSPACE_ENDPOINT)).toBe(true);

    cleanup();
    apiMock.request.mockClear();
    window.history.replaceState(
      null,
      "",
      "/acme/cockpit/pipeline#view=workspace&q=MULT&status=done&project=p2&page=2",
    );
    renderPage();
    await screen.findByRole("heading", { level: 1, name: WS_COPY.title });
    await waitFor(() => {
      expect(
        workspaceUrls().some((url) =>
          url.includes("q=MULT") &&
          url.includes("status=done") &&
          url.includes("project=p2") &&
          url.includes("page=2"),
        ),
      ).toBe(true);
    });
    expect((screen.getByLabelText(WS_COPY.searchLabel) as HTMLInputElement).value).toBe("MULT");
    expect(screen.getByRole("combobox", { name: WS_COPY.projectFilterLabel })).toBeTruthy();
    expect(
      within(screen.getByRole("group", { name: WS_COPY.statusFilterLabel }))
        .getByRole("button", { name: /已完成/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("filters by project, status and debounced search, updating the hash", async () => {
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();
    await screen.findByRole("heading", { level: 1, name: WS_COPY.title });

    fireEvent.click(screen.getByRole("button", { name: /线性研发流水线/ }));
    await waitFor(() => {
      expect(workspaceUrls().some((url) => url.includes("project=p2"))).toBe(true);
    });
    expect(window.location.hash).toContain("project=p2");

    const statusGroup = screen.getByRole("group", { name: WS_COPY.statusFilterLabel });
    fireEvent.click(within(statusGroup).getByRole("button", { name: /已完成/ }));
    await waitFor(() => {
      expect(workspaceUrls().some((url) => url.includes("status=done"))).toBe(true);
    });
    expect(window.location.hash).toContain("status=done");
    expect(window.location.hash).toContain("project=p2");

    fireEvent.change(screen.getByLabelText(WS_COPY.searchLabel), {
      target: { value: "MULT-2" },
    });
    await waitFor(
      () => {
        expect(workspaceUrls().some((url) => url.includes("q=MULT-2"))).toBe(true);
      },
      { timeout: 2000 },
    );
    expect(window.location.hash).toContain("q=MULT-2");
  });

  it("pages through work items and disables boundary controls", async () => {
    const firstPageItems = Array.from({ length: 25 }, (_, index) =>
      workItem({
        id: `p1-${index}`,
        identifier: `MULT-${100 + index}`,
        title: `工作项 ${index}`,
        url: `/pipeline/issues/MULT-${100 + index}`,
      }),
    );
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (!raw.startsWith(WORKSPACE_ENDPOINT)) return demoEnvelope;
      const params = new URLSearchParams(raw.split("?")[1] ?? "");
      const page = Number(params.get("page") ?? 1);
      if (page === 2) {
        return envelope({
          list: {
            items: [workItem({ id: "p2-1", identifier: "MULT-201", title: "第二页工作项", url: "/pipeline/issues/MULT-201" })],
            total: 26,
            page: 2,
            page_size: 25,
            total_pages: 2,
            has_more: false,
          },
          filters: { q: "", status: "all", project: "all", page: 2, page_size: 25 },
        });
      }
      return envelope({
        metrics: { ...envelope().metrics, total: 26 },
        list: {
          items: firstPageItems,
          total: 26,
          page: 1,
          page_size: 25,
          total_pages: 2,
          has_more: true,
        },
      });
    });
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();
    await screen.findByRole("heading", { level: 1, name: WS_COPY.title });

    const prev = screen.getByRole("button", { name: WS_COPY.prevPage }) as HTMLButtonElement;
    const next = screen.getByRole("button", { name: WS_COPY.nextPage }) as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(screen.getByText(WS_COPY.pageNumber(1, 2))).toBeTruthy();

    fireEvent.click(next);
    await waitFor(() => {
      expect(workspaceUrls().some((url) => url.includes("page=2"))).toBe(true);
    });
    expect(await screen.findByText("第二页工作项")).toBeTruthy();
    expect(window.location.hash).toContain("page=2");
    expect((screen.getByRole("button", { name: WS_COPY.nextPage }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders a loading skeleton, then an explicit error with retry (no fabricated rows)", async () => {
    let rejectOnce = true;
    const pending: { reject: ((reason: unknown) => void) | null } = { reject: null };
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (!raw.startsWith(WORKSPACE_ENDPOINT)) return demoEnvelope;
      if (rejectOnce) {
        rejectOnce = false;
        return new Promise((_resolve, reject) => {
          pending.reject = reject;
        });
      }
      return envelope();
    });
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();

    expect(screen.getByText(WS_COPY.loading)).toBeTruthy();
    expect(screen.queryByText("MULT-1")).toBeNull();
    pending.reject?.(new Error("Multica API 暂不可用"));

    expect(await screen.findByText(WS_COPY.unavailableTitle)).toBeTruthy();
    expect(screen.getByText("Multica API 暂不可用")).toBeTruthy();
    expect(screen.queryByText(WS_COPY.listTitle)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: WS_COPY.retry }));
    expect(await screen.findByRole("heading", { level: 1, name: WS_COPY.title })).toBeTruthy();
    expect(screen.getByText("修复登录问题")).toBeTruthy();
  });

  it("shows explicit unavailable envelopes and empty states", async () => {
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (!raw.startsWith(WORKSPACE_ENDPOINT)) return demoEnvelope;
      return {
        available: false,
        code: "forbidden",
        message: "当前会话无权访问该工作区的工作项",
      };
    });
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();
    expect(await screen.findByText(WS_COPY.unavailableTitle)).toBeTruthy();
    expect(screen.getByText("当前会话无权访问该工作区的工作项")).toBeTruthy();
    expect(screen.getByText("forbidden")).toBeTruthy();

    cleanup();
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (!raw.startsWith(WORKSPACE_ENDPOINT)) return demoEnvelope;
      return envelope({
        metrics: {
          total: 0,
          projects: 2,
          in_progress: 0,
          done: 0,
          not_started: 0,
          closed: 0,
          updated_last_7d: 0,
          by_category: { unstarted: 0, started: 0, done: 0, closed: 0 },
        },
        list: { items: [], total: 0, page: 1, page_size: 25, total_pages: 0, has_more: false },
        total_all: 0,
      });
    });
    renderPage();
    expect(await screen.findByText(WS_COPY.emptyTitle)).toBeTruthy();
    expect(screen.getByText(WS_COPY.emptyHint)).toBeTruthy();

    cleanup();
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (!raw.startsWith(WORKSPACE_ENDPOINT)) return demoEnvelope;
      return envelope({
        list: { items: [], total: 0, page: 1, page_size: 25, total_pages: 0, has_more: false },
        total_all: 3,
      });
    });
    renderPage();
    expect(await screen.findByText(WS_COPY.emptyFilteredTitle)).toBeTruthy();
    expect(screen.getByText(WS_COPY.emptyFilteredHint)).toBeTruthy();
  });

  it("links work items to their live pipeline run and opens the run detail", async () => {
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (raw.startsWith(WORKSPACE_ENDPOINT)) return envelope();
      return liveSnapshot();
    });
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();
    await screen.findByRole("heading", { level: 1, name: WS_COPY.title });

    expect(screen.getAllByText(RUN_STATUS_LABEL.waiting_confirmation).length).toBeGreaterThan(0);
    expect(screen.getByTitle("登录问题整改")).toBeTruthy();
    expect(screen.getByText(WS_COPY.pipelineNoRun)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: WS_COPY.openRunLabel("登录问题整改") }));
    expect(await screen.findByRole("heading", { name: "登录问题整改" })).toBeTruthy();
    expect(window.location.hash).toContain("view=run");
    expect(window.location.hash).toContain("run=run-root-1");
  });

  it("deep-links a work item matched as a run node", async () => {
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (raw.startsWith(WORKSPACE_ENDPOINT)) return envelope();
      return liveSnapshot();
    });
    window.history.replaceState(null, "", "/acme/cockpit/pipeline#view=workspace");
    renderPage();
    await screen.findByRole("heading", { level: 1, name: WS_COPY.title });

    fireEvent.click(screen.getByRole("button", { name: WS_COPY.openRunLabel("需求评审流水线") }));
    expect(await screen.findByRole("heading", { name: "需求评审流水线" })).toBeTruthy();
    await waitFor(() => {
      expect(window.location.hash).toContain("run=run-node-3");
      expect(window.location.hash).toContain("node=node-3");
    });
  });
});
