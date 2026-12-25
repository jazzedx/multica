/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { Contributors, type RepoData } from "./repository-activity";

const state = { admin: false };

vi.mock("@multica/core/api", () => ({
  api: { request: vi.fn(), listMembers: vi.fn() },
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("../explain", () => ({ useWorkspaceAdmin: () => state.admin }));

const base = {
  commits: 1,
  merges: 0,
  additions: 1,
  deletions: 0,
  merge_additions: 0,
  merge_deletions: 0,
};

const rows = [
  {
    repository: { id: "r1", name: "multica" },
    data: {
      authors: [
        {
          ...base,
          name: "liusl",
          kind: "author",
          platform_user_id: "u-liu",
          platform_user_name: "刘松林",
          platform_match: "auto",
        },
        {
          ...base,
          name: "ghost",
          kind: "author",
        },
        {
          ...base,
          name: "dev-bot",
          kind: "agent",
          agent_id: "a-1",
        },
      ],
      contributors: [],
    },
  },
] as unknown as RepoData[];

const members = [
  { user_id: "u-liu", name: "刘松林", email: "liusl@poissonsoft.com", role: "member", kind: "human" },
  { user_id: "u-wang", name: "王林海", email: "wanglh@poissonsoft.com", role: "member", kind: "human" },
] as never;

beforeEach(() => {
  state.admin = false;
  vi.mocked(api.request).mockResolvedValue({});
  vi.mocked(api.listMembers).mockResolvedValue(members);
});

afterEach(cleanup);

function renderContributors() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <Contributors rows={rows} />
    </QueryClientProvider>,
    { locale: "en" },
  );
}

describe("Contributors platform user column", () => {
  it("shows matched and unmatched platform users read-only to non-admins", () => {
    renderContributors();
    expect(screen.getByText("Platform user")).toBeInTheDocument();
    expect(screen.getByText("刘松林")).toBeInTheDocument();
    expect(screen.getByText("Auto matched")).toBeInTheDocument();
    expect(screen.getByText("Unmatched")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("lets a workspace admin bind an unmatched author to a member", async () => {
    state.admin = true;
    renderContributors();
    const row = screen.getByText("ghost").closest("tr") as HTMLElement;
    const select = within(row).getByRole("combobox", { name: "Platform user" });
    await userEvent.click(select);
    const option = await screen.findByRole("option", { name: "王林海" });
    await userEvent.click(option);
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith(
        "/api/workspaces/ws/repository-activity/author-bindings",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ author: "ghost", user_id: "u-wang" }),
        }),
      ),
    );
  });

  it("clears a manual binding back to auto match", async () => {
    state.admin = true;
    const manualRows = [
      {
        repository: { id: "r1", name: "multica" },
        data: {
          authors: [
            {
              ...base,
              name: "liusl",
              kind: "author",
              platform_user_id: "u-wang",
              platform_user_name: "王林海",
              platform_match: "manual",
            },
          ],
          contributors: [],
        },
      },
    ] as unknown as RepoData[];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(
      <QueryClientProvider client={client}>
        <Contributors rows={manualRows} />
      </QueryClientProvider>,
      { locale: "en" },
    );
    const select = await screen.findByRole("combobox", { name: "Platform user" });
    expect(select).toHaveTextContent("王林海");
    await userEvent.click(select);
    await userEvent.click(await screen.findByRole("option", { name: "Auto matched" }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith(
        "/api/workspaces/ws/repository-activity/author-bindings?author=liusl",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });
});
