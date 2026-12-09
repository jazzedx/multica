// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createCoreApiGateway } from "./core-gateway";

// The API client is faked at its method boundary: the gateway is only wiring,
// so the test checks which client call each gateway call becomes.

function fakeApi(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const api = {
    calls,
    getIssue: async (id: string) => {
      calls.push(`getIssue:${id}`);
      return { id, title: "支付重构", description: null, status: "in_progress", priority: "high" };
    },
    listComments: async (id: string) => {
      calls.push(`listComments:${id}`);
      return [
        { id: "c2", content: "后发", created_at: "2026-12-09T10:05:00Z" },
        { id: "c1", content: "先发", created_at: "2026-12-09T10:00:00Z" },
      ];
    },
    listChildIssues: async (id: string) => {
      calls.push(`listChildIssues:${id}`);
      return { issues: [{ id: "child-1", title: "子任务", description: null, status: "todo" }] };
    },
    listTasksByIssue: async (id: string) => {
      calls.push(`listTasksByIssue:${id}`);
      return [{ id: "run-1", status: "running", created_at: "2026-12-09T10:00:00Z" }];
    },
    createIssue: async (request: unknown) => {
      calls.push("createIssue");
      return { id: "child-2", title: (request as { title: string }).title, description: "d", status: "todo" };
    },
    createComment: async (id: string, content: string) => {
      calls.push(`createComment:${id}`);
      return { id: "c3", content };
    },
    listMembers: async (workspaceId: string) => {
      calls.push(`listMembers:${workspaceId}`);
      return [{ id: "member-row-1", user_id: "user-1" }];
    },
    listAgents: async (params?: unknown) => {
      calls.push(`listAgents:${JSON.stringify(params)}`);
      return [
        { id: "agent-1", name: "ProductManager", runtime_id: "rt-1", archived_at: null },
        { id: "agent-2", name: "未绑定", runtime_id: "", archived_at: null },
        { id: "agent-3", name: "已归档", runtime_id: "rt-1", archived_at: "2026-12-01T00:00:00Z" },
      ];
    },
    listSquads: async () => {
      calls.push("listSquads");
      return [{ id: "squad-1", leader_id: "agent-1" }];
    },
    ...overrides,
  };
  return api;
}

describe("createCoreApiGateway", () => {
  it("把网关调用接到对应的 API client 方法上", async () => {
    const api = fakeApi();
    const gateway = createCoreApiGateway(api as never, "ws-1");

    expect((await gateway.getIssue("root-1")).id).toBe("root-1");
    expect((await gateway.listChildren("root-1")).map((child) => child.id)).toEqual(["child-1"]);
    expect((await gateway.listRuns("child-1")).map((run) => run.id)).toEqual(["run-1"]);
    expect(await gateway.listSquads()).toEqual([{ id: "squad-1", leader_id: "agent-1", archived_at: undefined }]);
    await gateway.createIssue({ title: "子任务", parent_issue_id: "root-1", stage: 2 });
    await gateway.addComment("root-1", "/note <!-- collab:step step=prd -->");

    expect(api.calls).toEqual([
      "getIssue:root-1",
      "listChildIssues:root-1",
      "listTasksByIssue:child-1",
      "listSquads",
      "createIssue",
      "createComment:root-1",
    ]);
  });

  it("评论只保留内容与时间，顺序交给标记读取方", async () => {
    const gateway = createCoreApiGateway(fakeApi() as never, "ws-1");
    expect(await gateway.listComments("root-1")).toEqual([
      { content: "后发", created_at: "2026-12-09T10:05:00Z" },
      { content: "先发", created_at: "2026-12-09T10:00:00Z" },
    ]);
  });

  it("成员带出 user_id，智能体带出运行时绑定结论", async () => {
    const gateway = createCoreApiGateway(fakeApi() as never, "ws-1");
    expect(await gateway.listMembers()).toEqual([{ id: "member-row-1", user_id: "user-1" }]);
    expect(await gateway.listAgents()).toEqual([
      { id: "agent-1", name: "ProductManager", archived_at: null, runtime_bound: true },
      { id: "agent-2", name: "未绑定", archived_at: null, runtime_bound: false },
      { id: "agent-3", name: "已归档", archived_at: "2026-12-01T00:00:00Z", runtime_bound: true },
    ]);
  });
});
