import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { renderWithI18n } from "../../test/i18n";
import en from "../../locales/en/projects.json";
import settings from "../../locales/en/settings.json";

const state = vi.hoisted(() => ({
  listVCSConnections: vi.fn(),
  gitLabGroupPage: vi.fn(),
}));

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    listVCSConnections: state.listVCSConnections,
    gitLabGroupPage: state.gitLabGroupPage,
  },
}));
vi.mock("@multica/core/permissions", async (original) => ({
  ...(await original<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: "member", member: null, isLoading: false }),
}));
vi.mock("@multica/core/paths", async (original) => ({
  ...(await original<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ settings: () => "/acme/settings" }),
}));
vi.mock("@multica/core/runtimes", async (original) => ({
  ...(await original<typeof import("@multica/core/runtimes")>()),
  runtimeListOptions: () => ({ queryKey: ["runtimes", "ws1"], queryFn: async () => [] }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { GitLabGroupDialog } from "./gitlab-group-dialog";

const strings = en.resources;

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <GitLabGroupDialog
        wsId="ws1"
        initial="https://gitlab.example.com/team"
        existing={[]}
        onImport={async () => new Set<string>()}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: strings.gitlab_group }));
}

beforeEach(() => {
  state.listVCSConnections.mockReset().mockResolvedValue({
    connections: [{ id: "c1", provider: "gitlab", instance_url: "https://gitlab.example.com" }],
  });
  state.gitLabGroupPage.mockReset();
});

describe("GitLabGroupDialog failure message", () => {
  // The link follows the response status, not the wording of the message.
  it.each([401, 403])("links to Connected accounts when GitLab refuses the token (%i)", async (status) => {
    state.gitLabGroupPage.mockRejectedValue(new ApiError("refused", status, "refused"));
    open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(strings.gitlab_auth);
    expect(screen.getByRole("link", { name: settings.identity.title })).toHaveAttribute(
      "href",
      "/acme/settings?tab=poisson-account",
    );
  });

  it("shows no link for any other failure", async () => {
    state.gitLabGroupPage.mockRejectedValue(new ApiError("boom", 500, "boom"));
    open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(strings.gitlab_unavailable);
    expect(screen.queryByRole("link", { name: settings.identity.title })).toBeNull();
  });

  it("drops the link when a later attempt fails for another reason", async () => {
    state.gitLabGroupPage.mockRejectedValueOnce(new ApiError("refused", 401, "refused"));
    open();
    expect(await screen.findByRole("link", { name: settings.identity.title })).toBeVisible();
    state.gitLabGroupPage.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: strings.gitlab_group }));
    expect(await screen.findByText(strings.gitlab_unavailable)).toBeVisible();
    expect(screen.queryByRole("link", { name: settings.identity.title })).toBeNull();
  });
});
