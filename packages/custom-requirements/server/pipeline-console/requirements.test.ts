// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { loadDemoEnvelope } from "./git";
import {
  attachInboxRequirements,
  fetchInboxIssueFacts,
  fetchInboxRequirements,
  parseIssueRequirements,
} from "./requirements";
import type { InboxRequirements, SnapshotEnvelope } from "../../pipeline-console/model";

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
