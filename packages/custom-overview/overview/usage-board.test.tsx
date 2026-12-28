// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "@multica/views/navigation";
import { UsageBoard } from "./usage-board";

const ISSUE_ON_PAGE_TWO = "9f6c1a2e-0000-4000-8000-000000000021";

const apiMock = vi.hoisted(() => ({
  listIssues: vi.fn(),
  getIssue: vi.fn(),
  listTasksByIssue: vi.fn().mockResolvedValue([]),
}));

vi.mock("@multica/core/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/api")>();
  // Every other endpoint the board reads answers empty.
  const api = new Proxy(apiMock as Record<string, unknown>, {
    get: (target, key: string) =>
      key in target ? target[key] : () => Promise.resolve([]),
  });
  return { ...actual, api };
});
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});
vi.mock("@multica/core/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/auth")>();
  const state = { user: { id: "viewer-1", timezone: "UTC" } };
  return {
    ...actual,
    useAuthStore: (select: (s: typeof state) => unknown) => select(state),
  };
});

const localeDir = join(dirname(fileURLToPath(import.meta.url)), "../../views/locales/en");
const resources = {
  en: Object.fromEntries(
    readdirSync(localeDir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(localeDir, name), "utf8"))]),
  ),
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function issue(n: number, id = `issue-${n}`) {
  return { id, identifier: `ACME-${n}`, title: `Task ${n}`, project_id: "p1", status: "todo" };
}

function renderBoard(search: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en" resources={resources}>
        <NavigationProvider
          value={{
            push: vi.fn(),
            replace: vi.fn(),
            back: vi.fn(),
            getShareableUrl: (path) => path,
            pathname: "/acme/overview",
            searchParams: new URLSearchParams(search),
            hash: "",
          }}
        >
          <UsageBoard wsId="ws-1" agents={[]} squads={[]} />
        </NavigationProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("usage board detail table", () => {
  it("shows the run time column as an average with the total below it", async () => {
    (apiMock as Record<string, unknown>).getDashboardAgentRunTime = vi.fn().mockResolvedValue([
      { agent_id: "agent-1", total_seconds: 8830, task_count: 10, failed_count: 1, cancelled_count: 0 },
    ]);
    (apiMock as Record<string, unknown>).getDashboardUsageByAgent = vi.fn().mockResolvedValue([
      { agent_id: "agent-1", provider: "anthropic", model: "claude", input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, task_count: 10 },
    ]);

    renderBoard("");

    expect(await screen.findByRole("columnheader", { name: "Avg run time" })).toBeTruthy();
    expect((await screen.findAllByText("14m 43s")).length).toBeGreaterThan(0);
    expect(await screen.findByText("Total 2h 27m")).toBeTruthy();
  });
});

describe("usage board by-person breakdown", () => {
  it("shows each person's model distribution with proportional shares", async () => {
    (apiMock as Record<string, unknown>).getDashboardUsageByPerson = vi.fn().mockResolvedValue([
      {
        user_id: "u1", user_name: "Alice", total_seconds: 60, task_count: 4, failed_count: 1, cancelled_count: 0,
        models: [
          { provider: "anthropic", model: "claude-opus-5-5", input_tokens: 600, output_tokens: 40, cache_read_tokens: 20, cache_write_tokens: 10 },
          { provider: "anthropic", model: "glm-5.3-flash", input_tokens: 200, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
        ],
      },
      {
        user_id: "", user_name: "", total_seconds: 10, task_count: 1, failed_count: 0, cancelled_count: 0,
        models: [{ provider: "anthropic", model: "claude-opus-5-5", input_tokens: 100, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }],
      },
    ]);

    renderBoard("usage_by=person");

    expect(await screen.findByRole("columnheader", { name: /Model mix/ })).toBeTruthy();
    for (const name of ["Input", "Output", "Cache read", "Cache write", "Avg run time"]) {
      expect(screen.getByRole("columnheader", { name })).toBeTruthy();
    }
    const row = await screen.findByTestId("person-row-u1");
    expect(row.textContent).toContain("Alice");
    expect(row.textContent).toContain("4");
    // Input, output, cache read, cache write and the average run time.
    expect(within(row).getByText("800")).toBeTruthy();
    expect(within(row).getByText("40")).toBeTruthy();
    expect(within(row).getByText("20")).toBeTruthy();
    expect(within(row).getByText("10")).toBeTruthy();
    expect(within(row).getByText("15s")).toBeTruthy();
    const mix = within(row).getByTestId("person-model-distribution");
    const opus = within(mix).getByTestId("person-model-anthropic\u0000claude-opus-5-5");
    const glm = within(mix).getByTestId("person-model-anthropic\u0000glm-5.3-flash");
    expect(opus.getAttribute("data-share")).toBe("77");
    expect(opus.textContent).toContain("77%");
    expect(glm.getAttribute("data-share")).toBe("23");
    const bar = opus.querySelector("[aria-hidden='true'] > span") as HTMLElement;
    expect(bar.style.width).toBe("77%");
    expect((await screen.findByTestId("person-row-__unattributed__")).textContent).toContain("Unattributed");
    expect(apiMock).toBeTruthy();
  });
});

describe("usage board task level", () => {
  it("resolves a linked task that is not on the first issue page", async () => {
    // Page 0 holds the first 20 issues; the linked one is on page 1.
    apiMock.listIssues.mockResolvedValue({
      issues: Array.from({ length: 20 }, (_, i) => issue(i + 1)),
      total: 25,
    });
    apiMock.getIssue.mockResolvedValue(issue(21, ISSUE_ON_PAGE_TWO));

    renderBoard(`usage_project=p1&usage_issue=${ISSUE_ON_PAGE_TWO}`);

    expect(await screen.findByText("ACME-21")).toBeTruthy();
    const link = await screen.findByRole("link", { name: /Open task/ });
    expect(link.getAttribute("href")).toBe("/acme/issues/ACME-21");
    // The issue read is pinned to the workspace it was asked from.
    expect(apiMock.getIssue).toHaveBeenCalledWith(ISSUE_ON_PAGE_TWO, {
      workspace: { workspaceId: "ws-1" },
    });
    expect(screen.queryByText(ISSUE_ON_PAGE_TWO.slice(0, 8))).toBeNull();
  });

  it("shows a task label instead of a raw id while the task is unknown", async () => {
    apiMock.listIssues.mockResolvedValue({ issues: [], total: 0 });
    apiMock.getIssue.mockReturnValue(new Promise(() => {}));

    renderBoard(`usage_project=p1&usage_issue=${ISSUE_ON_PAGE_TWO}`);

    expect(await screen.findByText("Task")).toBeTruthy();
    expect(screen.queryByText(ISSUE_ON_PAGE_TWO.slice(0, 8))).toBeNull();
  });
});

describe("usage board run stages", () => {
  const run = {
    id: "run-00000001", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", status: "completed", priority: 0,
    created_at: "2026-01-01T10:00:00Z", dispatched_at: "2026-01-01T10:00:05Z",
    started_at: "2026-01-01T10:00:35Z", completed_at: "2026-01-01T10:02:00Z", result: null, error: null,
  };

  async function openStages(task: object) {
    apiMock.listIssues.mockResolvedValue({ issues: [issue(1)], total: 1 });
    apiMock.listTasksByIssue.mockResolvedValue([task]);
    renderBoard("usage_project=p1&usage_issue=issue-1");
    fireEvent.click(await screen.findByRole("button", { name: "Stages" }));
    await screen.findByText("Stage breakdown · why · how to improve");
  }

  it("leaves the phase card out when the run reported no phases", async () => {
    await openStages(run);
    expect(screen.queryByTestId("phase-breakdown")).toBeNull();
    expect(screen.queryByText(/predates phase collection/)).toBeNull();
  });

  it("shows the phase card once a daemon reports phases", async () => {
    await openStages({
      ...run,
      phase_timings: [{ kind: "activity", phase: "prepare", phase_elapsed_ms: 4000, total_elapsed_ms: 4000 }],
    });
    expect(screen.getByTestId("phase-breakdown")).toBeTruthy();
    expect(screen.getByTestId("phase-row-prepare")).toBeTruthy();
  });

  it("calls the time between dispatch and start preparation", async () => {
    await openStages(run);
    expect(screen.getByText("Preparation")).toBeTruthy();
    expect(screen.queryByText(/Dispatch/)).toBeNull();
  });
});
