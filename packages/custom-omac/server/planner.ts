import { z } from "zod";
import {
  applyLocalBlueprintFeedback,
  blueprintSchema,
  createDraftBlueprint,
  diffBlueprintTasks,
  parseBlueprint,
  type WishBlueprint,
  type WishPlanRequest,
} from "../model.ts";
import type { BridgeConfig } from "./config.ts";

export const DEFAULT_PLANNER_TIMEOUT_MS = 30_000;
const MAX_REPAIR_ATTEMPTS = 2;

export interface WishPlanDraft {
  blueprint: WishBlueprint;
  reply: string;
}

export interface WishPlanner {
  plan(input: WishPlanRequest): Promise<WishPlanDraft>;
}

export type PlannerErrorCode = "timeout" | "upstream" | "invalid_response" | "invalid_plan";

export class PlannerError extends Error {
  readonly code: PlannerErrorCode;

  constructor(code: PlannerErrorCode, message: string) {
    super(message);
    this.name = "PlannerError";
    this.code = code;
  }
}

const PLANNER_SYSTEM_PROMPT = `你是 OMAC 交付控制台的任务拆解规划器。根据用户的原始愿望、多轮对话历史、当前任务蓝图和引用材料，把需求拆解为可执行、可验收的任务依赖图（DAG）。

只输出一个 JSON 对象，不要输出 Markdown 代码块或任何额外文字。JSON 结构必须为：
{"blueprint":{"version":1,"wish":"原始愿望","attachments":[],"tasks":[{"id":"TASK-1","title":"任务标题","role":"Worker","deps":[],"acceptance":["可验证的验收标准"]}]},"reply":"本轮调整的中文简要说明"}

拆解与多轮更新规则：
1. role 只能是 Planner、Orchestrator、Worker、Reviewer 之一。
2. 按可独立交付和验收的工作切片拆任务，通常 3 到 8 个，最多 20 个；不要机械地只拆成实现和评审。
3. 任务标题使用动宾结构且不超过 60 字；每个任务提供 1 到 8 条可客观验证的验收标准。每一条显式需求和约束都必须映射到至少一个任务的验收标准，或者作为明确的非目标。
4. 依赖只能引用存在的任务 ID，不能依赖自身，不能形成环。只有真实前置关系才建立依赖，可并行的工作保持独立。
5. 多轮更新以请求中的当前 blueprint 为基线：未受本轮反馈影响的任务保持 ID、标题、角色、依赖和验收标准原样；不要重编号既有任务；新增任务 ID 使用现有最大序号加 1；删除任务时清理其他任务对它的依赖。只有本轮反馈引入新的交付物时才新增任务。
6. 用户手工编辑过的任务视为权威基线，除非本轮反馈明确要求修改，否则保持不变。
7. 如果本轮只是提问、澄清或确认，不会改变任务蓝图，则返回与当前 blueprint 等价的任务列表，并在 reply 中说明原因。
8. wish 使用请求中的原始愿望，attachments 使用请求中的附件列表；不要编造未提供的附件内容。
9. version 字段由服务端统一维护，可按当前基线版本填写。
10. reply 使用中文，简明说明本轮新增、修改、删除了哪些任务以及原因。`;

const plannerDraftSchema = z.object({
  blueprint: blueprintSchema,
  reply: z.string().trim().min(1).max(20_000),
});

const completionResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string() }),
  })).min(1),
});

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plannerEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return /\/chat\/completions$/i.test(trimmed) ? trimmed : `${trimmed}/chat/completions`;
}

function plannerUserPayload(input: WishPlanRequest): string {
  return JSON.stringify({
    wish: input.wish,
    feedback: input.feedback ?? null,
    blueprint: input.blueprint,
    attachments: input.attachments,
    history: input.history,
  });
}

function extractJsonObject(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("模型返回内容不是合法 JSON");
  }
}

export class OpenAiCompatibleWishPlanner implements WishPlanner {
  readonly endpoint: string;
  readonly model: string;
  readonly timeoutMs: number;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: BridgeConfig, fetchImpl?: typeof fetch) {
    if (!config.plannerBaseUrl?.trim() || !config.plannerModel?.trim()) {
      throw new Error("Planner is not configured");
    }
    this.endpoint = plannerEndpoint(config.plannerBaseUrl);
    this.model = config.plannerModel.trim();
    this.apiKey = config.plannerApiKey?.trim() || undefined;
    this.timeoutMs = config.plannerTimeoutMs ?? DEFAULT_PLANNER_TIMEOUT_MS;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async plan(input: WishPlanRequest): Promise<WishPlanDraft> {
    const messages: ChatMessage[] = [
      { role: "system", content: PLANNER_SYSTEM_PROMPT },
      { role: "user", content: plannerUserPayload(input) },
    ];
    let lastError = "unknown error";
    for (let attempt = 0; attempt < MAX_REPAIR_ATTEMPTS; attempt += 1) {
      const content = await this.requestCompletion(messages);
      try {
        const parsed = plannerDraftSchema.parse(extractJsonObject(content));
        return { blueprint: parseBlueprint(parsed.blueprint), reply: parsed.reply };
      } catch (error) {
        lastError = errorMessage(error);
        if (attempt + 1 < MAX_REPAIR_ATTEMPTS) {
          messages.push({ role: "assistant", content: content.slice(0, 8_000) });
          messages.push({
            role: "user",
            content: `上一次输出无效：${lastError}。请只返回修正后的合法 JSON 对象，不要输出其他内容。`,
          });
        }
      }
    }
    throw new PlannerError("invalid_plan", `Planner 返回的蓝图无效：${lastError}`);
  }

  private async requestCompletion(messages: ChatMessage[]): Promise<string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: this.model,
            messages,
            temperature: 0.2,
            stream: false,
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw new PlannerError("timeout", `Planner 请求超过 ${this.timeoutMs}ms 已中止`);
        }
        throw new PlannerError("upstream", `Planner 请求失败：${errorMessage(error)}`);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        if (controller.signal.aborted) {
          throw new PlannerError("timeout", `Planner 请求超过 ${this.timeoutMs}ms 已中止`);
        }
        throw new PlannerError("upstream", `Planner 响应读取失败：${errorMessage(error)}`);
      }
      if (!response.ok) {
        const detail = text.trim().slice(0, 300);
        throw new PlannerError(
          "upstream",
          `Planner 请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`,
        );
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new PlannerError("invalid_response", "Planner 响应不是合法 JSON");
      }
      const completion = completionResponseSchema.safeParse(payload);
      if (!completion.success) {
        throw new PlannerError("invalid_response", "Planner 响应缺少消息内容");
      }
      return completion.data.choices[0]!.message.content;
    } finally {
      clearTimeout(timer);
    }
  }
}

export class LocalWishPlanner implements WishPlanner {
  async plan(input: WishPlanRequest): Promise<WishPlanDraft> {
    if (!input.blueprint || input.blueprint.tasks.length === 0) {
      const blueprint = createDraftBlueprint(input.wish, input.attachments);
      return {
        blueprint,
        reply: `未配置拆解模型，已按本地基线生成 ${blueprint.tasks.length} 个任务。`,
      };
    }
    const next = applyLocalBlueprintFeedback(input.blueprint, input.feedback ?? "");
    const changes = diffBlueprintTasks(input.blueprint.tasks, next.tasks);
    const parts: string[] = [];
    if (changes.added.length > 0) parts.push(`新增 ${changes.added.join("、")}`);
    if (changes.updated.length > 0) parts.push(`更新 ${changes.updated.join("、")}`);
    if (changes.removed.length > 0) parts.push(`删除 ${changes.removed.join("、")}`);
    return {
      blueprint: {
        ...next,
        wish: input.wish,
        attachments: input.attachments,
      },
      reply: parts.length > 0
        ? `未配置拆解模型，已按本地基线刷新任务蓝图：${parts.join("；")}。`
        : "未配置拆解模型，本轮没有识别到需要更新的任务约束。",
    };
  }
}

export function isPlannerConfigured(config: BridgeConfig): boolean {
  return Boolean(config.plannerBaseUrl?.trim() && config.plannerModel?.trim());
}

export function createPlanner(
  config: BridgeConfig,
  fetchImpl?: typeof fetch,
): WishPlanner | undefined {
  if (!isPlannerConfigured(config)) return undefined;
  return new OpenAiCompatibleWishPlanner(config, fetchImpl);
}
