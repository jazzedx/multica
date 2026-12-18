// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "@multica/core/types";
import {
  filterTimelineByType,
  isAgentReportItem,
  isHumanCommentItem,
  isSystemTimelineItem,
  itemMentionsUser,
  type FilterableTimelineItem,
} from "./timeline-filter";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function entry(overrides: Partial<TimelineEntry>): TimelineEntry {
  return {
    type: "comment",
    id: "c1",
    actor_type: "member",
    actor_id: "u1",
    created_at: "2026-01-01T00:00:00Z",
    content: "hello",
    comment_type: "comment",
    ...overrides,
  };
}

const human: FilterableTimelineItem = { kind: "comment", id: "h", entry: entry({ id: "h" }) };
const agentComment: FilterableTimelineItem = {
  kind: "comment",
  id: "a",
  entry: entry({ id: "a", actor_type: "agent", actor_id: "agent-1" }),
};
const systemComment: FilterableTimelineItem = {
  kind: "comment",
  id: "s",
  entry: entry({ id: "s", actor_type: "system", comment_type: "system" }),
};
const activity: FilterableTimelineItem = { kind: "activity-group", id: "g", events: [{}, {}] };
const run: FilterableTimelineItem = { kind: "run", id: "r" };

const all = [human, agentComment, systemComment, activity, run];

describe("timeline type classification", () => {
  it("partitions rows into human comments, agent reports, and system events", () => {
    expect(filterTimelineByType(all, "comments")).toEqual([human]);
    expect(filterTimelineByType(all, "agent")).toEqual([agentComment, run]);
    expect(filterTimelineByType(all, "system")).toEqual([systemComment, activity]);
  });

  it("never classifies system rows as agent reports or human comments", () => {
    expect(isSystemTimelineItem(systemComment)).toBe(true);
    expect(isAgentReportItem(systemComment)).toBe(false);
    expect(isHumanCommentItem(systemComment)).toBe(false);
    expect(isSystemTimelineItem(activity)).toBe(true);
    expect(isHumanCommentItem(run)).toBe(false);
  });
});

describe("itemMentionsUser", () => {
  it("matches a root comment mentioning the user", () => {
    const item: FilterableTimelineItem = {
      kind: "comment",
      id: "m1",
      entry: entry({ id: "m1", content: `cc [@Me](mention://member/${USER_ID})` }),
    };
    expect(itemMentionsUser(item, new Map(), USER_ID)).toBe(true);
    expect(itemMentionsUser(item, new Map(), "someone-else")).toBe(false);
  });

  it("matches when only a thread reply mentions the user", () => {
    const replies = new Map([
      ["root", [entry({ id: "r1", parent_id: "root", content: `[@Me](mention://member/${USER_ID})` })]],
    ]);
    expect(itemMentionsUser(human, replies, USER_ID)).toBe(false);
    const rootItem: FilterableTimelineItem = { kind: "comment", id: "root", entry: entry({ id: "root" }) };
    expect(itemMentionsUser(rootItem, replies, USER_ID)).toBe(true);
  });

  it("treats @all as related to the current user", () => {
    const item: FilterableTimelineItem = {
      kind: "comment",
      id: "all-1",
      entry: entry({ id: "all-1", content: "[@all](mention://all/all)" }),
    };
    expect(itemMentionsUser(item, new Map(), USER_ID)).toBe(true);
  });

  it("never matches activity groups or runs without an entry", () => {
    expect(itemMentionsUser(activity, new Map(), USER_ID)).toBe(false);
    expect(itemMentionsUser(run, new Map(), USER_ID)).toBe(false);
  });
});
