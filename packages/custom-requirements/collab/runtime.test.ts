import { describe, expect, it } from "vitest";
import { defaultFlow } from "./config";
import { buildSnapshot } from "./runtime";
import type { CollabDirectory } from "./types";

const directory: CollabDirectory = {
  agents: [
    { id: "a-lead", name: "TechLead" },
    { id: "a-prd", name: "PM-A" },
  ],
  members: [{ id: "u1", name: "张三" }],
  squads: [{ id: "sq-a", name: "需求小队", leaderId: "a-lead", members: [{ kind: "agent", id: "a-prd", role: "PRD" }] }],
};

const link = { doc: (id: string) => `/doc/${id}`, issue: (id: string) => `/issue/${id}` };

function sources(overrides: Partial<Parameters<typeof buildSnapshot>[0]> = {}) {
  const config = defaultFlow(directory);
  config.steps[0]!.handler = { kind: "member", id: "u1", name: "张三" };
  return {
    config,
    comments: [] as { content?: string | null; created_at?: string; actor_name?: string }[],
    childIssues: [],
    runs: [],
    directory,
    link,
    ...overrides,
  };
}

describe("buildSnapshot：把平台事实映射成图形状态", () => {
  it("没有任何事实时每个步骤都是未启动", () => {
    const snapshot = buildSnapshot(sources());
    expect(Object.values(snapshot.steps).map((step) => step.status)).toEqual(["idle", "idle", "idle", "idle"]);
    expect(snapshot.artifacts).toEqual([]);
  });

  it("产物登记带出标题与链接，页面自己的说明评论不算登记", () => {
    const snapshot = buildSnapshot(
      sources({
        comments: [
          {
            content:
              "<!-- pipeline:artifact stage=research -->\n调研：[导出报表 调研](mention://doc/d-1)",
            actor_name: "张三",
          },
          {
            content:
              "<!-- pipeline:instruction -->\n<!-- pipeline:artifact stage=prd -->\n示例：[x](mention://doc/d-2)",
          },
        ],
      }),
    );
    expect(snapshot.artifacts).toEqual([
      { id: "research:0", stepId: "research", title: "导出报表 调研", href: "/doc/d-1" },
    ]);
    expect(snapshot.steps.research!.status).toBe("waiting_human");
    expect(snapshot.steps.materials!.status).toBe("waiting_human");
  });

  it("门禁退回后，上一步旧的产物不再算数", () => {
    const snapshot = buildSnapshot(
      sources({
        comments: [
          { content: "<!-- pipeline:artifact stage=research -->\n调研：[旧稿](mention://doc/d-1)" },
          { content: "<!-- collab:gate gate=materials decision=return -->\n缺少访谈纪要", actor_name: "李四" },
        ],
      }),
    );
    expect(snapshot.artifacts).toEqual([]);
    expect(snapshot.steps.research!.status).toBe("idle");
    expect(snapshot.steps.materials!.status).toBe("returned");
    expect(snapshot.gates.materials).toMatchObject({ decision: "return", note: "缺少访谈纪要", actor: "李四" });
  });

  it("旧的流水线门禁标记同样算作通过", () => {
    const snapshot = buildSnapshot(
      sources({ comments: [{ content: "<!-- pipeline:gate gate=materials -->\n人工门禁已通过。" }] }),
    );
    expect(snapshot.steps.materials!.status).toBe("done");
  });

  it("任务运行按执行者归属到步骤，完成但未登记产物时是等待人工", () => {
    const snapshot = buildSnapshot(
      sources({
        runs: [
          {
            id: "t-1",
            agent_id: "a-lead",
            squad_id: "sq-a",
            status: "completed",
            created_at: "2026-12-09T10:00:00Z",
            started_at: "2026-12-09T10:00:00Z",
            completed_at: "2026-12-09T10:01:20Z",
          },
        ],
      }),
    );
    expect(snapshot.steps.prd!.runs).toHaveLength(1);
    expect(snapshot.steps.prd!.runs[0]).toMatchObject({ state: "completed", actorName: "TechLead", durationSec: 80 });
    expect(snapshot.steps.prd!.status).toBe("waiting_human");
  });

  it("同一个小队的运行只记在没有产物的第一个步骤上，不借用给后面的步骤", () => {
    const snapshot = buildSnapshot(
      sources({
        comments: [{ content: "<!-- pipeline:artifact stage=prd -->\nPRD：[PRD 草案](mention://doc/d-2)" }],
        runs: [{ id: "t-1", agent_id: "a-design", squad_id: "sq-a", status: "running", created_at: "1" }],
      }),
    );
    expect(snapshot.steps.prd!.runs).toEqual([]);
    expect(snapshot.steps.ui_draft!.runs).toHaveLength(1);
    expect(snapshot.steps.ui_draft!.status).toBe("running");
  });

  it("失败的任务运行让步骤失败，排队中的让步骤排队", () => {
    const failed = buildSnapshot(
      sources({
        runs: [
          { id: "t-1", agent_id: "a-prd", status: "failed", error: "runtime offline", created_at: "1" },
          { id: "t-2", agent_id: "a-prd", status: "queued", created_at: "2" },
        ],
      }),
    );
    expect(failed.steps.prd!.status).toBe("queued");
    expect(failed.steps.prd!.runs[0]).toMatchObject({ state: "failed", error: "runtime offline" });
    const onlyFailed = buildSnapshot(
      sources({ runs: [{ id: "t-1", agent_id: "a-prd", status: "failed", created_at: "1" }] }),
    );
    expect(onlyFailed.steps.prd!.status).toBe("failed");
  });

  it("子任务按分配对象归属到步骤并带上链接", () => {
    const snapshot = buildSnapshot(
      sources({
        childIssues: [
          { id: "c-1", identifier: "MULT-41", title: "写背景", status: "in_progress", assignee_id: "a-prd", assignee_type: "agent" },
          { id: "c-2", identifier: "MULT-42", title: "访访谈", status: "backlog", assignee_id: "u1", assignee_type: "member" },
        ],
      }),
    );
    expect(snapshot.steps.prd!.tasks).toEqual([
      expect.objectContaining({ identifier: "MULT-41", state: "in_progress", assigneeName: "PM-A", href: "/issue/c-1" }),
    ]);
    expect(snapshot.steps.research!.tasks).toEqual([
      expect.objectContaining({ identifier: "MULT-42", state: "backlog", assigneeName: "张三" }),
    ]);
    expect(snapshot.steps.research!.status).toBe("pending");
  });
});
