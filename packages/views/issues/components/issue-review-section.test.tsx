import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "@multica/core/types";
import { issueReviewOptions, type IssueReview } from "@multica/core/workbench";
import { renderWithI18n } from "../../test/i18n";
import { IssueReviewSection } from "./issue-review-section";

const mocks = vi.hoisted(() => ({
  role: "member" as string | null,
  review: null as IssueReview | null,
  fetches: 0,
}));

vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({ userId: "user-1", role: mocks.role, member: null, isLoading: false }),
}));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ issueDetail: (ref: string) => `/ws/issues/${ref}` }),
}));
vi.mock("@multica/core/workbench", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/workbench")>();
  return {
    ...actual,
    issueReviewOptions: (wsId: string, userId: string, issueId: string, revision: number | undefined) => ({
      ...actual.issueReviewOptions(wsId, userId, issueId, revision),
      queryFn: async () => {
        mocks.fetches += 1;
        if (!mocks.review) throw new Error("no review");
        return mocks.review;
      },
    }),
  };
});
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Someone" }),
}));
vi.mock("@multica/core/issues/mutations", () => ({
  useUpdateIssue: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "UTC" }));
vi.mock("../utils/status-label", () => ({ useStatusLabel: () => (s: string) => s }));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("../../workflows/handoff-confirm-dialog", () => ({ WorkflowHandoffConfirmDialog: () => null }));

function makeIssue(over: Partial<Issue> = {}): Issue {
  return {
    id: "issue-1",
    identifier: "MUL-1",
    workspace_id: "ws-1",
    status: "in_review",
    revision: 3,
    assignee_type: "agent",
    assignee_id: "agent-1",
    ...over,
  } as Issue;
}

function makeReview(over: Partial<IssueReview> = {}): IssueReview {
  return {
    recorded_steps: [],
    revision: 3,
    approve: { status: "done", handoff: false },
    return: { status: "in_progress", handoff: false },
    reply: null,
    history: [],
    ...over,
  };
}

function renderSection(issue: Issue, locale: "en" | "zh-Hans" = "en") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <IssueReviewSection issue={issue} />
    </QueryClientProvider>,
    { locale },
  );
}

beforeEach(() => {
  mocks.role = "member";
  mocks.review = makeReview();
  mocks.fetches = 0;
});

describe("IssueReviewSection", () => {
  it("offers the review decision on an issue awaiting review", async () => {
    renderSection(makeIssue());
    expect(await screen.findByRole("heading", { name: "Review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send back" })).toBeInTheDocument();
  });

  it("names the section 审核 in Chinese, after the 审核中 status", async () => {
    renderSection(makeIssue(), "zh-Hans");
    expect(await screen.findByRole("heading", { name: "审核" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "审核通过" })).toBeInTheDocument();
  });

  it("stays hidden when the viewer is not offered a decision", async () => {
    mocks.review = makeReview({ approve: null, return: null });
    const { container } = renderSection(makeIssue());
    await waitFor(() => expect(mocks.fetches).toBe(1));
    expect(container.querySelector("[data-issue-review]")).toBeNull();
  });

  it("does not ask for a review when the issue is not awaiting one", () => {
    const { container } = renderSection(makeIssue({ status: "in_progress" }));
    expect(mocks.fetches).toBe(0);
    expect(container.querySelector("[data-issue-review]")).toBeNull();
  });

  it("is never shown to guests", () => {
    mocks.role = "guest";
    const { container } = renderSection(makeIssue());
    expect(mocks.fetches).toBe(0);
    expect(container.querySelector("[data-issue-review]")).toBeNull();
  });

  it("keeps the recorded review in view after the decision moves the issue on", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (issue: Issue) => (
      <QueryClientProvider client={client}>
        <IssueReviewSection issue={issue} />
      </QueryClientProvider>
    );
    const { rerender } = renderWithI18n(view(makeIssue()));
    await screen.findByRole("heading", { name: "Review" });
    mocks.review = makeReview({
      revision: 4,
      approve: null,
      return: null,
      history: [
        { id: "r1", reviewer_id: "user-1", created_at: "2026-12-19T00:00:00Z", decision: "approve", status: "done" },
      ],
    });
    rerender(view(makeIssue({ status: "done", revision: 4 })));
    expect(await screen.findByRole("heading", { name: "Recent reviews" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("starts a fresh review when the page moves to another issue awaiting review", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (issue: Issue) => (
      <QueryClientProvider client={client}>
        <IssueReviewSection issue={issue} />
      </QueryClientProvider>
    );
    const { rerender } = renderWithI18n(view(makeIssue()));
    fireEvent.click(await screen.findByRole("button", { name: "Send back" }));
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Fix the tests" } });
    // MUL-2's review is already cached (visited before), so the section stays
    // mounted across the switch instead of unmounting while it loads.
    await act(() => client.prefetchQuery(issueReviewOptions("ws-1", "user-1", "issue-2", 3)));
    rerender(view(makeIssue({ id: "issue-2", identifier: "MUL-2" })));
    // The draft (decision, revision, note) belonged to MUL-1.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByDisplayValue("Fix the tests")).toBeNull();
    expect(await screen.findByRole("button", { name: "Send back" })).toBeInTheDocument();
  });
});
