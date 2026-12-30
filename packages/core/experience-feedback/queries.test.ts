// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  experienceFeedbackCommentsOptions,
  experienceFeedbackDetailOptions,
  experienceFeedbackListOptions,
  experienceFeedbackSummaryOptions,
  parseExperienceFeedbackComments,
  parseFeedbackMatches,
  parseExperienceFeedbackDetail,
  parseExperienceFeedbackListItem,
  parseExperienceFeedbackList,
} from "./queries";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "fb-1",
    display_id: "VERT-BUG-1",
    type_key: "problem",
    title: "键盘快捷键误触发",
    scene_key: "boards.collab.task",
    status: "pending",
    created_at: "2026-12-16T09:00:00Z",
    updated_at: "2026-12-16T10:00:00Z",
    reporter: { type: "member", id: "u-1", name: "yangrongfeng" },
    handler: null,
    linked_issue: null,
    permissions: {
      can_accept: true,
      can_handover: false,
      can_verify: false,
      can_edit: true,
      can_delete: true,
    },
    transitions: [
      { to_status: "accepted", action: "accept" },
      { to_status: "declined", action: "decline" },
    ],
    ...overrides,
  };
}

describe("parseExperienceFeedbackListItem", () => {
  it("keeps the per-row workflow options the status column renders", () => {
    const parsed = parseExperienceFeedbackListItem(row(), { endpoint: "test" });
    expect(parsed?.transitions).toEqual([
      { to_status: "accepted", action: "accept" },
      { to_status: "declined", action: "decline" },
    ]);
    expect(parsed?.permissions.can_edit).toBe(true);
    expect(parsed?.permissions.can_delete).toBe(true);
  });

  it("drops a malformed transition without dropping the row", () => {
    const parsed = parseExperienceFeedbackListItem(
      row({ transitions: [{ to_status: "accepted", action: "accept" }, { action: 42 }] }),
      { endpoint: "test" },
    );
    expect(parsed?.display_id).toBe("VERT-BUG-1");
    expect(parsed?.transitions).toEqual([{ to_status: "accepted", action: "accept" }]);
  });

  it("defaults to no transitions and no permissions for an older payload", () => {
    const legacy = row();
    delete (legacy as Record<string, unknown>).transitions;
    delete (legacy as Record<string, unknown>).permissions;
    const parsed = parseExperienceFeedbackListItem(legacy, { endpoint: "test" });
    expect(parsed?.transitions).toEqual([]);
    expect(parsed?.permissions).toMatchObject({ can_edit: false, can_delete: false });
  });

  it("keeps when the status was entered and tolerates a missing or malformed value", () => {
    const since = (value: unknown) =>
      parseExperienceFeedbackListItem(row({ status_changed_at: value }), { endpoint: "test" });
    expect(since("2026-12-17T09:00:00Z")?.status_changed_at).toBe("2026-12-17T09:00:00Z");
    for (const value of [undefined, null, 42]) {
      expect(since(value)).toMatchObject({ display_id: "VERT-BUG-1" });
      expect(since(value)?.status_changed_at).toBeUndefined();
    }
  });

  it("returns null for a row that does not parse", () => {
    expect(parseExperienceFeedbackListItem({ id: 1 }, { endpoint: "test" })).toBeNull();
  });
});

describe("parseExperienceFeedbackList", () => {
  it("parses items, totals and paging together", () => {
    const parsed = parseExperienceFeedbackList(
      { items: [row(), row({ id: "fb-2", display_id: "VERT-BUG-2" })], total: 2, page: 1, page_size: 10 },
    );
    expect(parsed.total).toBe(2);
    expect(parsed.items.map((item) => item.display_id)).toEqual(["VERT-BUG-1", "VERT-BUG-2"]);
  });

  it("keeps rendering when the envelope is malformed", () => {
    const parsed = parseExperienceFeedbackList("nope");
    expect(parsed).toEqual({ items: [], total: 0, page: 1, page_size: 20 });
  });

  it("drops a malformed row but keeps its siblings", () => {
    const parsed = parseExperienceFeedbackList({
      items: [row(), { id: 7 }],
      total: 2,
      page: 1,
      page_size: 10,
    });
    expect(parsed.items).toHaveLength(1);
  });
});

describe("parseExperienceFeedbackDetail", () => {
  it("carries body, events and transitions", () => {
    const detail = parseExperienceFeedbackDetail({
      ...row(),
      body: "**步骤**\n1. 打开弹窗",
      events: [
        {
          id: "ev-1",
          kind: "status_change",
          actor_type: "member",
          actor_id: "u-1",
          actor_name: "yangrongfeng",
          from_status: "pending",
          to_status: "accepted",
          created_at: "2026-12-16T10:01:00Z",
        },
      ],
    });
    expect(detail?.body).toContain("**步骤**");
    expect(detail?.events).toHaveLength(1);
    expect(detail?.events[0]?.to_status).toBe("accepted");
    expect(detail?.transitions).toHaveLength(2);
  });

  it("returns null when the detail payload identifies no feedback", () => {
    expect(parseExperienceFeedbackDetail({ body: "" })).toBeNull();
  });
});

describe("parseExperienceFeedbackDetail event tasks", () => {
  it("keeps a known task state and drops an unknown one with its event intact", () => {
    const event = { kind: "status_change", actor_type: "member", actor_id: "u1", action: "link_issue", created_at: "" };
    const detail = parseExperienceFeedbackDetail({
      ...row(),
      body: "",
      events: [
        { ...event, id: "e1", from_issue_state: "none", to_issue_state: "unavailable" },
        { ...event, id: "e2", from_issue_state: 7, to_issue_state: "archived" },
      ],
    });
    expect(detail?.events.map((ev) => [ev.id, ev.from_issue_state, ev.to_issue_state])).toEqual([
      ["e1", "none", "unavailable"],
      ["e2", undefined, undefined],
    ]);
  });
});

describe("parseExperienceFeedbackDetail attachments", () => {
  it("keeps the attachments the detail endpoint returns", () => {
    const detail = parseExperienceFeedbackDetail({
      ...row(),
      body: "",
      events: [],
      attachments: [
        {
          id: "att-1",
          filename: "shot.png",
          content_type: "image/png",
          size_bytes: 2048,
          url: "https://files.example/att-1",
          created_at: "2026-12-16T10:00:00Z",
        },
        { id: "bad" },
      ],
    });
    expect(detail?.attachments).toHaveLength(1);
    expect(detail?.attachments[0]).toMatchObject({
      id: "att-1",
      filename: "shot.png",
      size_bytes: 2048,
      url: "https://files.example/att-1",
    });
  });

  it("defaults to no attachments for an older payload", () => {
    const detail = parseExperienceFeedbackDetail({ ...row(), body: "", events: [] });
    expect(detail?.attachments).toEqual([]);
    expect(detail?.source_issues).toEqual([]);
  });

  it("ignores incomplete source links and invalid attachment permissions", () => {
    const issue = { id: "i", identifier: "ABC-7", workspace_slug: "source" };
    const detail = parseExperienceFeedbackDetail({
      ...row(), body: "", events: [],
      source_issues: [issue, { ...issue, workspace_slug: "" }, null],
      attachments: [{ id: "file", filename: "note", can_remove: "true" }],
    });
    expect(detail?.source_issues).toEqual([issue]);
    expect(detail?.attachments[0]?.can_remove).toBe(false);
  });
});

describe("parseExperienceFeedbackComments", () => {
  it("parses the comment list and tolerates a missing one", () => {
    expect(
      parseExperienceFeedbackComments({
        items: [
          {
            id: "c-1",
            author_type: "member",
            author_id: "u-1",
            author_name: "yangrongfeng",
            content: "已修复",
            created_at: "2026-12-16T10:02:00Z",
          },
        ],
      }),
    ).toHaveLength(1);
    expect(parseExperienceFeedbackComments({})).toEqual([]);
  });

  it("parses comment images and defaults plain comments to none", () => {
    const [withImage] = parseExperienceFeedbackComments({
      items: [
        {
          id: "c-1",
          author_type: "member",
          author_id: "u-1",
          content: "see",
          created_at: "2026-12-16T10:02:00Z",
          attachments: [
            {
              id: "att-1",
              filename: "shot.png",
              content_type: "image/png",
              url: "/api/attachments/att-1/download",
              download_url: "/api/attachments/att-1/download",
              markdown_url: "/api/attachments/att-1/download",
              size_bytes: 10,
            },
          ],
        },
      ],
    });
    expect(withImage?.attachments).toHaveLength(1);
    expect(withImage?.attachments[0]).toMatchObject({
      id: "att-1",
      filename: "shot.png",
      content_type: "image/png",
      workspace_id: "",
    });

    const [plain] = parseExperienceFeedbackComments({
      items: [
        {
          id: "c-2",
          author_type: "member",
          author_id: "u-1",
          content: "text only",
          created_at: "2026-12-16T10:02:00Z",
        },
      ],
    });
    expect(plain?.attachments).toEqual([]);
  });
});

it("accepts both single links and live status lists from newer servers", () => {
  const legacy = { id: "a", identifier: "TEST-1" };
  const live = { id: "b", identifier: "TEST-2", status: "done", status_category: "done" };
  const parse = (extra: unknown) => parseExperienceFeedbackListItem(
    row({ linked_issue: legacy, linked_issues: extra }), { endpoint: "test" },
  );
  expect(parse(undefined)?.linked_issue).toEqual(legacy);
  expect(parse([legacy, live])?.linked_issues).toEqual([legacy, live]);
  expect(parse([42])?.linked_issue).toEqual(legacy);
  expect(parse([42])?.linked_issues).toBeUndefined();
});

it("hides malformed matches and limits suggestions", () => {
  expect(parseFeedbackMatches({ matches: [row({ title: 42 })] })).toEqual([]);
  expect(parseFeedbackMatches({ matches: [row(), row(), row(), row()] })).toHaveLength(3);
});

describe("experience feedback query options", () => {
  // The server publishes feedback:changed to the request, hub and source
  // workspaces on every write, and the realtime sync refreshes on it and on
  // reconnect; the queries must not also poll. Where events miss rows the
  // rail's useExperienceFeedbackPolling refreshes them instead.
  it("does not poll", () => {
    const options = [
      experienceFeedbackSummaryOptions("ws-1"),
      experienceFeedbackListOptions("ws-1"),
      experienceFeedbackDetailOptions("ws-1", "VERT-BUG-1"),
      experienceFeedbackCommentsOptions("ws-1", "VERT-BUG-1"),
    ];
    for (const option of options) {
      expect(option.refetchInterval).toBeUndefined();
    }
  });
});
