// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { request } }));

import { getMemberActivity, memberActivityOptions } from "./member-activity";

const totals = {
  members: 3, active_members: 2, chats_started: 1, messages_sent: 4,
  issues_created: 0, comments: 5, group_channel_messages: 6,
};

beforeEach(() => request.mockReset());

it("asks for the period in the viewer's time zone and tolerates new fields", async () => {
  request.mockResolvedValue({ totals, daily: [{ date: "2026-03-18", active_members: 2 }], members: [], future: 1 });
  const data = await getMemberActivity(7, "Asia/Shanghai");
  expect(request).toHaveBeenCalledWith("/api/dashboard/member-activity?days=7&tz=Asia%2FShanghai");
  expect(data.totals).toMatchObject(totals);
  expect(data.daily).toHaveLength(1);
});

it("reads a missing or malformed count as unavailable, never as zero", async () => {
  request.mockResolvedValue({
    totals: { ...totals, messages_sent: null, comments: "many", chats_started: undefined },
    daily: [{ date: "2026-03-18" }],
    members: [{ user_id: "u1", name: "Mia", issues_created: 0 }],
  });
  const data = await getMemberActivity(30, "UTC");
  expect(data.totals).toMatchObject({ messages_sent: null, comments: null, chats_started: null, issues_created: 0 });
  expect(data.daily[0]?.active_members).toBeNull();
  expect(data.members[0]).toMatchObject({ issues_created: 0, comments: null, last_active_on: null });
});

it("fails instead of showing an empty report when the response is not one", async () => {
  request.mockResolvedValue({ people: [] });
  await expect(getMemberActivity(30, "UTC")).rejects.toThrow();
});

it("stays fresh for five minutes, outside the keys that live updates refresh", () => {
  const options = memberActivityOptions("ws-1", 30, "UTC");
  expect(options.staleTime).toBe(300_000);
  expect(options.queryKey).toEqual(["member-activity", "ws-1", 30, "UTC"]);
});
