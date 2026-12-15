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

export const blueprintSchema = z.object({
  version: z.number().int().min(1),
  wish: z.string().trim().min(1).max(20_000),
  attachments: z.array(attachmentSchema).max(30),
  tasks: z.array(blueprintTaskSchema).min(1).max(100),
});
export type WishBlueprint = z.infer<typeof blueprintSchema>;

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

export function parseBlueprint(input: unknown): WishBlueprint {
  const blueprint = blueprintSchema.parse(input);
  const dependencyErrors = validateBlueprintTasks(blueprint.tasks);
  if (dependencyErrors.length > 0) throw new Error(dependencyErrors.join("；"));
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

export function applyBlueprintFeedback(blueprint: WishBlueprint, feedback: string): WishBlueprint {
  const constraint = feedback.trim();
  if (!constraint) return blueprint;
  const [first, ...rest] = blueprint.tasks;
  if (!first) return blueprint;
  return {
    ...blueprint,
    version: blueprint.version + 1,
    tasks: [
      {
        ...first,
        acceptance: [...first.acceptance, `补充约束：${constraint}`.slice(0, 1000)],
      },
      ...rest,
    ],
  };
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
