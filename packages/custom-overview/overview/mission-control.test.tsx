// @vitest-environment jsdom
import { useMemo, useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue } from "@multica/core/types";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import overview from "../../views/locales/en/overview.json";
import { MissionControl } from "./mission-control";

vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));
vi.mock("@multica/views/issues/utils/status-label", () => ({
  useStatusLabel: () => (status: string) => status,
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});
vi.mock("./visual/mission-plot", () => ({ MissionPlot: () => <div data-testid="graph" /> }));

beforeAll(() => {
  // jsdom has no layout; give the plot a desktop size so nodes render.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const issue = (
  id: string,
  parent: string | null,
  title = `Task ${id}`,
  overrides: Partial<Issue> = {},
) =>
  ({
    id,
    number: Number(id),
    identifier: `ACME-${id}`,
    title,
    status: "todo",
    priority: "none",
    parent_issue_id: parent,
    assignee_type: null,
    assignee_id: null,
    position: Number(id),
    stage: null,
    blocked_by: [],
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
    ...overrides,
  }) as unknown as Issue;

function Harness({ issues }: { issues: Issue[] }) {
  const [params, setParams] = useState(() => new URLSearchParams());
  const adapter = useMemo<NavigationAdapter>(
    () =>
      ({
        pathname: "/acme/overview",
        searchParams: params,
        push: (path: string) => setParams(new URLSearchParams(path.split("?")[1] ?? "")),
        replace: (path: string) => setParams(new URLSearchParams(path.split("?")[1] ?? "")),
        back: () => {},
        getShareableUrl: (path: string) => path,
      }) as unknown as NavigationAdapter,
    [params],
  );
  return (
    <NavigationProvider value={adapter}>
      <MissionControl
        issues={issues}
        agents={[]}
        squads={[]}
        memberships={{}}
        onlineAgentIds={new Set()}
      />
    </NavigationProvider>
  );
}

function renderMission(issues: Issue[]) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <I18nProvider locale="en" resources={{ en: { overview } }}>
        <Harness issues={issues} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("MissionControl", () => {
  afterEach(cleanup);

  it("shows the workspace forest and opens a task's branch detail on click", () => {
    renderMission([
      issue("1", null, "Parent one"),
      issue("2", "1", "Child two"),
      issue("3", "2", "Grandchild three"),
      issue("4", null, "Standalone four"),
    ]);
    expect(screen.getByText("Task breakdown overview")).toBeTruthy();
    expect(screen.getByText("Breakdown overview", { selector: "h3" })).toBeTruthy();
    const frame = screen.getByRole("region", { name: "Task breakdown overview" });
    const child = within(frame).getByRole("button", { name: /ACME-2 · Child two/ });
    fireEvent.click(child);
    const detail = screen.getByRole("complementary", { name: "Task breakdown detail" });
    expect(within(detail).getByText("Child two")).toBeTruthy();
    expect(within(detail).getByText("Direct subtasks · 1")).toBeTruthy();
    expect(within(detail).getByRole("button", { name: /ACME-3/ })).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: /Back to overview/ }));
    expect(screen.getByRole("complementary", { name: "Breakdown overview" })).toBeTruthy();
  });

  it("switches between the breakdown overview and the single task flow", () => {
    renderMission([issue("1", null, "Parent one"), issue("2", "1", "Child two")]);
    const toggle = screen.getByRole("group", { name: "Task breakdown view" });
    const forest = within(toggle).getByRole("button", { name: "Breakdown overview" });
    expect(forest.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(toggle).getByRole("button", { name: "Single task flow" }));
    expect(forest.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("graph")).toBeTruthy();
    fireEvent.click(within(toggle).getByRole("button", { name: "Breakdown overview" }));
    expect(screen.queryByTestId("graph")).toBeNull();
  });

  it("filters the forest by owner from the distribution list", () => {
    renderMission([
      issue("1", null, "Parent one"),
      issue("2", "1", "Child two", { assignee_type: "agent", assignee_id: "a1" }),
      issue("3", null, "Standalone three"),
    ]);
    const aside = screen.getByRole("complementary", { name: "Breakdown overview" });
    const frame = screen.getByRole("region", { name: "Task breakdown overview" });
    const unassigned = within(aside).getByRole("button", { name: /Unassigned/ });
    fireEvent.click(unassigned);
    expect(unassigned.getAttribute("aria-pressed")).toBe("true");
    expect(within(frame).getByRole("button", { name: /ACME-2/ }).style.opacity).toBe("0.2");
    expect(within(frame).getByRole("button", { name: /ACME-1/ }).style.opacity).toBe("1");
  });
});
