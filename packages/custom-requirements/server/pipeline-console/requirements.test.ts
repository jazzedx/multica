// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { loadDemoEnvelope } from "./git";
import {
  MAX_INBOX_TASK_RUNS,
  attachInboxFacts,
  attachInboxRequirements,
  attachInboxSignoffFacts,
  attachStuckIssueFacts,
  fetchInboxIssueFacts,
  fetchInboxRequirements,
  parseIssueRequirements,
  parseTaskRuns,
  type InboxIssueFact,
} from "./requirements";
import type {
  InboxEscalation,
  InboxRequirements,
  InboxSignoff,
  InboxStuck,
  SnapshotEnvelope,
} from "../../pipeline-console/model";

const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("parseIssueRequirements", () => {
  it("extracts acceptance criteria from the description and station requirements from the latest dispatch comment", () => {
    const description = [
      "## 背景",
      "把方案设计评审页的要求和产出物放清楚。",
      "",
      "## 验收标准",
      "- 页面展示任务描述与要求正文",
      "- 方案文档默认展开",
      "",
      "## 范围",
      "仅改控制台。",
    ].join("\n");
    const comments = [
      { content: "## 独立评审派发\n- 无工位要求", created_at: "2026-12-20T10:00:00Z" },
      {
        content: [
          "## 流水线派发 / Pipeline dispatch",
          "- Node: MULT-225",
          "### 工位要求",
          "纯文档交付：提交限定在 docs/ 白名单内。",
        ].join("\n"),
        created_at: "2026-12-20T11:00:00Z",
      },
    ];

    const parsed = parseIssueRequirements({ description, comments });

    expect(parsed).toEqual({
      description: "## 背景\n把方案设计评审页的要求和产出物放清楚。\n\n## 范围\n仅改控制台。",
      clauses: [
        { title: "验收标准", content: "- 页面展示任务描述与要求正文\n- 方案文档默认展开" },
        { title: "工位要求", content: "纯文档交付：提交限定在 docs/ 白名单内。" },
      ],
    });
  });

  it("supports bold labels and returns null when the issue has no requirement text", () => {
    expect(
      parseIssueRequirements({
        description: "任务说明。\n\n**验收标准**：\n- 支持导出\n- 支持筛选",
      }),
    ).toEqual({
      description: "任务说明。",
      clauses: [{ title: "验收标准", content: "- 支持导出\n- 支持筛选" }],
    });
    expect(parseIssueRequirements({ description: "", comments: [] })).toBeNull();
  });
});

describe("fetchInboxRequirements", () => {
  it("loads issue and comments through the Multica API and tolerates failures", async () => {
    const requested: Array<{ url: string; headers: unknown }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requested.push({ url, headers: init?.headers });
      if (url.endsWith("/api/issues/issue-1")) {
        return response({
          id: "issue-1",
          description: "## 验收标准\n- 要求一\n",
        });
      }
      if (url.endsWith("/api/issues/issue-1/comments")) {
        return response([
          {
            content: "### 工位要求\n只改文档。",
            created_at: "2026-12-20T11:00:00Z",
          },
        ]);
      }
      if (url.endsWith("/api/issues/issue-2")) return response({ error: "boom" }, 500);
      return response({}, 404);
    });

    const result = await fetchInboxRequirements({
      apiBase: "http://api.test/",
      headers: { Cookie: "session=abc" },
      issues: [
        { issueId: "issue-1", issueIdentifier: "MULT-1" },
        { issueId: "issue-1", issueIdentifier: "MULT-1" },
        { issueId: "issue-2", issueIdentifier: "MULT-2" },
      ],
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.get("issue-1")).toEqual({
      description: "",
      clauses: [
        { title: "验收标准", content: "- 要求一" },
        { title: "工位要求", content: "只改文档。" },
      ],
    });
    expect(result.has("issue-2")).toBe(false);
    expect(requested).toHaveLength(4);
    expect(requested.every((item) => item.url.startsWith("http://api.test/api/issues/"))).toBe(true);
    expect(requested[0]!.headers).toEqual({ Cookie: "session=abc" });
  });

  it("returns the live Issue status together with requirement text", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/issues/issue-1")) {
        return response({
          id: "issue-1",
          status: "station_7",
          description: "## 验收标准\n- 要求一\n",
        });
      }
      if (url.endsWith("/api/issues/issue-1/comments")) return response([]);
      return response({}, 404);
    });

    const result = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [{ issueId: "issue-1", issueIdentifier: "MULT-1" }],
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.get("issue-1")?.status).toBe("station_7");
    expect(result.get("issue-1")?.requirements?.clauses).toEqual([
      { title: "验收标准", content: "- 要求一" },
    ]);
  });

  it("loads the latest failed task run and latest comment for stuck handling", async () => {
    const requested: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith("/api/issues/issue-1")) return response({ id: "issue-1", status: "todo" });
      if (url.endsWith("/api/issues/issue-1/comments")) {
        return response([
          {
            author_type: "member",
            content: "## 流水线派发\n- Node: MULT-224",
            created_at: "2026-12-21T09:44:14Z",
          },
          {
            author_type: "agent",
            content: "## MULT-224 结论：过期返工节点\n\n无需重做。",
            created_at: "2026-12-21T09:58:32Z",
          },
        ]);
      }
      if (url.endsWith("/api/issues/issue-1/task-runs")) {
        return response([
          {
            status: "failed",
            attempt: 1,
            max_attempts: 2,
            error: "HTTP 429 使用量已超出频率限制",
            started_at: "2026-12-21T09:58:19Z",
            completed_at: "2026-12-21T09:58:32Z",
          },
        ]);
      }
      return response({}, 404);
    });

    const facts = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [{ issueId: "issue-1", issueIdentifier: "MULT-224" }],
      includeTaskRuns: true,
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(requested.some((url) => url.endsWith("/api/issues/issue-1/task-runs"))).toBe(true);
    expect(facts.get("issue-1")).toMatchObject({
      status: "todo",
      latest_task_run: {
        status: "failed",
        attempt: 1,
        max_attempts: 2,
        error: "HTTP 429 使用量已超出频率限制",
        at: "2026-12-21T09:58:32Z",
      },
      latest_comment: {
        author_type: "agent",
        excerpt: "MULT-224 结论：过期返工节点 无需重做。",
        at: "2026-12-21T09:58:32Z",
      },
    });
  });

  it("extracts the last agent output, run duration and visible comment text for stuck decisions", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/issues/issue-1")) return response({ id: "issue-1", status: "flow_design" });
      if (url.endsWith("/api/issues/issue-1/comments")) {
        return response([
          {
            author_type: "agent",
            author_id: "agent-1",
            content: "## 设计结论\n\n方案已整理在会话里，尚未写入证据目录。",
            created_at: "2026-12-21T14:42:10Z",
          },
          {
            author_type: "member",
            author_id: "member-1",
            content: "/note <!-- analysis:session requirement=MULT-228 -->",
            created_at: "2026-12-22T03:35:00Z",
          },
        ]);
      }
      if (url.endsWith("/api/issues/issue-1/task-runs")) {
        return response([
          {
            status: "completed",
            attempt: 1,
            max_attempts: 2,
            agent_id: "agent-1",
            started_at: "2026-12-21T14:38:51Z",
            completed_at: "2026-12-21T14:42:42Z",
            result: {
              output: "已完成方案梳理，输出文档在会话附件中，未提交 implementation 证据。",
              session_id: "session-1",
            },
          },
        ]);
      }
      return response({}, 404);
    });

    const facts = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [{ issueId: "issue-1", issueIdentifier: "MULT-228" }],
      includeTaskRuns: true,
      nameDirectory: { "agent-1": "方案设计 Agent", "member-1": "xhb" },
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(facts.get("issue-1")?.latest_task_run).toEqual({
      status: "completed",
      attempt: 1,
      max_attempts: 2,
      error: null,
      started_at: "2026-12-21T14:38:51Z",
      completed_at: "2026-12-21T14:42:42Z",
      at: "2026-12-21T14:42:42Z",
      duration_seconds: 231,
      output: "已完成方案梳理，输出文档在会话附件中，未提交 implementation 证据。",
      agent_name: "方案设计 Agent",
    });
    expect(facts.get("issue-1")?.latest_comment).toEqual({
      author_type: "agent",
      author_name: "方案设计 Agent",
      excerpt: "设计结论 方案已整理在会话里，尚未写入证据目录。",
      at: "2026-12-21T14:42:10Z",
    });
  });

  it("omits task-run and comment fields when their API calls fail", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/issues/issue-1")) return response({ id: "issue-1", status: "todo" });
      return response({}, 500);
    });
    const facts = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [{ issueId: "issue-1", issueIdentifier: "MULT-224" }],
      includeTaskRuns: true,
      fetchImpl: fetchImpl as typeof fetch,
    });
    const fact = facts.get("issue-1");
    expect(fact?.status).toBe("todo");
    expect(fact?.latest_task_run).toBeUndefined();
    expect(fact?.latest_comment).toBeUndefined();
  });
});

describe("attachInboxRequirements", () => {
  it("attaches requirements only to matching sign-offs", () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const baseSnapshot = demoEnvelope.snapshot;
    const signoff = {
      id: "signoff:node-1:gate",
      node_id: "node-1",
      node_identifier: "MULT-1",
      node_title: "设计",
      issue_id: "issue-1",
      issue_identifier: "MULT-1",
      gate_name: "G3 方案设计确认",
      station_key: "gate",
      status_key: "gate",
      status_name: "方案设计确认",
      next_status_key: null,
      back_status_key: null,
      waiting_since: "2026-12-20T11:00:00Z",
      conditions: [],
      changed_files: [],
      evidence_path: null,
      gate_hash: null,
    };
    const envelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...baseSnapshot,
        inbox: { ...baseSnapshot.inbox, waiting_signoffs: [signoff] },
      },
    };
    const requirement: InboxRequirements = {
      description: "任务说明",
      clauses: [{ title: "验收标准", content: "- 要求一" }],
    };

    const attached = attachInboxRequirements(envelope, new Map([["issue-1", requirement]]));
    expect(attached.available).toBe(true);
    if (!attached.available) return;
    expect(attached.snapshot.inbox.waiting_signoffs[0]?.requirements).toEqual(requirement);
    expect(envelope.available && envelope.snapshot.inbox.waiting_signoffs[0]?.requirements).toBeUndefined();

    const untouched = attachInboxRequirements(envelope, new Map([["issue-other", requirement]]));
    expect(untouched).toBe(envelope);
  });
});

describe("attachStuckIssueFacts", () => {
  it("attaches task-run and comment facts to matching stuck items only", () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const baseSnapshot = demoEnvelope.snapshot;
    const stuck: InboxStuck = {
      id: "stuck:node-1",
      run_id: "run-1",
      kind: "dispatched_no_evidence",
      node_id: "node-1",
      node_identifier: "MULT-224",
      node_title: "修复 MULT-222 门禁失败 #1",
      issue_id: "issue-1",
      issue_identifier: "MULT-224",
      gate_name: "G1 待办 · 卡住",
      station_key: "todo",
      station_name: "待办",
      status_key: "todo",
      issue_status: "todo",
      reason: "节点已派发到「待办」超过 10 分钟仍未收到证据",
      waiting_since: "2026-12-21T09:44:14.000Z",
      waited_seconds: 900,
      evidence_count: 0,
      chain_error: null,
      can_redispatch: true,
      can_takeover: true,
      can_terminate: true,
    };
    const envelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...baseSnapshot,
        inbox: { ...baseSnapshot.inbox, waiting_signoffs: [], escalations: [], stuck: [stuck] },
      },
    };
    const taskRun = {
      status: "failed",
      attempt: 1,
      max_attempts: 2,
      error: "HTTP 429",
      at: "2026-12-21T09:58:32.000Z",
    };
    const comment = {
      author_type: "agent",
      excerpt: "过期返工节点",
      at: "2026-12-21T09:58:32.000Z",
    };
    const requirements = {
      description: "任务说明",
      clauses: [{ title: "验收标准", content: "- 要求一" }],
    };
    const facts = new Map([
      [
        "issue-1",
        {
          status: "todo",
          requirements,
          latest_task_run: taskRun,
          latest_comment: comment,
        },
      ],
    ]);

    const attached = attachStuckIssueFacts(envelope, facts);
    if (!attached.available) throw new Error("expected available envelope");
    expect(attached.snapshot.inbox.stuck?.[0]?.requirements).toEqual(requirements);
    expect(attached.snapshot.inbox.stuck?.[0]?.latest_task_run).toEqual(taskRun);
    expect(attached.snapshot.inbox.stuck?.[0]?.latest_comment).toEqual(comment);
    expect(envelope.available && envelope.snapshot.inbox.stuck?.[0]?.requirements).toBeUndefined();
    expect(envelope.available && envelope.snapshot.inbox.stuck?.[0]?.latest_task_run).toBeUndefined();

    const emptyFacts = attachStuckIssueFacts(envelope, new Map());
    expect(emptyFacts).toBe(envelope);
    const unmatched = attachStuckIssueFacts(envelope, new Map([["issue-other", { status: "todo", latest_task_run: null }]]));
    expect(unmatched).toBe(envelope);
  });
});

describe("live issue owner facts", () => {
  it("resolves the live assignee to a readable owner and attaches it to sign-offs", async () => {
    const memberId = "30dc0192-201a-4ca2-8435-622c1fd8ae24";
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/issues/issue-1")) {
        return response({
          id: "issue-1",
          status: "flow_design_review",
          assignee_id: memberId,
          assignee_type: "member",
        });
      }
      if (url.endsWith("/api/issues/issue-1/comments")) return response([]);
      return response({}, 404);
    });
    const facts = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [{ issueId: "issue-1", issueIdentifier: "MULT-238" }],
      nameDirectory: { [memberId]: "XHB" },
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(facts.get("issue-1")?.owner).toEqual({ id: memberId, type: "member", label: "XHB" });

    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const baseSnapshot = demoEnvelope.snapshot;
    const signoff = {
      id: "signoff:node-1:flow_design_review",
      node_id: "node-1",
      node_identifier: "MULT-238",
      node_title: "设计确认",
      issue_id: "issue-1",
      issue_identifier: "MULT-238",
      gate_name: "G3 方案设计确认",
      station_key: "flow_design_review",
      status_key: "flow_design_review",
      status_name: "方案设计确认",
      next_status_key: "station_7",
      back_status_key: "flow_design",
      waiting_since: "2026-12-22T11:00:00Z",
      conditions: [],
      changed_files: [],
      evidence_path: null,
      gate_hash: null,
    };
    const envelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...baseSnapshot,
        inbox: { ...baseSnapshot.inbox, waiting_signoffs: [signoff] },
      },
    };
    const attached = attachInboxSignoffFacts(envelope, facts);
    expect(attached.available).toBe(true);
    if (!attached.available) return;
    expect(attached.snapshot.inbox.waiting_signoffs[0]?.owner).toEqual({
      id: memberId,
      type: "member",
      label: "XHB",
    });
    expect(envelope.available && envelope.snapshot.inbox.waiting_signoffs[0]?.owner).toBeUndefined();
  });

  it("attaches the live owner to matching sign-offs through the route-shared facts hook", () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const baseSnapshot = demoEnvelope.snapshot;
    const signoff = {
      id: "signoff:node-owner:flow_design_review",
      node_id: "node-owner",
      node_identifier: "MULT-242",
      node_title: "返工节点",
      issue_id: "issue-owner",
      issue_identifier: "MULT-242",
      gate_name: "G3 方案设计确认",
      station_key: "flow_design_review",
      status_key: "flow_design_review",
      status_name: "方案设计确认",
      next_status_key: "station_7",
      back_status_key: "flow_design",
      waiting_since: "2026-12-22T15:00:00Z",
      conditions: [],
      changed_files: [],
      evidence_path: null,
      gate_hash: null,
    };
    const envelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...baseSnapshot,
        inbox: { ...baseSnapshot.inbox, waiting_signoffs: [signoff], stuck: [] },
      },
    };
    const facts = new Map([
      [
        "issue-owner",
        {
          status: "flow_design_review",
          owner: { id: "member-1", type: "member" as const, label: "XHB" },
        },
      ],
    ]);
    const attached = attachStuckIssueFacts(envelope, facts);
    expect(attached.available).toBe(true);
    if (!attached.available) return;
    expect(attached.snapshot.inbox.waiting_signoffs[0]?.owner).toEqual({
      id: "member-1",
      type: "member",
      label: "XHB",
    });
    expect(attachStuckIssueFacts(envelope, new Map([["issue-other", { status: "todo" }]]))).toBe(
      envelope,
    );
  });

  it("keeps squad owners readable instead of falling back to unassigned", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/issues/issue-squad")) {
        return response({
          id: "issue-squad",
          status: "flow_design_review",
          assignee_id: "squad-1",
          assignee_type: "squad",
        });
      }
      if (url.endsWith("/api/issues/issue-squad/comments")) return response([]);
      return response({}, 404);
    });
    const facts = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [{ issueId: "issue-squad", issueIdentifier: "MULT-242" }],
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(facts.get("issue-squad")?.owner).toEqual({
      id: "squad-1",
      type: "squad",
      label: "Squad squad-1…",
    });
  });
});

describe("parseTaskRuns", () => {
  it("returns recent task runs newest first, bounded and with timing, output and agent", () => {
    const raw = Array.from({ length: MAX_INBOX_TASK_RUNS + 2 }, (_value, index) => ({
      id: `run-${index}`,
      status: index % 2 === 0 ? "completed" : "failed",
      attempt: index + 1,
      max_attempts: 10,
      agent_id: "agent-1",
      started_at: `2026-12-21T10:${String(index).padStart(2, "0")}:00Z`,
      completed_at: `2026-12-21T10:${String(index).padStart(2, "0")}:30Z`,
      error: index % 2 === 1 ? "boom" : null,
      failure_reason: index % 2 === 1 ? "failed" : null,
      result: { output: `输出 ${index}` },
    }));

    const runs = parseTaskRuns({ task_runs: raw }, { "agent-1": "开发 Agent" });
    expect(runs).toHaveLength(MAX_INBOX_TASK_RUNS);
    expect(runs[0]).toMatchObject({
      id: `run-${MAX_INBOX_TASK_RUNS + 1}`,
      attempt: MAX_INBOX_TASK_RUNS + 2,
      started_at: `2026-12-21T10:${String(MAX_INBOX_TASK_RUNS + 1).padStart(2, "0")}:00Z`,
      completed_at: `2026-12-21T10:${String(MAX_INBOX_TASK_RUNS + 1).padStart(2, "0")}:30Z`,
      duration_seconds: 30,
      output: `输出 ${MAX_INBOX_TASK_RUNS + 1}`,
      agent_name: "开发 Agent",
    });
    expect(runs[0]!.at! > runs[1]!.at!).toBe(true);
    expect(parseTaskRuns([])).toEqual([]);
    expect(parseTaskRuns(null)).toEqual([]);
  });
});

describe("fetchInboxIssueFacts status tracking", () => {
  it("records read states and keeps failed entries so the UI can show a read failure", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/issues/issue-1")) return response({ id: "issue-1", status: "flow_review" });
      if (url.endsWith("/api/issues/issue-1/comments")) return response([]);
      if (url.endsWith("/api/issues/issue-1/task-runs")) return response([]);
      return response({ error: "boom" }, 500);
    });

    const facts = await fetchInboxIssueFacts({
      apiBase: "http://api.test",
      issues: [
        { issueId: "issue-1", issueIdentifier: "MULT-1" },
        { issueId: "issue-2", issueIdentifier: "MULT-2" },
      ],
      includeTaskRuns: true,
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(facts.get("issue-1")).toMatchObject({
      status: "flow_review",
      task_runs: [],
      latest_task_run: null,
      latest_comment: null,
      facts_status: { task_runs: "ok", comments: "ok" },
    });
    expect(facts.get("issue-2")).toMatchObject({
      status: "",
      facts_status: { task_runs: "failed", comments: "failed" },
    });
    expect(facts.get("issue-2")?.latest_task_run).toBeUndefined();
  });
});

describe("attachInboxFacts", () => {
  it("attaches run process, last stop facts and read status to sign-offs, escalations and stuck items", () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const baseSnapshot = demoEnvelope.snapshot;
    const signoff: InboxSignoff = {
      id: "signoff:node-1:gate",
      node_id: "node-1",
      node_identifier: "MULT-1",
      node_title: "设计",
      issue_id: "issue-1",
      issue_identifier: "MULT-1",
      gate_name: "G3 方案设计确认",
      station_key: "gate",
      status_key: "gate",
      status_name: "方案设计确认",
      next_status_key: null,
      back_status_key: null,
      waiting_since: "2026-12-20T11:00:00Z",
      conditions: [],
      changed_files: [],
      evidence_path: null,
      gate_hash: null,
    };
    const escalation: InboxEscalation = {
      id: "escalation:node-2:gate",
      node_id: "node-2",
      node_identifier: "MULT-2",
      node_title: "开发",
      issue_id: "issue-2",
      issue_identifier: "MULT-2",
      gate_name: "G4 开发门禁",
      station_key: "station_7",
      reason: "重试超限",
      waiting_since: "2026-12-20T11:00:00Z",
      max_retries: 2,
      attempts: [],
      evidence_path: null,
      gate_hash: null,
    };
    const stuck: InboxStuck = {
      id: "stuck:node-3",
      run_id: "run-1",
      kind: "dispatched_no_evidence",
      node_id: "node-3",
      node_identifier: "MULT-3",
      node_title: "卡住",
      issue_id: "issue-3",
      issue_identifier: "MULT-3",
      gate_name: "G1 待办 · 卡住",
      station_key: "todo",
      station_name: "待办",
      status_key: "todo",
      issue_status: "todo",
      reason: "卡住",
      waiting_since: "2026-12-20T11:00:00Z",
      waited_seconds: 900,
      evidence_count: 0,
      chain_error: null,
      can_redispatch: true,
      can_takeover: true,
      can_terminate: true,
    };
    const envelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...baseSnapshot,
        inbox: { ...baseSnapshot.inbox, waiting_signoffs: [signoff], escalations: [escalation], stuck: [stuck] },
      },
    };
    const taskRun = {
      status: "completed",
      attempt: 2,
      max_attempts: 3,
      error: null,
      at: "2026-12-21T09:58:32.000Z",
      started_at: "2026-12-21T09:54:32.000Z",
      completed_at: "2026-12-21T09:58:32.000Z",
    };
    const comment = { author_type: "agent", excerpt: "完成", at: "2026-12-21T09:58:32.000Z" };
    const facts = new Map<string, InboxIssueFact>([
      [
        "issue-1",
        {
          status: "gate",
          task_runs: [taskRun],
          latest_task_run: taskRun,
          latest_comment: comment,
          facts_status: { task_runs: "ok", comments: "ok" },
        },
      ],
      ["issue-2", { status: "station_7", facts_status: { task_runs: "failed", comments: "ok" }, latest_comment: comment }],
      ["issue-3", { status: "todo", task_runs: [], latest_task_run: null, facts_status: { task_runs: "ok", comments: "failed" } }],
    ]);

    const attached = attachInboxFacts(envelope, facts);
    if (!attached.available) throw new Error("expected available envelope");
    expect(attached.snapshot.inbox.waiting_signoffs[0]).toMatchObject({
      task_runs: [taskRun],
      latest_task_run: taskRun,
      latest_comment: comment,
      facts_status: { task_runs: "ok", comments: "ok" },
    });
    expect(attached.snapshot.inbox.escalations[0]).toMatchObject({
      facts_status: { task_runs: "failed", comments: "ok" },
      latest_comment: comment,
    });
    expect(attached.snapshot.inbox.stuck?.[0]).toMatchObject({
      task_runs: [],
      latest_task_run: null,
      facts_status: { task_runs: "ok", comments: "failed" },
    });
    expect(envelope.available && envelope.snapshot.inbox.waiting_signoffs[0]?.task_runs).toBeUndefined();
    expect(attachInboxFacts(envelope, new Map())).toBe(envelope);
  });
});
