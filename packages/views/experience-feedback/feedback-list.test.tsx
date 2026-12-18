import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { copyText } from "@multica/ui/lib/clipboard";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { renderWithI18n } from "../test/i18n";
import { ExperienceFeedbackList } from "./feedback-list";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../common/relative-time", () => ({ RelativeTime: () => null }));
vi.mock("@multica/ui/lib/clipboard", () => ({ copyText: vi.fn() }));
vi.mock("./feedback-linked-issue-cell", () => ({ FeedbackLinkedIssueCell: () => null }));
vi.mock("./feedback-handler-cell", () => ({ FeedbackHandlerCell: () => null }));

const initialWidth = window.innerWidth;
function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

afterEach(() => {
  setViewportWidth(initialWidth);
  window.getSelection()?.removeAllRanges();
  cleanup();
  vi.clearAllMocks();
});

const row: ExperienceFeedbackListItem = {
  id: "fb-1", display_id: "TEST-BUG-42", title: "Sample feedback",
  type_key: "problem", scene_key: "feedback.hub", status: "accepted",
  created_at: "2026-01-01T09:00:00Z", updated_at: "2026-01-01T10:00:00Z",
  reporter: { type: "member", id: "u1", name: "Ash" },
  handler: null, linked_issue: null, transitions: [],
  permissions: {
    can_accept: false, can_assign: false, can_handover: false,
    can_verify: false, can_edit: false, can_delete: false, can_link: false,
  },
};

function renderList() {
  const open = vi.fn();
  renderWithI18n(
    <ExperienceFeedbackList
      rows={[row]}
      totalInWorkspace={1}
      filtered={false}
      hasSearch={false}
      onClearFilters={vi.fn()}
      onCreate={vi.fn()}
      onOpenRow={open}
    />,
    { locale: "zh-Hans" },
  );
  return open;
}

describe("Feedback references", () => {
  it.each([1024, 375])("copies the full reference at width %ipx without opening the detail sheet", async (width) => {
    setViewportWidth(width);
    vi.mocked(copyText).mockResolvedValue(true);
    const open = renderList();
    const button = screen.getByRole("button", { name: "复制单号和标题" });
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(copyText).toHaveBeenCalledTimes(2);
    expect(copyText).toHaveBeenCalledWith("TEST-BUG-42 Sample feedback");
    expect(toast.success).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
  });

  it("mounts only the layout the viewport shows", () => {
    setViewportWidth(1024);
    renderList();
    expect(screen.queryAllByRole("table").length).toBeGreaterThan(0);
    expect(screen.getAllByText(row.title)).toHaveLength(1);
    cleanup();
    setViewportWidth(375);
    renderList();
    expect(screen.queryAllByRole("table")).toHaveLength(0);
    expect(screen.getAllByText(row.title)).toHaveLength(1);
  });

  it("reports blocked clipboard access without opening the row", async () => {
    vi.mocked(copyText).mockResolvedValue(false);
    const open = renderList();
    fireEvent.click(screen.getAllByRole("button", { name: "复制单号和标题" })[0]!);
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.success).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each([row.display_id, row.title])("allows selecting %s and still opens on a plain click", (text) => {
    const open = renderList();
    const selection = window.getSelection()!;
    for (const el of screen.getAllByText(text)) {
      const node = el.firstChild!;
      selection.setBaseAndExtent(node, 0, node, 4);
      fireEvent.click(el);
      expect(open).not.toHaveBeenCalled();
      selection.removeAllRanges();
      fireEvent.click(el);
      expect(open).toHaveBeenCalledWith(row);
      open.mockClear();
    }
  });
});
