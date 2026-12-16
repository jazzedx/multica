// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { createDraftBlueprint, finalizeWishPlan, type WishPlanRequest } from "../model.ts";
import { loadConfig, type BridgeConfig } from "./config.ts";
import {
  createPlanner,
  LocalWishPlanner,
  OpenAiCompatibleWishPlanner,
  PlannerError,
} from "./planner.ts";

function plannerConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    workspaceDir: "/tmp/workspace",
    omacDir: "/tmp/workspace/.omac",
    multicaTimeoutMs: 5_000,
    allowedOrigins: [],
    plannerBaseUrl: "http://planner.test/v1",
    plannerApiKey: "secret-key",
    plannerModel: "planner-model",
    plannerTimeoutMs: 1_000,
    ...overrides,
  };
}

function completion(content: string, status = 200): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
  }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const firstRequest: WishPlanRequest = {
  blueprint: null,
  wish: "实现交付控制台",
  attachments: [{ kind: "repo", path: "src/app.tsx" }],
  history: [],
};

describe("OpenAiCompatibleWishPlanner", () => {
  it("calls an OpenAI-compatible endpoint and parses a fenced blueprint JSON reply", async () => {
    const draft = createDraftBlueprint("实现交付控制台", firstRequest.attachments);
    const replyPayload = { blueprint: draft, reply: "已拆分为实现与评审任务" };
    const fetchMock = vi.fn().mockResolvedValue(
      completion(`\`\`\`json\n${JSON.stringify(replyPayload)}\n\`\`\``),
    );
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    const result = await planner.plan(firstRequest);
    expect(result.reply).toBe("已拆分为实现与评审任务");
    expect(result.blueprint.tasks.map((task) => task.id)).toEqual(["TASK-1", "TASK-2"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://planner.test/v1/chat/completions");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer secret-key");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "planner-model", stream: false });
    expect(body.messages[0]).toMatchObject({ role: "system" });
    const userPayload = JSON.parse(body.messages[1].content);
    expect(userPayload).toMatchObject({
      wish: "实现交付控制台",
      feedback: null,
      blueprint: null,
      attachments: firstRequest.attachments,
      history: [],
    });
  });

  it("repairs an invalid first response once and fails after two invalid replies", async () => {
    const draft = createDraftBlueprint("实现交付控制台");
    const valid = JSON.stringify({ blueprint: draft, reply: "修复后的蓝图" });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completion("not json"))
      .mockResolvedValueOnce(completion(valid));
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    await expect(planner.plan(firstRequest)).resolves.toMatchObject({ reply: "修复后的蓝图" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const repairBody = JSON.parse(String(fetchMock.mock.calls[1]![1].body));
    expect(repairBody.messages).toHaveLength(4);
    expect(repairBody.messages[3].content).toContain("上一次输出无效");

    const badFetch = vi.fn().mockImplementation(() => completion("still not json"));
    const badPlanner = new OpenAiCompatibleWishPlanner(plannerConfig(), badFetch as unknown as typeof fetch);
    const failure = badPlanner.plan(firstRequest);
    await expect(failure).rejects.toBeInstanceOf(PlannerError);
    await expect(failure).rejects.toMatchObject({ code: "invalid_plan" });
    expect(badFetch).toHaveBeenCalledTimes(2);
  });

  it("reports upstream HTTP failures and aborts timeouts", async () => {
    const upstreamFetch = vi.fn().mockResolvedValue(new Response("gateway down", { status: 500 }));
    const upstreamPlanner = new OpenAiCompatibleWishPlanner(
      plannerConfig(),
      upstreamFetch as unknown as typeof fetch,
    );
    const upstreamFailure = upstreamPlanner.plan(firstRequest);
    await expect(upstreamFailure).rejects.toMatchObject({ code: "upstream" });
    await expect(upstreamFailure).rejects.toThrow(/HTTP 500/);

    const slowFetch = vi.fn().mockImplementation((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    const slowPlanner = new OpenAiCompatibleWishPlanner(
      plannerConfig({ plannerTimeoutMs: 5 }),
      slowFetch as unknown as typeof fetch,
    );
    const timeoutFailure = slowPlanner.plan(firstRequest);
    await expect(timeoutFailure).rejects.toMatchObject({ code: "timeout" });
    await expect(timeoutFailure).rejects.toThrow(/超过 5ms/);
  });

  it("rejects invalid completion envelopes as invalid responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    await expect(planner.plan(firstRequest)).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("LocalWishPlanner and planner configuration", () => {
  it("creates a baseline on the first turn and refreshes tasks on later feedback", async () => {
    const planner = new LocalWishPlanner();
    const first = await planner.plan({
      blueprint: null,
      wish: "实现交付控制台",
      attachments: [],
      history: [],
    });
    expect(first.blueprint.tasks).toHaveLength(2);
    expect(first.reply).toContain("本地基线");

    const result = finalizeWishPlan(firstRequest, first, "local");
    const secondInput: WishPlanRequest = {
      blueprint: result.blueprint,
      wish: "实现交付控制台",
      feedback: "弱网下最多重试 3 次",
      attachments: [],
      history: [
        { role: "user", content: "实现交付控制台" },
        { role: "assistant", content: first.reply },
      ],
    };
    const second = await planner.plan(secondInput);
    expect(second.blueprint.tasks.map((task) => task.id)).toEqual(["TASK-1", "TASK-2", "TASK-3"]);
    expect(second.blueprint.tasks.at(-1)?.acceptance).toEqual(["弱网下最多重试 3 次"]);
    expect(second.reply).toContain("新增 TASK-3");
    expect(second.reply).toContain("更新 TASK-2");

    const unchanged = finalizeWishPlan(secondInput, second, "local");
    expect(unchanged.changes).toEqual({ added: ["TASK-3"], updated: ["TASK-2"], removed: [] });
    expect(unchanged.blueprint.version).toBe(2);
  });

  it("selects a model planner only when base URL and model are configured", () => {
    expect(createPlanner(plannerConfig())).toBeInstanceOf(OpenAiCompatibleWishPlanner);
    expect(createPlanner(plannerConfig({ plannerBaseUrl: undefined }))).toBeUndefined();
    expect(createPlanner(plannerConfig({ plannerModel: undefined }))).toBeUndefined();

    const config = loadConfig({
      OMAC_PLANNER_BASE_URL: "http://127.0.0.1:8000/v1",
      OMAC_PLANNER_API_KEY: "key",
      OMAC_PLANNER_MODEL: "model-a",
      OMAC_PLANNER_TIMEOUT_MS: "45000",
    });
    expect(config.plannerBaseUrl).toBe("http://127.0.0.1:8000/v1");
    expect(config.plannerApiKey).toBe("key");
    expect(config.plannerModel).toBe("model-a");
    expect(config.plannerTimeoutMs).toBe(45_000);
    expect(() => loadConfig({ OMAC_PLANNER_TIMEOUT_MS: "0" })).toThrow(/OMAC_PLANNER_TIMEOUT_MS/);
  });
});
