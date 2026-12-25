// @vitest-environment jsdom
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissAllInAppNotices,
  enqueueInAppNotice,
  resolveInAppNoticeIssue,
  useInAppNoticeStore,
  type InAppNotice,
} from "@multica/core/notifications/in-app-notice-store";
import { renderWithI18n } from "../test/i18n";
import { InAppNoticePanel } from "./in-app-notice-panel";

const push = vi.hoisted(() => vi.fn());

vi.mock("../navigation", () => ({
  useNavigation: () => ({ push }),
}));

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({
    getActorName: (_type: string, id: string) => (id === "agent-1" ? "Ops Agent" : "Unknown"),
    hasActor: () => true,
  }),
}));

function notice(overrides: Partial<InAppNotice> = {}): InAppNotice {
  return {
    id: "item-1",
    workspaceId: "ws-a",
    workspaceSlug: "workspace-a",
    issueId: "issue-1",
    issueIdentifier: "WSA-1",
    issueTitle: "Fix the thing",
    kind: "agent_reply",
    actorType: "agent",
    actorId: "agent-1",
    body: "Done, please check",
    commentId: "comment-1",
    href: "/workspace-a/issues/WSA-1#comment-comment-1",
    receivedAt: Date.now(),
    updates: 1,
    sticky: false,
    ...overrides,
  };
}

beforeEach(() => {
  dismissAllInAppNotices();
  push.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("InAppNoticePanel", () => {
  it("renders the panel with the sender, issue and summary", () => {
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);

    expect(screen.getByRole("region", { name: "New notifications" })).toBeInTheDocument();
    expect(screen.getByText("Ops Agent replied")).toBeInTheDocument();
    expect(screen.getByText("WSA-1 · Fix the thing")).toBeInTheDocument();
    expect(screen.getByText("Done, please check")).toBeInTheDocument();
  });

  it("upgrades a UUID-only notice to the identifier link once the issue is resolved", () => {
    enqueueInAppNotice(
      notice({
        issueIdentifier: null,
        issueTitle: "Fix the thing",
        href: "/workspace-a/issues/issue-1#comment-comment-1",
      }),
    );
    renderWithI18n(<InAppNoticePanel />);
    expect(screen.getByText("Fix the thing")).toBeInTheDocument();

    act(() => resolveInAppNoticeIssue("issue-1", "WSA-7", "Fix the thing"));

    expect(screen.getByText("WSA-7 · Fix the thing")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /replied/ })[0]!);
    expect(push).toHaveBeenCalledWith("/workspace-a/issues/WSA-7#comment-comment-1");
  });

  it("renders nothing when there are no notices", () => {
    const { container } = renderWithI18n(<InAppNoticePanel />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows at most three notices and expands the rest", () => {
    for (let i = 0; i < 5; i += 1) {
      enqueueInAppNotice(notice({ id: `item-${i}`, issueId: `issue-${i}`, issueIdentifier: `WSA-${i}` }));
    }
    renderWithI18n(<InAppNoticePanel />);

    expect(screen.getAllByRole("button", { name: /replied/ })).toHaveLength(3);
    const more = screen.getByRole("button", { name: /2 more/ });
    fireEvent.click(more);
    expect(screen.getAllByRole("button", { name: /replied/ })).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: /show less/i }));
    expect(screen.getAllByRole("button", { name: /replied/ })).toHaveLength(3);
  });

  it("auto-dismisses a regular notice after eight seconds", () => {
    vi.useFakeTimers();
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);

    act(() => {
      vi.advanceTimersByTime(7900);
    });
    expect(useInAppNoticeStore.getState().notices).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(useInAppNoticeStore.getState().notices).toEqual([]);
  });

  it("keeps sticky notices until dismissed", () => {
    vi.useFakeTimers();
    enqueueInAppNotice(notice({ kind: "task_failed", sticky: true }));
    renderWithI18n(<InAppNoticePanel />);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(useInAppNoticeStore.getState().notices).toHaveLength(1);
  });

  it("pauses the countdown while hovered", () => {
    vi.useFakeTimers();
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);
    const panel = screen.getByRole("region", { name: "New notifications" });

    fireEvent.mouseEnter(panel);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(useInAppNoticeStore.getState().notices).toHaveLength(1);

    fireEvent.mouseLeave(panel);
    act(() => {
      vi.advanceTimersByTime(8100);
    });
    expect(useInAppNoticeStore.getState().notices).toEqual([]);
  });

  it("pauses the countdown while focus is inside the panel", () => {
    vi.useFakeTimers();
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);

    fireEvent.focus(screen.getByRole("button", { name: /replied/ }));
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(useInAppNoticeStore.getState().notices).toHaveLength(1);

    fireEvent.blur(screen.getByRole("button", { name: /replied/ }), { relatedTarget: document.body });
    act(() => {
      vi.advanceTimersByTime(8100);
    });
    expect(useInAppNoticeStore.getState().notices).toEqual([]);
  });

  it("jumps to the notice and removes only that row on click", () => {
    enqueueInAppNotice(notice());
    enqueueInAppNotice(notice({ id: "item-2", issueId: "issue-2", issueIdentifier: "WSA-2", href: "/workspace-a/issues/WSA-2" }));
    renderWithI18n(<InAppNoticePanel />);

    fireEvent.click(screen.getByText("WSA-1 · Fix the thing").closest("button")!);

    expect(push).toHaveBeenCalledWith("/workspace-a/issues/WSA-1#comment-comment-1");
    expect(useInAppNoticeStore.getState().notices.map((n) => n.id)).toEqual(["item-2"]);
  });

  it("clears everything with the close-all button and Escape", () => {
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss all notifications" }));
    expect(useInAppNoticeStore.getState().notices).toEqual([]);
  });

  it("clears everything with Escape", () => {
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useInAppNoticeStore.getState().notices).toEqual([]);
  });

  it("announces new notices politely", () => {
    enqueueInAppNotice(notice());
    renderWithI18n(<InAppNoticePanel />);
    const live = screen.getByText("1 new notifications");
    expect(live).toHaveAttribute("aria-live", "polite");
  });
});
