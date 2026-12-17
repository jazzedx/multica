// @vitest-environment node

import { File as NodeFile } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OmacBridgeClient,
  OMAC_HTTP_TIMEOUT_MS,
  OMAC_PLAN_TIMEOUT_MS,
} from "./bridge-client";
import type { ContractRecord, WishBlueprint, WishPlanRequest, WishPlanResult } from "./model";

const blueprint: WishBlueprint = {
  version: 1,
  wish: "实现真实连接",
  attachments: [],
  openQuestions: [],
  conflicts: [],
  tasks: [{
    id: "TASK-1",
    title: "实现真实连接",
    role: "Worker",
    deps: [],
    acceptance: ["接口测试通过"],
  }],
};

const contract: ContractRecord = {
  id: "contract-1",
  version: 1,
  wish: blueprint.wish,
  attachments: [],
  createdAt: 1,
  contractPath: "/tmp/contract-1.md",
  execution: "not_configured",
  sync: "disabled",
  tasks: [{
    ...blueprint.tasks[0]!,
    stage: "ready",
    acceptance: [{ text: "接口测试通过", status: "pending" }],
    logs: [],
  }],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("OmacBridgeClient HTTP", () => {
  it("parses state and repository files with their zod schemas", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ contracts: [contract] }))
      .mockResolvedValueOnce(jsonResponse({ files: ["src/a.ts", "README.md"] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient("http://127.0.0.1:4399/");

    await expect(client.getState()).resolves.toEqual({ contracts: [contract] });
    await expect(client.getRepoFiles()).resolves.toEqual(["src/a.ts", "README.md"]);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "http://127.0.0.1:4399/api/state",
      "http://127.0.0.1:4399/api/repo/files",
    ]);
  });

  it("honors NEXT_PUBLIC_OMAC_BRIDGE_URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_OMAC_BRIDGE_URL", "http://127.0.0.1:5440/custom");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ contracts: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await new OmacBridgeClient().getState();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:5440/custom/api/state");
  });

  it("sends the configured bridge token on every HTTP request", async () => {
    vi.stubEnv("NEXT_PUBLIC_OMAC_BRIDGE_TOKEN", "shared-secret");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ contracts: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await new OmacBridgeClient("http://127.0.0.1:4399").getState();
    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers);
    expect(headers.get("x-omac-bridge-token")).toBe("shared-secret");
  });

  it("uses the real dispatch, HITL and refresh routes and validates every response", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ contract }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ contracts: [contract] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();

    await expect(client.dispatch(blueprint)).resolves.toEqual({ contract });
    await expect(client.injectHitl("contract-1", "TASK-1", "请暂停")).resolves.toEqual({ ok: true });
    await expect(client.refresh("contract-1")).resolves.toEqual({ contracts: [contract] });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "http://127.0.0.1:4399/api/wish/dispatch",
      "http://127.0.0.1:4399/api/runtime/hitl",
      "http://127.0.0.1:4399/api/multica/refresh",
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ blueprint });
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      contractId: "contract-1",
      taskId: "TASK-1",
      message: "请暂停",
    });
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body))).toEqual({ contractId: "contract-1" });
  });

  it("sends an optional parent Epic reference with dispatch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ contract }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();

    await expect(client.dispatch(blueprint, "  MUL-123  ")).resolves.toEqual({ contract });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      blueprint,
      parentIssueId: "MUL-123",
    });
  });

  it("sends the requirement project with dispatch when provided", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ contract }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();

    await expect(
      client.dispatch(blueprint, " MUL-123 ", " project-requirement "),
    ).resolves.toEqual({ contract });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      blueprint,
      parentIssueId: "MUL-123",
      projectId: "project-requirement",
    });
  });

  it("defaults clarification artifacts when an older bridge omits them", async () => {
    const legacyBlueprint = {
      version: 1,
      wish: blueprint.wish,
      attachments: [],
      tasks: blueprint.tasks,
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      blueprint: legacyBlueprint,
      reply: "旧版响应",
      changes: { added: ["TASK-1"], updated: [], removed: [] },
      planner: "model",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient("http://127.0.0.1:4399/");

    const result = await client.planWish({
      blueprint: null,
      wish: blueprint.wish,
      attachments: [],
      history: [],
    });
    expect(result.blueprint.openQuestions).toEqual([]);
    expect(result.blueprint.conflicts).toEqual([]);
  });

  it("posts plan requests and validates the structured plan response", async () => {
    const planRequest: WishPlanRequest = {
      blueprint: null,
      wish: blueprint.wish,
      attachments: [],
      history: [],
    };
    const planResult: WishPlanResult = {
      blueprint,
      reply: "已生成任务蓝图",
      changes: { added: ["TASK-1"], updated: [], removed: [] },
      planner: "model",
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(planResult));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient("http://127.0.0.1:4399/");

    await expect(client.planWish(planRequest)).resolves.toEqual(planResult);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:4399/api/wish/plan");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(planRequest);

    const cyclicResult = {
      ...planResult,
      blueprint: {
        ...blueprint,
        tasks: [{ ...blueprint.tasks[0]!, deps: ["TASK-1"] }],
      },
    };
    const badFetch = vi.fn().mockResolvedValue(jsonResponse(cyclicResult));
    vi.stubGlobal("fetch", badFetch);
    await expect(client.planWish(planRequest)).rejects.toThrow(/循环/);
  });

  it("uses a 40 second timeout for plan requests", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();

    const pending = client.planWish({ blueprint: null, wish: "实现控制台", attachments: [], history: [] });
    const assertion = expect(pending).rejects.toThrow("拆解请求超过 40 秒");
    await vi.advanceTimersByTimeAsync(OMAC_PLAN_TIMEOUT_MS);
    await assertion;
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
  });

  it("uploads bytes to the attachments endpoint without reading repository files", async () => {
    const attachment = { kind: "upload", name: "note.txt", mimeType: "text/plain", path: ".omac/note.txt" };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ attachment }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();
    const file = new NodeFile(["abc"], "note.txt", { type: "text/plain" }) as unknown as File;

    await expect(client.uploadAttachment(file)).resolves.toEqual({ attachment });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:4399/api/attachments");
    expect(JSON.parse(String(init?.body))).toEqual({
      name: "note.txt",
      mimeType: "text/plain",
      data: "YWJj",
    });
  });

  it("rejects malformed successful responses and surfaces server errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ contracts: [{ unexpected: true }] }))
      .mockResolvedValueOnce(jsonResponse({ error: "Multica is not configured" }, 503));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();

    await expect(client.getState()).rejects.toThrow();
    await expect(client.refresh("contract-1")).rejects.toThrow("Multica is not configured");
  });

  it("aborts an HTTP request at eight seconds", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmacBridgeClient();

    const pending = client.getState();
    const assertion = expect(pending).rejects.toThrow("请求超过 8 秒");
    await vi.advanceTimersByTimeAsync(OMAC_HTTP_TIMEOUT_MS);
    await assertion;
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
  });
});

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readonly close = vi.fn();
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe("OmacBridgeClient WebSocket", () => {
  it("subscribes to complete state messages and reports invalid payloads", () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    FakeWebSocket.instances = [];
    const client = new OmacBridgeClient("https://omac.example.test/base");
    const onState = vi.fn();
    const onError = vi.fn();

    const unsubscribe = client.subscribe(onState, onError);
    const socket = FakeWebSocket.instances[0]!;
    expect(socket.url).toBe("wss://omac.example.test/base/ws");
    socket.emit("message", { data: JSON.stringify({ type: "state", state: { contracts: [contract] } }) });
    expect(onState).toHaveBeenCalledWith({ contracts: [contract] });

    socket.emit("message", { data: JSON.stringify({ contracts: [] }) });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onState).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it("resolves a relative bridge URL against the page origin and includes the token", () => {
    vi.stubGlobal("window", { location: { origin: "https://app.example.test" } });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    FakeWebSocket.instances = [];
    const client = new OmacBridgeClient("/omac-bridge", "shared-secret");

    client.subscribe(vi.fn(), vi.fn());
    expect(FakeWebSocket.instances[0]!.url).toBe(
      "wss://app.example.test/omac-bridge/ws?token=shared-secret",
    );
  });
});
