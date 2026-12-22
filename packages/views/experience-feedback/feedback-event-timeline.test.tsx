import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackEventTimeline } from "./feedback-event-timeline";

vi.mock("../common/relative-time", () => ({
  RelativeTime: () => null,
  formattableTimeZone: (zone: string) => zone,
  formatExactTime: (iso: string, _locale: string, zone: string) => `${iso} ${zone}`,
}));
vi.mock("../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "Pacific/Chatham" }));

afterEach(cleanup);

const base = { actor_type: "member", actor_id: "u1", actor_name: "Ada", created_at: "2026-01-01T00:00:00Z" };

const events = [
  {
    ...base,
    id: "e1",
    kind: "system",
    action: "created",
    to_status: "pending",
    initial: { status: "pending", handler: null, title: "Old title", type_key: "problem", scene_key: "feedback.hub" },
  },
  {
    ...base,
    id: "e2",
    kind: "assignment",
    action: "set_handler",
    handler_change: { from: null, to: { type: "member", id: "u2", name: "Bob" } },
  },
  {
    ...base,
    id: "e3",
    kind: "system",
    action: "updated",
    changes: [
      { field: "title", from: "Old title", to: "New title" },
      { field: "body", from: "Old body", to: "New body" },
    ],
  },
  {
    ...base,
    id: "e4",
    kind: "status_change",
    action: "link_issue",
    from_issue: { id: "i1", identifier: "VTX-1" },
    to_issue: { id: "i2", identifier: "VTX-2" },
  },
  {
    ...base,
    id: "e5",
    kind: "status_change",
    action: "add_issue",
    to_issue: { id: "i3", identifier: "VTX-3" },
  },
  {
    ...base,
    id: "e6",
    kind: "system",
    action: "attachment_added",
    attachment: { id: "a1", filename: "shot.png" },
  },
  {
    ...base,
    id: "e7",
    kind: "status_change",
    from_status: "pending",
    to_status: "accepted",
    action: "accept",
    handler_change: { from: null, to: { type: "member", id: "u2", name: "Bob" } },
  },
  {
    ...base,
    id: "e8",
    actor_type: "system",
    actor_id: "00000000-0000-0000-0000-000000000000",
    actor_name: undefined,
    kind: "system",
    from_status: "accepted",
    to_status: "in_progress",
    action: "sync_issue",
    handler_change: {
      from: { type: "member", id: "u2", name: "Bob" },
      to: { type: "member", id: "u3", name: "Carol" },
    },
  },
];

it("shows operator, exact time, initial state and change details for each event", () => {
  renderWithI18n(<FeedbackEventTimeline events={events} typeKey="problem" />, { locale: "en" });
  // Every event names its operator and time.
  expect(screen.getAllByText(/^Operator: /)).toHaveLength(events.length);
  expect(screen.getAllByText(/^Time: /)).toHaveLength(events.length);

  expect(screen.getByText("Ada submitted the feedback")).toBeInTheDocument();
  expect(screen.getByText("Initial state: Pending · Handler: Unassigned")).toBeInTheDocument();

  expect(screen.getByText("Ada changed the handler")).toBeInTheDocument();
  expect(screen.getAllByText('Handler changed from "Unassigned" to "Bob"').length).toBeGreaterThanOrEqual(2);

  expect(screen.getByText("Ada edited the feedback")).toBeInTheDocument();
  expect(screen.getByText("Old title", { selector: "del" })).toBeInTheDocument();
  expect(screen.getByText("New title")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Details edited" })).toBeInTheDocument();

  expect(screen.getByText('Linked task changed from "VTX-1" to "VTX-2"')).toBeInTheDocument();
  expect(screen.getByText('Added linked task "VTX-3"')).toBeInTheDocument();
  expect(screen.getByText("Attachment: shot.png")).toBeInTheDocument();

  expect(screen.getByText('Changed from "Pending" to "Accepted"')).toBeInTheDocument();
  expect(screen.getAllByText('Handler changed from "Unassigned" to "Bob"').length).toBeGreaterThanOrEqual(2);

  expect(screen.getByText("System · In development")).toBeInTheDocument();
  expect(screen.getByText('Handler changed from "Bob" to "Carol"')).toBeInTheDocument();
  expect(screen.getByText("Operator: System")).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/assignment|status_change|· system/);
});

it("uses the zh-Hans phrases", () => {
  renderWithI18n(
    <FeedbackEventTimeline
      events={[events[0]!, events[1]!, events[2]!, events[7]!]}
      typeKey="problem"
    />,
    { locale: "zh-Hans" },
  );
  expect(screen.getByText("Ada 提交反馈")).toBeInTheDocument();
  expect(screen.getByText("初始状态：待处理 · 处理人：未指派")).toBeInTheDocument();
  expect(screen.getByText("Ada 更改了处理人")).toBeInTheDocument();
  expect(screen.getByText('处理人由"未指派"变更为"Bob"')).toBeInTheDocument();
  expect(screen.getByText('处理人由"Bob"变更为"Carol"')).toBeInTheDocument();
  expect(screen.getAllByText("操作人：Ada").length).toBeGreaterThanOrEqual(2);
  expect(screen.getByText("操作人：系统")).toBeInTheDocument();
  expect(screen.getAllByText(/^时间：/)).toHaveLength(4);
});

it("falls back to a note when an older event did not record change details", () => {
  renderWithI18n(
    <FeedbackEventTimeline
      events={[
        { ...base, id: "old-1", kind: "assignment", action: "set_handler" },
        { ...base, id: "old-2", kind: "system", action: "updated" },
      ]}
      typeKey="problem"
    />,
    { locale: "zh-Hans" },
  );
  expect(screen.getAllByText("未记录具体变更内容")).toHaveLength(2);
});

it("tells an unlinked, an unavailable and an unrecorded task apart", () => {
  const link = { ...base, kind: "status_change", action: "link_issue" };
  const task = { id: "i1", identifier: "VTX-1" };
  renderWithI18n(
    <FeedbackEventTimeline
      events={[
        { ...link, id: "first", from_issue_state: "none", to_issue_state: "visible", to_issue: task },
        { ...link, id: "hidden", from_issue_state: "none", to_issue_state: "unavailable" },
        { ...link, id: "unlinked", from_issue_state: "unavailable", to_issue_state: "none" },
        { ...link, id: "old", to_issue_state: "visible", to_issue: task },
        { ...link, id: "old-unlinked", to_issue_state: "none" },
        { ...link, id: "added", action: "add_issue", to_issue_state: "unavailable" },
        { ...link, id: "synced", action: "sync_issue", to_issue_state: "visible", to_issue: task },
      ]}
    />,
    { locale: "zh-Hans" },
  );
  const lines = screen.getAllByText(/任务.*["：]|已取消关联任务/, { selector: "p" }).map((el) => el.textContent);
  expect(lines).toEqual([
    '关联任务由"未关联"变更为"VTX-1"',
    '关联任务由"未关联"变更为"无法查看的任务"',
    '关联任务由"无法查看的任务"变更为"未关联"',
    '关联任务变更为"VTX-1"',
    "已取消关联任务",
    '追加关联任务"无法查看的任务"',
    "关联任务：VTX-1",
  ]);
});

it("does not claim a task was unlinked when the server sent no state", () => {
  renderWithI18n(
    <FeedbackEventTimeline
      events={[{ ...base, id: "legacy", kind: "status_change", action: "link_issue" }]}
    />,
    { locale: "en" },
  );
  expect(screen.getByText("Ada changed the linked task")).toBeInTheDocument();
  expect(screen.queryByText(/None|can't view/)).toBeNull();
});

it("folds an edit of the details and keeps short fields inline", () => {
  const from = `${"old line\n".repeat(400)}![shot](https://example.test/before.png)`;
  const to = `${"new line\n".repeat(400)}`;
  renderWithI18n(
    <FeedbackEventTimeline
      events={[{
        ...base, id: "edit", kind: "system", action: "updated",
        changes: [
          { field: "title", from: "旧标题", to: "新标题" },
          { field: "body", from, to },
          { field: "scene_key", from: "a", to: "b" },
          { field: "type_key", from: "problem", to: "requirement" },
        ],
      }]}
      sceneLabel={(key) => `场景 ${key}`}
    />,
    { locale: "zh-Hans" },
  );
  for (const text of ["旧标题", "新标题", "场景 a", "场景 b", "问题", "需求"]) {
    expect(screen.getByText(text)).toBeInTheDocument();
  }
  const toggle = screen.getByRole("button", { name: "详情已修改" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(document.body.textContent).not.toMatch(/old line|new line/);

  fireEvent.click(toggle);
  const before = screen.getByRole("region", { name: "修改前" });
  const after = screen.getByRole("region", { name: "修改后" });
  expect(before).toHaveTextContent("https://example.test/before.png");
  expect(after).toHaveTextContent("new line");
  for (const side of [before, after]) expect(side.className).toMatch(/\bmax-h-\d+\b.*\boverflow-y-auto\b/);
});

it("shows what was first submitted, and only what an older submission recorded", () => {
  const { unmount } = renderWithI18n(
    <FeedbackEventTimeline events={[events[0]!]} sceneLabel={() => "反馈中心"} />,
    { locale: "zh-Hans" },
  );
  for (const text of ["标题：Old title", "反馈类型：问题", "反馈场景：反馈中心"]) {
    expect(screen.getByText(text)).toBeInTheDocument();
  }
  unmount();
  renderWithI18n(
    <FeedbackEventTimeline
      events={[{ ...base, id: "old", kind: "system", action: "created", initial: { status: "pending", handler: null } }]}
    />,
    { locale: "zh-Hans" },
  );
  expect(screen.getByText(/^初始状态：/)).toBeInTheDocument();
  expect(screen.queryByText(/^(标题|反馈类型|反馈场景)：/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/undefined/);
});

it("shows times in the viewer's preferred time zone", () => {
  renderWithI18n(<FeedbackEventTimeline events={[events[1]!]} />, { locale: "en" });
  expect(screen.getByText("Time: 2026-01-01T00:00:00Z Pacific/Chatham")).toBeInTheDocument();
});

it("names a removed attachment", () => {
  renderWithI18n(
    <FeedbackEventTimeline
      events={[{ ...base, id: "gone", kind: "system", action: "attachment_removed", attachment: { id: "a1", filename: "shot.png" } }]}
    />,
    { locale: "zh-Hans" },
  );
  expect(screen.getByText("Ada 移除了附件")).toBeInTheDocument();
  expect(screen.getByText(/shot\.png/)).toBeInTheDocument();
});
