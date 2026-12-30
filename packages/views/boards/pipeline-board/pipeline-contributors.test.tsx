import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Repository, RepositoryActivity } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import { PipelineContributors } from "./pipeline-contributors";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ role: "member" }) }));

afterEach(cleanup);

function renderContributors(rows: { repository: Repository; data: RepositoryActivity }[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <PipelineContributors rows={rows} />
    </QueryClientProvider>,
  );
}

const repository: Repository = { id: "r1", name: "api", provider: "gitea", status: "ready" };
const activity = {
  summary: {
    commits: 3,
    merges: 1,
    commit_additions: 10,
    commit_deletions: 2,
    merge_additions: 0,
    merge_deletions: 0,
  },
  contributors: [],
  authors: [
    {
      name: "Ada",
      kind: "author",
      commits: 3,
      upstream_commits: 1,
      merges: 1,
      additions: 10,
      deletions: 2,
      merge_additions: 0,
      merge_deletions: 0,
      platform_user_id: "u1",
      platform_user_name: "Ada Lovelace",
      platform_match: "auto",
    },
  ],
  commits: [],
  merges: [],
  buckets: [],
  page: 1,
  per_page: 20,
  has_more: false,
} as unknown as RepositoryActivity;

describe("PipelineContributors", () => {
  it("carries the retired code activity page's contributors into the pipeline board", () => {
    renderContributors([{ repository, data: activity }]);
    expect(screen.getByRole("heading", { name: "Contributors" })).toBeInTheDocument();
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText(/Team commits · 2/)).toBeInTheDocument();
    expect(screen.getByText(/Upstream commits · 1/)).toBeInTheDocument();
  });

  it("shows an empty state when no contributor is reported", () => {
    renderContributors([{ repository, data: { ...activity, authors: [] } as unknown as RepositoryActivity }]);
    expect(screen.getByText("No contributor stats")).toBeInTheDocument();
  });
});
