import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, it, expect, vi } from "vitest";
import { api } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import settingsEn from "../locales/en/settings.json";
import { NavigationProvider } from "../navigation";
import {
  RepositoriesPage,
  RepositoryActivityPage,
  RepositoryDetailPage,
} from "./repositories";
import { RangePicker } from "./repository-activity";
import { ServerDetailPage, ServersPage } from "./servers";
vi.mock("@multica/core/api", () => ({
  api: { request: vi.fn(), listWorkspaceRelays: vi.fn(), listWorkspaceRelayChoices: vi.fn() },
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
    serverDetail: (id: string) => `/acme/servers/${id}`,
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
        refreshed_at: "2026-12-25T02:00:00Z",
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
    expect(screen.getByText(/Refreshed at/)).toBeInTheDocument();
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
    vi.mocked(api.listWorkspaceRelayChoices).mockClear();
    vi.mocked(api.listWorkspaceRelayChoices).mockResolvedValue({
      relays: [
        {
          id: "r1",
          name: "Workshop",
          status: "offline",
          paused: false,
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
      expect(api.listWorkspaceRelayChoices).not.toHaveBeenCalled();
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
describe("server inventory", () => {
  it("explains why a sample failed", async () => {
    vi.spyOn(api, "request").mockImplementation(async (path) =>
      path.endsWith("/sample")
        ? { status: "unavailable", sampled_at: new Date().toISOString(), reason: "relay_offline" }
        : { id: "s", name: "Build", protocol: "ssh", host: "host", port: 22 },
    );
    renderWithI18n(
      <Page url="/acme/servers/s">
        <ServerDetailPage connectionId="s" />
      </Page>,
    );
    expect(
      await screen.findByText(settingsEn.resources.reason_relay_offline),
    ).toBeInTheDocument();
  });
  it("reads stored samples from the list and requests only the servers without one", async () => {
    const now = new Date().toISOString();
    vi.mocked(api.request).mockClear();
    const request = vi.spyOn(api, "request").mockImplementation(async (path) => {
      if (path.includes("/servers?")) {
        expect(path).toContain("include_samples=true");
        return [
          {
            id: "a",
            name: "Alpha",
            protocol: "ssh",
            host: "alpha",
            port: 22,
            sample: { status: "available", sampled_at: now, cpu_percent: 20 },
          },
          { id: "b", name: "Beta", protocol: "ssh", host: "beta", port: 22 },
        ];
      }
      if (path.endsWith("/b/sample")) {
        return { status: "available", sampled_at: now, cpu_percent: 40 };
      }
      throw new Error(`unexpected ${path}`);
    });
    renderWithI18n(
      <Page url="/acme/servers">
        <ServersPage />
      </Page>,
    );
    expect(await screen.findByText("30%")).toBeInTheDocument();
    expect(screen.getByText("Based on 2/2 servers")).toBeInTheDocument();
    const samplePaths = request.mock.calls
      .map(([path]) => path)
      .filter((path) => path.endsWith("/sample"));
    expect(samplePaths).toEqual(["/api/workspaces/ws/servers/b/sample"]);
  });
});
describe("server inventory polling", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("keeps refreshing a sample the list cannot carry, but not one that failed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = new Date().toISOString();
    let cpu = 40;
    vi.mocked(api.request).mockClear();
    const request = vi.spyOn(api, "request").mockImplementation(async (path) => {
      if (path.includes("/servers?")) {
        return [
          { id: "b", name: "Beta", protocol: "ssh", host: "beta", port: 22 },
          { id: "c", name: "Gamma", protocol: "ssh", host: "gamma", port: 22 },
        ];
      }
      if (path.endsWith("/b/sample")) {
        return { status: "available", sampled_at: now, cpu_percent: cpu };
      }
      if (path.endsWith("/c/sample")) throw new Error("unavailable");
      throw new Error(`unexpected ${path}`);
    });
    const sampleCalls = (id: string) =>
      request.mock.calls.filter(([path]) => path.endsWith(`/${id}/sample`)).length;
    renderWithI18n(
      <Page url="/acme/servers">
        <ServersPage />
      </Page>,
    );
    expect(await screen.findByText("40%")).toBeInTheDocument();
    expect(sampleCalls("b")).toBe(1);
    expect(sampleCalls("c")).toBe(1);

    cpu = 70;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await screen.findByText("70%")).toBeInTheDocument();
    expect(sampleCalls("b")).toBe(2);
    expect(sampleCalls("c")).toBe(1);
  });
});
describe("first run of the resource list pages", () => {
  afterEach(() => {
    access.role = "member";
  });
  const noRepositories = () =>
    vi.spyOn(api, "request").mockImplementation(async (path) =>
      path.endsWith("/repository-activity") ? { repositories: [] } : [],
    );
  const noServers = () =>
    vi.spyOn(api, "request").mockImplementation(async () => []);

  it("introduces Code activity with its registry purpose under the header", async () => {
    noRepositories();
    renderWithI18n(
      <Page url="/acme/repositories">
        <RepositoriesPage />
      </Page>,
    );
    const intro = document.querySelector('[data-slot="page-intro"]');
    expect(intro).toHaveAttribute("data-feature", "boards_code_activity");
    expect(intro?.textContent).toBeTruthy();
    expect(intro).toHaveAttribute("title", intro?.textContent ?? "");
    await screen.findByText("No repositories connected yet");
  });

  it.each([
    ["Code activity", () => (noRepositories(), <RepositoriesPage />)],
    ["Servers", () => (noServers(), <ServersPage />)],
  ] as const)("names the %s list page once, in its header", async (name, page) => {
    renderWithI18n(<Page url="/acme/list">{page()}</Page>);
    await screen.findByText(/Ask a workspace owner or admin/);
    expect(screen.getAllByText(name, { exact: true })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(name);
  });

  it.each(["owner", "admin"])("sends an %s to Settings > Code", async (role) => {
    access.role = role;
    noRepositories();
    renderWithI18n(
      <Page url="/acme/repositories">
        <RepositoriesPage />
      </Page>,
    );
    const action = await screen.findByRole("link", { name: "Connect repositories" });
    expect(action).toHaveAttribute("href", "/acme/settings?tab=code&section=repositories");
    expect(screen.queryByText(/Ask a workspace owner or admin/)).toBeNull();
    // No pickers for a page with nothing to pick.
    expect(screen.queryByRole("combobox", { name: "Repository" })).toBeNull();
  });

  it("tells a member whom to ask instead of linking a settings tab", async () => {
    noRepositories();
    renderWithI18n(
      <Page url="/acme/repositories">
        <RepositoriesPage />
      </Page>,
    );
    expect(
      await screen.findByText(
        "Ask a workspace owner or admin to connect repositories in Settings.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Connect repositories" })).toBeNull();
  });

  it("sends an admin to Settings > Server connections", async () => {
    access.role = "admin";
    noServers();
    renderWithI18n(
      <Page url="/acme/servers">
        <ServersPage />
      </Page>,
    );
    expect(document.querySelector('[data-slot="page-intro"]')).toHaveAttribute(
      "data-feature",
      "boards_servers",
    );
    const action = await screen.findByRole("link", { name: "Add a server connection" });
    expect(action).toHaveAttribute("href", "/acme/settings?tab=servers");
    expect(screen.getByText("No servers connected yet")).toBeInTheDocument();
  });

  it("tells a member whom to ask about servers", async () => {
    noServers();
    renderWithI18n(
      <Page url="/acme/servers">
        <ServersPage />
      </Page>,
    );
    expect(
      await screen.findByText(
        "Ask a workspace owner or admin to add a server connection in Settings.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("a repository that is connected but not ready", () => {
  afterEach(() => {
    access.role = "member";
  });
  const unconfigured = () =>
    vi.spyOn(api, "request").mockImplementation(async (path) =>
      path.endsWith("/repository-activity")
        ? {
            repositories: [
              { id: "repo", name: "alpha", status: "unconfigured", provider: "gitea" },
            ],
          }
        : [],
    );

  it("tells a member whom to ask to finish its setup", async () => {
    unconfigured();
    renderWithI18n(
      <Page url="/acme/repositories/repo">
        <RepositoryDetailPage repositoryId="repo" />
      </Page>,
    );
    expect(
      await screen.findByText(
        "Ask a workspace owner or admin to finish setting up this repository in Settings.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: settingsEn.resources.code_settings })).toBeNull();
  });

  it("loads repository activity in batches and stacks contributions under the repository list", async () => {
    const repositories = Array.from({ length: 6 }, (_, i) => ({
      id: `repo-${i + 1}`,
      name: `repo-${i + 1}`,
      status: "ready",
      provider: "gitea",
    }));
    const settle: Array<() => void> = [];
    const requested: string[] = [];
    vi.spyOn(api, "request").mockImplementation((path) => {
      if (path.endsWith("/repository-activity")) {
        return Promise.resolve({ repositories });
      }
      const id = path.match(/repository-activity\/([^/?]+)/)?.[1] ?? "";
      requested.push(id);
      return new Promise((resolve) => {
        settle.push(() =>
          resolve({
            summary: {
              commits: 1,
              merges: 0,
              commit_additions: 1,
              commit_deletions: 0,
              merge_additions: 0,
              merge_deletions: 0,
            },
            contributors: [],
            authors: [],
            buckets: [],
            commits: [],
            merges: [],
            page: 1,
            per_page: 20,
            has_more: false,
          }),
        );
      });
    });
    renderWithI18n(
      <Page url="/acme/repositories?days=1">
        <RepositoriesPage />
      </Page>,
    );
    await waitFor(() => expect(requested).toHaveLength(4));
    expect(requested).toEqual(["repo-1", "repo-2", "repo-3", "repo-4"]);
    const reposHeading = screen.getByRole("heading", {
      name: settingsEn.resources.connected_repos,
    });
    const contributorsHeading = screen.getByRole("heading", {
      name: settingsEn.resources.contributors,
    });
    expect(
      reposHeading.compareDocumentPosition(contributorsHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    settle.splice(0).forEach((done) => done());
    await waitFor(() => expect(requested).toHaveLength(6));
    settle.splice(0).forEach((done) => done());
    await waitFor(() =>
      expect(screen.getAllByText("Commits 1 · Merges 0")).toHaveLength(6),
    );
  });

  it("gives an admin the code settings link instead", async () => {
    access.role = "admin";
    unconfigured();
    renderWithI18n(
      <Page url="/acme/repositories/repo">
        <RepositoryDetailPage repositoryId="repo" />
      </Page>,
    );
    const link = await screen.findByRole("link", { name: settingsEn.resources.code_settings });
    expect(link).toHaveAttribute("href", "/acme/settings?tab=code&section=repositories");
    expect(screen.queryByText(settingsEn.resources.unavailable_repo_member)).toBeNull();
  });
});

describe("period picker of the code activity pages", () => {
  it("switches the period from the shared list and offers dates for a custom one", async () => {
    const user = userEvent.setup();
    renderWithI18n(
      <Page url="/acme/repositories?days=30">
        <RangePicker />
      </Page>,
    );
    const period = screen.getByRole("combobox", { name: "Time range" });
    expect(period).toHaveTextContent("30 days");
    expect(screen.queryByLabelText("Start date")).toBeNull();
    await user.click(period);
    await user.click(await screen.findByRole("option", { name: "Custom range" }));
    expect(await screen.findByLabelText("Start date")).toBeInTheDocument();
    expect(period).toHaveTextContent("Custom range");
  });
});
