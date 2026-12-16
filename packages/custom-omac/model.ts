import { z } from "zod";

export const OMAC_STAGES = [
  { id: "spec", name: "Spec & Design", status: "backlog" },
  { id: "ready", name: "Ready / Queued", status: "todo" },
  { id: "exec", name: "In Execution", status: "in_progress" },
  { id: "review", name: "Evidence & Review", status: "in_review" },
  { id: "merge", name: "Merge & Acceptance", status: "done" },
] as const;

export const stageSchema = z.enum(["spec", "ready", "exec", "review", "merge"]);
export const roleSchema = z.enum(["Planner", "Orchestrator", "Worker", "Reviewer"]);
export type StageId = z.infer<typeof stageSchema>;
export type TaskRole = z.infer<typeof roleSchema>;

export const repoAttachmentSchema = z.object({
  kind: z.literal("repo"),
  path: z.string().min(1).max(500),
});
export const uploadAttachmentSchema = z.object({
  kind: z.literal("upload"),
  name: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(120),
  path: z.string().min(1).max(500),
});
export const attachmentSchema = z.discriminatedUnion("kind", [
  repoAttachmentSchema,
  uploadAttachmentSchema,
]);
export type OmacAttachment = z.infer<typeof attachmentSchema>;

export const blueprintTaskSchema = z.object({
  id: z.string().regex(/^TASK-[1-9][0-9]*$/),
  title: z.string().trim().min(1).max(240),
  role: roleSchema,
  deps: z.array(z.string().regex(/^TASK-[1-9][0-9]*$/)).max(30),
  acceptance: z.preprocess(
    (value) => Array.isArray(value)
      ? value.filter((item) => typeof item !== "string" || item.trim().length > 0)
      : value,
    z.array(z.string().trim().min(1).max(1000)).min(1).max(30),
  ),
});
export type BlueprintTask = z.infer<typeof blueprintTaskSchema>;

export const openQuestionSchema = z.object({
  id: z.string().regex(/^Q-[1-9][0-9]*$/),
  question: z.string().trim().min(1).max(1000),
  blocking: z.boolean().default(true),
  assumption: z.string().trim().max(1000).default(""),
  owner: z.string().trim().max(120).default(""),
});
export type OpenQuestion = z.infer<typeof openQuestionSchema>;

export const glossaryConflictSchema = z.object({
  id: z.string().regex(/^C-[1-9][0-9]*$/),
  term: z.string().trim().min(1).max(120),
  conflict: z.string().trim().min(1).max(1000),
  blocking: z.boolean().default(true),
  resolution: z.string().trim().max(1000).default(""),
});
export type GlossaryConflict = z.infer<typeof glossaryConflictSchema>;

export const blueprintSchema = z.object({
  version: z.number().int().min(1),
  wish: z.string().trim().min(1).max(20_000),
  attachments: z.array(attachmentSchema).max(30),
  openQuestions: z.array(openQuestionSchema).max(30).default([]),
  conflicts: z.array(glossaryConflictSchema).max(30).default([]),
  tasks: z.array(blueprintTaskSchema).min(1).max(100),
});
export type WishBlueprint = z.infer<typeof blueprintSchema>;

export function validateBlueprintQuestions(
  blueprint: Pick<WishBlueprint, "openQuestions" | "conflicts">,
): string[] {
  const errors: string[] = [];
  for (const [label, items] of [
    ["开放问题", blueprint.openQuestions],
    ["术语冲突", blueprint.conflicts],
  ] as const) {
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.id)) errors.push(`${label} ID 重复：${item.id}`);
      seen.add(item.id);
    }
  }
  return [...new Set(errors)];
}

export function dispatchBlockers(
  blueprint: Pick<WishBlueprint, "openQuestions" | "conflicts">,
): string[] {
  const blockers: string[] = [];
  for (const question of blueprint.openQuestions) {
    if (question.blocking) blockers.push(`${question.id}：${question.question}`);
  }
  for (const conflict of blueprint.conflicts) {
    if (conflict.blocking && !conflict.resolution.trim()) {
      blockers.push(`${conflict.id}：${conflict.term} 冲突尚未填写处理结论`);
    }
  }
  return blockers;
}

export function validateBlueprintTasks(tasks: BlueprintTask[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) errors.push(`任务 ID 重复：${task.id}`);
    ids.add(task.id);
  }
  for (const task of tasks) {
    if (new Set(task.deps).size !== task.deps.length) errors.push(`${task.id} 包含重复依赖`);
    for (const dep of task.deps) {
      if (dep === task.id) errors.push(`${task.id} 不能依赖自身`);
      else if (!ids.has(dep)) errors.push(`${task.id} 依赖不存在的 ${dep}`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  function visit(id: string): void {
    if (visiting.has(id)) {
      errors.push(`任务依赖存在循环：${id}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of byId.get(id)?.deps ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  }
  for (const task of tasks) visit(task.id);
  return [...new Set(errors)];
}

export function applyLocalBlueprintFeedback(
  blueprint: WishBlueprint,
  feedback: string,
): WishBlueprint {
  const constraint = feedback.trim();
  if (!constraint || blueprint.tasks.length === 0) return blueprint;
  const maxSequence = blueprint.tasks.reduce((max, task) => {
    const sequence = Number(task.id.slice(5));
    return Number.isFinite(sequence) ? Math.max(max, sequence) : max;
  }, 0);
  const acceptance = constraint.slice(0, 1000);

  if (blueprint.tasks.length >= 100) {
    const target = blueprint.tasks.find((task) => task.role === "Worker") ?? blueprint.tasks[0]!;
    const criterion = `补充约束：${constraint}`.slice(0, 1000);
    if (target.acceptance.includes(criterion)) return blueprint;
    return {
      ...blueprint,
      version: blueprint.version + 1,
      tasks: blueprint.tasks.map((task) =>
        task.id === target.id
          ? { ...task, acceptance: [...task.acceptance, criterion].slice(-30) }
          : task,
      ),
    };
  }

  const base = blueprint.tasks.find((task) => task.role === "Worker" && task.deps.length === 0)
    ?? blueprint.tasks[0]!;
  const reviewer = [...blueprint.tasks].reverse().find((task) => task.role === "Reviewer");
  const newTaskId = `TASK-${maxSequence + 1}`;
  const title = `落实约束：${constraint.replace(/\s+/g, " ").slice(0, 48)}`;
  if (blueprint.tasks.some((task) => task.title === title && task.acceptance.includes(acceptance))) {
    return blueprint;
  }
  const newTask: BlueprintTask = {
    id: newTaskId,
    title,
    role: "Worker",
    deps: [base.id],
    acceptance: [acceptance],
  };
  return {
    ...blueprint,
    version: blueprint.version + 1,
    tasks: [
      ...blueprint.tasks.map((task) => {
        if (!reviewer || task.id !== reviewer.id || task.deps.length >= 30) return task;
        return { ...task, deps: [...task.deps, newTaskId] };
      }),
      newTask,
    ],
  };
}

export function parseBlueprint(input: unknown): WishBlueprint {
  const blueprint = blueprintSchema.parse(input);
  const errors = [
    ...validateBlueprintTasks(blueprint.tasks),
    ...validateBlueprintQuestions(blueprint),
  ];
  if (errors.length > 0) throw new Error(errors.join("；"));
  return blueprint;
}

export function createEmptyTask(sequence: number): BlueprintTask {
  return {
    id: `TASK-${sequence}`,
    title: "新任务",
    role: "Worker",
    deps: [],
    acceptance: ["补充可验证的验收标准"],
  };
}

export function createDraftBlueprint(
  wish: string,
  attachments: OmacAttachment[] = [],
): WishBlueprint {
  const title = wish.trim().replace(/\s+/g, " ").slice(0, 80);
  return {
    version: 1,
    wish: wish.trim(),
    attachments,
    openQuestions: [],
    conflicts: [],
    tasks: [
      {
        id: "TASK-1",
        title: title || "实现需求",
        role: "Worker",
        deps: [],
        acceptance: ["实现范围与上方需求描述一致", "补充并通过相关自动化测试"],
      },
      {
        id: "TASK-2",
        title: "验证交付证据",
        role: "Reviewer",
        deps: ["TASK-1"],
        acceptance: ["核对验收标准与测试证据", "确认变更没有引入已知回归"],
      },
    ],
  };
}

export const wishHistoryMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(20_000),
});
export type WishHistoryMessage = z.infer<typeof wishHistoryMessageSchema>;

// Draft baselines may temporarily have no tasks after manual edits.
const requestBlueprintSchema = blueprintSchema.extend({
  tasks: z.array(blueprintTaskSchema).max(100),
});

export const wishPlanRequestSchema = z.object({
  blueprint: requestBlueprintSchema.nullable(),
  wish: z.string().trim().min(1).max(20_000),
  feedback: z.string().trim().min(1).max(20_000).optional(),
  attachments: z.array(attachmentSchema).max(30),
  history: z.array(wishHistoryMessageSchema).max(100),
}).superRefine((value, ctx) => {
  if (!value.blueprint) return;
  for (const message of validateBlueprintTasks(value.blueprint.tasks)) {
    ctx.addIssue({ code: "custom", path: ["blueprint", "tasks"], message });
  }
  for (const message of validateBlueprintQuestions(value.blueprint)) {
    ctx.addIssue({ code: "custom", path: ["blueprint"], message });
  }
});
export type WishPlanRequest = z.infer<typeof wishPlanRequestSchema>;

export const plannerKindSchema = z.enum(["model", "local"]);
export const wishPlanChangesSchema = z.object({
  added: z.array(z.string()).max(100),
  updated: z.array(z.string()).max(100),
  removed: z.array(z.string()).max(100),
});
export const wishPlanResultSchema = z.object({
  blueprint: blueprintSchema,
  reply: z.string().trim().min(1).max(20_000),
  changes: wishPlanChangesSchema,
  planner: plannerKindSchema,
}).superRefine((value, ctx) => {
  for (const message of validateBlueprintTasks(value.blueprint.tasks)) {
    ctx.addIssue({ code: "custom", path: ["blueprint", "tasks"], message });
  }
  for (const message of validateBlueprintQuestions(value.blueprint)) {
    ctx.addIssue({ code: "custom", path: ["blueprint"], message });
  }
});

export type PlannerKind = z.infer<typeof plannerKindSchema>;
export type WishPlanChanges = z.infer<typeof wishPlanChangesSchema>;
export type WishPlanResult = z.infer<typeof wishPlanResultSchema>;

export function parseWishPlanResult(input: unknown): WishPlanResult {
  return wishPlanResultSchema.parse(input);
}

function normalizedTask(task: BlueprintTask): string {
  return JSON.stringify({
    id: task.id,
    title: task.title,
    role: task.role,
    deps: [...task.deps].sort(),
    acceptance: task.acceptance,
  });
}

export function diffBlueprintTasks(
  previous: BlueprintTask[] | null,
  next: BlueprintTask[],
): WishPlanChanges {
  const previousById = new Map((previous ?? []).map((task) => [task.id, task]));
  const nextById = new Map(next.map((task) => [task.id, task]));
  const added = next.filter((task) => !previousById.has(task.id)).map((task) => task.id);
  const removed = (previous ?? [])
    .filter((task) => !nextById.has(task.id))
    .map((task) => task.id);
  const updated = next
    .filter((task) => {
      const before = previousById.get(task.id);
      return before !== undefined && normalizedTask(before) !== normalizedTask(task);
    })
    .map((task) => task.id);
  return { added, updated, removed };
}

function sameBlueprintExtras(
  previous: WishBlueprint | null | undefined,
  next: WishBlueprint,
): boolean {
  return JSON.stringify({
    openQuestions: previous?.openQuestions ?? [],
    conflicts: previous?.conflicts ?? [],
  }) === JSON.stringify({
    openQuestions: next.openQuestions,
    conflicts: next.conflicts,
  });
}

export function finalizeWishPlan(
  request: WishPlanRequest,
  draft: { blueprint: WishBlueprint; reply: string },
  planner: PlannerKind,
): WishPlanResult {
  const validated = parseBlueprint({
    version: 1,
    wish: request.wish,
    attachments: request.attachments,
    openQuestions: draft.blueprint.openQuestions,
    conflicts: draft.blueprint.conflicts,
    tasks: draft.blueprint.tasks,
  });
  const previous = request.blueprint;
  const changes = diffBlueprintTasks(previous?.tasks ?? null, validated.tasks);
  const changed = changes.added.length + changes.updated.length + changes.removed.length > 0
    || !sameBlueprintExtras(previous, validated);
  const version = previous
    ? changed ? previous.version + 1 : previous.version
    : 1;
  return parseWishPlanResult({
    blueprint: {
      version,
      wish: request.wish,
      attachments: request.attachments,
      openQuestions: validated.openQuestions,
      conflicts: validated.conflicts,
      tasks: validated.tasks,
    },
    reply: draft.reply,
    changes,
    planner,
  });
}

export function stageForMulticaStatus(status: string, category?: string): StageId {
  switch (status) {
    case "in_progress":
      return "exec";
    case "in_review":
      return "review";
    case "done":
      return "merge";
    case "todo":
      return "ready";
  }
  if (category === "done" || category === "completed") return "merge";
  if (category === "started" || category === "in_progress" || category === "in_review") return "exec";
  return "spec";
}

export const acceptanceCriterionSchema = z.object({
  text: z.string(),
  status: z.enum(["pending", "passed", "failed"]),
  evidence: z.string().optional(),
});
export const logEntrySchema = z.object({
  ts: z.number(),
  level: z.enum(["info", "error", "human"]),
  line: z.string().max(20_000),
});
export const contractTaskSchema = blueprintTaskSchema.omit({ acceptance: true }).extend({
  stage: stageSchema,
  issueId: z.string().optional(),
  issueIdentifier: z.string().optional(),
  acceptance: z.array(acceptanceCriterionSchema),
  logs: z.array(logEntrySchema).max(1000),
});
export const contractRecordSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1),
  wish: z.string(),
  parentIssueId: z.string().trim().min(1).max(200).optional(),
  attachments: z.array(attachmentSchema),
  createdAt: z.number(),
  contractPath: z.string(),
  execution: z.enum(["not_configured", "started", "exited", "failed"]),
  sync: z.enum(["disabled", "pending", "synced", "failed"]),
  syncError: z.string().optional(),
  tasks: z.array(contractTaskSchema),
});
export const bridgeStateSchema = z.object({
  contracts: z.array(contractRecordSchema),
});
export const dispatchResultSchema = z.object({
  contract: contractRecordSchema,
});
export const repoFilesSchema = z.object({ files: z.array(z.string()) });
export const healthSchema = z.object({
  ok: z.literal(true),
  multica: z.boolean(),
  executor: z.boolean(),
});
export const uploadResultSchema = z.object({ attachment: uploadAttachmentSchema });

export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>;
export type ContractTask = z.infer<typeof contractTaskSchema>;
export type ContractRecord = z.infer<typeof contractRecordSchema>;
export type BridgeState = z.infer<typeof bridgeStateSchema>;
export type DispatchResult = z.infer<typeof dispatchResultSchema>;
export type UploadResult = z.infer<typeof uploadResultSchema>;

export const daemonEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("log"),
    contractId: z.string(),
    taskId: z.string(),
    line: z.string().min(1).max(20_000),
    level: z.enum(["info", "error"]).default("info"),
  }),
  z.object({
    type: z.literal("stage"),
    contractId: z.string(),
    taskId: z.string(),
    stage: stageSchema,
    evidence: z.string().max(20_000).optional(),
  }),
  z.object({
    type: z.literal("acceptance"),
    contractId: z.string(),
    taskId: z.string(),
    index: z.number().int().nonnegative(),
    status: z.enum(["pending", "passed", "failed"]),
    evidence: z.string().max(20_000).optional(),
  }),
]);
export type DaemonEvent = z.infer<typeof daemonEventSchema>;
