import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, it, expect, vi } from "vitest";
import { api } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import boardsEn from "../boards/locales/en.json";
import settingsEn from "../locales/en/settings.json";
import { NavigationProvider } from "../navigation";
import { RepositoryActivityPage, RepositoryDetailPage } from "./repositories";
import { RangePicker } from "./repository-activity";
import { ServerDetailPage } from "./servers";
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
    boards: () => "/acme/boards",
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
    expect(screen.getByRole("link", { name: boardsEn.nav.pipeline })).toHaveAttribute(
      "href",
      "/acme/boards?days=3&type=commit&view=pipeline",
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
      expect(await screen.findByText(/· Relay/)).toBeVisible();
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
  afterEach(() => {
    access.role = "member";
  });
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
