// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgentTask } from "@multica/core/types";
import { runStatusFromTask, stepRunStatus } from "../collab";
import type { FlowConfig, HandlerRef, RunTaskFact } from "../collab";
import type { DispatchIssueLike, DispatchSquadLike } from "./gateway";
import { collectRunFacts, type RunFactsInput } from "./facts";
import { acceptMarker, enterStepMarker, type RootCommentLike } from "./markers";

function run(overrides: Partial<AgentTask> & { id: string }): AgentTask {
  return {
    agent_id: "agent-pm",
    issue_id: "child-1",
    status: "completed",
    created_at: "2026-12-09T10:00:00Z",
    ...overrides,
  } as AgentTask;
}

function child(overrides: Partial<DispatchIssueLike> & { id: string }): DispatchIssueLike {
  return { title: "子任务", description: null, status: "todo", ...overrides };
}

/** A dispatch marker as the flow contract writes it into a sub-issue's description. */
function marker(key: string, step: string, target: HandlerRef): string {
  return `<!-- collab:dispatch key=${key} parent=root-1 step=${step} target=${target.kind}:${target.id} mode=now stage=1 -->`;
}

function parseMarker(text: string): RunTaskFact["record"] {
  const values: Record<string, string> = {};
  for (const match of text.matchAll(/([a-z]+)=([^\s]+)/g)) values[match[1]!] = match[2]!;
  const target = values.target;
  if (!target) throw new Error(`不是派发标记：${text}`);
  const [kind, id] = target.split(":");
  return {
    dispatch_key: values.key!,
    parent_issue_id: values.parent!,
    child_issue_id: null,
    source_step: values.step!,
    target: { kind: kind as HandlerRef["kind"], id: id! },
    stage: 1,
    start_mode: "now",
    status: "accepted",
  };
}

const PM = { kind: "agent", id: "agent-pm" } as const;
const SQUAD = { kind: "squad", id: "squad-1" } as const;
const SQUADS: DispatchSquadLike[] = [{ id: "squad-1", leader_id: "agent-leader" }];

/** Wired the way the adapter wires it: a sub-issue's record is the marker in its description. */
function input(partial: Pick<RunFactsInput, "comments" | "children" | "runs">): RunFactsInput {
  return {
    squads: SQUADS,
    recordOf: (issue) => (issue.description?.includes("collab:dispatch") ? parseMarker(issue.description) : undefined),
    ...partial,
  };
}

describe("collectRunFacts", () => {
  it("带派发标记的子 Issue 成为一个任务，取最新一次运行", () => {
    const facts = collectRunFacts(
      input({
        comments: [],
        children: [child({ id: "child-1", description: marker("research.agent-pm.notes", "research", PM), title: "整理访谈纪要" })],
        runs: {
          "child-1": [
            run({ id: "t1", status: "failed", created_at: "2026-12-09T10:00:00Z" }),
            run({ id: "t2", status: "running", created_at: "2026-12-09T10:05:00Z" }),
          ],
        },
      }),
    );

    expect(facts.tasks).toHaveLength(1);
    expect(facts.tasks[0]).toMatchObject({
      title: "整理访谈纪要",
      issueStatus: "todo",
      run: { task_id: "t2", status: "running" },
      dispatchedBy: null,
    });
    expect(facts.tasks[0]!.record).toMatchObject({
      dispatch_key: "research.agent-pm.notes",
      parent_issue_id: "root-1",
      source_step: "research",
    });
  });

  it("没有派发标记的子 Issue 不是派发任务", () => {
    const facts = collectRunFacts(
      input({ comments: [], children: [child({ id: "child-1", description: "人工拆的子任务" })], runs: {} }),
    );
    expect(facts.tasks).toEqual([]);
  });

  it("待命任务的 Issue 状态原样保留，没有运行就是 null", () => {
    const facts = collectRunFacts(
      input({
        comments: [],
        children: [child({ id: "child-1", description: marker("research.agent-pm.notes", "research", PM), status: "backlog", status_category: "unstarted" })],
        runs: { "child-1": [] },
      }),
    );
    expect(facts.tasks[0]).toMatchObject({ issueStatus: "backlog", issueCategory: "unstarted", run: null });
  });

  it("Squad 目标的任务记录为 Leader 派发：派发记录本身不产生成员任务", () => {
    const facts = collectRunFacts(
      input({
        comments: [],
        children: [child({ id: "child-1", description: marker("prd.squad-squad-1.enter", "prd", SQUAD) })],
        runs: {
          "child-1": [run({ id: "t1", agent_id: "agent-leader", squad_id: "squad-1", is_leader_task: true })],
        },
      }),
    );
    expect(facts.tasks).toHaveLength(1);
    expect(facts.tasks[0]!.dispatchedBy).toEqual({ kind: "agent", id: "agent-leader" });
  });

  it("Squad 内的交接按同一 Squad 的运行链映射为 Leader 到成员的 Handoff", () => {
    const facts = collectRunFacts(
      input({
        comments: [],
        children: [child({ id: "child-1", description: marker("prd.squad-squad-1.enter", "prd", SQUAD) })],
        runs: {
          "child-1": [
            run({ id: "t1", agent_id: "agent-leader", squad_id: "squad-1", is_leader_task: true }),
            run({ id: "t2", agent_id: "agent-designer", squad_id: "squad-1", status: "running" }),
            run({ id: "t3", agent_id: "agent-pm" }),
          ],
        },
      }),
    );
    expect(facts.handoffs).toEqual([
      {
        issue_id: "child-1",
        squad_id: "squad-1",
        from_agent_id: "agent-leader",
        to_agent_id: "agent-designer",
        task_id: "t2",
        status: "running",
      },
    ]);
  });

  it("运行完成或失败都不等于业务完成：验收与当前步骤只来自标记", () => {
    const facts = collectRunFacts(
      input({
        comments: [{ content: enterStepMarker("research"), created_at: "2026-12-09T10:00:00Z" }],
        children: [
          child({ id: "child-1", description: marker("research.agent-pm.notes", "research", PM), status: "done", status_category: "done" }),
          child({ id: "child-2", description: marker("research.agent-pm.review", "research", PM), status: "todo" }),
        ],
        runs: {
          "child-1": [run({ id: "t1", status: "completed" })],
          "child-2": [run({ id: "t2", status: "failed" })],
        },
      }),
    );
    expect(facts.acceptedSteps).toEqual([]);
    expect(facts.approvedGates).toEqual([]);
    expect(facts.currentStep).toBe("research");
    expect(facts.tasks.map((task) => task.run?.status)).toEqual(["completed", "failed"]);
  });
});

// The seam with the contract's projection: the facts collected here are what
// `runStatusFromTask` / `stepRunStatus` in ../collab draw, with nothing re-derived.
describe("collected facts through the contract's projection", () => {
  const CONFIG: FlowConfig = {
    steps: [
      { id: "research", order: 1, title: "客户调研", summary: "", handler: { kind: "member", id: "member-1" }, role: "member", expectedOutputs: ["纪要"], assistants: [] },
      { id: "prd", order: 2, title: "PRD 草案", summary: "", handler: null, role: "prd", expectedOutputs: ["PRD"], assistants: [] },
    ],
    gates: [{ id: "materials", title: "材料确认", summary: "", afterStep: "research", unlocks: ["prd"] }],
  };

  function taskFacts(
    issue: Partial<DispatchIssueLike>,
    runs: AgentTask[],
    target: HandlerRef = PM,
    comments: RootCommentLike[] = [],
  ) {
    return collectRunFacts(
      input({
        comments,
        children: [child({ id: "child-1", description: marker(`research.${target.kind}-${target.id}.notes`, "research", target), ...issue })],
        runs: { "child-1": runs },
      }),
    ).tasks[0]!;
  }

  it("同一个任务事实区分待调度、排队、运行、等待人工、失败与完成", () => {
    expect(runStatusFromTask(taskFacts({ status: "backlog" }, []))).toBe("unscheduled");
    expect(runStatusFromTask(taskFacts({ status: "todo" }, []))).toBe("queued");
    expect(runStatusFromTask(taskFacts({ status: "todo" }, [run({ id: "t1", status: "queued" })]))).toBe("queued");
    expect(runStatusFromTask(taskFacts({ status: "in_progress" }, [run({ id: "t1", status: "running" })]))).toBe("running");
    // A finished run leaves its result for a person to accept.
    expect(runStatusFromTask(taskFacts({ status: "in_progress" }, [run({ id: "t1", status: "completed" })]))).toBe("waiting_human");
    expect(runStatusFromTask(taskFacts({ status: "in_progress" }, [run({ id: "t1", status: "failed" })]))).toBe("failed");
    expect(runStatusFromTask(taskFacts({ status: "done", status_category: "done" }, [run({ id: "t1", status: "completed" })]))).toBe("completed");
    // Work handed to a person waits for that person.
    expect(runStatusFromTask(taskFacts({ status: "todo" }, [], { kind: "member", id: "member-1" }))).toBe("waiting_human");
  });

  it("运行完成不推进步骤：步骤只因人工验收或门禁通过而完成", () => {
    const entered: RootCommentLike[] = [{ content: enterStepMarker("research"), created_at: "2026-12-09T10:00:00Z" }];
    const finished = {
      comments: entered,
      children: [child({ id: "child-1", description: marker("research.agent-pm.notes", "research", PM), status: "done", status_category: "done" })],
      runs: { "child-1": [run({ id: "t1", status: "completed" })] },
    };
    const snapshot = (factsInput: RunFactsInput) => ({ config: CONFIG, squad: null, facts: collectRunFacts(factsInput) });

    // The run finished and the sub-issue is done; nobody has accepted the step's work yet.
    expect(stepRunStatus(snapshot(input(finished)), "research")).toBe("waiting_human");
    expect(stepRunStatus(snapshot(input(finished)), "prd")).toBe("not_started");

    const accepted = input({ ...finished, comments: [...entered, { content: acceptMarker("research"), created_at: "2026-12-09T10:20:00Z" }] });
    expect(stepRunStatus(snapshot(accepted), "research")).toBe("completed");
    expect(snapshot(accepted).facts.tasks[0]!.run?.status).toBe("completed");
  });
});
