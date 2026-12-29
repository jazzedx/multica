// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueRelationSuggestion } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ issueDetail: (id: string) => `/issues/${id}` }),
}));
vi.mock("../utils/status-label", () => ({ useStatusLabel: () => (status: string) => status }));
vi.mock("../../navigation", () => ({
  AppLink: ({ children, href, className, title }: { children: React.ReactNode; href: string; className?: string; title?: string }) => (
    <a href={href} className={className} title={title}>{children}</a>
  ),
}));

import { IssueRelationSuggestionHint, IssueRelationSuggestionPanel } from "./issue-relation-suggestion-panel";

afterEach(cleanup);

function item(overrides: Partial<IssueRelationSuggestion> = {}): IssueRelationSuggestion {
  return {
    issue: {
      id: "i-1",
      identifier: "VTX-1",
      title: "登录后页面空白",
      status: "in_progress",
      project: { id: "p-1", name: "登录项目" },
      assignee: { type: "member", id: "u-1", name: "张三" },
      updated_at: "2026-12-24T16:20:00Z",
    },
    relation_type: "related",
    reason: "都提到登录后页面空白",
    high_similarity: false,
    ...overrides,
  };
}

function renderPanel(props: Partial<Parameters<typeof IssueRelationSuggestionPanel>[0]> = {}) {
  const defaults = {
    items: [],
    loading: false,
    failed: false,
    pending: [],
    onView: vi.fn(),
    onAppend: vi.fn(),
    onLink: vi.fn(),
    onUnlink: vi.fn(),
    onIgnore: vi.fn(),
  };
  return renderWithI18n(<IssueRelationSuggestionPanel {...defaults} {...props} />);
}

describe("IssueRelationSuggestionPanel", () => {
  it("renders nothing when there are no items and no loading/failure", () => {
    const { container } = renderPanel();
    expect(container.firstChild).toBeNull();
  });

  it("does not mount an empty loading shell before the first result arrives (VTX-491)", () => {
    const { container } = renderPanel({ items: [], loading: true });
    expect(container.firstChild).toBeNull();
  });

  it("keeps an already-visible list mounted while the next lookup is running", () => {
    renderPanel({ items: [item()], loading: true });
    const panel = screen.getByTestId("issue-relation-suggestions");
    expect(panel).toBeTruthy();
    expect(panel).toHaveClass("min-h-0");
    expect(panel).not.toHaveClass("shrink-0");
    expect(screen.getByText("VTX-1")).toBeTruthy();
  });

  it("shows the fields, type badge and reason for each suggestion", () => {
    renderPanel({ items: [item()] });
    expect(screen.getByText("Possibly related tasks")).toBeTruthy();
    expect(screen.getByText("VTX-1")).toBeTruthy();
    expect(screen.getByText("登录后页面空白")).toBeTruthy();
    expect(screen.getByText("in_progress")).toBeTruthy();
    expect(screen.getByText(/登录项目/)).toBeTruthy();
    expect(screen.getByText(/张三/)).toBeTruthy();
    expect(screen.getByText("Related task")).toBeTruthy();
    expect(screen.getByText(/都提到登录后页面空白/)).toBeTruthy();
  });

  it("shows the prominent banner with the four actions for a high-similarity duplicate", () => {
    const onView = vi.fn();
    const onAppend = vi.fn();
    const onLink = vi.fn();
    const onIgnore = vi.fn();
    renderPanel({
      items: [item({ relation_type: "duplicate", high_similarity: true })],
      onView, onAppend, onLink, onIgnore,
    });
    expect(screen.getByText("Possibly duplicate: VTX-1 登录后页面空白")).toBeTruthy();
    fireEvent.click(screen.getByText("View existing task"));
    expect(onView).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Append to existing task"));
    expect(onAppend).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Link to existing task"));
    expect(onLink).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Create new task anyway"));
    expect(onIgnore).toHaveBeenCalled();
  });

  it("hides the link action for weak suggestions and supports unlink for pending ones", () => {
    const onLink = vi.fn();
    const onUnlink = vi.fn();
    renderPanel({
      items: [item({ relation_type: "weak" }), item({ issue: { ...item().issue, id: "i-2", identifier: "VTX-2" }, relation_type: "related" })],
      pending: [{ issue_id: "i-2", relation_type: "related", reason: "x", source: "suggestion" }],
      onLink, onUnlink,
    });
    // weak row has no link/unlink button
    expect(screen.queryAllByLabelText("Link this task").length).toBe(0);
    expect(screen.queryAllByLabelText("Remove link").length).toBe(1);
    fireEvent.click(screen.getByLabelText("Remove link"));
    expect(onUnlink).toHaveBeenCalledWith("i-2");
  });

  it("shows a quiet failure line without blocking when suggestions fail", () => {
    renderPanel({ failed: true });
    expect(screen.getByText(/Suggestions are unavailable/)).toBeTruthy();
  });
});

describe("IssueRelationSuggestionHint", () => {
  function renderHint(props: Partial<Parameters<typeof IssueRelationSuggestionHint>[0]> = {}) {
    const defaults = {
      items: [],
      loading: false,
      failed: false,
      pending: [],
      onView: vi.fn(),
      onAppend: vi.fn(),
      onLink: vi.fn(),
      onUnlink: vi.fn(),
      onIgnore: vi.fn(),
    };
    return renderWithI18n(<IssueRelationSuggestionHint {...defaults} {...props} />);
  }

  it("renders nothing while there are no suggestions", () => {
    const { container } = renderHint({ loading: true });
    expect(container.firstChild).toBeNull();
  });

  it("shows a one-line hint with the matched count and stays collapsed by default", () => {
    renderHint({ items: [item(), item({ issue: { ...item().issue, id: "i-2", identifier: "VTX-2", title: "第二条" } })] });
    expect(screen.getByTestId("issue-relation-count")).toHaveTextContent("2");
    expect(screen.getByRole("button", { name: "Possibly related tasks (2)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link to existing task" })).toBeNull();
  });

  it("expands the list below on click with non-wrapping titles and links", () => {
    const onLink = vi.fn();
    renderHint({ items: [item()], onLink });
    fireEvent.click(screen.getByRole("button", { name: "Possibly related tasks (1)" }));
    const title = screen.getByRole("link", { name: "登录后页面空白" });
    expect(title).toHaveClass("truncate", "whitespace-nowrap");
    fireEvent.click(screen.getByLabelText("Link this task"));
    expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ relation_type: "related" }));
  });

  it("dismisses through the ignore button", () => {
    const onIgnore = vi.fn();
    renderHint({ items: [item()], onIgnore });
    fireEvent.click(screen.getByRole("button", { name: "Possibly related tasks (1)" }));
    fireEvent.click(screen.getByLabelText("Ignore suggestions"));
    expect(onIgnore).toHaveBeenCalled();
  });
});
