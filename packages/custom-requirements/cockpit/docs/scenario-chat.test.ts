// @vitest-environment jsdom

import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatKeys } from "@multica/core/chat/queries";
import type { Project } from "@multica/core/types";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  createChatSession: vi.fn(),
  setActiveSession: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
    createChatSession: (...args: unknown[]) => mocks.createChatSession(...args),
  },
}));

vi.mock("@multica/core/chat", () => ({
  useChatStore: {
    getState: () => ({
      setActiveSession: (id: string | null) => mocks.setActiveSession(id),
    }),
  },
}));

import { useScenarioChat, type ScenarioChatInput } from "./scenario-chat";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function makeInput(overrides: Partial<ScenarioChatInput> = {}): ScenarioChatInput {
  return {
    wsId: "ws-1",
    project: { id: "p1", workspace_id: "ws-1", title: "项目一" } as unknown as Project,
    controller: {
      activeSessionId: "sess-1",
      activeAgent: { id: "agent-1", name: "Mika" },
    } as unknown as ScenarioChatInput["controller"],
    scenarioId: "prd",
    scenarioAgentId: "agent-1",
    newSessionAgentId: "agent-1",
    agentAvailable: true,
    references: [],
    ...overrides,
  };
}

function invalidatedKeys(spy: { mock: { calls: unknown[][] } }): unknown[] {
  return spy.mock.calls.map(
    (call) => (call[0] as { queryKey?: unknown } | undefined)?.queryKey,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  mocks.request.mockReset();
  mocks.createChatSession.mockReset();
  mocks.setActiveSession.mockReset();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("useScenarioChat send acceptance and generation", () => {
  it("resolves send on pending and invalidates the transcript caches including messagesPage", async () => {
    const pollDeferred = deferred<unknown>();
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; signal?: AbortSignal }) => {
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          return Promise.resolve({ available: false, pending: true, requestId: "req-1" });
        }
        if (path === "/api/workbench/assistant/requests/req-1") {
          init?.signal?.addEventListener("abort", () => pollDeferred.reject(abortError()), {
            once: true,
          });
          return pollDeferred.promise;
        }
        if (path === "/api/workbench/assistant/requests/req-1/cancel") {
          return Promise.resolve({ cancelled: true });
        }
        return Promise.resolve(null);
      },
    );
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useScenarioChat(makeInput()), { wrapper });

    let accepted = false;
    await act(async () => {
      accepted = await result.current.send("继续推进");
    });

    expect(accepted).toBe(true);
    expect(result.current.sending).toBe(false);
    expect(result.current.generating).toBe(true);
    const keys = invalidatedKeys(invalidate);
    expect(keys).toContainEqual(chatKeys.messagesPage("sess-1"));
    expect(keys).toContainEqual(chatKeys.messages("sess-1"));
    expect(keys).toContainEqual(chatKeys.pendingTask("sess-1"));
    expect(keys).toContainEqual(chatKeys.sessions("ws-1"));

    await act(async () => {
      pollDeferred.resolve({ available: true, reply: "已完成回复" });
    });
    await waitFor(() => expect(result.current.generating).toBe(false), { timeout: 3000 });
    expect(result.current.latestReply?.text).toBe("已完成回复");
    expect(result.current.latestReply?.scenarioId).toBe("prd");
    expect(result.current.suggestions).not.toBeNull();
  });

  it("resolves a synchronous terminal reply without entering generating", async () => {
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string }) => {
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          return Promise.resolve({ available: true, reply: "同步回复" });
        }
        return Promise.resolve(null);
      },
    );

    const { result } = renderHook(() => useScenarioChat(makeInput()), { wrapper });

    let accepted = false;
    await act(async () => {
      accepted = await result.current.send("你好");
    });

    expect(accepted).toBe(true);
    expect(result.current.sending).toBe(false);
    expect(result.current.generating).toBe(false);
    expect(result.current.latestReply?.text).toBe("同步回复");
  });

  it("rejects a second send while generating (no queueing)", async () => {
    const pollDeferred = deferred<unknown>();
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; signal?: AbortSignal }) => {
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          return Promise.resolve({ available: false, pending: true, requestId: "req-2" });
        }
        if (path === "/api/workbench/assistant/requests/req-2") {
          init?.signal?.addEventListener("abort", () => pollDeferred.reject(abortError()), {
            once: true,
          });
          return pollDeferred.promise;
        }
        return Promise.resolve({ cancelled: true });
      },
    );

    const { result } = renderHook(() => useScenarioChat(makeInput()), { wrapper });

    await act(async () => {
      expect(await result.current.send("第一条")).toBe(true);
    });
    expect(result.current.generating).toBe(true);

    let second = true;
    await act(async () => {
      second = await result.current.send("第二条");
    });
    expect(second).toBe(false);
    const posts = mocks.request.mock.calls.filter(
      (call) => call[0] === "/api/workbench/assistant",
    );
    expect(posts).toHaveLength(1);

    act(() => result.current.stop());
  });
});

describe("useScenarioChat stop", () => {
  it("aborts the poll, cancels the server request, converges state and refreshes caches", async () => {
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; signal?: AbortSignal }) => {
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          return Promise.resolve({ available: false, pending: true, requestId: "req-3" });
        }
        if (path === "/api/workbench/assistant/requests/req-3") {
          return Promise.resolve({ available: false, pending: true, requestId: "req-3" });
        }
        if (path === "/api/workbench/assistant/requests/req-3/cancel") {
          return Promise.resolve({ cancelled: true });
        }
        return Promise.resolve(null);
      },
    );
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useScenarioChat(makeInput()), { wrapper });

    await act(async () => {
      expect(await result.current.send("继续推进")).toBe(true);
    });
    expect(result.current.generating).toBe(true);
    invalidate.mockClear();

    act(() => {
      result.current.stop();
    });

    expect(result.current.generating).toBe(false);
    expect(result.current.sending).toBe(false);
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        "/api/workbench/assistant/requests/req-3/cancel",
        { method: "POST" },
      ),
    );
    const keys = invalidatedKeys(invalidate);
    expect(keys).toContainEqual(chatKeys.messagesPage("sess-1"));
    expect(result.current.latestReply).toBeNull();
  });

  it("drops a late terminal reply after stop", async () => {
    const pollDeferred = deferred<unknown>();
    mocks.request.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === "/api/workbench/assistant" && init?.method === "POST") {
        return Promise.resolve({ available: false, pending: true, requestId: "req-4" });
      }
      if (path === "/api/workbench/assistant/requests/req-4") {
        return pollDeferred.promise;
      }
      if (path === "/api/workbench/assistant/requests/req-4/cancel") {
        return Promise.resolve({ cancelled: true });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useScenarioChat(makeInput()), { wrapper });

    await act(async () => {
      expect(await result.current.send("继续推进")).toBe(true);
    });
    await waitFor(
      () =>
        expect(
          mocks.request.mock.calls.some(
            (call) => call[0] === "/api/workbench/assistant/requests/req-4",
          ),
        ).toBe(true),
      { timeout: 3000 },
    );
    act(() => {
      result.current.stop();
    });
    await act(async () => {
      pollDeferred.resolve({ available: true, reply: "迟到回复" });
    });

    expect(result.current.generating).toBe(false);
    expect(result.current.latestReply).toBeNull();
  });
});
