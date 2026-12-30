/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Repository, RepositoryActivity } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import { PipelineRepositoryList } from "./pipeline-repository-list";

vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ repositoryDetail: (id: string) => `/acme/repositories/${id}` }),
}));

afterEach(cleanup);

const repositories: Repository[] = [
  { id: "r1", name: "api", provider: "gitea", status: "ready", description: "Backend API" },
  { id: "r2", name: "web", provider: "gitea", status: "unconfigured" },
];

const activity = {
  summary: { commits: 12, merges: 3, commit_additions: 40, commit_deletions: 8, merge_additions: 0, merge_deletions: 0 },
  contributors: [],
  authors: [],
  buckets: [],
  commits: [],
  merges: [],
  page: 1,
  per_page: 20,
  has_more: false,
} as unknown as RepositoryActivity;

describe("PipelineRepositoryList", () => {
  it("lists connected repositories with their window totals and detail links", () => {
    renderWithI18n(
      <PipelineRepositoryList
        repositories={repositories}
        rows={[{ repository: repositories[0]!, data: activity }]}
      />,
    );

    expect(screen.getByRole("heading", { name: en.pipeline.connected_title })).toBeInTheDocument();
    const api = screen.getByRole("link", { name: /api/ });
    expect(api).toHaveAttribute("href", "/acme/repositories/r1");
    expect(screen.getByText("12 commits · 3 merges")).toBeInTheDocument();
    const web = screen.getByRole("link", { name: /web/ });
    expect(web).toHaveAttribute("href", "/acme/repositories/r2");
    expect(screen.getByText(en.pipeline.repo_status_unconfigured)).toBeInTheDocument();
  });

  it("shows the code settings action to admins when a repository needs setup", () => {
    renderWithI18n(
      <PipelineRepositoryList
        repositories={repositories}
        rows={[]}
        admin
        settingsHref="/acme/settings?tab=code"
      />,
    );

    expect(screen.getByRole("link", { name: en.pipeline.code_settings })).toHaveAttribute(
      "href",
      "/acme/settings?tab=code",
    );
  });
});
