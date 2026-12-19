// @vitest-environment jsdom

import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatMessage } from "@multica/core/types";
import { chatKeys } from "@multica/core/chat/queries";
import { mikaSessionStorageKey } from "./mika-chat";
import { analysisFingerprint, type AnalysisPackage } from "./mika-analysis";
import { useMikaChat, type UseMikaChatInput } from "./use-mika-chat";

const mocks = vi.hoisted(() => ({
  createChatSession: vi.fn(),
  sendChatMessage: vi.fn(),
  listChatMessages: vi.fn(),
  getChatSession: vi.fn(),
  getPendingChatTask: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({ api: mocks }));

const PKG: AnalysisPackage = {
  goal: "支持供应商资质线上审核",
  scope: ["供应商自助上传资质"],
  exclusions: ["不对接工商外部 API"],
  deliverables: ["资质审核页面"],
  acceptance: ["上传后可在线复核"],
  openQuestions: ["黑名单是否一期接入"],
};

const CONTEXT: UseMikaChatInput["context"] = {
  identifier: "MULT-144",
  title: "协同工作台改造",
  description: "下方整块是 Mika 聊天，顶部呈现阶段。",
  projectId: "proj-1",
  stages: [{ title: "需求澄清/拆分(UED按需)" }, { title: "开发方案设计" }],
};

const SESSION_KEY = mikaSessionStorageKey("ws-1", "issue-1");

let queryClient: QueryClient;
let serverMessages: ChatMessage[];
let pending: { task_id?: string; status?: string; created_at?: string; message_id?: string; content?: string };

function props(patch: Partial<UseMikaChatInput> = {}): UseMikaChatInput {
  return {
    wsId: "ws-1",
    issueId: "issue-1",
    agent: { id: "mika-1" },
    agentsLoaded: true,
    context: CONTEXT,
    storage: window.localStorage,
    ...patch,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function assistantAnalysisMessage(id = "m2"): ChatMessage {
  return {
    id,
    chat_session_id: "session-1",
    role: "assistant",
    content: `我理解的目标是缩短审核周期，请确认。\n\n\`\`\`analysis-package\n${JSON.stringify(PKG)}\n\`\`\``,
    task_id: "task-1",
    created_at: "2026-12-19T05:22:00Z",
  };
}

beforeEach(() => {
  window.localStorage.clear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  serverMessages = [];
  pending = {};
  vi.clearAllMocks();
  mocks.createChatSession.mockImplementation(async (data: { agent_id: string; title?: string; project_id?: string }) => ({
    id: "session-1",
    agent_id: data.agent_id,
    title: data.title ?? "",
    status: "active",
    has_unread: false,
  }));
  mocks.sendChatMessage.mockImplementation(async (sessionId: string, content: string) => {
    const sent: ChatMessage = {
      id: "m1",
      chat_session_id: sessionId,
      role: "user",
      content,
      task_id: "task-1",
      created_at: "2026-12-19T05:21:09Z",
    };
    serverMessages = [...serverMessages, sent];
    pending = {
      task_id: "task-1",
      status: "running",
      created_at: "2026-12-19T05:21:09Z",
      message_id: "m1",
      content,
    };
    return {
      message_id: "m1",
      task_id: "task-1",
      created_at: "2026-12-19T05:21:09Z",
      message_created_at: "2026-12-19T05:21:09Z",
      message_task_id: "task-1",
      supports_queue: true,
    };
  });
  mocks.listChatMessages.mockImplementation(async () => serverMessages);
  mocks.getChatSession.mockResolvedValue({ id: "session-1", status: "active" });
  mocks.getPendingChatTask.mockImplementation(async () => pending);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("useMikaChat", () => {
  it("Mika 缺失、已归档或列表未加载时如实报告可用性，不创建会话也不发送", async () => {
    const { result, rerender } = renderHook(() => useMikaChat(props({ agent: null })), { wrapper });
    expect(result.current.availability).toBe("unavailable");
    expect(result.current.unavailableReason).toContain("还没有可用的 Mika 智能体");
    await act(async () => {
      result.current.onAnalyze();
      result.current.onSend("帮我分析");
      await Promise.resolve();
    });
    expect(result.current.sendError).toContain("还没有可用的 Mika 智能体");
    expect(mocks.createChatSession).not.toHaveBeenCalled();
    expect(mocks.sendChatMessage).not.toHaveBeenCalled();

    rerender();
    const archived = renderHook(() => useMikaChat(props({ agent: { id: "mika-1", archived: true } })), { wrapper });
    expect(archived.result.current.availability).toBe("unavailable");
    expect(archived.result.current.unavailableReason).toContain("已归档");
    archived.unmount();

    const loading = renderHook(() => useMikaChat(props({ agent: null, agentsLoaded: false })), { wrapper });
    expect(loading.result.current.availability).toBe("loading");
  });

  it("发起分析会创建真实 Mika 会话并发送包含需求与阶段的提示，回复更新后解析分析包", async () => {
    const { result } = renderHook(() => useMikaChat(props()), { wrapper });
    expect(result.current.availability).toBe("ready");
    expect(result.current.items).toEqual([]);
    expect(result.current.analysis).toBeNull();

    act(() => {
      result.current.onAnalyze();
    });

    await waitFor(() => expect(mocks.sendChatMessage).toHaveBeenCalledTimes(1));
    expect(mocks.createChatSession).toHaveBeenCalledWith({
      agent_id: "mika-1",
      title: "需求分析 · MULT-144 协同工作台改造",
      project_id: "proj-1",
    });
    const [sessionId, prompt] = mocks.sendChatMessage.mock.calls[0] as [string, string];
    expect(sessionId).toBe("session-1");
    expect(prompt).toContain("MULT-144");
    expect(prompt).toContain("协同工作台改造");
    expect(prompt).toContain("下方整块是 Mika 聊天，顶部呈现阶段。");
    expect(prompt).toContain("1. 需求澄清/拆分(UED按需)");
    expect(prompt).toContain("analysis-package");
    expect(window.localStorage.getItem(SESSION_KEY)).toBe("session-1");

    await waitFor(() => expect(result.current.pending).toBe(true));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.items[0]).toMatchObject({ role: "user", text: prompt });
    expect(result.current.sending).toBe(false);

    // The real chat:done event writes the assistant row into the same cache.
    const assistant = assistantAnalysisMessage();
    serverMessages = [...serverMessages, assistant];
    act(() => {
      queryClient.setQueryData<ChatMessage[]>(chatKeys.messages("session-1"), (old = []) => [...old, assistant]);
      pending = {};
    });
    await waitFor(() => expect(result.current.analysis).not.toBeNull());
    expect(result.current.analysis?.pkg).toEqual(PKG);
    expect(result.current.analysis?.fingerprint).toBe(analysisFingerprint(PKG));
    expect(result.current.items).toHaveLength(2);
    expect(result.current.items[1]).toMatchObject({
      id: "m2",
      role: "assistant",
      text: "我理解的目标是缩短审核周期，请确认。",
      at: "05:22",
    });
    // The machine block never appears in the visible chat bubble.
    expect(result.current.items[1]?.text).not.toContain("analysis-package");
  });

  it("已有会话从平台恢复历史记录，不重新创建会话", async () => {
    window.localStorage.setItem(SESSION_KEY, "session-1");
    const history: ChatMessage[] = [
      {
        id: "m0",
        chat_session_id: "session-1",
        role: "user",
        content: "帮我分析这条需求",
        task_id: "task-0",
        created_at: "2026-12-19T05:10:00Z",
      },
      assistantAnalysisMessage("m2"),
    ];
    serverMessages = history;

    const { result } = renderHook(() => useMikaChat(props()), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(mocks.getChatSession).toHaveBeenCalledWith("session-1");
    expect(mocks.createChatSession).not.toHaveBeenCalled();
    expect(mocks.listChatMessages).toHaveBeenCalledWith("session-1");
    expect(result.current.items[0]).toMatchObject({ role: "user", text: "帮我分析这条需求", at: "05:10" });
    expect(result.current.analysis?.pkg).toEqual(PKG);
    expect(result.current.historyError).toBeNull();
  });

  it("本地记录的会话在平台上已不存在时清理并新建会话发送", async () => {
    window.localStorage.setItem(SESSION_KEY, "session-gone");
    mocks.getChatSession.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }));
    mocks.createChatSession.mockResolvedValue({ id: "session-new", agent_id: "mika-1" });

    const { result } = renderHook(() => useMikaChat(props()), { wrapper });
    await waitFor(() => expect(result.current.historyLoading).toBe(false));

    act(() => {
      result.current.onSend("  新需求补充  ");
    });
    await waitFor(() => expect(mocks.sendChatMessage).toHaveBeenCalledTimes(1));
    expect(mocks.createChatSession).toHaveBeenCalledTimes(1);
    expect(mocks.sendChatMessage).toHaveBeenCalledWith("session-new", "新需求补充");
    expect(window.localStorage.getItem(SESSION_KEY)).toBe("session-new");

    // An empty message is ignored.
    act(() => {
      result.current.onSend("   ");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.sendChatMessage).toHaveBeenCalledTimes(1);
  });

  it("会话创建失败与消息发送失败给出真实原因，且不伪造回复", async () => {
    mocks.createChatSession.mockRejectedValueOnce(new Error("会话服务不可用"));
    const { result } = renderHook(() => useMikaChat(props()), { wrapper });
    act(() => {
      result.current.onSend("你好");
    });
    await waitFor(() =>
      expect(result.current.sendError).toBe("Mika 会话创建失败：会话服务不可用"),
    );
    expect(result.current.sending).toBe(false);
    expect(result.current.items).toEqual([]);
    expect(mocks.sendChatMessage).not.toHaveBeenCalled();

    mocks.sendChatMessage.mockRejectedValueOnce(new Error("网关超时"));
    act(() => {
      result.current.onSend("再试一次");
    });
    await waitFor(() => expect(result.current.sendError).toBe("消息发送失败：网关超时"));
    expect(result.current.sending).toBe(false);
    expect(result.current.analysis).toBeNull();
  });

  it("读取历史失败时展示加载错误", async () => {
    window.localStorage.setItem(SESSION_KEY, "session-1");
    mocks.listChatMessages.mockRejectedValueOnce(new Error("网络不可用"));
    const { result } = renderHook(() => useMikaChat(props()), { wrapper });
    await waitFor(() => expect(result.current.historyError).toBe("Mika 对话加载失败：网络不可用"));
    expect(result.current.items).toEqual([]);
  });
});
