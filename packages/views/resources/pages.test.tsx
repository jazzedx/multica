import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { api } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider } from "../navigation";
import { RepositoriesPage, RepositoryActivityPage } from "./repositories";
import { ServerDetailPage } from "./servers";
vi.mock("@multica/core/api", () => ({
  api: { request: vi.fn(), listWorkspaceRelays: vi.fn() },
}));
const access = vi.hoisted(() => ({ role: "member" }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => access }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("../common/use-viewing-timezone", () => ({
  useViewingTimezone: () => "UTC",
}));
vi.mock("../i18n/use-locale", () => ({ useLocale: () => "en" }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    settings: () => "/acme/settings",
    repositories: () => "/acme/repositories",
    repositoryDetail: () => "/acme/repositories/repo",
    servers: () => "/acme/servers",
  }),
}));
vi.mock("../layout/page-header", () => ({
  PAGE_RAIL: "",
  PAGE_GUTTER: "",
  PageHeader: ({ children }: { children: ReactNode }) => children,
}));
function Page({ url, children }: { url: string; children: ReactNode }) {
  const [path, setPath] = useState(url);
  const loc = new URL(path, "http://localhost");
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <NavigationProvider
        value={{
          push: setPath,
          replace: setPath,
          back: () => {},
          getShareableUrl: (p) => p,
          pathname: loc.pathname,
          searchParams: loc.searchParams,
          hash: "",
        }}
      >
        {children}
      </NavigationProvider>
    </QueryClientProvider>
  );
}
describe("workspace resource details", () => {
  it("keeps merge requests out of commit totals and separates upstream commits across repositories", async () => {
    const repositories = ["alpha", "beta"].map((id) => ({
      id,
      name: id,
      status: "ready",
      provider: "gitea",
    }));
    vi.spyOn(api, "request").mockImplementation(async (path) => {
      if (path.endsWith("/repository-activity")) return { repositories };
      const first = path.includes("/alpha?");
      const summary = {
        commits: first ? 18 : 19,
        merges: 4,
        commit_additions: first ? 1200 : 34,
        commit_deletions: 0,
        merge_additions: 10000,
        merge_deletions: 2000,
      };
      return {
        summary,
        contributors: [],
        authors: [
          {
            name: "Contributor",
            kind: "author",
            commits: summary.commits,
            upstream_commits: first ? 8 : 3,
            additions: 1,
            deletions: 0,
            merge_additions: 0,
            merge_deletions: 0,
          },
        ],
        buckets: [{ ...summary, date: new Date().toISOString().slice(0, 10) }],
        commits: [],
        merges: [],
        page: 1,
        per_page: 30,
        has_more: false,
      };
    });
    renderWithI18n(
      <Page url="/acme/repositories?days=1">
        <RepositoriesPage />
      </Page>,
    );
    await screen.findByText("1,234");
    expect(screen.getByText("Team commits · 26")).toBeInTheDocument();
    expect(screen.getByText("Upstream commits · 11")).toBeInTheDocument();
    for (const [label, value] of [
      ["Commit count", "37"],
      ["Lines added", "1,234"],
      ["Lines deleted", "0"],
    ] as const) {
      const card = screen.getByText(label, { selector: "dt" }).parentElement;
      expect(card?.querySelector("dd")).toHaveTextContent(value);
    }
    expect(
      screen.getByRole("heading", { name: "Activity trend" }),
    ).toBeInTheDocument();
    for (const mode of ["Line changes", "Event counts"]) {
      const button = screen.getByRole("button", { name: mode });
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
    }
  });
  it("requests one file patch at a time and retains the overview filters on return", async () => {
    const files = [
      { id: "one", path: "a.txt", status: "modified" },
      { id: "two", path: "b.txt", status: "modified" },
    ];
    const request = vi
      .spyOn(api, "request")
      .mockImplementation(async (path) => {
        if (path.includes("/files/")) {
          const file = files.find((f) => path.endsWith(f.id))!;
          return { file, patch: `@@ -1 +1 @@\n-old\n+${file.path} changed` };
        }
        return {
          commit: {
            sha: "sha",
            subject: "Update",
            author: "Author",
            committed_at: "2026-11-01T00:00:00Z",
            attribution: "unattributed",
          },
          page: 1,
          per_page: 30,
          has_more: false,
          files,
        };
      });
    renderWithI18n(
      <Page url="/acme/repositories/repo/activity/sha?origin=list&days=3&type=commit&focus=ref">
        <RepositoryActivityPage repositoryId="repo" activityId="sha" />
      </Page>,
    );
    await screen.findByText("+a.txt changed");
    expect(
      request.mock.calls.some(([path]) => path.endsWith("/files/two")),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "b.txt" }));
    await screen.findByText("+b.txt changed");
    expect(screen.getByRole("link", { name: "Code activity" })).toHaveAttribute(
      "href",
      "/acme/repositories?days=3&type=commit&focus=ref",
    );
  });
  it.each(["member", "admin"])("limits server relay details by role (%s) even when its sample fails", async (role) => {
    access.role = role;
    vi.mocked(api.listWorkspaceRelays).mockClear();
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({
      can_manage: role === "admin",
      relays: [
        {
          id: "r1",
          name: "Workshop",
          status: "offline",
          platform: null,
          last_seen_at: null,
        },
      ],
    });
    vi.mocked(api.request).mockImplementation(async (path) => {
      if (path.endsWith("/sample")) throw new Error("unavailable");
      return {
        id: "s",
        name: "Build",
        protocol: "ssh",
        host: "host",
        port: 22,
        relay_id: "r1",
      };
    });
    renderWithI18n(
      <Page url="/acme/servers/s">
        <ServerDetailPage connectionId="s" />
      </Page>,
    );
    if (role === "admin") {
      expect(await screen.findByText(/Workshop · Offline/)).toBeVisible();
    } else {
      expect(await screen.findByText(/host · SSH/)).toBeVisible();
      expect(screen.queryByText(/Workshop|r1/)).toBeNull();
      expect(api.listWorkspaceRelays).not.toHaveBeenCalled();
    }
  });
  it("displays load independently of CPU and distinguishes unsampled services from a known empty port list", async () => {
    vi.spyOn(api, "request").mockImplementation(async (path) =>
      path.endsWith("/sample")
        ? {
            status: "partial",
            load_average: { one: 0, five: 1.5, fifteen: 3 },
            services_available: false,
            services: [
              {
                name: "Retained",
                state: "active",
                health: "unknown",
                ports: [],
              },
            ],
            ports_available: true,
          }
        : { id: "s", name: "Build", protocol: "ssh", host: "host", port: 22 },
    );
    renderWithI18n(
      <Page url="/acme/servers/s">
        <ServerDetailPage connectionId="s" />
      </Page>,
    );
    await screen.findByText("0 / 1.5 / 3");
    expect(screen.getByText("1 / 5 / 15 minutes")).toBeInTheDocument();
    expect(screen.getByText("No listening ports found.")).toBeInTheDocument();
    expect(screen.queryByText("Retained")).not.toBeInTheDocument();
    expect(screen.queryByText("No services found.")).not.toBeInTheDocument();
  });
});
