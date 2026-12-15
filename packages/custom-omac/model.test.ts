// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  applyBlueprintFeedback,
  createDraftBlueprint,
  parseBlueprint,
  stageForMulticaStatus,
  validateBlueprintTasks,
} from "./model";

describe("OMAC blueprint model", () => {
  it("creates an editable dependency graph and appends feedback without changing the wish", () => {
    const draft = createDraftBlueprint("实现交付控制台", [{ kind: "repo", path: "src/app.ts" }]);
    const updated = applyBlueprintFeedback(draft, "保留键盘焦点");

    expect(updated.version).toBe(2);
    expect(updated.wish).toBe(draft.wish);
    expect(updated.attachments).toEqual(draft.attachments);
    expect(updated.tasks[1]?.deps).toEqual(["TASK-1"]);
    expect(updated.tasks[0]?.acceptance.at(-1)).toBe("补充约束：保留键盘焦点");
    updated.tasks[0]!.acceptance.push("");
    expect(parseBlueprint(updated).tasks[0]?.acceptance).toHaveLength(3);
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
