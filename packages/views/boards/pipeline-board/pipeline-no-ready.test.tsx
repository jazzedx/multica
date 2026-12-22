import type { ReactNode } from "react";
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Repository } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import zhHans from "../locales/zh-Hans.json";
import { PipelineBoardView } from "./pipeline-board-view";

const access = vi.hoisted(() => ({ role: "member" as string | null, isLoading: false }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => access }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ settings: () => "/acme/settings" }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("../use-board-clock", () => ({ useBoardClock: () => ({ long: () => "" }) }));
vi.mock("./pipeline-filters", () => ({
  usePipelineFilters: () => ({
    page: 1,
    perPage: 20,
    commitPage: 1,
    commitPerPage: 20,
    period: 30,
    update: vi.fn(),
  }),
}));
const repos = vi.hoisted(() => ({ all: [] as Repository[] }));
vi.mock("./use-pipeline-activity", () => ({
  usePipelineActivity: () => ({
    isError: false,
    isLoading: false,
    noReadyRepos: true,
    allRepos: repos.all,
    readyRepos: [],
    repositoryLoad: { loaded: 0, total: 0, pending: false, incomplete: false },
    repositoryId: "",
    openRows: [],
    collaborationIndex: new Map(),
    merges: [],
    commits: [],
    picked: {},
    toolCommits: 0,
    dataUpdatedAt: 0,
    refetch: vi.fn(),
  }),
}));

afterEach(() => {
  access.role = "member";
  repos.all = [];
});

const pendingRepo = {
  id: "r1",
  name: "alpha",
  status: "unconfigured",
  provider: "gitea",
} as unknown as Repository;

describe("PipelineBoardView with no ready repository", () => {
  it("asks to connect a repository when none is connected", () => {
    renderWithI18n(<PipelineBoardView />);
    expect(screen.getByText(en.pipeline.no_ready_title)).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.no_ready_member)).toBeInTheDocument();
  });

  it("asks to finish setting up the listed repositories when some are connected", () => {
    repos.all = [pendingRepo];
    renderWithI18n(<PipelineBoardView />);
    expect(screen.getByText(en.pipeline.no_ready_pending_title)).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.no_ready_pending_desc)).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.no_ready_pending_member)).toBeInTheDocument();
    expect(screen.queryByText(en.pipeline.no_ready_title)).toBeNull();
    expect(screen.queryByText(en.pipeline.no_ready_member)).toBeNull();
    expect(screen.getByText("alpha")).toBeInTheDocument();
    expect(screen.queryByText(en.pipeline.code_settings)).toBeNull();
  });

  it("gives an admin the code settings link for pending repositories", () => {
    access.role = "admin";
    repos.all = [pendingRepo];
    renderWithI18n(<PipelineBoardView />);
    expect(screen.getByText(en.pipeline.code_settings).closest("a")).toHaveAttribute(
      "href",
      "/acme/settings?tab=code&section=repositories",
    );
    expect(screen.queryByText(en.pipeline.no_ready_pending_member)).toBeNull();
  });

  it("reads in Simplified Chinese", () => {
    repos.all = [pendingRepo];
    renderWithI18n(<PipelineBoardView />, { locale: "zh-Hans" });
    expect(screen.getByText(zhHans.pipeline.no_ready_pending_title)).toBeInTheDocument();
    expect(screen.getByText(zhHans.pipeline.no_ready_pending_member)).toBeInTheDocument();
  });
});
