// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  addTaskDependency,
  applyLocalBlueprintFeedback,
  contractRecordSchema,
  contractRoundNumbers,
  createDraftBlueprint,
  dependencyCycleIfAdded,
  diffBlueprintTasks,
  dispatchBlockers,
  finalizeWishPlan,
  parseBlueprint,
  parseWishPlanResult,
  repoProbeResultSchema,
  requirementChangeState,
  requirementContextSchema,
  requirementOpenQuestions,
  requirementSnapshot,
  stageForMulticaStatus,
  validateBlueprintQuestions,
  validateBlueprintTasks,
  wishPlanRequestSchema,
  type ContractRecord,
  type OmacRequirementContext,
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

  it("blocks dispatch on unresolved blocking questions and conflicts", () => {
    const draft = createDraftBlueprint("澄清阻塞项");
    const blueprint = parseBlueprint({
      ...draft,
      openQuestions: [
        { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
        { id: "Q-2", question: "文案语气？", blocking: false, assumption: "正式", owner: "产品" },
      ],
      conflicts: [
        { id: "C-1", term: "订单", conflict: "与 GLOSSARY 不一致", blocking: true, resolution: "" },
        { id: "C-2", term: "队列", conflict: "与 ADR-3 不一致", blocking: true, resolution: "采用 ADR-3 定义" },
        { id: "C-3", term: "缓存", conflict: "仅提示", blocking: false, resolution: "" },
      ],
    });

    expect(dispatchBlockers(blueprint)).toEqual([
      "Q-1：支付方式？",
      "C-1：订单 冲突尚未填写处理结论",
    ]);
    expect(dispatchBlockers({
      openQuestions: [
        { id: "Q-1", question: "已确认", blocking: false, assumption: "", owner: "" },
      ],
      conflicts: [
        { id: "C-1", term: "订单", conflict: "已解决", blocking: true, resolution: "按新术语" },
      ],
    })).toEqual([]);
  });

  it("defaults clarification artifacts and rejects duplicate question or conflict IDs", () => {
    const draft = createDraftBlueprint("省略字段");
    const withoutExtras = {
      version: 1,
      wish: draft.wish,
      attachments: [],
      tasks: draft.tasks,
    };
    const parsed = parseBlueprint(withoutExtras);
    expect(parsed.openQuestions).toEqual([]);
    expect(parsed.conflicts).toEqual([]);

    const duplicateQuestions = {
      openQuestions: [
        { id: "Q-1", question: "第一个", blocking: true, assumption: "", owner: "" },
        { id: "Q-1", question: "重复", blocking: false, assumption: "", owner: "" },
      ],
      conflicts: [],
    };
    expect(validateBlueprintQuestions(duplicateQuestions)).toEqual(["开放问题 ID 重复：Q-1"]);
    expect(() => parseBlueprint({ ...draft, ...duplicateQuestions }))
      .toThrow(/开放问题 ID 重复：Q-1/);
    expect(() => parseBlueprint({
      ...draft,
      conflicts: [
        { id: "C-2", term: "A", conflict: "冲突", blocking: true, resolution: "" },
        { id: "C-2", term: "B", conflict: "重复", blocking: false, resolution: "" },
      ],
    })).toThrow(/术语冲突 ID 重复：C-2/);
  });

  it("bumps the plan version when only clarification artifacts change", () => {
    const draft = createDraftBlueprint("澄清版本");
    const first = finalizeWishPlan(
      {
        blueprint: null,
        wish: draft.wish,
        attachments: [],
        history: [],
      },
      {
        blueprint: {
          ...draft,
          openQuestions: [
            { id: "Q-1", question: "是否支持导出？", blocking: true, assumption: "", owner: "" },
          ],
        },
        reply: "提出开放问题",
      },
      "model",
    );
    expect(first.blueprint.version).toBe(1);
    expect(first.blueprint.openQuestions).toHaveLength(1);

    const second = finalizeWishPlan(
      {
        blueprint: first.blueprint,
        wish: draft.wish,
        feedback: "暂不支持导出",
        attachments: [],
        history: [
          { role: "user", content: draft.wish },
          { role: "assistant", content: "提出开放问题" },
        ],
      },
      {
        blueprint: {
          ...first.blueprint,
          openQuestions: [
            { id: "Q-1", question: "是否支持导出？", blocking: false, assumption: "本期不做", owner: "产品" },
          ],
        },
        reply: "已记录默认假设",
      },
      "model",
    );
    expect(second.blueprint.version).toBe(2);
    expect(second.blueprint.openQuestions[0]).toMatchObject({ blocking: false, assumption: "本期不做" });
    expect(second.changes).toEqual({ added: [], updated: [], removed: [] });
  });

  it("accepts optional parent Epic references on persisted contracts", () => {
    const base = {
      id: "contract-1",
      version: 1,
      wish: "挂载 Epic",
      attachments: [],
      createdAt: 1,
      contractPath: "/tmp/contract-1.json",
      execution: "not_configured" as const,
      sync: "pending" as const,
      tasks: [],
    };
    expect(contractRecordSchema.parse(base).parentIssueId).toBeUndefined();
    expect(contractRecordSchema.parse({ ...base, parentIssueId: " MUL-123 " }).parentIssueId)
      .toBe("MUL-123");
  });

  it("turns requirement questions into deduplicated blocking open questions", () => {
    const questions = requirementOpenQuestions({
      id: "REQ-0241",
      title: "跨端消息已读同步",
      issueContent: "",
      prdContent: "",
      openQuestions: [
        { question: " 支付方式？ ", blocking: true },
        { question: "支付方式？", blocking: false },
        { question: "文案语气？", blocking: false },
        { question: "   ", blocking: true },
      ],
    });

    expect(questions).toEqual([
      { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
      { id: "Q-2", question: "文案语气？", blocking: false, assumption: "", owner: "" },
    ]);
    expect(requirementOpenQuestions(null)).toEqual([]);

    const capped = requirementOpenQuestions({
      id: "REQ-1",
      title: "上限",
      issueContent: "",
      prdContent: "",
      openQuestions: Array.from({ length: 35 }, (_, index) => ({
        question: `问题 ${index + 1}`,
        blocking: true,
      })),
    });
    expect(capped).toHaveLength(30);
    expect(capped.at(-1)?.id).toBe("Q-30");
  });

  it("validates bounded requirement context on wish plan requests", () => {
    const context = requirementContextSchema.parse({
      id: "REQ-0241",
      title: "跨端消息已读同步",
      issueContent: "需求正文",
      prdTitle: "PRD",
      prdContent: "PRD 正文",
      openQuestions: [{ question: "支付方式？" }],
    });
    expect(context).toMatchObject({
      id: "REQ-0241",
      title: "跨端消息已读同步",
      prdContent: "PRD 正文",
      openQuestions: [{ question: "支付方式？", blocking: true }],
    });

    expect(wishPlanRequestSchema.parse({
      blueprint: null,
      wish: "实现需求",
      attachments: [],
      history: [],
      requirementContext: context,
    }).requirementContext).toEqual(context);
    expect(wishPlanRequestSchema.parse({
      blueprint: null,
      wish: "实现需求",
      attachments: [],
      history: [],
    }).requirementContext).toBeUndefined();
    expect(() => requirementContextSchema.parse({ id: "REQ-1", title: "" }))
      .toThrow();
    expect(() => requirementContextSchema.parse({
      id: "REQ-1",
      title: "标题",
      prdContent: "x".repeat(50_001),
    })).toThrow();
  });

  it("accepts optional clarification signals on persisted contracts", () => {
    const base = {
      id: "contract-1",
      version: 1,
      wish: "澄清信号",
      attachments: [],
      createdAt: 1,
      contractPath: "/tmp/contract-1.json",
      execution: "not_configured" as const,
      sync: "pending" as const,
      tasks: [],
    };
    const parsedBase = contractRecordSchema.parse(base);
    expect(parsedBase.openQuestions).toBeUndefined();
    expect(parsedBase.conflicts).toBeUndefined();
    expect(contractRecordSchema.parse({
      ...base,
      openQuestions: [
        { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
      ],
      conflicts: [
        { id: "C-1", term: "订单", conflict: "与术语表不一致", blocking: true, resolution: "" },
      ],
    })).toMatchObject({
      openQuestions: [{ id: "Q-1", question: "支付方式？", blocking: true }],
      conflicts: [{ id: "C-1", term: "订单", blocking: true }],
    });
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

describe("OMAC P2 orchestration and requirement change", () => {
  const context: OmacRequirementContext = {
    id: "REQ-1",
    issueId: "issue-1",
    title: "导出报表",
    issueContent: "支持选择字段",
    prdDocId: "doc-1",
    prdTitle: "导出 PRD",
    prdContent: "## 验收标准\n- 支持选择字段",
    openQuestions: [{ question: "支付方式？", blocking: true }],
  };

  function contractWith(overrides: Partial<ContractRecord> = {}): ContractRecord {
    const blueprint = createDraftBlueprint("导出报表");
    return {
      id: "contract-1",
      version: 1,
      wish: blueprint.wish,
      attachments: [],
      sourceRequirement: requirementSnapshot(context),
      createdAt: 1,
      contractPath: "/tmp/contract-1.json",
      execution: "started",
      sync: "disabled",
      tasks: blueprint.tasks.map((task, index) => ({
        ...task,
        stage: index === 0 ? "ready" : "merge",
        acceptance: task.acceptance.map((text) => ({ text, status: "pending" as const })),
        logs: [],
      })),
      ...overrides,
    };
  }

  it("persists the requirement snapshot on finalized blueprints and bumps version when it changes", () => {
    const request: WishPlanRequest = {
      blueprint: null,
      wish: "导出报表",
      attachments: [],
      history: [],
      requirementContext: context,
    };
    const draft = createDraftBlueprint("导出报表");
    const first = finalizeWishPlan(request, { blueprint: draft, reply: "初版" }, "local");
    expect(first.blueprint.sourceRequirement).toEqual(requirementSnapshot(context));

    const unchanged = finalizeWishPlan(
      { ...request, blueprint: first.blueprint },
      { blueprint: draft, reply: "未变" },
      "local",
    );
    expect(unchanged.blueprint.version).toBe(first.blueprint.version);

    const changed = finalizeWishPlan(
      {
        ...request,
        blueprint: first.blueprint,
        requirementContext: { ...context, issueContent: "支持选择字段并排序" },
      },
      { blueprint: draft, reply: "需求变化" },
      "local",
    );
    expect(changed.blueprint.version).toBe(first.blueprint.version + 1);
    expect(changed.blueprint.sourceRequirement?.fingerprint).not.toBe(
      first.blueprint.sourceRequirement?.fingerprint,
    );
  });

  it("detects requirement changes, suspends unfinished tasks, and resumes after acknowledgement", () => {
    const contract = contractWith();
    expect(requirementChangeState(contract, context)).toMatchObject({
      changed: false,
      suspended: false,
      affectedTaskIds: ["TASK-1"],
    });

    const changedContext = { ...context, prdContent: "## 验收标准\n- 支持选择字段并排序" };
    const changed = requirementChangeState(contract, changedContext);
    expect(changed).toMatchObject({
      changed: true,
      prdChanged: true,
      issueChanged: false,
      acknowledged: false,
      suspended: true,
      affectedTaskIds: ["TASK-1"],
    });

    const acked = requirementChangeState(
      contractWith({
        changeAck: {
          fingerprint: changed!.currentFingerprint,
          acknowledgedAt: 100,
        },
      }),
      changedContext,
    );
    expect(acked).toMatchObject({ changed: true, acknowledged: true, suspended: false });

    const questionsChanged = requirementChangeState(contract, {
      ...context,
      openQuestions: [{ question: "导出格式？", blocking: false }],
    });
    expect(questionsChanged).toMatchObject({ questionsChanged: true, suspended: true });

    expect(requirementChangeState(contractWith({ sourceRequirement: undefined }), context)).toBeNull();
  });

  it("validates drag/drop dependency connections without allowing cycles", () => {
    const tasks = createDraftBlueprint("编排").tasks;
    expect(dependencyCycleIfAdded(tasks, "TASK-1", "TASK-2")).toBe(true);
    expect(dependencyCycleIfAdded(tasks, "TASK-2", "TASK-1")).toBe(false);
    expect(addTaskDependency(tasks, "TASK-1", "TASK-2")).toBeNull();
    expect(addTaskDependency(tasks, "TASK-2", "TASK-1")).toBeNull();
    expect(addTaskDependency(tasks, "TASK-2", "TASK-404")).toBeNull();

    const result = addTaskDependency(tasks, "TASK-2", "TASK-1");
    expect(result).toBeNull();

    const chained = [
      ...tasks,
      { id: "TASK-3", title: "独立任务", role: "Worker" as const, deps: [], acceptance: ["完成"] },
    ];
    expect(addTaskDependency(chained, "TASK-3", "TASK-1")?.find((task) => task.id === "TASK-3")?.deps)
      .toEqual(["TASK-1"]);
  });

  it("numbers contracts by dispatch order to disambiguate local task IDs", () => {
    const rounds = contractRoundNumbers([
      { id: "newer", createdAt: 20 },
      { id: "older", createdAt: 10 },
    ]);
    expect([...rounds.entries()]).toEqual([["older", 1], ["newer", 2]]);
    const tied = contractRoundNumbers([
      { id: "same-a", createdAt: 5 },
      { id: "same-b", createdAt: 5 },
    ]);
    expect([...tied.entries()]).toEqual([["same-a", 1], ["same-b", 2]]);
  });

  it("validates the repo probe result schema", () => {
    const result = repoProbeResultSchema.parse({
      terms: ["导出"],
      scannedFiles: 1,
      truncated: false,
      services: ["packages/app"],
      hits: [{ path: "packages/app/export.ts", score: 2, matches: [{ line: 3, text: "导出报表" }] }],
    });
    expect(result.hits[0]?.matches[0]?.line).toBe(3);
    expect(() => repoProbeResultSchema.parse({ terms: [], scannedFiles: -1 })).toThrow();
  });
});
