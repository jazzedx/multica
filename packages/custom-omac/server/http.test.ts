import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import {
  createDraftBlueprint,
  type BridgeState,
  type ContractRecord,
  type DispatchResult,
  type WishPlanResult,
} from "../model.ts";
import type { BridgeConfig } from "./config.ts";
import type { ContractExecutor } from "./executor.ts";
import type { MulticaClient } from "./multica.ts";
import { PlannerError } from "./planner.ts";
import { createBridgeServer, type RunningBridge } from "./http.ts";

const cleanups: Array<() => Promise<void>> = [];

async function fixture(configure: (config: BridgeConfig) => void = () => undefined) {
  const root = await mkdtemp(path.join(tmpdir(), "omac-http-"));
  const config: BridgeConfig = {
    host: "127.0.0.1",
    port: 0,
    workspaceDir: root,
    omacDir: path.join(root, ".omac"),
    multicaTimeoutMs: 5_000,
    allowedOrigins: [],
  };
  configure(config);
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return { root, config };
}

async function start(
  config: BridgeConfig,
  options: Parameters<typeof createBridgeServer>[1] = {},
): Promise<{ bridge: RunningBridge; baseUrl: string }> {
  const bridge = createBridgeServer(config, { watchEvents: false, ...options });
  const baseUrl = await bridge.listen(0);
  cleanups.push(() => bridge.close());
  return { bridge, baseUrl };
}

async function request(baseUrl: string, apiPath: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    return await fetch(`${baseUrl}${apiPath}`, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

afterEach(async () => {
  const pending = cleanups.splice(0);
  for (const cleanup of pending.reverse()) await cleanup();
});

describe("OMAC HTTP bridge", () => {
  it("persists dispatch before returning explicit disabled/not_configured states and handles HITL", async () => {
    const { root, config } = await fixture();
    const { baseUrl } = await start(config);
    const response = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: createDraftBlueprint("Implement a real bridge") }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as DispatchResult;
    expect(result.contract.sync).toBe("disabled");
    expect(result.contract.execution).toBe("not_configured");
    expect(JSON.parse(await readFile(path.join(root, ".omac", "state.json"), "utf8")).contracts).toHaveLength(1);
    expect(JSON.parse(await readFile(result.contract.contractPath, "utf8")).id).toBe(result.contract.id);

    const hitl = await request(baseUrl, "/api/runtime/hitl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId: result.contract.id, taskId: "TASK-1", message: "Please adjust scope" }),
    });
    expect(hitl.status).toBe(200);
    expect(await readFile(path.join(root, ".omac", "hitl-queue.jsonl"), "utf8")).toContain("Please adjust scope");
    const persisted = JSON.parse(await readFile(path.join(root, ".omac", "state.json"), "utf8")) as BridgeState;
    expect(persisted.contracts[0]!.tasks.find((item) => item.id === "TASK-1")?.logs.at(-1))
      .toMatchObject({ level: "human", line: "Please adjust scope" });
    const state = await (await request(baseUrl, "/api/state")).json() as BridgeState;
    const task = state.contracts[0]!.tasks.find((item) => item.id === "TASK-1");
    expect(task?.logs.at(-1)).toMatchObject({ level: "human", line: "Please adjust scope" });
  });

  it("persists blueprint open questions and conflicts on the dispatched contract", async () => {
    const { config } = await fixture();
    const { baseUrl } = await start(config);
    const blueprint = {
      ...createDraftBlueprint("澄清需求"),
      openQuestions: [
        { id: "Q-1", question: "支付方式？", blocking: false, assumption: "先支持微信", owner: "产品" },
      ],
      conflicts: [
        { id: "C-1", term: "订单", conflict: "与 GLOSSARY 不一致", blocking: false, resolution: "采用新定义" },
      ],
    };
    const response = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as DispatchResult;
    expect(result.contract.openQuestions).toEqual(blueprint.openQuestions);
    expect(result.contract.conflicts).toEqual(blueprint.conflicts);

    const state = await (await request(baseUrl, "/api/state")).json() as BridgeState;
    expect(state.contracts[0]).toMatchObject({
      openQuestions: blueprint.openQuestions,
      conflicts: blueprint.conflicts,
    });
  });

  it("plans and refreshes local baseline blueprints without saving a contract", async () => {
    const { config } = await fixture();
    const { baseUrl } = await start(config);
    const firstRequest = {
      blueprint: null,
      wish: "实现交付控制台",
      attachments: [],
      history: [],
    };
    const firstResponse = await request(baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(firstRequest),
    });
    expect(firstResponse.status).toBe(200);
    const first = await firstResponse.json() as WishPlanResult;
    expect(first.planner).toBe("local");
    expect(first.reply).toContain("本地基线");
    expect(first.blueprint.version).toBe(1);
    expect(first.blueprint.tasks).toHaveLength(2);
    expect(first.changes).toEqual({ added: ["TASK-1", "TASK-2"], updated: [], removed: [] });

    const secondResponse = await request(baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...firstRequest,
        blueprint: first.blueprint,
        feedback: "保留键盘焦点",
        history: [
          { role: "user", content: "实现交付控制台" },
          { role: "assistant", content: first.reply },
        ],
      }),
    });
    expect(secondResponse.status).toBe(200);
    const second = await secondResponse.json() as WishPlanResult;
    expect(second.blueprint.version).toBe(2);
    expect(second.blueprint.tasks.map((task) => task.id)).toEqual(["TASK-1", "TASK-2", "TASK-3"]);
    expect(second.blueprint.tasks.at(-1)?.acceptance).toEqual(["保留键盘焦点"]);
    expect(second.changes).toEqual({ added: ["TASK-3"], updated: ["TASK-2"], removed: [] });

    const state = await (await request(baseUrl, "/api/state")).json() as BridgeState;
    expect(state.contracts).toEqual([]);
  });

  it("uses an injected model planner and maps invalid input and planner failures", async () => {
    const { config } = await fixture();
    const plan = vi.fn().mockResolvedValue({
      blueprint: createDraftBlueprint("模型拆解"),
      reply: "模型已完成拆解",
    });
    const { baseUrl } = await start(config, { planner: { plan } });

    const response = await request(baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: null, wish: "模型拆解", attachments: [], history: [] }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as WishPlanResult;
    expect(result).toMatchObject({ planner: "model", reply: "模型已完成拆解" });
    expect(plan).toHaveBeenCalledOnce();

    const cyclicRequest = await request(baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blueprint: {
          version: 1,
          wish: "循环",
          attachments: [],
          tasks: [{
            id: "TASK-1",
            title: "循环任务",
            role: "Worker",
            deps: ["TASK-1"],
            acceptance: ["可验证"],
          }],
        },
        wish: "循环",
        feedback: "继续",
        attachments: [],
        history: [],
      }),
    });
    expect(cyclicRequest.status).toBe(400);
    expect(plan).toHaveBeenCalledOnce();

    const timeoutBridge = await start(config, {
      planner: { plan: vi.fn().mockRejectedValue(new PlannerError("timeout", "Planner 超时")) },
    });
    const timeout = await request(timeoutBridge.baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: null, wish: "超时", attachments: [], history: [] }),
    });
    expect(timeout.status).toBe(504);
    expect(await timeout.json()).toEqual({ error: "Planner 超时" });

    const upstreamBridge = await start(config, {
      planner: { plan: vi.fn().mockRejectedValue(new PlannerError("upstream", "Planner HTTP 500")) },
    });
    const upstream = await request(upstreamBridge.baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: null, wish: "失败", attachments: [], history: [] }),
    });
    expect(upstream.status).toBe(502);
  });

  it("uses an injected fake executor without probing or launching a real CLI", async () => {
    const { config } = await fixture((value) => { value.omacBin = "fake-omac"; });
    const dispatch = vi.fn((_contract: ContractRecord) => "started" as const);
    const executor = { dispatch } as unknown as ContractExecutor;
    const { baseUrl } = await start(config, { executor });

    const response = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createDraftBlueprint("Run fake executor")),
    });
    const result = await response.json() as DispatchResult;
    expect(result.contract.execution).toBe("started");
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0]![0].contractPath).toBe(result.contract.contractPath);
  });

  it("returns dispatch before slow Multica writes finish and publishes later sync progress", async () => {
    const { config } = await fixture();
    let finishSync: ((contract: ContractRecord) => void) | undefined;
    const syncContract = vi.fn((_input: ContractRecord) => new Promise<ContractRecord>((resolve) => {
      finishSync = resolve;
    }));
    const { bridge, baseUrl } = await start(config, {
      multica: { syncContract } as unknown as MulticaClient,
    });

    const response = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createDraftBlueprint("Sync in the background")),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as DispatchResult;
    expect(result.contract.sync).toBe("pending");
    expect(syncContract).toHaveBeenCalledOnce();

    finishSync?.({ ...result.contract, sync: "synced" });
    await vi.waitFor(async () => {
      expect((await bridge.store.getState()).contracts[0]?.sync).toBe("synced");
    });
  });

  it("rejects dispatch while blocking questions or unresolved blocking conflicts remain", async () => {
    const { config } = await fixture();
    const { bridge, baseUrl } = await start(config);
    const blockedBlueprint = {
      ...createDraftBlueprint("带阻塞项"),
      openQuestions: [
        { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
        { id: "Q-2", question: "文案语气？", blocking: false, assumption: "正式", owner: "产品" },
      ],
      conflicts: [
        { id: "C-1", term: "订单", conflict: "与术语表冲突", blocking: true, resolution: "" },
      ],
    };
    const blocked = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: blockedBlueprint, parentIssueId: "MUL-123" }),
    });
    expect(blocked.status).toBe(400);
    const error = await blocked.json() as { error: string };
    expect(error.error).toContain("Q-1：支付方式？");
    expect(error.error).toContain("C-1：订单 冲突尚未填写处理结论");
    expect(error.error).not.toContain("Q-2");
    expect((await bridge.store.getState()).contracts).toEqual([]);

    const blockedConflictOnly = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blueprint: {
          ...blockedBlueprint,
          openQuestions: [],
        },
      }),
    });
    expect(blockedConflictOnly.status).toBe(400);

    const resolved = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blueprint: {
          ...blockedBlueprint,
          openQuestions: [
            { id: "Q-1", question: "支付方式？", blocking: false, assumption: "先支持支付宝", owner: "" },
            { id: "Q-2", question: "文案语气？", blocking: false, assumption: "正式", owner: "产品" },
          ],
          conflicts: [
            { id: "C-1", term: "订单", conflict: "与术语表冲突", blocking: true, resolution: "采用术语表定义" },
          ],
        },
        parentIssueId: "  MUL-123  ",
        projectId: "  project-requirement  ",
      }),
    });
    expect(resolved.status).toBe(200);
    const result = await resolved.json() as DispatchResult;
    expect(result.contract.parentIssueId).toBe("MUL-123");
    expect(result.contract.projectId).toBe("project-requirement");
  });

  it("uses the configured parent Epic when dispatch omits it and lets the request override it", async () => {
    const { config } = await fixture((value) => { value.multicaParentIssueId = "MUL-456"; });
    const { baseUrl } = await start(config);

    const configured = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: createDraftBlueprint("默认父级 Epic") }),
    });
    expect(configured.status).toBe(200);
    expect((await configured.json() as DispatchResult).contract.parentIssueId).toBe("MUL-456");

    const overridden = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blueprint: createDraftBlueprint("覆盖父级 Epic"),
        parentIssueId: "MUL-789",
      }),
    });
    expect(overridden.status).toBe(200);
    expect((await overridden.json() as DispatchResult).contract.parentIssueId).toBe("MUL-789");
  });

  it("decodes allowed attachments into .omac with a safe path and rejects disallowed MIME types", async () => {
    const { root, config } = await fixture();
    const { baseUrl } = await start(config);
    const uploaded = await request(baseUrl, "/api/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "../../notes.txt",
        mimeType: "text/plain",
        data: Buffer.from("hello", "utf8").toString("base64"),
      }),
    });
    expect(uploaded.status).toBe(200);
    const { attachment } = await uploaded.json();
    expect(attachment.path).toMatch(/^\.omac\/attachments\/[A-Za-z0-9-]+-notes\.txt$/);
    expect(attachment.path).not.toContain("..");
    expect(await readFile(path.join(root, attachment.path), "utf8")).toBe("hello");

    const rejected = await request(baseUrl, "/api/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "run.exe", mimeType: "application/octet-stream", data: "AA==" }),
    });
    expect(rejected.status).toBe(415);
    expect(await rejected.json()).toHaveProperty("error");
  });

  it("plans uploaded markdown attachments from their headings with the local planner", async () => {
    const { config } = await fixture();
    const { baseUrl } = await start(config);
    const uploaded = await request(baseUrl, "/api/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "manual.md",
        mimeType: "text/markdown",
        data: Buffer.from("# 手册\n\n## 准备环境\n\n## 导入数据\n", "utf8").toString("base64"),
      }),
    });
    expect(uploaded.status).toBe(200);
    const { attachment } = await uploaded.json() as { attachment: { path: string } };
    const planned = await request(baseUrl, "/api/wish/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blueprint: null,
        wish: "文件内容梳理",
        attachments: [attachment],
        history: [],
      }),
    });
    expect(planned.status).toBe(200);
    const result = await planned.json() as WishPlanResult;
    expect(result.planner).toBe("local");
    expect(result.blueprint.tasks.map((task) => task.title)).toEqual([
      "梳理并落实「准备环境」",
      "梳理并落实「导入数据」",
      "验证交付证据",
    ]);
  });

  it("persists the requirement snapshot, acknowledges changes, and serves repository probes", async () => {
    const { root, config } = await fixture();
    await writeFile(path.join(root, "feature.ts"), "export const 导出字段 = 1;\n", "utf8");
    const { baseUrl } = await start(config);
    const blueprint = {
      ...createDraftBlueprint("需求变更"),
      sourceRequirement: {
        id: "REQ-1",
        issueId: "issue-1",
        title: "导出报表",
        issueHash: "a",
        prdHash: "b",
        questionsHash: "c",
        fingerprint: "a:b:c",
      },
    };
    const dispatch = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint }),
    });
    expect(dispatch.status).toBe(200);
    const dispatched = await dispatch.json() as DispatchResult;
    expect(dispatched.contract.sourceRequirement).toEqual(blueprint.sourceRequirement);

    const ack = await request(baseUrl, "/api/contracts/requirement/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId: dispatched.contract.id, fingerprint: "new-fingerprint" }),
    });
    expect(ack.status).toBe(200);
    const acked = await ack.json() as { contract: ContractRecord };
    expect(acked.contract.changeAck?.fingerprint).toBe("new-fingerprint");
    expect(acked.contract.changeAck?.acknowledgedAt).toBeGreaterThan(0);

    const missingAck = await request(baseUrl, "/api/contracts/requirement/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId: "missing", fingerprint: "x" }),
    });
    expect(missingAck.status).toBe(404);

    const noRequirement = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: createDraftBlueprint("无需求快照") }),
    });
    const plain = await noRequirement.json() as DispatchResult;
    const rejectedAck = await request(baseUrl, "/api/contracts/requirement/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId: plain.contract.id, fingerprint: "x" }),
    });
    expect(rejectedAck.status).toBe(400);

    const probe = await request(baseUrl, "/api/repo/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ terms: ["导出字段"] }),
    });
    expect(probe.status).toBe(200);
    expect(await probe.json()).toMatchObject({
      terms: ["导出字段"],
      scannedFiles: 1,
      truncated: false,
      services: ["feature.ts"],
      hits: [{ path: "feature.ts", score: 1, matches: [{ line: 1, text: "export const 导出字段 = 1;" }] }],
    });
  });

  it("rejects non-loopback origins and reports unconfigured refresh as a real error", async () => {
    const { config } = await fixture();
    const { baseUrl } = await start(config);
    const forbidden = await request(baseUrl, "/api/health", { headers: { Origin: "https://example.com" } });
    expect(forbidden.status).toBe(403);
    const allowed = await request(baseUrl, "/api/health", { headers: { Origin: "http://127.0.0.1:3000" } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:3000");

    const refresh = await request(baseUrl, "/api/multica/refresh", { method: "POST" });
    expect(refresh.status).toBe(503);
    expect(await refresh.json()).toEqual({ error: "Multica is not configured" });
  });

  it("requires the bridge token on HTTP and WebSocket requests when configured", async () => {
    const { config } = await fixture((value) => { value.bridgeToken = "shared-secret"; });
    const { baseUrl } = await start(config);

    const unauthorized = await request(baseUrl, "/api/health");
    expect(unauthorized.status).toBe(401);
    const authorized = await request(baseUrl, "/api/health", {
      headers: { "x-omac-bridge-token": "shared-secret" },
    });
    expect(authorized.status).toBe(200);

    const rejected = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws`);
    const rejection = await new Promise<number>((resolve) => {
      rejected.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      rejected.on("error", () => resolve(0));
    });
    rejected.terminate();
    expect(rejection).toBe(403);

    const accepted = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws?token=shared-secret`);
    try {
      await once(accepted, "open", { signal: AbortSignal.timeout(5_000) });
    } finally {
      accepted.terminate();
    }
  });

  it("reports built-in Multica dispatch as started and health executor true", async () => {
    const { config } = await fixture((value) => {
      value.multicaApiUrl = "http://multica.test";
      value.multicaToken = "token";
      value.multicaWorkspaceSlug = "demo";
      value.multicaAgents = { Worker: "agent-worker", Reviewer: "agent-reviewer" };
    });
    const syncContract = vi.fn(async (
      input: ContractRecord,
      onProgress?: (contract: ContractRecord) => Promise<void>,
    ) => {
      const synced = structuredClone(input);
      synced.tasks = synced.tasks.map((task, index) => ({
        ...task,
        issueId: `issue-${index + 1}`,
        issueIdentifier: `DEMO-${index + 1}`,
      }));
      synced.sync = "synced";
      await onProgress?.(synced);
      return synced;
    });
    const { bridge, baseUrl } = await start(config, {
      multica: { syncContract } as unknown as MulticaClient,
    });

    const health = await (await request(baseUrl, "/api/health")).json();
    expect(health).toMatchObject({ ok: true, multica: true, executor: true, runtime: process.version });
    expect(typeof health.startedAt).toBe("number");
    expect(health.uptimeMs).toBeGreaterThanOrEqual(0);

    const response = await request(baseUrl, "/api/wish/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blueprint: createDraftBlueprint("Built-in dispatch") }),
    });
    const result = await response.json() as DispatchResult;
    expect(result.contract.execution).toBe("started");
    await vi.waitFor(async () => {
      const state = await bridge.store.getState();
      expect(state.contracts[0]?.sync).toBe("synced");
      expect(state.contracts[0]?.tasks.map((task) => task.issueId)).toEqual(["issue-1", "issue-2"]);
    });
  });

  it("syncs an unlinked contract on refresh instead of failing", async () => {
    const { config } = await fixture((value) => {
      value.multicaApiUrl = "http://multica.test";
      value.multicaToken = "token";
      value.multicaWorkspaceSlug = "demo";
      value.multicaAgents = { Worker: "agent-worker" };
    });
    const syncContract = vi.fn(async (
      input: ContractRecord,
      onProgress?: (contract: ContractRecord) => Promise<void>,
    ) => {
      const synced = structuredClone(input);
      synced.tasks = synced.tasks.map((task, index) => ({
        ...task,
        issueId: `issue-${index + 1}`,
        issueIdentifier: `DEMO-${index + 1}`,
      }));
      synced.sync = "synced";
      await onProgress?.(synced);
      return synced;
    });
    const refreshContract = vi.fn();
    const { bridge, baseUrl } = await start(config, {
      multica: { syncContract, refreshContract } as unknown as MulticaClient,
    });
    const blueprint = createDraftBlueprint("补同步既有合同");
    const unsynced: ContractRecord = {
      id: "legacy-contract",
      version: 1,
      wish: blueprint.wish,
      attachments: [],
      createdAt: 1,
      contractPath: path.join(bridge.store.contractsDir, "legacy-contract.json"),
      execution: "not_configured",
      sync: "disabled",
      tasks: blueprint.tasks.map((task) => ({
        ...task,
        stage: "ready",
        acceptance: task.acceptance.map((text) => ({ text, status: "pending" })),
        logs: [],
      })),
    };
    await bridge.store.saveContract(unsynced);

    const response = await request(baseUrl, "/api/multica/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId: "legacy-contract" }),
    });

    expect(response.status).toBe(200);
    expect(syncContract).toHaveBeenCalledOnce();
    expect(refreshContract).not.toHaveBeenCalled();
    const state = await response.json() as BridgeState;
    expect(state.contracts[0]).toMatchObject({ sync: "synced", execution: "started" });
    expect(state.contracts[0]?.tasks.map((task) => task.issueId)).toEqual(["issue-1", "issue-2"]);
  });

  it("broadcasts the complete state envelope on WebSocket connect and dispatch", async () => {
    const { config } = await fixture();
    const { baseUrl } = await start(config);
    const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws`);
    try {
      const initialMessage = once(socket, "message", { signal: AbortSignal.timeout(5_000) });
      await once(socket, "open", { signal: AbortSignal.timeout(5_000) });
      const [initialRaw] = await initialMessage;
      const initial = JSON.parse(initialRaw.toString());
      expect(initial).toEqual({ type: "state", state: { contracts: [] } });

      const nextMessage = once(socket, "message", { signal: AbortSignal.timeout(5_000) });
      const response = await request(baseUrl, "/api/wish/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blueprint: createDraftBlueprint("Broadcast this state") }),
      });
      const result = await response.json() as DispatchResult;
      const [raw] = await nextMessage;
      const pushed = JSON.parse(raw.toString());
      expect(pushed.type).toBe("state");
      expect(pushed.state.contracts[0].id).toBe(result.contract.id);
      expect(pushed.state.contracts[0].tasks).toHaveLength(2);
    } finally {
      socket.terminate();
    }
  });

  it("answers application heartbeat pings with pong", async () => {
    const { config } = await fixture();
    const { baseUrl } = await start(config);
    const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws`);
    try {
      await once(socket, "open", { signal: AbortSignal.timeout(5_000) });
      const [stateRaw] = await once(socket, "message", { signal: AbortSignal.timeout(5_000) });
      expect(JSON.parse(stateRaw.toString())).toMatchObject({ type: "state" });
      const next = once(socket, "message", { signal: AbortSignal.timeout(5_000) });
      socket.send(JSON.stringify({ type: "ping" }));
      const [raw] = await next;
      expect(JSON.parse(raw.toString())).toEqual({ type: "pong" });
    } finally {
      socket.terminate();
    }
  });

  it("keeps serving after state.json is unreadable", async () => {
    const { config } = await fixture();
    await mkdir(config.omacDir, { recursive: true });
    await writeFile(path.join(config.omacDir, "state.json"), "{not valid json");
    const { baseUrl } = await start(config);
    const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws`);
    try {
      await once(socket, "open", { signal: AbortSignal.timeout(5_000) });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const health = await request(baseUrl, "/api/health");
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: true });
      const state = await request(baseUrl, "/api/state");
      expect(state.status).toBe(500);
    } finally {
      socket.terminate();
    }
  });
});
