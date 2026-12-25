// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue } from "@multica/core/types";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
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

const issue = (id: string, parent: string | null) =>
  ({
    id,
    identifier: `ACME-${id}`,
    title: `Task ${id}`,
    status: "todo",
    priority: "none",
    parent_issue_id: parent,
    assignee_type: null,
    assignee_id: null,
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
  }) as unknown as Issue;

const adapter = {
  pathname: "/acme/overview",
  searchParams: new URLSearchParams(),
  push: () => {},
  replace: () => {},
  back: () => {},
  getShareableUrl: (path: string) => path,
} as unknown as NavigationAdapter;

describe("MissionControl", () => {
  afterEach(cleanup);

  it("names the graph and cards toggle and keeps its pressed state", () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <I18nProvider locale="en" resources={{ en: { overview } }}>
          <NavigationProvider value={adapter}>
            <MissionControl
              issues={[issue("1", null), issue("2", "1")]}
              agents={[]}
              squads={[]}
              memberships={{}}
              onlineAgentIds={new Set()}
            />
          </NavigationProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    const toggle = screen.getByRole("group", { name: "Task breakdown view" });
    const graph = within(toggle).getByRole("button", { name: "Graph" });
    expect(graph.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(toggle).getByRole("button", { name: "Task cards" }));
    expect(graph.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("graph")).toBeNull();
  });
});
