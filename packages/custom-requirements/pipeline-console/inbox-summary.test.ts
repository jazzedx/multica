import { describe, expect, it } from "vitest";
import {
  describeStuckGuidance,
  INBOX_SLA_SECONDS,
  isInboxOverdue,
  resolveStuckOwner,
  resolveWaitedSeconds,
  stuckNextStep,
  summarizeInbox,
} from "./inbox-summary";
import type { InboxEscalation, InboxSignoff, InboxStuck } from "./model";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");

function since(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

function stuck(overrides: Partial<InboxStuck> = {}): InboxStuck {
  return {
    id: "stuck-1",
    kind: "dispatched_no_evidence",
    node_id: "node-1",
    node_identifier: "MULT-1",
    node_title: "卡住节点",
    issue_id: "issue-1",
    issue_identifier: "MULT-1",
    gate_name: "G2 方案设计",
    station_key: "flow_design",
    station_name: "方案设计",
    status_key: "flow_design",
    issue_status: "flow_design",
    reason: "长时间没有收到证据",
    waiting_since: since(7200),
    waited_seconds: 7200,
    evidence_count: 0,
    chain_error: null,
    can_redispatch: true,
    can_takeover: true,
    can_terminate: true,
    ...overrides,
  };
}

function signoff(waitingSeconds: number): InboxSignoff {
  return {
    id: "signoff-1",
    waiting_since: since(waitingSeconds),
  } as InboxSignoff;
}

function escalation(waitingSeconds: number): InboxEscalation {
  return {
    id: "escalation-1",
    waiting_since: since(waitingSeconds),
  } as InboxEscalation;
}

describe("inbox summary", () => {
  it("returns zeroes for missing inbox snapshots", () => {
    expect(summarizeInbox(null, NOW)).toEqual({
      total: 0,
      signoff: 0,
      stuck: 0,
      escalation: 0,
      overdueStuck: 0,
      longestWaitSeconds: null,
      avgWaitSeconds: null,
    });
    expect(summarizeInbox(undefined, NOW)).toEqual({
      total: 0,
      signoff: 0,
      stuck: 0,
      escalation: 0,
      overdueStuck: 0,
      longestWaitSeconds: null,
      avgWaitSeconds: null,
    });
    expect(
      summarizeInbox({ waiting_signoffs: [], escalations: [] }, NOW),
    ).toMatchObject({ total: 0, stuck: 0, overdueStuck: 0, longestWaitSeconds: null });
  });

  it("unifies counts across signoff, stuck and escalation while splitting by type", () => {
    const summary = summarizeInbox(
      {
        waiting_signoffs: [signoff(3600)],
        escalations: [escalation(7200)],
        stuck: [stuck({ waited_seconds: 86401, waiting_since: since(86401) }), stuck({ id: "stuck-2" })],
      },
      NOW,
    );
    expect(summary).toEqual({
      total: 4,
      signoff: 1,
      stuck: 2,
      escalation: 1,
      overdueStuck: 1,
      longestWaitSeconds: 86401,
      avgWaitSeconds: Math.round((3600 + 7200 + 86401 + 7200) / 4),
    });
  });

  it("reports stuck=2 with signoff=0 and escalation=0 without falling back to server metrics", () => {
    const summary = summarizeInbox(
      {
        waiting_signoffs: [],
        escalations: [],
        stuck: [stuck(), stuck({ id: "stuck-2" })],
      },
      NOW,
    );
    expect(summary.total).toBe(2);
    expect(summary.signoff).toBe(0);
    expect(summary.stuck).toBe(2);
    expect(summary.escalation).toBe(0);
  });

  it("treats exactly 24h as on time and strictly above 24h as overdue", () => {
    expect(isInboxOverdue(INBOX_SLA_SECONDS)).toBe(false);
    expect(isInboxOverdue(INBOX_SLA_SECONDS + 1)).toBe(true);
    expect(isInboxOverdue(null)).toBe(false);
    expect(isInboxOverdue(undefined)).toBe(false);
    expect(isInboxOverdue(Number.NaN)).toBe(false);
  });

  it("does not count overdue signoff or escalation items", () => {
    const summary = summarizeInbox(
      {
        waiting_signoffs: [signoff(INBOX_SLA_SECONDS + 100)],
        escalations: [escalation(INBOX_SLA_SECONDS + 200)],
        stuck: [],
      },
      NOW,
    );
    expect(summary.overdueStuck).toBe(0);
    expect(summary.longestWaitSeconds).toBe(INBOX_SLA_SECONDS + 200);
  });

  it("uses the maximum of waiting_since and waited_seconds", () => {
    expect(
      resolveWaitedSeconds({
        waitingSince: since(3600),
        waitedSeconds: 7200,
        now: NOW,
      }),
    ).toBe(7200);
    expect(
      resolveWaitedSeconds({
        waitingSince: since(9000),
        waitedSeconds: 7200,
        now: NOW,
      }),
    ).toBe(9000);
    expect(resolveWaitedSeconds({ waitedSeconds: 12.6, now: NOW })).toBe(13);
    expect(resolveWaitedSeconds({ waitedSeconds: 0, now: NOW })).toBe(0);
  });

  it("ignores invalid waiting inputs", () => {
    expect(resolveWaitedSeconds({ now: NOW })).toBeNull();
    expect(resolveWaitedSeconds({ waitingSince: "not-a-date", now: NOW })).toBeNull();
    expect(resolveWaitedSeconds({ waitingSince: "", waitedSeconds: -1, now: NOW })).toBeNull();
    expect(resolveWaitedSeconds({ waitedSeconds: Number.POSITIVE_INFINITY, now: NOW })).toBeNull();
    expect(resolveWaitedSeconds({ waitingSince: "not-a-date", waitedSeconds: 30, now: NOW })).toBe(30);
    expect(resolveWaitedSeconds({ waitingSince: since(3600), now: NOW - 7200 * 1000 })).toBe(0);
  });
});

describe("stuck guidance", () => {
  it("resolves owners in priority order", () => {
    const node = { assignee: "节点负责人 A" };
    const station = { name: "方案设计", handler_type: "member", handler_id: "member-1" };
    expect(
      resolveStuckOwner({
        item: stuck({
          followup: {
            active: true,
            actor: "接管人 B",
          } as InboxStuck["followup"],
        }),
        node,
        station,
        runInitiator: "发起人 C",
      }),
    ).toEqual({ source: "takeover_actor", descriptor: "人工接管人", label: "接管人 B" });

    expect(
      resolveStuckOwner({ item: stuck(), node, station, runInitiator: "发起人 C" }),
    ).toEqual({ source: "node_assignee", descriptor: "节点负责人", label: "节点负责人 A" });

    expect(
      resolveStuckOwner({
        item: stuck({ latest_task_run: { agent_name: "设计 Agent" } as InboxStuck["latest_task_run"] }),
        node: { assignee: "—" },
        station,
        runInitiator: "发起人 C",
      }),
    ).toEqual({ source: "task_run_agent", descriptor: "执行 Agent", label: "设计 Agent" });

    expect(
      resolveStuckOwner({ item: stuck(), node: { assignee: "" }, station, runInitiator: "发起人 C" }),
    ).toEqual({ source: "station_handler", descriptor: "工位负责人", label: "方案设计" });

    expect(
      resolveStuckOwner({
        item: stuck(),
        node: { assignee: "未指派" },
        station: { name: "方案设计", handler_type: "agent", handler_id: "" },
        runInitiator: "发起人 C",
      }),
    ).toEqual({ source: "run_initiator", descriptor: "运行发起人", label: "发起人 C" });

    expect(
      resolveStuckOwner({
        item: stuck({ latest_task_run: { agent_name: "--" } as InboxStuck["latest_task_run"] }),
        node: { assignee: "-" },
        station: { name: "方案设计", handler_type: "none", handler_id: "x" },
        runInitiator: "—",
      }),
    ).toEqual({ source: "unassigned", descriptor: "未指派", label: "请先在 Issue 指派负责人" });
  });

  it("ignores placeholders on takeover actors and falls through", () => {
    expect(
      resolveStuckOwner({
        item: stuck({
          followup: { active: true, actor: "未指派" } as InboxStuck["followup"],
        }),
        node: { assignee: "负责人 A" },
      }),
    ).toEqual({ source: "node_assignee", descriptor: "节点负责人", label: "负责人 A" });
  });

  it("returns next-step copy for every stuck kind", () => {
    for (const kind of [
      "blocked",
      "evidence_pending",
      "dispatched_no_evidence",
      "evidence_chain_invalid",
    ] as const) {
      expect(stuckNextStep(stuck({ kind })).length).toBeGreaterThan(0);
    }
    expect(
      stuckNextStep(stuck({ kind: "unknown" as InboxStuck["kind"] })),
    ).toContain("重新派发");
  });

  it("describes guidance using trimmed reason and resolved owner", () => {
    const item = stuck({ reason: "  原因说明  " });
    const guidance = describeStuckGuidance({
      item,
      station: { name: "方案设计", handler_type: "member", handler_id: "member-1" },
    });
    expect(guidance).toEqual({
      why: "原因说明",
      nextOwner: { source: "station_handler", descriptor: "工位负责人", label: "方案设计" },
      nextStep: stuckNextStep(item),
    });
    expect(describeStuckGuidance({ item: stuck({ reason: "   " }) }).why).toBe("—");
  });
});
