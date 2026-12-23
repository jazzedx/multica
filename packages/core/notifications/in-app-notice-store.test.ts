// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import {
  dismissAllInAppNotices,
  dismissInAppNotice,
  enqueueInAppNotice,
  MAX_STORED_NOTICES,
  resolveInAppNoticeIssue,
  useInAppNoticeStore,
  type InAppNotice,
} from "./in-app-notice-store";

function notice(overrides: Partial<InAppNotice> = {}): InAppNotice {
  return {
    id: "item-1",
    workspaceId: "ws-a",
    workspaceSlug: "workspace-a",
    issueId: "issue-1",
    issueIdentifier: "WSA-1",
    issueTitle: "Issue",
    kind: "agent_reply",
    actorType: "agent",
    actorId: "agent-1",
    body: "Done",
    commentId: "comment-1",
    href: "/workspace-a/issues/WSA-1#comment-comment-1",
    receivedAt: 1,
    updates: 1,
    sticky: false,
    ...overrides,
  };
}

const notices = () => useInAppNoticeStore.getState().notices;

beforeEach(() => {
  dismissAllInAppNotices();
});

describe("in-app notice store", () => {
  it("keeps the newest entry first", () => {
    enqueueInAppNotice(notice({ id: "a", issueId: "issue-a" }));
    enqueueInAppNotice(notice({ id: "b", issueId: "issue-b" }));
    expect(notices().map((n) => n.id)).toEqual(["b", "a"]);
  });

  it("ignores a replayed item id", () => {
    enqueueInAppNotice(notice({ id: "a" }));
    enqueueInAppNotice(notice({ id: "a" }));
    expect(notices()).toHaveLength(1);
  });

  it("merges repeated notices for the same issue and moves it to the top", () => {
    enqueueInAppNotice(notice({ id: "a1", issueId: "issue-a" }));
    enqueueInAppNotice(notice({ id: "b1", issueId: "issue-b" }));
    enqueueInAppNotice(notice({ id: "a2", issueId: "issue-a", body: "Second" }));
    expect(notices().map((n) => [n.id, n.updates])).toEqual([
      ["a2", 2],
      ["b1", 1],
    ]);
    expect(notices()[0]?.body).toBe("Second");
  });

  it("keeps sticky once any merged notice was sticky", () => {
    enqueueInAppNotice(notice({ id: "a1", issueId: "issue-a", kind: "task_failed", sticky: true }));
    enqueueInAppNotice(notice({ id: "a2", issueId: "issue-a" }));
    expect(notices()[0]?.sticky).toBe(true);
    expect(notices()[0]?.updates).toBe(2);
  });

  it("drops the oldest non-sticky entry past the store cap", () => {
    enqueueInAppNotice(notice({ id: "sticky", issueId: "issue-sticky", sticky: true }));
    for (let i = 0; i < MAX_STORED_NOTICES; i += 1) {
      enqueueInAppNotice(notice({ id: `n-${i}`, issueId: `issue-${i}` }));
    }
    expect(notices()).toHaveLength(MAX_STORED_NOTICES);
    // The sticky entry survives; the oldest non-sticky entry was dropped.
    expect(notices().some((n) => n.id === "sticky")).toBe(true);
    expect(notices().some((n) => n.id === "n-0")).toBe(false);
  });

  it("fills in a resolved identifier and rebuilds the link", () => {
    enqueueInAppNotice(
      notice({
        id: "a",
        issueId: "issue-a",
        issueIdentifier: null,
        issueTitle: "Fix",
        href: "/workspace-a/issues/issue-a#comment-comment-1",
      }),
    );
    enqueueInAppNotice(notice({ id: "b", issueId: "issue-b" }));

    resolveInAppNoticeIssue("issue-a", "WSA-7", "Fix the thing");

    const resolved = notices().find((n) => n.issueId === "issue-a");
    expect(resolved).toMatchObject({
      issueIdentifier: "WSA-7",
      issueTitle: "Fix the thing",
      href: "/workspace-a/issues/WSA-7#comment-comment-1",
      commentId: "comment-1",
      updates: 1,
    });
    expect(notices().find((n) => n.issueId === "issue-b")?.issueIdentifier).toBe("WSA-1");
  });

  it("rebuilds a link without a comment fragment and ignores unknown issues", () => {
    enqueueInAppNotice(
      notice({
        id: "a",
        issueId: "issue-a",
        issueIdentifier: null,
        commentId: null,
        href: "/workspace-a/issues/issue-a",
      }),
    );

    resolveInAppNoticeIssue("issue-a", "WSA-7", undefined);
    resolveInAppNoticeIssue("issue-missing", "WSA-8", "Nope");

    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatchObject({
      issueIdentifier: "WSA-7",
      issueTitle: "Issue",
      href: "/workspace-a/issues/WSA-7",
    });
  });

  it("dismisses one entry or all of them", () => {
    enqueueInAppNotice(notice({ id: "a", issueId: "issue-a" }));
    enqueueInAppNotice(notice({ id: "b", issueId: "issue-b" }));
    dismissInAppNotice("a");
    expect(notices().map((n) => n.id)).toEqual(["b"]);
    dismissAllInAppNotices();
    expect(notices()).toEqual([]);
  });
});
