import { act, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepositoryActivity } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import zhHans from "../locales/zh-Hans.json";
import { PipelineBoardView } from "./pipeline-board-view";

vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
import { repositoryLoadState } from "./pipeline-loading";

vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({ role: "member", isLoading: false }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ issue_prefix: "VTX" }),
  useWorkspacePaths: () => ({
    settings: () => "/acme/settings",
    boards: () => "/acme/boards",
    repositoryActivity: (repo: string, sha: string) => `/acme/repositories/${repo}/activity/${sha}`,
    repositoryDetail: (repo: string) => `/acme/repositories/${repo}`,
  }),
}));
vi.mock("../use-board-clock", () => ({ useBoardClock: () => ({ long: () => "" }) }));
vi.mock("./pipeline-filters", () => ({
  usePipelineFilters: () => ({
    calendar: { timeZone: "UTC" },
    range: { since: "2026-12-01T00:00:00Z", until: "2026-12-08T00:00:00Z" },
    repositoryId: null,
    originFilter: "all",
    author: null,
    page: 1,
    perPage: 20,
    commitPage: 1,
    period: "7",
    update: vi.fn(),
  }),
}));

type Answer = { resolve: (data: unknown) => void; reject: (error: Error) => void };
const answers = vi.hoisted(() => new Map<string, Answer>());
vi.mock("@multica/core/collaboration", () => ({
  collaborationOptions: () => ({ queryKey: ["collaboration"], queryFn: () => new Promise(() => {}) }),
}));
vi.mock("@multica/core/resources", async (original) => ({
  ...(await original<typeof import("@multica/core/resources")>()),
  repositoryListOptions: () => ({
    queryKey: ["repositories"],
    queryFn: async () => ({
      repositories: ["api", "relay", "web"].map((name) => ({
        id: name,
        name,
        status: "ready",
        provider: "gitea",
      })),
    }),
  }),
  activityWindowOptions: (_ws: string, id: string) => ({
    queryKey: ["window", id],
    queryFn: () => new Promise((resolve, reject) => answers.set(id, { resolve, reject })),
  }),
  buildDeploymentsOptions: () => ({
    queryKey: ["builds"],
    queryFn: async () => ({ build_deployments: [], duration_stats: null }),
  }),
}));

const zero = { scope: 0, multica: 0, multica_inferred: 0, ai_outside: 0, other: 0 };
const totals = {
  commits: 0,
  merges: 0,
  upstream_commits: 0,
  commit_additions: 0,
  commit_deletions: 0,
  merge_additions: 0,
  merge_deletions: 0,
};

function activity(subject?: string): RepositoryActivity {
  const commits = subject
    ? [
        {
          sha: subject.padEnd(40, "0"),
          subject,
          author: "Ada",
          committed_at: "2026-12-02T10:00:00Z",
          origin: "other",
          merge: false,
          upstream: false,
        },
      ]
    : [];
  const origin = { ...zero, scope: commits.length, other: commits.length };
  return {
    summary: { ...totals, commits: commits.length },
    origin,
    buckets: [],
    authors: [],
    contributors: [],
    commits,
    merges: [],
    open_merges: [],
    partial: false,
  } as unknown as RepositoryActivity;
}

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  client.clear();
  answers.clear();
});

async function renderBoard(locale: "en" | "zh-Hans" = "en") {
  const onHeaderSync = vi.fn();
  renderWithI18n(
    <QueryClientProvider client={client}>
      <PipelineBoardView onHeaderSync={onHeaderSync} />
    </QueryClientProvider>,
    { locale },
  );
  await waitFor(() => expect(answers.size).toBe(3));
  return onHeaderSync;
}

const answer = (id: string, data: unknown) => act(async () => answers.get(id)!.resolve(data));

describe("PipelineBoardView while repositories are loading", () => {
  it("keeps the skeleton until one repository answers", async () => {
    await renderBoard();
    expect(screen.queryByText(en.pipeline.cicd_title)).toBeNull();
    await act(async () => answers.get("web")!.reject(new Error("down")));
    expect(screen.queryByText(en.pipeline.cicd_title)).toBeNull();
  });

  it("shows what has loaded, says how much, and claims nothing final", async () => {
    const onHeaderSync = await renderBoard();
    await answer("api", activity("first"));

    expect(await screen.findByText("first")).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.cicd_title)).toBeInTheDocument();
    expect(screen.getByText(/^1 of 3 repositories loaded/)).toBeInTheDocument();
    // Still loading is not truncated, and a zero share is not a result yet.
    expect(screen.queryByText(en.truncated)).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.queryByText(en.pipeline.merged_empty)).toBeNull();
    expect(screen.queryByText(en.pipeline.daily_empty)).toBeNull();
    expect(onHeaderSync.mock.calls.every(([state]) => state === null)).toBe(true);

    await answer("relay", activity());
    expect(await screen.findByText(/^2 of 3 repositories loaded/)).toBeInTheDocument();
    await answer("web", activity("second"));

    await waitFor(() => expect(screen.queryByText(/repositories loaded/)).toBeNull());
    expect(screen.getByText("second")).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.merged_empty)).toBeInTheDocument();
    expect(screen.queryByText(en.truncated)).toBeNull();
    expect(onHeaderSync).toHaveBeenLastCalledWith(expect.objectContaining({ autoRefresh: true }));
  });

  it("does not say there are no commits before every repository answered", async () => {
    await renderBoard("zh-Hans");
    await answer("api", activity());
    expect(await screen.findByText(/^已加载 1 \/ 3 个仓库/)).toBeInTheDocument();
    expect(screen.queryByText(zhHans.pipeline.commits_empty)).toBeNull();
    await answer("relay", activity());
    await answer("web", activity());
    expect(await screen.findByText(zhHans.pipeline.commits_empty)).toBeInTheDocument();
  });
});

describe("repositoryLoadState", () => {
  const row = {};
  it("reports a settled board that misses a repository as incomplete, not pending", () => {
    expect(
      repositoryLoadState({ data: [row, undefined], isPending: [false, false], isError: [false, true] }),
    ).toEqual({ loaded: 1, total: 2, pending: false, incomplete: true });
  });

  it("does not call a loading board incomplete", () => {
    expect(
      repositoryLoadState({ data: [row, undefined], isPending: [false, true], isError: [false, false] }),
    ).toEqual({ loaded: 1, total: 2, pending: true, incomplete: false });
  });
});
