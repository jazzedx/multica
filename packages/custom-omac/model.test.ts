// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  applyLocalBlueprintFeedback,
  createDraftBlueprint,
  diffBlueprintTasks,
  finalizeWishPlan,
  parseBlueprint,
  parseWishPlanResult,
  stageForMulticaStatus,
  validateBlueprintTasks,
  wishPlanRequestSchema,
  type WishBlueprint,
  type WishPlanRequest,
} from "./model";

describe("OMAC blueprint model", () => {
  it("adds a constraint task and refreshes reviewer dependencies on local feedback", () => {
    const draft = createDraftBlueprint("实现交付控制台", [{ kind: "repo", path: "src/app.ts" }]);
    const updated = applyLocalBlueprintFeedback(draft, "保留键盘焦点");

    expect(updated.version).toBe(2);
    expect(updated.wish).toBe(draft.wish);
    expect(updated.attachments).toEqual(draft.attachments);
    expect(updated.tasks.map((task) => task.id)).toEqual(["TASK-1", "TASK-2", "TASK-3"]);
    expect(updated.tasks[0]?.deps).toEqual([]);
    expect(updated.tasks[1]?.deps).toEqual(["TASK-1", "TASK-3"]);
    expect(updated.tasks[2]).toMatchObject({
      role: "Worker",
      deps: ["TASK-1"],
      acceptance: ["保留键盘焦点"],
    });
    expect(applyLocalBlueprintFeedback(updated, "保留键盘焦点")).toBe(updated);
  });

  it("uses the next task sequence and cleans up when tasks are deleted elsewhere", () => {
    const draft = createDraftBlueprint("验证依赖");
    const withGap: WishBlueprint = {
      ...draft,
      version: 4,
      tasks: [{ ...draft.tasks[0]!, id: "TASK-5" }, { ...draft.tasks[1]!, id: "TASK-7", deps: ["TASK-5"] }],
    };
    const updated = applyLocalBlueprintFeedback(withGap, "增加离线重试");

    expect(updated.version).toBe(5);
    expect(updated.tasks.at(-1)?.id).toBe("TASK-8");
    expect(updated.tasks.at(-1)?.deps).toEqual(["TASK-5"]);
    expect(updated.tasks[1]?.deps).toEqual(["TASK-5", "TASK-8"]);
  });

  it("diffs tasks by stable IDs and reports added, updated and removed tasks", () => {
    const draft = createDraftBlueprint("对比任务");
    const next: WishBlueprint = {
      ...draft,
      tasks: [
        { ...draft.tasks[0]!, acceptance: ["新的验收标准"] },
        { id: "TASK-3", title: "新增任务", role: "Worker", deps: [], acceptance: ["可验证"] },
      ],
    };

    expect(diffBlueprintTasks(null, draft.tasks)).toEqual({
      added: ["TASK-1", "TASK-2"],
      updated: [],
      removed: [],
    });
    expect(diffBlueprintTasks(draft.tasks, next.tasks)).toEqual({
      added: ["TASK-3"],
      updated: ["TASK-1"],
      removed: ["TASK-2"],
    });
  });

  it("normalizes first-turn and feedback plans while preserving version when nothing changes", () => {
    const attachments = [{ kind: "repo" as const, path: "src/app.ts" }];
    const firstRequest: WishPlanRequest = {
      blueprint: null,
      wish: "实现控制台",
      attachments,
      history: [],
    };
    const first = finalizeWishPlan(
      firstRequest,
      { blueprint: createDraftBlueprint("实现控制台", attachments), reply: "已拆解" },
      "model",
    );
    expect(first.blueprint.version).toBe(1);
    expect(first.changes).toEqual({ added: ["TASK-1", "TASK-2"], updated: [], removed: [] });
    expect(first.planner).toBe("model");

    const secondRequest: WishPlanRequest = {
      blueprint: first.blueprint,
      wish: "实现控制台",
      feedback: "保留键盘焦点",
      attachments,
      history: [
        { role: "user", content: "实现控制台" },
        { role: "assistant", content: "已拆解" },
      ],
    };
    const second = finalizeWishPlan(
      secondRequest,
      {
        blueprint: applyLocalBlueprintFeedback(first.blueprint, "保留键盘焦点"),
        reply: "已新增约束任务",
      },
      "local",
    );
    expect(second.blueprint.version).toBe(2);
    expect(second.blueprint.wish).toBe("实现控制台");
    expect(second.changes).toEqual({ added: ["TASK-3"], updated: ["TASK-2"], removed: [] });

    const unchanged = finalizeWishPlan(
      secondRequest,
      {
        blueprint: { ...first.blueprint, wish: "被忽略的篡改", attachments: [] },
        reply: "本轮只澄清，不修改任务",
      },
      "model",
    );
    expect(unchanged.blueprint.version).toBe(1);
    expect(unchanged.blueprint.wish).toBe("实现控制台");
    expect(unchanged.blueprint.attachments).toEqual(attachments);
    expect(unchanged.changes).toEqual({ added: [], updated: [], removed: [] });
  });

  it("rejects missing dependencies, duplicates and cycles", () => {
    const draft = createDraftBlueprint("验证依赖");
    const [first, second] = draft.tasks;
    expect(validateBlueprintTasks([
      { ...first!, deps: ["TASK-2", "TASK-404"] },
      { ...second!, deps: ["TASK-1"] },
      { ...second! },
    ])).toEqual(expect.arrayContaining([
      "TASK-1 依赖不存在的 TASK-404",
      "任务依赖存在循环：TASK-1",
      "任务 ID 重复：TASK-2",
    ]));
  });

  it("validates plan responses and request baselines before accepting a cycle", () => {
    const draft = createDraftBlueprint("循环校验");
    const cyclic: WishBlueprint = {
      ...draft,
      tasks: [
        { ...draft.tasks[0]!, deps: ["TASK-2"] },
        { ...draft.tasks[1]! },
      ],
    };
    expect(() => parseWishPlanResult({
      blueprint: cyclic,
      reply: "错误蓝图",
      changes: { added: [], updated: [], removed: [] },
      planner: "model",
    })).toThrow(/循环/);
    expect(() => wishPlanRequestSchema.parse({
      blueprint: cyclic,
      wish: "循环校验",
      feedback: "继续",
      attachments: [],
      history: [],
    })).toThrow(/循环/);
    expect(parseBlueprint(draft).tasks).toHaveLength(2);
  });

  it("maps built-in statuses and custom status categories into execution stages", () => {
    expect(stageForMulticaStatus("backlog")).toBe("spec");
    expect(stageForMulticaStatus("todo")).toBe("ready");
    expect(stageForMulticaStatus("in_progress")).toBe("exec");
    expect(stageForMulticaStatus("in_review")).toBe("review");
    expect(stageForMulticaStatus("done")).toBe("merge");
    expect(stageForMulticaStatus("custom_status")).toBe("spec");
    expect(stageForMulticaStatus("custom_status", "in_progress")).toBe("exec");
    expect(stageForMulticaStatus("custom_status", "done")).toBe("merge");
  });
});
