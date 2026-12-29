// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Project } from "@multica/core/types";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  createChatSession: vi.fn(),
  assistantBodies: [] as Record<string, unknown>[],
  sendResults: [] as boolean[],
  chatStore: {
    selectedAgentId: null as string | null,
    setSelectedAgentId: vi.fn((id: string) => {
      mocks.chatStore.selectedAgentId = id;
    }),
    clearInputDraft: vi.fn(),
  },
  sessionRailMeta: null as ((session: { id: string }) => unknown) | null,
  railSessions: [] as { id: string; title?: string }[],
  railSessionData: {} as Record<
    string,
    {
      title?: string;
      messages?: {
        id?: string;
        role: "user" | "assistant";
        content: string;
        failure_reason?: string | null;
        message_kind?: string | null;
      }[];
    }
  >,
  railListeners: new Set<() => void>(),
  controller: {
    activeSessionId: null as string | null,
    activeAgent: null as { id: string; name: string } | null,
    availableAgents: [] as { id: string; name: string }[],
    currentSession: null as { id?: string; title?: string } | null,
    messages: [] as {
      id?: string;
      role: "user" | "assistant";
      content: string;
      failure_reason?: string | null;
      message_kind?: string | null;
    }[],
    pendingTaskId: null as string | null,
    hasMessages: false as boolean,
    handleNewChat: () => {
      mocks.controller.activeSessionId = null;
      mocks.controller.activeAgent = null;
      mocks.controller.activeSessionId = null;
    },
    handleStartNewChat: (agent: { id: string; name: string }) => {
      mocks.controller.activeSessionId = null;
      mocks.controller.activeAgent = agent;
    },
    insertIntoDraft: vi.fn(),
  },
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({
    invalidateQueries: vi.fn(() => Promise.resolve()),
    setQueryData: vi.fn(),
    getQueryData: vi.fn(),
  }),
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
    createChatSession: (...args: unknown[]) => mocks.createChatSession(...args),
  },
}));

vi.mock("@multica/core/chat", () => ({
  useChatStore: {
    getState: () => ({
      selectedAgentId: mocks.chatStore.selectedAgentId,
      setSelectedAgentId: (id: string) => mocks.chatStore.setSelectedAgentId(id),
      setActiveSession: (id: string | null) => {
        mocks.controller.activeSessionId = id;
      },
      clearInputDraft: (sessionId: string) => mocks.chatStore.clearInputDraft(sessionId),
    }),
  },
}));

vi.mock("@multica/views/chat/components/use-chat-controller", async () => {
  const React = await import("react");
  return {
    useChatController: () => {
      React.useSyncExternalStore(
        (listener: () => void) => {
          mocks.railListeners.add(listener);
          return () => {
            mocks.railListeners.delete(listener);
          };
        },
        () => mocks.controller.activeSessionId,
        () => mocks.controller.activeSessionId,
      );
      return mocks.controller;
    },
  };
});

vi.mock("../../pipeline-console/chat-surface", () => ({
  ChatSessionsRail: ({
    renderSessionMeta,
  }: {
    renderSessionMeta?: (session: { id: string }) => ReactNode;
  }) => {
    mocks.sessionRailMeta = renderSessionMeta ?? null;
    return (
      <div data-chat-sessions-rail>
        {mocks.railSessions.map((session) => (
          <button
            key={session.id}
            type="button"
            data-test-rail-session={session.id}
            onClick={() => {
              const data = mocks.railSessionData[session.id];
              const messages = data?.messages ?? [];
              mocks.controller.activeSessionId = session.id;
              mocks.controller.currentSession = {
                id: session.id,
                title: data?.title ?? session.id,
              };
              mocks.controller.messages = messages;
              mocks.controller.hasMessages = messages.length > 0;
              for (const listener of mocks.railListeners) listener();
            }}
          >
            <span>{session.id}</span>
            {renderSessionMeta ? renderSessionMeta(session) : null}
          </button>
        ))}
      </div>
    );
  },
  ChatSurface: ({
    controller,
    sendOverride,
    sendPending,
    onStopOverride,
    beforeInput,
    emptyState,
    collapsed,
    collapsedLabel,
    collapsedExpandLabel,
    onExpandCollapsed,
    placeholder,
  }: {
    controller?: unknown;
    sendOverride?: (content: string) => Promise<boolean>;
    sendPending?: boolean;
    onStopOverride?: () => void;
    beforeInput?: ReactNode;
    emptyState?: ReactNode;
    collapsed?: boolean;
    collapsedLabel?: (count: number) => string;
    collapsedExpandLabel?: string;
    onExpandCollapsed?: () => void;
    placeholder?: string;
  }) => (
    <div
      data-chat-surface
      data-chat-collapsed={collapsed ? "true" : "false"}
      data-chat-placeholder={placeholder}
      data-chat-send-pending={sendPending ? "true" : "false"}
    >
      {emptyState}
      {beforeInput}
      {collapsed ? (
        <div data-chat-collapsed-notice>
          {collapsedLabel ? collapsedLabel(2) : "已折叠"}
          {onExpandCollapsed ? (
            <button type="button" data-expand-chat onClick={onExpandCollapsed}>
              {collapsedExpandLabel ?? "展开对话"}
            </button>
          ) : null}
        </div>
      ) : null}
      {sendOverride ? (
        <button
          type="button"
          data-test-send
          onClick={() => {
            void sendOverride(TEST_MESSAGE).then((ok) => mocks.sendResults.push(ok));
          }}
        >
          send
        </button>
      ) : null}
      {onStopOverride ? (
        <button type="button" data-test-stop onClick={() => onStopOverride()}>
          stop
        </button>
      ) : null}
      {controller ? null : null}
    </div>
  ),
}));

import { DocsChatShell } from "./docs-chat-shell";
import {
  docsScenarioStorageKey,
  docsSessionScenarioStorageKey,
  findDocsScenario,
  readStoredDocsScenario,
  writeSessionDocsScenario,
} from "./scenario-model";
import { assistantStorageKey } from "../assistant-picker-model";

const MIKA_ID = "11111111-1111-1111-1111-111111111111";
const SPLIT_ID = "22222222-2222-2222-2222-222222222222";
const OFFLINE_ID = "33333333-3333-3333-3333-333333333333";
const TEST_MESSAGE = "同一句话";

function agentsConfig() {
  return {
    defaultAgentKey: "mika",
    defaultAgentId: MIKA_ID,
    defaultAgentName: "Mika",
    defaultAvailable: true,
    defaultReason: null,
    defaultRetryable: false,
    assistants: [],
    agents: [
      { id: MIKA_ID, name: "Mika", description: "内置默认智能体", runtimeStatus: "online", available: true },
      {
        id: SPLIT_ID,
        name: "需求拆分助手",
        description: "把 PRD 拆成 Feature / Story",
        runtimeStatus: "online",
        available: true,
      },
      {
        id: OFFLINE_ID,
        name: "离线助手",
        description: "运行时离线",
        runtimeStatus: "offline",
        available: false,
        reason: "助手智能体运行时离线",
      },
    ],
  };
}

const PROJECT = { id: "p1", workspace_id: "ws-1", title: "项目一" } as unknown as Project;
const PROJECT_TWO = { id: "p2", workspace_id: "ws-1", title: "项目二" } as unknown as Project;

function renderShell(
  project: Project = PROJECT,
  props: {
    requirementId?: string | null;
    requirementIssueId?: string | null;
    artifactContent?: ReactNode;
    locatedArtifactContent?: ReactNode;
    onOpenWorkshop?: () => void;
    artifactSummary?: Parameters<typeof DocsChatShell>[0]["artifactSummary"];
    artifactContentOwnsHeader?: boolean;
    renderScenarioArtifact?: Parameters<typeof DocsChatShell>[0]["renderScenarioArtifact"];
    initialScenario?: Parameters<typeof DocsChatShell>[0]["initialScenario"];
    deliverableRequirementIds?: readonly string[];
    deliverablePendingRequirementIds?: readonly string[];
    currentEpic?: Parameters<typeof DocsChatShell>[0]["currentEpic"];
    selectedRequirement?: { id: string; title: string } | null;
    focusReviewHighlight?: boolean;
    onOpenFocusReview?: (requirementId: string) => void;
    onOpenEpicPicker?: () => void;
    tour?: ReactNode;
  } = {},
) {
  return render(
    <DocsChatShell
      wsId="ws-1"
      project={project}
      requirementId={props.requirementId}
      requirementIssueId={props.requirementIssueId}
      historyCount={0}
      knowledgeCount={0}
      pendingCount={0}
      currentEpic={props.currentEpic ?? null}
      materials={[]}
      initialScenario={props.initialScenario}
      deliverableRequirementIds={props.deliverableRequirementIds}
      deliverablePendingRequirementIds={props.deliverablePendingRequirementIds}
      selectedRequirement={props.selectedRequirement}
      focusReviewHighlight={props.focusReviewHighlight}
      onOpenFocusReview={props.onOpenFocusReview}
      tour={props.tour}
      artifactContent={props.artifactContent}
      locatedArtifactContent={props.locatedArtifactContent}
      artifactSummary={props.artifactSummary}
      artifactContentOwnsHeader={props.artifactContentOwnsHeader}
      renderScenarioArtifact={props.renderScenarioArtifact}
      onOpenEpicPicker={props.onOpenEpicPicker ?? vi.fn()}
      onOpenHistory={vi.fn()}
      onOpenKnowledge={vi.fn()}
      onOpenPending={vi.fn()}
      onOpenWorkshop={props.onOpenWorkshop ?? vi.fn()}
      onOpenSearch={vi.fn()}
      onReplayTour={vi.fn()}
      onOpenNewCandidate={vi.fn()}
    />,
  );
}

function scenarioLabel(container: HTMLElement): string | null {
  return container.querySelector("[data-scenario-label]")?.textContent ?? null;
}

async function openScenarioMenu(container: HTMLElement) {
  fireEvent.click(container.querySelector("[data-scenario-trigger]") as HTMLElement);
  return waitFor(() => {
    const menu = container.querySelector("[data-scenario-menu]") as HTMLElement | null;
    if (!menu) throw new Error("scenario menu missing");
    return menu;
  });
}

async function openAgentMenu(container: HTMLElement) {
  fireEvent.click(container.querySelector("[data-assistant-picker-trigger]") as HTMLElement);
  return waitFor(() => {
    const option = container.querySelector(`[data-assistant-option="${SPLIT_ID}"]`);
    if (!option) throw new Error("agent option missing");
    return option as HTMLElement;
  });
}

async function switchScenario(container: HTMLElement, scenarioId: string, mode?: "new" | "continue") {
  const menu = await openScenarioMenu(container);
  fireEvent.click(menu.querySelector(`[data-scenario-option="${scenarioId}"]`) as HTMLElement);
  const dialog = await waitFor(() => {
    const found = container.querySelector(
      '[data-scenario-switch-dialog="scenario"]',
    ) as HTMLElement | null;
    if (!found) throw new Error("switch dialog missing");
    return found;
  });
  if (mode === "continue") {
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
  }
  fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
  await waitFor(() => expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull());
}

async function send(container: HTMLElement) {
  await waitFor(() =>
    expect(container.querySelector("[data-assistant-current]")?.textContent).toBeTruthy(),
  );
  const before = mocks.assistantBodies.length;
  fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
  await waitFor(() => expect(mocks.assistantBodies.length).toBe(before + 1));
  return mocks.assistantBodies[mocks.assistantBodies.length - 1]!;
}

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

/** Answer POST /api/workbench/assistant with a manually settled promise. */
function holdAssistantRequest() {
  const pending = deferred<unknown>();
  mocks.request.mockImplementation(
    (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => {
      if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
      if (path === "/api/workbench/assistant" && init?.method === "POST") {
        mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
        init.signal?.addEventListener(
          "abort",
          () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            pending.reject(error);
          },
          { once: true },
        );
        return pending.promise;
      }
      return Promise.resolve(null);
    },
  );
  return pending;
}

let sessionSeq = 0;

beforeEach(() => {
  window.localStorage.clear();
  mocks.assistantBodies = [];
  mocks.sendResults = [];
  sessionSeq = 0;
  mocks.controller.activeSessionId = null;
  mocks.controller.activeAgent = null;
  mocks.controller.currentSession = null;
  mocks.controller.messages = [];
  mocks.controller.pendingTaskId = null;
  mocks.controller.hasMessages = false;
  mocks.controller.availableAgents = [
    { id: MIKA_ID, name: "Mika" },
    { id: SPLIT_ID, name: "需求拆分助手" },
  ];
  mocks.chatStore.selectedAgentId = null;
  mocks.chatStore.setSelectedAgentId.mockClear();
  mocks.chatStore.clearInputDraft.mockClear();
  mocks.sessionRailMeta = null;
  mocks.railSessions = [];
  mocks.railSessionData = {};
  mocks.railListeners.clear();
  mocks.controller.insertIntoDraft.mockClear();
  mocks.createChatSession.mockReset();
  mocks.createChatSession.mockImplementation(
    async (data: { agent_id: string }) => {
      sessionSeq += 1;
      const session = { id: `00000000-0000-0000-0000-00000000000${sessionSeq}`, agent_id: data.agent_id };
      mocks.controller.activeSessionId = session.id;
      mocks.controller.activeAgent = { id: data.agent_id, name: data.agent_id };
      return session;
    },
  );
  mocks.request.mockReset();
  mocks.request.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
    if (path === "/api/workbench/assistant" && init?.method === "POST") {
      mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
      return Promise.resolve({ available: true, reply: "助手回复" });
    }
    if (path === "/api/workbench/assistant/requests/missing") return Promise.resolve(null);
    return Promise.resolve(null);
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("VTX-339 docs workbench scenario switching", () => {
  it("shows the scenario switcher above the composer and five starters in the empty state", () => {
    const { container } = renderShell();
    expect(scenarioLabel(container)).toBe("写需求文档");
    expect(container.querySelector("[data-scenario-header]")?.textContent).toContain("写需求文档");
    const starters = Array.from(
      container.querySelectorAll("[data-scenario-starter]"),
    ) as HTMLElement[];
    expect(starters.map((node) => node.getAttribute("data-scenario-starter"))).toEqual([
      "prd",
      "spec",
      "research",
      "meeting",
      "split",
    ]);
    expect(container.textContent).toContain("写规格与契约");
    expect(container.textContent).toContain("接口契约、字段、数据模型");
  });

  it("lists all five scenarios in the scenario menu with the current one checked", async () => {
    const { container } = renderShell();
    const menu = await openScenarioMenu(container);
    const options = Array.from(menu.querySelectorAll("[data-scenario-option]")) as HTMLElement[];
    expect(options.map((node) => node.getAttribute("data-scenario-option"))).toEqual([
      "prd",
      "spec",
      "research",
      "meeting",
      "split",
    ]);
    expect(
      menu.querySelector('[data-scenario-option="prd"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      menu.querySelector('[data-scenario-option="meeting"]')?.textContent,
    ).toContain("纪要、结论、待办与负责人");
  });

  it("confirms a scenario switch in a dialog defaulting to 新开会话 and starts a new shared conversation", async () => {
    const { container } = renderShell();
    const firstBody = await send(container);
    const firstSessionId = firstBody.chatSessionId;
    expect(firstSessionId).toBeTruthy();
    expect(mocks.createChatSession).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-chat-sessions-rail]")).toBeTruthy();

    const menu = await openScenarioMenu(container);
    fireEvent.click(menu.querySelector('[data-scenario-option="spec"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="scenario"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    expect(dialog.getAttribute("aria-label")).toBe("切换场景");
    expect(dialog.textContent).toContain("新开会话（推荐）");
    expect(dialog.textContent).toContain("在当前会话继续");
    expect(
      (dialog.querySelector('[data-switch-option="new"]') as HTMLInputElement).checked,
    ).toBe(true);

    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(scenarioLabel(container)).toBe("写规格与契约"));
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
    expect(window.localStorage.getItem(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("spec");

    // A new chat session is created for the new scenario, not reusing the old one.
    const secondBody = await send(container);
    expect(mocks.createChatSession).toHaveBeenCalledTimes(2);
    expect(secondBody.chatSessionId).not.toBe(firstSessionId);
    expect(secondBody).toMatchObject({ stageId: "docs.spec", intent: "question" });
  });

  it("cancelling the dialog leaves the scenario unchanged and starts no new conversation", async () => {
    const { container } = renderShell();
    const menu = await openScenarioMenu(container);
    fireEvent.click(menu.querySelector('[data-scenario-option="meeting"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-scenario-switch-dialog]") as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    fireEvent.click(dialog.querySelector("[data-switch-cancel]") as HTMLElement);
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
    expect(scenarioLabel(container)).toBe("写需求文档");
    expect(window.localStorage.getItem(docsScenarioStorageKey("ws-1", "p1", ""))).toBeNull();
  });

  it("keeps the current shared session when 在当前会话继续 is chosen and rebinds its scenario", async () => {
    const { container } = renderShell();
    const firstBody = await send(container);
    const menu = await openScenarioMenu(container);
    fireEvent.click(menu.querySelector('[data-scenario-option="meeting"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="scenario"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("在当前会话继续");
    expect(dialog.textContent).toContain(
      "保留当前对话，并把当前会话改绑到新场景；下一条消息仍在当前会话里发送。",
    );
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    const nextBody = await send(container);
    expect(nextBody.chatSessionId).toBe(firstBody.chatSessionId);
    expect(mocks.createChatSession).toHaveBeenCalledTimes(1);
    expect(nextBody).toMatchObject({ stageId: "research.meeting", intent: "question" });
  });

  it("greys out agents without a bound/online runtime and shows the reason", async () => {
    const { container } = renderShell();
    await openAgentMenu(container);
    const offline = container.querySelector(
      `[data-assistant-option="${OFFLINE_ID}"]`,
    ) as HTMLButtonElement;
    expect(offline).toBeTruthy();
    expect(offline.disabled).toBe(true);
    expect(offline.getAttribute("aria-disabled")).toBe("true");
    expect(offline.textContent).toContain("不可用：助手智能体运行时离线");
  });

  it("sends the scenario capability with the shared chatSessionId and scenario agent, across reloads", async () => {
    const { container } = renderShell(PROJECT, {
      requirementId: "REQ-0241",
      requirementIssueId: "issue-REQ-0241",
    });

    const prdBody = await send(container);
    expect(prdBody).toMatchObject({
      projectId: "p1",
      issueId: "issue-REQ-0241",
      requirementId: "REQ-0241",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
      message: TEST_MESSAGE,
      agentId: MIKA_ID,
    });
    expect(prdBody.chatSessionId).toBeTruthy();
    expect(mocks.createChatSession).toHaveBeenCalledWith(
      expect.objectContaining({ agent_id: MIKA_ID, project_id: "p1" }),
      { workspaceId: "ws-1" },
    );

    await switchScenario(container, "spec");
    const option = await openAgentMenu(container);
    fireEvent.click(option);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="agent"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    expect(dialog.getAttribute("aria-label")).toBe("切换智能体");
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(
        "需求拆分助手",
      ),
    );
    const specBody = await send(container);
    expect(specBody).toMatchObject({ stageId: "docs.spec", intent: "question", agentId: SPLIT_ID });
    expect(mocks.createChatSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ agent_id: SPLIT_ID }),
      { workspaceId: "ws-1" },
    );

    // 写需求文档 → back to Mika; new session created with Mika.
    await switchScenario(container, "prd");
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const prdAgain = await send(container);
    expect(prdAgain.agentId).toBe(MIKA_ID);
    expect(prdAgain.intent).toBe("spec_draft");
    expect(prdAgain.chatSessionId).not.toBe(prdBody.chatSessionId);

    // Back to 写规格与契约 → the scenario's stored agent A is used again.
    await switchScenario(container, "spec");
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(
        "需求拆分助手",
      ),
    );
    const specAgain = await send(container);
    expect(specAgain.agentId).toBe(SPLIT_ID);

    // Reload: scenario and agent survive and the next request still carries A.
    cleanup();
    mocks.controller.activeSessionId = null;
    mocks.controller.activeAgent = null;
    const reloaded = renderShell(PROJECT, {
      requirementId: "REQ-0241",
      requirementIssueId: "issue-REQ-0241",
    });
    await waitFor(() => expect(scenarioLabel(reloaded.container)).toBe("写规格与契约"));
    await waitFor(() =>
      expect(reloaded.container.querySelector("[data-assistant-current]")?.textContent).toBe(
        "需求拆分助手",
      ),
    );
    const afterReload = await send(reloaded.container);
    expect(afterReload).toMatchObject({
      projectId: "p1",
      stageId: "docs.spec",
      intent: "question",
      agentId: SPLIT_ID,
    });
    expect(afterReload.requirementId).toBeUndefined();
    expect(afterReload.issueId).toBeUndefined();
    expect(window.localStorage.getItem(
      assistantStorageKey("ws-1", "p1:REQ-0241", "docs_scenario:spec"),
    )).toBe(JSON.stringify({ id: SPLIT_ID, name: "需求拆分助手" }));
  });

  it("shows the assistant's unavailable reason and keeps the shared session when the call is refused", async () => {
    mocks.request.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
      if (path === "/api/workbench/assistant" && init?.method === "POST") {
        mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
        return Promise.resolve({ available: false, reason: "助手智能体运行时离线" });
      }
      return Promise.resolve(null);
    });
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-scenario-unavailable]")?.textContent).toBe(
        "助手智能体运行时离线",
      ),
    );
  });

  it("switches the called capability with the scenario: PRD draft vs requirement split analysis", async () => {
    const { container } = renderShell(PROJECT, {
      requirementId: "REQ-0241",
      requirementIssueId: "issue-REQ-0241",
    });
    const prdBody = await send(container);
    await switchScenario(container, "split");
    expect(scenarioLabel(container)).toBe("需求拆分建议");
    const splitBody = await send(container);
    expect(splitBody).toMatchObject({
      projectId: "p1",
      issueId: "issue-REQ-0241",
      stageId: "docs.analysis",
      intent: "question",
    });
    expect(String(splitBody.message)).toContain(TEST_MESSAGE);
    expect(String(splitBody.message)).toContain("splitSuggestions");
    expect(splitBody.draftKind).toBeUndefined();
    expect(splitBody).not.toEqual(prdBody);

    await switchScenario(container, "research");
    const researchBody = await send(container);
    expect(researchBody).toMatchObject({ stageId: "research.report", intent: "question" });
    await switchScenario(container, "meeting");
    const meetingBody = await send(container);
    expect(meetingBody).toMatchObject({ stageId: "research.meeting", intent: "question" });
    expect(
      new Set(
        [prdBody, splitBody, researchBody, meetingBody].map(
          (body) => `${body.stageId}|${body.intent}|${body.draftKind ?? ""}`,
        ),
      ).size,
    ).toBe(4);
  });

  it("states the agent preference honestly and keeps the open session on its own agent", async () => {
    const { container } = renderShell();
    const firstBody = await send(container);
    expect(firstBody.agentId).toBe(MIKA_ID);
    const option = await openAgentMenu(container);
    fireEvent.click(option);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="agent"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("设为下次新开会话的默认智能体");
    expect(dialog.textContent).not.toContain("在当前会话继续");
    expect(dialog.querySelector('[data-switch-option="continue"]')).toBeNull();
    expect(dialog.querySelector('[data-switch-option="preference"]')).toBeTruthy();
    fireEvent.click(dialog.querySelector('[data-switch-option="preference"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    // The open session keeps Mika; the header states the agent the
    // conversation is actually bound to, not the next-chat preference.
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(MIKA_ID),
    );
    // The preference is written through the chat store's own action; the
    // controller mock intentionally has no agent setter.
    expect(mocks.chatStore.setSelectedAgentId).toHaveBeenCalledWith(SPLIT_ID);
    expect(mocks.chatStore.selectedAgentId).toBe(SPLIT_ID);
    expect("setSelectedAgentId" in mocks.controller).toBe(false);
    // The open session stays bound to Mika: the request omits agentId and the
    // server derives the session's agent, so it can never mismatch the session.
    const body = await send(container);
    expect(body.chatSessionId).toBe(firstBody.chatSessionId);
    expect(body.agentId).toBeUndefined();

    // Starting a new chat uses the stored preference for the new session.
    mocks.controller.activeSessionId = null;
    mocks.controller.activeAgent = null;
    const newBody = await send(container);
    expect(mocks.createChatSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ agent_id: SPLIT_ID }),
      { workspaceId: "ws-1" },
    );
    expect(newBody.agentId).toBe(SPLIT_ID);
    expect(newBody.chatSessionId).not.toBe(firstBody.chatSessionId);
  });

  it("routes 切回 Mika through the confirm dialog and resets the scenario agent", async () => {
    window.localStorage.setItem(
      assistantStorageKey("ws-1", "p1", "docs_scenario:prd"),
      JSON.stringify({ id: SPLIT_ID, name: "需求拆分助手" }),
    );
    window.localStorage.setItem(docsScenarioStorageKey("ws-1", "p1", ""), "prd");
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(
        "需求拆分助手",
      ),
    );
    fireEvent.click(container.querySelector("[data-assistant-picker-trigger]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-assistant-reset]")).toBeTruthy());
    fireEvent.click(container.querySelector("[data-assistant-reset]") as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="agent"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("Mika");
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const body = await send(container);
    expect(body.agentId).toBe(MIKA_ID);
  });

  it("switches an empty-state starter inline without a dialog and confirms once a conversation exists", async () => {
    const { container } = renderShell();
    fireEvent.click(container.querySelector('[data-scenario-starter="prd"]') as HTMLElement);
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
    expect(mocks.controller.insertIntoDraft).toHaveBeenLastCalledWith(
      findDocsScenario("prd").starter,
    );

    // Blank conversation: another scenario's starter switches inline, fills
    // the draft and persists the scenario without asking for a mode.
    fireEvent.click(container.querySelector('[data-scenario-starter="split"]') as HTMLElement);
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
    expect(scenarioLabel(container)).toBe("需求拆分建议");
    expect(readStoredDocsScenario(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("split");
    expect(mocks.controller.insertIntoDraft).toHaveBeenLastCalledWith(
      findDocsScenario("split").starter,
    );

    // Once a shared conversation exists, the starter asks for confirmation.
    await send(container);
    mocks.controller.insertIntoDraft.mockClear();
    fireEvent.click(container.querySelector('[data-scenario-starter="meeting"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-scenario-switch-dialog]") as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("会议纪要");
    expect(mocks.controller.insertIntoDraft).not.toHaveBeenCalled();
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    expect(readStoredDocsScenario(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("meeting");
  });

  it("confirms a starter switch when history exists without an active session", async () => {
    mocks.controller.hasMessages = true;
    const { container } = renderShell();
    fireEvent.click(container.querySelector('[data-scenario-starter="split"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-scenario-switch-dialog]") as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("需求拆分建议");
    expect(scenarioLabel(container)).toBe("写需求文档");
  });

  it("keeps scenario and agent choices isolated between projects", async () => {
    const first = renderShell(PROJECT);
    await switchScenario(first.container, "spec");
    await waitFor(() => expect(scenarioLabel(first.container)).toBe("写规格与契约"));
    cleanup();

    const second = renderShell(PROJECT_TWO);
    expect(scenarioLabel(second.container)).toBe("写需求文档");
    await waitFor(() =>
      expect(
        second.container.querySelector("[data-assistant-current]")?.textContent,
      ).toBe("Mika"),
    );
  });

  it("restores the scenario bound to a session when selecting it again and writes it back", async () => {
    writeSessionDocsScenario("ws-1", "p1", "session-meeting", "meeting");
    mocks.controller.activeSessionId = "session-meeting";
    const { container } = renderShell();
    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    expect(window.localStorage.getItem(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("meeting");
  });

  it("restores the persisted scenario and agent after a reload", async () => {
    window.localStorage.setItem(docsScenarioStorageKey("ws-1", "p1", ""), "research");
    window.localStorage.setItem(
      assistantStorageKey("ws-1", "p1", "docs_scenario:research"),
      JSON.stringify({ id: SPLIT_ID, name: "需求拆分助手" }),
    );
    const { container } = renderShell();
    await waitFor(() => expect(scenarioLabel(container)).toBe("调研整理"));
    await waitFor(() =>
      expect(
        container.querySelector("[data-assistant-current]")?.textContent,
      ).toBe("需求拆分助手"),
    );
    const body = await send(container);
    expect(body).toMatchObject({
      stageId: "research.report",
      intent: "question",
      agentId: SPLIT_ID,
    });
  });

  it("renders the scenario artifact from split suggestions while PRD keeps the regular artifact", async () => {
    const { container } = renderShell(PROJECT, {
      requirementId: "REQ-0241",
      requirementIssueId: "issue-REQ-0241",
      renderScenarioArtifact: ({ scenarioId, suggestions }) => (
        <div data-test-scenario-artifact={scenarioId}>
          {suggestions?.splitSuggestions?.length ?? 0}
        </div>
      ),
    });
    expect(container.querySelector("[data-test-scenario-artifact]")).toBeNull();
    await send(container);
    expect(container.querySelector("[data-test-scenario-artifact]")).toBeNull();

    let splitReplied = false;
    const base = mocks.request.getMockImplementation() as (
      path: string,
      init?: { method?: string; body?: string },
    ) => unknown;
    mocks.request.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/assistant" && init?.method === "POST") {
        mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
        if (splitReplied) {
          return Promise.resolve({
            available: true,
            reply: "已拆出 2 个 L1",
            splitSuggestions: [{ title: "阶段进度入口", level: "L1", sources: ["M-001"] }],
          });
        }
      }
      return base(path, init);
    });
    splitReplied = true;
    await switchScenario(container, "split");
    await send(container);
    await waitFor(() =>
      expect(container.querySelector('[data-test-scenario-artifact="split"]')?.textContent).toBe("1"),
    );
  });
});

describe("VTX-392 docs workbench presentation gaps", () => {
  it("shows the current assistant initial avatar in the empty state", async () => {
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const avatar = container.querySelector(
      "[data-docs-empty-state] [data-docs-empty-avatar]",
    ) as HTMLElement | null;
    expect(avatar).toBeTruthy();
    expect(avatar?.textContent).toBe("M");
    expect(avatar?.getAttribute("aria-hidden")).toBe("true");
    expect(avatar?.className).toContain("size-11");
    expect(avatar?.className).toContain("rounded-full");
    expect(avatar?.className).toContain("bg-brand");
    expect(avatar?.className).toContain("text-brand-foreground");
  });

  it("follows the assistant picker when switching the empty-state assistant", async () => {
    const { container } = renderShell();
    const option = await openAgentMenu(container);
    fireEvent.click(option);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="agent"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-docs-empty-avatar]")?.textContent).toBe("需"),
    );
  });

  it("shows the generating state in the wide artifact panel until the reply resolves", async () => {
    const pending = holdAssistantRequest();
    const { container } = renderShell();
    await send(container);
    const generating = await waitFor(() => {
      const node = container.querySelector(
        "[data-artifact-panel] [data-artifact-generating]",
      ) as HTMLElement | null;
      if (!node) throw new Error("generating placeholder missing");
      return node;
    });
    expect(generating.textContent).toContain("正在生成 PRD 文档");
    expect(generating.textContent).toContain("生成完成后会出现在这里，可随时停止");
    expect(container.querySelector("[data-artifact-panel] [data-artifact-empty]")).toBeNull();

    pending.resolve({ available: true, reply: "助手回复" });
    await waitFor(() =>
      expect(container.querySelector("[data-artifact-panel] [data-artifact-generating]")).toBeNull(),
    );
    expect(container.querySelector("[data-artifact-panel] [data-artifact-empty]")).toBeTruthy();
  });

  it("shows the generating state in the narrow artifact drawer", async () => {
    holdAssistantRequest();
    const { container } = renderShell();
    await send(container);
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeTruthy());
    fireEvent.click(container.querySelector("[data-artifact-toggle]") as HTMLElement);
    const drawer = await waitFor(() => {
      const node = container.querySelector("[data-artifact-drawer]") as HTMLElement | null;
      if (!node) throw new Error("artifact drawer missing");
      return node;
    });
    expect(drawer.querySelector("[data-artifact-generating]")?.textContent).toContain(
      "正在生成 PRD 文档",
    );
  });

  it("keeps existing artifact content under the generating bar", async () => {
    const pending = holdAssistantRequest();
    const { container } = renderShell(PROJECT, {
      artifactContent: <p data-test-artifact>正文</p>,
    });
    await send(container);
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeTruthy());
    expect(container.querySelector("[data-artifact-panel] [data-test-artifact]")?.textContent).toBe(
      "正文",
    );
    pending.resolve({ available: true, reply: "助手回复" });
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeNull());
    expect(container.querySelector("[data-test-artifact]")?.textContent).toBe("正文");
  });

  it("clears the generating state when the user stops the request", async () => {
    holdAssistantRequest();
    const { container } = renderShell();
    await send(container);
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeTruthy());
    fireEvent.click(container.querySelector("[data-test-stop]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeNull());
    expect(container.querySelector("[data-artifact-panel] [data-artifact-empty]")).toBeTruthy();
    expect(container.querySelector("[data-test-send]")).toBeTruthy();
  });

  it("clears the generating state when the request fails", async () => {
    const pending = holdAssistantRequest();
    const { container } = renderShell();
    await send(container);
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeTruthy());
    pending.reject(new Error("boom"));
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeNull());
    expect(container.querySelector("[data-artifact-panel] [data-artifact-empty]")).toBeTruthy();
    await waitFor(() =>
      expect(container.querySelector("[data-scenario-unavailable]")?.textContent).toBe("boom"),
    );
  });

  it("shows the generating state while a shared task is pending and clears it afterwards", async () => {
    mocks.controller.pendingTaskId = "task-1";
    const { container } = renderShell();
    await waitFor(() =>
      expect(
        container.querySelector("[data-artifact-panel] [data-artifact-generating]")?.textContent,
      ).toContain("正在生成 PRD 文档"),
    );
    mocks.controller.pendingTaskId = null;
    fireEvent.click(container.querySelector("[data-scenario-trigger]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-artifact-generating]")).toBeNull());
    expect(container.querySelector("[data-artifact-panel] [data-artifact-empty]")).toBeTruthy();
  });

  it("uses each scenario's own artifact name in the generating state", async () => {
    const cases: [string, string][] = [
      ["prd", "PRD 文档"],
      ["spec", "规格与契约"],
      ["research", "调研纪要"],
      ["meeting", "会议纪要"],
      ["split", "需求拆分建议"],
    ];
    for (const [scenarioId, artifactName] of cases) {
      window.localStorage.setItem(docsScenarioStorageKey("ws-1", "p1", ""), scenarioId);
      mocks.controller.pendingTaskId = "task-1";
      const view = renderShell();
      await waitFor(() =>
        expect(
          view.container.querySelector("[data-artifact-panel] [data-artifact-generating]")
            ?.textContent,
        ).toContain(`正在生成 ${artifactName}`),
      );
      view.unmount();
      window.localStorage.clear();
    }
  });
});


describe("VTX-352 research delivery handoff", () => {
  it("preselects the scenario from the URL over the stored scenario", async () => {
    window.localStorage.setItem(docsScenarioStorageKey("ws-1", "p1", ""), "meeting");
    const { container } = renderShell(PROJECT, { initialScenario: "prd" });
    await waitFor(() => expect(scenarioLabel(container)).toBe("写需求文档"));
    expect(readStoredDocsScenario(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("prd");
  });

  it("shows the confirmed requirement context bar and carries it on the first send only", async () => {
    const { container } = renderShell(PROJECT, {
      initialScenario: "prd",
      deliverableRequirementIds: ["MULT-101", "MULT-102"],
    });
    const contextBar = await waitFor(() => {
      const node = container.querySelector("[data-deliverable-context]") as HTMLElement | null;
      if (!node) throw new Error("context bar missing");
      return node;
    });
    expect(contextBar.textContent).toContain("来自调研交付：已确认需求 2 条");
    expect(contextBar.textContent).toContain("MULT-101、MULT-102");

    const firstBody = await send(container);
    expect(String(firstBody.message)).toContain("参考已确认需求：MULT-101、MULT-102。");

    const secondBody = await send(container);
    expect(String(secondBody.message)).not.toContain("参考已确认需求");
  });

  it("marks pending requirements as 待客户确认 in the context bar and first send", async () => {
    const { container } = renderShell(PROJECT, {
      initialScenario: "prd",
      deliverableRequirementIds: ["MULT-101", "MULT-102", "MULT-103"],
      deliverablePendingRequirementIds: ["MULT-103"],
    });
    const contextBar = await waitFor(() => {
      const node = container.querySelector("[data-deliverable-context]") as HTMLElement | null;
      if (!node) throw new Error("context bar missing");
      return node;
    });
    expect(contextBar.textContent).toContain(
      "来自调研交付：纳入需求 3 条（待客户确认：MULT-103；其余：MULT-101、MULT-102）",
    );
    expect(contextBar.getAttribute("data-deliverable-context-pending")).toBe("MULT-103");

    const firstBody = await send(container);
    expect(String(firstBody.message)).toContain(
      "参考需求：MULT-101、MULT-102、MULT-103。其中 MULT-103 为待客户确认，草稿需标注「待客户确认」，不得写成已确认结论。",
    );
    const secondBody = await send(container);
    expect(String(secondBody.message)).not.toContain("待客户确认");
  });

  it("lets the reviewer dismiss the context bar before sending", async () => {
    const { container } = renderShell(PROJECT, {
      deliverableRequirementIds: ["MULT-101"],
    });
    await waitFor(() =>
      expect(container.querySelector("[data-deliverable-context]")).toBeTruthy(),
    );
    fireEvent.click(container.querySelector("[data-deliverable-context-dismiss]") as HTMLElement);
    expect(container.querySelector("[data-deliverable-context]")).toBeNull();
    const body = await send(container);
    expect(String(body.message)).not.toContain("参考已确认需求");
  });
});

describe("MULT-263 focus review entries in the chat shell", () => {
  const CURRENT_EPIC = {
    id: "REQ-1",
    title: "需求一",
    stageLabel: "待分析",
    gate: { title: "范围确认", kind: "next" as const },
    nextActionLabel: "范围确认",
    childCount: 1,
  };

  it("shows the 264px shared sidebar, bottom current Epic and one highlighted header entry", () => {
    const onOpenFocusReview = vi.fn();
    const onOpenEpicPicker = vi.fn();
    const { container } = renderShell(PROJECT, {
      currentEpic: CURRENT_EPIC,
      selectedRequirement: { id: "REQ-1", title: "需求一" },
      focusReviewHighlight: true,
      onOpenFocusReview,
      onOpenEpicPicker,
      tour: <div data-test-tour>引导</div>,
    });

    const sidebar = container.querySelector("[data-docs-shell-sidebar]") as HTMLElement;
    expect(sidebar.className).toContain("w-[264px]");
    expect(sidebar.querySelector("[data-shell-sidebar-title]")?.textContent).toBe("文档");
    expect(sidebar.querySelector('[aria-label="最近对话"]')).toBeTruthy();
    expect(sidebar.querySelector('[aria-label="资料"]')).toBeTruthy();
    expect(sidebar.querySelector("[data-return-to-chat]")).toBeNull();

    const entries = container.querySelectorAll("[data-focus-review-enter]");
    expect(entries).toHaveLength(1);
    const headerEntry = entries[0] as HTMLElement;
    expect(headerEntry.getAttribute("data-focus-review-enter-highlight")).toBe("true");
    expect(headerEntry.textContent).toBe("进入专注审阅");
    fireEvent.click(headerEntry);
    expect(onOpenFocusReview).toHaveBeenCalledTimes(1);
    expect(onOpenFocusReview).toHaveBeenCalledWith("REQ-1");

    expect(container.querySelector("[data-artifact-panel-focus-review]")).toBeNull();
    expect(container.querySelector("[data-focus-review-row-hint]")).toBeNull();

    const currentEpic = sidebar.querySelector("[data-current-epic]") as HTMLElement;
    expect(currentEpic.getAttribute("data-current-epic-id")).toBe("REQ-1");
    expect(currentEpic.textContent).toContain("需求一");
    expect(currentEpic.textContent).toContain("待分析");
    expect(currentEpic.textContent).toContain("下一门禁：范围确认");
    expect(currentEpic.textContent).toContain("已拆分 1 条");
    expect(currentEpic.querySelector("[data-current-epic-switch]")?.textContent).toBe("切换");
    fireEvent.click(currentEpic);
    expect(onOpenEpicPicker).toHaveBeenCalledTimes(1);
    expect(onOpenFocusReview).toHaveBeenCalledTimes(1);

    const slot = container.querySelector("[data-docs-tour-slot]") as HTMLElement;
    expect(slot.textContent).toContain("引导");
    expect(
      slot.compareDocumentPosition(container.querySelector("[data-chat-surface]") as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("marks the header entry as not highlighted when entering focus review directly", () => {
    const { container } = renderShell(PROJECT, {
      currentEpic: CURRENT_EPIC,
      selectedRequirement: { id: "REQ-1", title: "需求一" },
    });
    const headerEntry = container.querySelector("[data-focus-review-enter]") as HTMLElement;
    expect(headerEntry.getAttribute("data-focus-review-enter-highlight")).toBe("false");
  });

  it("omits the focus review entry and shows the empty current Epic state when nothing is selected", () => {
    const { container } = renderShell(PROJECT, { currentEpic: null });
    expect(container.querySelector("[data-focus-review-enter]")).toBeNull();
    expect(container.querySelector("[data-artifact-panel-focus-review]")).toBeNull();
    expect(container.querySelector("[data-current-epic-empty]")?.textContent).toBe(
      "暂无进行中的需求",
    );
  });
});

describe("MULT-275 scenario artifact closure", () => {
  function scenarioPanel(container: HTMLElement, scenarioId: string): HTMLElement {
    const panel = container.querySelector(
      `[data-scenario-document-artifact-id="${scenarioId}"]`,
    ) as HTMLElement | null;
    if (!panel) throw new Error(`scenario panel ${scenarioId} missing`);
    return panel;
  }

  it("shows explicit PRD and split empty states without an Epic and never reuses artifactContent", async () => {
    const prd = renderShell(PROJECT);
    const prdEmpty = prd.container.querySelector(
      '[data-scenario-artifact-empty="prd"]',
    ) as HTMLElement | null;
    expect(prdEmpty).toBeTruthy();
    expect(prdEmpty?.textContent).toContain("还没有可展示的 PRD");
    expect(prdEmpty?.textContent).toContain("先在左侧「当前 Epic」选择一个需求");
    expect(prd.container.querySelector("[data-artifact-panel-title]")?.textContent?.trim()).toBe(
      "PRD 文档",
    );
    expect(prd.container.querySelector("[data-artifact-doc]")).toBeNull();
    prd.unmount();

    const split = renderShell(PROJECT, {
      initialScenario: "split",
      artifactContent: <div data-test-prd-content>不该显示的PRD</div>,
    });
    const splitEmpty = await waitFor(() => {
      const node = split.container.querySelector(
        '[data-scenario-artifact-empty="split"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("split empty state missing");
      return node;
    });
    expect(splitEmpty.textContent).toContain("还没有可拆分的需求");
    expect(splitEmpty.textContent).toContain("再用「需求拆分建议」发起拆分");
    expect(split.container.querySelector("[data-test-prd-content]")).toBeNull();
    expect(split.container.querySelector("[data-gate-card]")).toBeNull();
  });

  it("renders a session document artifact with a generating placeholder and no PRD gates", async () => {
    const pending = holdAssistantRequest();
    const { container } = renderShell(PROJECT, {
      initialScenario: "research",
      selectedRequirement: { id: "REQ-1", title: "需求一" },
    });
    expect(container.querySelector('[data-scenario-artifact-empty="research"]')?.textContent).toContain(
      "还没有生成调研纪要",
    );
    expect(container.querySelector("[data-artifact-panel-title]")?.textContent?.trim()).toBe(
      "调研纪要",
    );

    await send(container);
    await waitFor(() =>
      expect(
        container.querySelector("[data-artifact-panel] [data-artifact-generating]")?.textContent,
      ).toContain("正在生成 调研纪要"),
    );
    expect(container.querySelector("[data-gate-card]")).toBeNull();

    pending.resolve({ available: true, reply: "调研结论正文" });
    const panel = await waitFor(() => scenarioPanel(container, "research"));
    expect(panel.querySelector("[data-scenario-artifact-title]")?.textContent).toBe("调研纪要");
    expect(panel.querySelector("[data-scenario-artifact-source]")?.textContent).toContain(
      "来源：当前会话最近一次回复",
    );
    expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(
      "调研结论正文",
    );
    expect(container.querySelector("[data-gate-card]")).toBeNull();
    expect(container.querySelector("[data-artifact-doc]")).toBeNull();
    expect(container.querySelector("[data-artifact-panel-title]")?.textContent?.trim()).toBe(
      "调研纪要",
    );
  });

  it("renders 会议纪要 / 规格与契约 with their own titles in the wide panel and narrow drawer", async () => {
    const cases = [
      ["meeting", "会议纪要"],
      ["spec", "规格与契约"],
    ] as const;
    for (const [scenarioId, artifactName] of cases) {
      cleanup();
      window.localStorage.clear();
      mocks.assistantBodies = [];
      mocks.controller.activeSessionId = null;
      mocks.controller.activeAgent = null;
      mocks.controller.currentSession = null;
      mocks.controller.messages = [];

      const { container } = renderShell(PROJECT, { initialScenario: scenarioId });
      await send(container);
      const panel = await waitFor(() => scenarioPanel(container, scenarioId));
      expect(panel.querySelector("[data-scenario-artifact-title]")?.textContent).toBe(artifactName);
      expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(
        "助手回复",
      );
      expect(container.querySelector("[data-artifact-panel-title]")?.textContent?.trim()).toBe(
        artifactName,
      );
      expect(container.querySelector("[data-gate-card]")).toBeNull();

      fireEvent.click(container.querySelector("[data-artifact-toggle]") as HTMLElement);
      const drawer = await waitFor(() => {
        const node = container.querySelector("[data-artifact-drawer]") as HTMLElement | null;
        if (!node) throw new Error("artifact drawer missing");
        return node;
      });
      expect(drawer.querySelector("[data-artifact-drawer-title]")?.textContent?.trim()).toBe(
        artifactName,
      );
      expect(drawer.querySelector(`[data-scenario-document-artifact-id="${scenarioId}"]`)).toBeTruthy();
      expect(drawer.querySelector("[data-gate-card]")).toBeNull();
    }
  });

  it("shows a failure alert in the artifact panel and retries the same message", async () => {
    let attempts = 0;
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
          attempts += 1;
          if (attempts === 1) {
            return Promise.resolve({ available: false, reason: "助手智能体运行时离线" });
          }
          return Promise.resolve({ available: true, reply: "重试后的调研纪要" });
        }
        return Promise.resolve(null);
      },
    );
    const { container } = renderShell(PROJECT, { initialScenario: "research" });
    await send(container);
    const error = await waitFor(() => {
      const node = container.querySelector("[data-scenario-artifact-error]") as HTMLElement | null;
      if (!node) throw new Error("scenario error missing");
      return node;
    });
    expect(error.textContent).toContain("生成失败：助手智能体运行时离线");
    const retryButton = error.querySelector("[data-artifact-retry]") as HTMLElement | null;
    expect(retryButton?.textContent).toBe("重试生成");
    fireEvent.click(retryButton as HTMLElement);
    await waitFor(() => expect(mocks.assistantBodies).toHaveLength(2));
    expect(mocks.assistantBodies[1]).toMatchObject({
      stageId: "research.report",
      message: TEST_MESSAGE,
      userMessage: TEST_MESSAGE,
    });
    const panel = await waitFor(() => scenarioPanel(container, "research"));
    await waitFor(() =>
      expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(
        "重试后的调研纪要",
      ),
    );
    expect(panel.querySelector("[data-scenario-artifact-error]")).toBeNull();
  });

  it("shows a failed shared transcript message and retries the latest user message", async () => {
    mocks.controller.activeSessionId = "s-failed";
    mocks.controller.activeAgent = { id: MIKA_ID, name: "Mika" };
    writeSessionDocsScenario("ws-1", "p1", "s-failed", "meeting");
    mocks.controller.messages = [
      { id: "m1", role: "user", content: "补充会议结论" },
      { id: "m2", role: "assistant", content: "错误", failure_reason: "timeout" },
    ];
    const { container } = renderShell(PROJECT, { initialScenario: "meeting" });
    const error = await waitFor(() => {
      const node = container.querySelector("[data-scenario-artifact-error]") as HTMLElement | null;
      if (!node) throw new Error("scenario error missing");
      return node;
    });
    expect(error.textContent).toContain("生成失败：timeout");
    fireEvent.click(error.querySelector("[data-artifact-retry]") as HTMLElement);
    await waitFor(() => expect(mocks.assistantBodies).toHaveLength(1));
    expect(mocks.assistantBodies[0]).toMatchObject({
      stageId: "research.meeting",
      message: "补充会议结论",
      userMessage: "补充会议结论",
    });
  });

  it("restores the scenario artifact from the session transcript and filters via sinceMessageId", async () => {
    mocks.controller.activeSessionId = "s-existing";
    mocks.controller.messages = [
      { id: "m1", role: "assistant", content: "旧场景回复" },
      { id: "m2", role: "user", content: "新场景提问" },
      { id: "m3", role: "assistant", content: "新场景回复" },
    ];
    writeSessionDocsScenario("ws-1", "p1", "s-existing", "research", "m1");
    const { container } = renderShell(PROJECT, { initialScenario: "research" });
    const panel = await waitFor(() => scenarioPanel(container, "research"));
    expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(
      "新场景回复",
    );
    expect(panel.textContent).not.toContain("旧场景回复");
    expect(panel.querySelector("[data-scenario-artifact-title]")?.textContent).toBe(
      "调研纪要 · 新场景提问",
    );
  });

  it("reads the legacy plain session scenario value on reload", async () => {
    window.localStorage.setItem(
      docsSessionScenarioStorageKey("ws-1", "p1", "s-old"),
      "meeting",
    );
    mocks.controller.activeSessionId = "s-old";
    mocks.controller.messages = [{ id: "m1", role: "assistant", content: "旧格式恢复" }];
    const { container } = renderShell(PROJECT, { initialScenario: "meeting" });
    const panel = await waitFor(() => scenarioPanel(container, "meeting"));
    expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(
      "旧格式恢复",
    );
  });

  it("anchors the session binding when continuing the current session under a new scenario", async () => {
    mocks.controller.activeSessionId = "s-continue";
    mocks.controller.activeAgent = { id: MIKA_ID, name: "Mika" };
    writeSessionDocsScenario("ws-1", "p1", "s-continue", "prd");
    mocks.controller.messages = [
      { id: "m1", role: "user", content: "写一份 PRD" },
      { id: "m2", role: "assistant", content: "PRD 场景回复" },
    ];
    const { container } = renderShell(PROJECT, { initialScenario: "prd" });
    await waitFor(() => expect(scenarioLabel(container)).toBe("写需求文档"));
    await switchScenario(container, "spec", "continue");
    await waitFor(() => expect(scenarioLabel(container)).toBe("写规格与契约"));
    expect(
      JSON.parse(
        window.localStorage.getItem(
          docsSessionScenarioStorageKey("ws-1", "p1", "s-continue"),
        ) ?? "null",
      ),
    ).toEqual({ scenarioId: "spec", sinceMessageId: "m2" });
    const panel = await waitFor(() => scenarioPanel(container, "spec"));
    expect(panel.textContent).not.toContain("PRD 场景回复");
    expect(panel.querySelector('[data-scenario-artifact-empty="spec"]')).toBeTruthy();
  });

  it("keeps the located artifact card above every scenario artifact", async () => {
    mocks.controller.activeSessionId = "s-loc";
    mocks.controller.messages = [{ id: "m1", role: "assistant", content: "会话产物正文" }];
    writeSessionDocsScenario("ws-1", "p1", "s-loc", "research");
    const { container } = renderShell(PROJECT, {
      initialScenario: "research",
      locatedArtifactContent: <div data-test-located>定位文档</div>,
    });
    await waitFor(() => expect(container.querySelector("[data-test-located]")).toBeTruthy());
    expect(container.querySelector("[data-scenario-document-artifact]")).toBeNull();
    expect(container.textContent).toContain("定位文档");
  });

  it("shows the failure bar above the PRD empty state for the same scenario", async () => {
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
          return Promise.resolve({ available: false, reason: "助手智能体运行时离线" });
        }
        return Promise.resolve(null);
      },
    );
    const { container } = renderShell(PROJECT);
    await send(container);
    const error = await waitFor(() => {
      const node = container.querySelector(
        "[data-artifact-panel] [data-artifact-error]",
      ) as HTMLElement | null;
      if (!node) throw new Error("artifact error missing");
      return node;
    });
    expect(error.textContent).toContain("生成失败：助手智能体运行时离线");
    expect(error.querySelector("[data-artifact-retry]")).toBeTruthy();
    expect(container.querySelector('[data-scenario-artifact-empty="prd"]')).toBeTruthy();
  });

  it("renames the sidebar workshop entry to 旧文档工坊 with a hint and keeps its hooks", () => {
    const onOpenWorkshop = vi.fn();
    const { container } = renderShell(PROJECT, { onOpenWorkshop });
    const entry = container.querySelector(
      '[data-secondary-entry="workshop"][data-quick-action="workshop"]',
    ) as HTMLElement | null;
    expect(entry).toBeTruthy();
    expect(entry?.textContent).toContain("旧文档工坊");
    expect(entry?.querySelector("[data-workshop-entry-hint]")?.textContent).toBe(
      "周报、评审结论、用户手册等非需求文档；调研 / 会议纪要走上方场景",
    );
    fireEvent.click(entry as HTMLElement);
    expect(onOpenWorkshop).toHaveBeenCalledTimes(1);
  });
});

describe("MULT-279 artifact header ownership and narrow summary", () => {
  it("shows the version and signature summary on the narrow artifact trigger", () => {
    const awaiting = renderShell(PROJECT, {
      artifactSummary: { docId: "doc-prd", revision: 3, status: "awaiting" },
    });
    expect(awaiting.container.querySelector("[data-artifact-toggle]")?.textContent).toBe(
      "产物 · v3 待签认",
    );
    awaiting.unmount();

    const noRevision = renderShell(PROJECT, {
      artifactSummary: { docId: "doc-prd", revision: null, status: "awaiting" },
    });
    expect(noRevision.container.querySelector("[data-artifact-toggle]")?.textContent).toBe(
      "产物 · 待签认",
    );
    noRevision.unmount();

    const none = renderShell(PROJECT);
    expect(none.container.querySelector("[data-artifact-toggle]")?.textContent).toBe("产物");
  });

  it("drops the shell artifact header when the artifact content owns it", () => {
    const owned = renderShell(PROJECT, {
      selectedRequirement: { id: "REQ-1", title: "需求一" },
      artifactContentOwnsHeader: true,
      artifactContent: (
        <div>
          <div data-artifact-header>唯一标题头</div>
          <div data-artifact-body>正文</div>
        </div>
      ),
    });
    const panel = owned.container.querySelector("[data-artifact-panel]") as HTMLElement;
    expect(panel.textContent).toBe("唯一标题头正文");
    expect(panel.querySelectorAll("[data-artifact-body]")).toHaveLength(1);
    expect(panel.querySelector("[data-artifact-header]")?.closest("[data-artifact-body]")).toBeNull();
    expect(panel.querySelector("[data-artifact-panel-focus-review]")).toBeNull();
    expect(owned.container.querySelector("[data-artifact-header]")).toBeTruthy();
    owned.unmount();

    const unowned = renderShell(PROJECT, {
      selectedRequirement: { id: "REQ-1", title: "需求一" },
      artifactContentOwnsHeader: false,
      artifactContent: <div data-test-own-header>正文</div>,
    });
    const panelWithHeader = unowned.container.querySelector(
      "[data-artifact-panel]",
    ) as HTMLElement;
    expect(panelWithHeader.querySelector("[data-artifact-panel-title]")?.textContent).toContain(
      "PRD 文档",
    );
    expect(panelWithHeader.querySelector("[data-artifact-panel-focus-review]")).toBeNull();
  });

  it("lets the artifact content own the drawer header and close control", () => {
    const owned = renderShell(PROJECT, {
      artifactContentOwnsHeader: true,
      artifactContent: <div data-test-own-header>抽屉内容</div>,
    });
    fireEvent.click(owned.container.querySelector("[data-artifact-toggle]") as HTMLElement);
    const drawer = owned.container.querySelector("[data-artifact-drawer]") as HTMLElement;
    expect(drawer.textContent).toBe("抽屉内容");
    expect(drawer.querySelector("[data-artifact-close]")).toBeNull();
    owned.unmount();

    const unowned = renderShell(PROJECT, {
      artifactContent: <div data-test-own-header>抽屉内容</div>,
    });
    fireEvent.click(unowned.container.querySelector("[data-artifact-toggle]") as HTMLElement);
    const drawerWithHeader = unowned.container.querySelector(
      "[data-artifact-drawer]",
    ) as HTMLElement;
    expect(drawerWithHeader.querySelector("[data-artifact-close]")).toBeTruthy();
  });
});

describe("MULT-281 docs chat controls, composer copy and aligned labels", () => {
  it("keeps only-artifacts focus and chat-collapsed notice as distinct mutually exclusive states", async () => {
    const { container } = renderShell();
    const root = container.querySelector("[data-docs-chat-shell]") as HTMLElement;
    const onlyArtifacts = container.querySelector("[data-only-artifacts-toggle]") as HTMLElement;
    const collapse = container.querySelector("[data-collapse-chat-toggle]") as HTMLElement;
    expect(root.getAttribute("data-docs-chat-view")).toBe("expanded");
    expect(container.querySelector("[data-chat-surface]")).toBeTruthy();

    fireEvent.click(onlyArtifacts);
    expect(root.getAttribute("data-docs-chat-view")).toBe("only-artifacts");
    expect(onlyArtifacts.getAttribute("aria-pressed")).toBe("true");
    expect(collapse.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("[data-chat-surface]")).toBeNull();
    const panel = container.querySelector("[data-artifact-panel]") as HTMLElement;
    expect(panel.className.split(/\s+/)).not.toContain("hidden");
    expect(panel.className.split(/\s+/)).toContain("flex");
    expect(panel.className.split(/\s+/)).toContain("flex-1");

    fireEvent.click(onlyArtifacts);
    expect(root.getAttribute("data-docs-chat-view")).toBe("expanded");
    expect(container.querySelector("[data-chat-surface]")).toBeTruthy();
    expect(panel.className.split(/\s+/)).toContain("hidden");

    fireEvent.click(collapse);
    expect(root.getAttribute("data-docs-chat-view")).toBe("chat-collapsed");
    expect(collapse.getAttribute("aria-pressed")).toBe("true");
    expect(onlyArtifacts.getAttribute("aria-pressed")).toBe("false");
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-collapsed"),
    ).toBe("true");
    expect(container.querySelector("[data-chat-collapsed-notice]")?.textContent).toContain(
      "已折叠 2 条对话，按产物排列",
    );

    fireEvent.click(container.querySelector("[data-expand-chat]") as HTMLElement);
    expect(root.getAttribute("data-docs-chat-view")).toBe("expanded");
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-collapsed"),
    ).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(collapse));
  });

  it("renders the prototype copy for the sidebar, empty state, replay entry and scenario composer", async () => {
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    expect(container.querySelector("[data-docs-shell-sidebar] p")?.textContent).toBe("文档");
    expect(container.querySelector("[data-docs-empty-state]")?.textContent).toContain(
      "说一句你要写什么，Mika 按场景产出有结构的文档，结果出现在右侧产物区。",
    );
    expect(container.querySelector("[data-replay-tour]")?.textContent).toBe("重看新手引导");
    expect(container.querySelector("[data-composer-shortcut]")?.textContent).toBe(
      "Enter 发送 · Shift+Enter 换行",
    );
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-placeholder"),
    ).toBe("描述你要写的文档，或从上面的场景开始…");
  });

  it("switches the composer placeholder with messages, scenario and running state", async () => {
    mocks.controller.hasMessages = true;
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const placeholder = () =>
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-placeholder");
    expect(placeholder()).toBe("继续补充要求，例如：只做桌面端…");

    await switchScenario(container, "split");
    expect(placeholder()).toBe("补充拆分口径，例如：每个 Story 不超过 3 天…");

    holdAssistantRequest();
    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() => {
      expect(placeholder()).toContain("补充要求，或等 ");
      expect(placeholder()).toContain(" 写完…");
    });
    expect(container.querySelector("[data-composer-shortcut]")?.textContent).toContain(
      "回复中，可随时停止",
    );
  });

  it("expands the transcript before sending while chat is collapsed", async () => {
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const root = container.querySelector("[data-docs-chat-shell]") as HTMLElement;
    const collapse = container.querySelector("[data-collapse-chat-toggle]") as HTMLElement;
    fireEvent.click(collapse);
    expect(root.getAttribute("data-docs-chat-view")).toBe("chat-collapsed");
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-collapsed"),
    ).toBe("true");

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() => expect(root.getAttribute("data-docs-chat-view")).toBe("expanded"));
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-collapsed"),
    ).toBe("false");
    await waitFor(() => expect(mocks.assistantBodies.length).toBe(1));
  });

  it("keeps the collapsed view when stopping a running reply and restores the shortcut hint", async () => {
    holdAssistantRequest();
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const root = container.querySelector("[data-docs-chat-shell]") as HTMLElement;
    const collapse = container.querySelector("[data-collapse-chat-toggle]") as HTMLElement;

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-composer-shortcut]")?.textContent).toContain(
        "回复中，可随时停止",
      ),
    );

    fireEvent.click(collapse);
    expect(root.getAttribute("data-docs-chat-view")).toBe("chat-collapsed");
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-collapsed"),
    ).toBe("true");

    fireEvent.click(container.querySelector("[data-test-stop]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-composer-shortcut]")?.textContent).toBe(
        "Enter 发送 · Shift+Enter 换行",
      ),
    );
    expect(root.getAttribute("data-docs-chat-view")).toBe("chat-collapsed");
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-collapsed"),
    ).toBe("true");
    expect(container.querySelector("[data-chat-collapsed-notice]")).toBeTruthy();
  });
});

describe("MULT-289 docs send acceptance vs generation", () => {
  it("resolves the send on pending and keeps running until the background poll settles", async () => {
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
          return Promise.resolve({ available: false, pending: true, requestId: "req-1" });
        }
        if (path === "/api/workbench/assistant/requests/req-1") {
          return Promise.resolve({ available: true, reply: "助手回复" });
        }
        if (path === "/api/workbench/assistant/requests/req-1/cancel") {
          return Promise.resolve({ cancelled: true });
        }
        return Promise.resolve(null);
      },
    );
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    // The composer's send promise resolves as soon as the server accepts the run.
    await waitFor(() => expect(mocks.sendResults).toEqual([true]));
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-send-pending"),
    ).toBe("true");
    expect(container.querySelector("[data-composer-shortcut]")?.textContent).toContain(
      "回复中，可随时停止",
    );
    expect(container.querySelector("[data-artifact-panel] [data-artifact-generating]")).toBeTruthy();

    await waitFor(
      () =>
        expect(
          container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-send-pending"),
        ).toBe("false"),
      { timeout: 3000 },
    );
    await waitFor(() =>
      expect(container.querySelector("[data-composer-shortcut]")?.textContent).toBe(
        "Enter 发送 · Shift+Enter 换行",
      ),
    );
  });

  it("stops a generating run: cancels the server request and converges the running state", async () => {
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
          return Promise.resolve({ available: false, pending: true, requestId: "req-2" });
        }
        if (path === "/api/workbench/assistant/requests/req-2") {
          return Promise.resolve({ available: false, pending: true, requestId: "req-2" });
        }
        if (path === "/api/workbench/assistant/requests/req-2/cancel") {
          return Promise.resolve({ cancelled: true });
        }
        return Promise.resolve(null);
      },
    );
    const { container } = renderShell();
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() => expect(mocks.sendResults).toEqual([true]));
    expect(container.querySelector("[data-composer-shortcut]")?.textContent).toContain(
      "回复中，可随时停止",
    );

    fireEvent.click(container.querySelector("[data-test-stop]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-composer-shortcut]")?.textContent).toBe(
        "Enter 发送 · Shift+Enter 换行",
      ),
    );
    expect(
      container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-send-pending"),
    ).toBe("false");
    expect(container.querySelector("[data-artifact-panel] [data-artifact-generating]")).toBeNull();
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        "/api/workbench/assistant/requests/req-2/cancel",
        { method: "POST" },
      ),
    );
  });

  it("treats pending acceptance as sent so a later retry does not resend the one-shot context", async () => {
    let postCount = 0;
    mocks.request.mockImplementation(
      (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
        if (path === "/api/workbench/assistant" && init?.method === "POST") {
          mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
          postCount += 1;
          if (postCount === 1) {
            return Promise.resolve({ available: false, pending: true, requestId: "req-3" });
          }
          return Promise.resolve({ available: true, reply: "第二次回复" });
        }
        if (path === "/api/workbench/assistant/requests/req-3") {
          return Promise.resolve({ available: false, reason: "助手失败" });
        }
        return Promise.resolve(null);
      },
    );
    const { container } = renderShell(PROJECT, {
      initialScenario: "prd",
      deliverableRequirementIds: ["MULT-101"],
    });
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() => expect(mocks.sendResults).toEqual([true]));
    expect(String(mocks.assistantBodies[0]?.message)).toContain("参考已确认需求：MULT-101。");

    await waitFor(
      () =>
        expect(
          container.querySelector("[data-chat-surface]")?.getAttribute("data-chat-send-pending"),
        ).toBe("false"),
      { timeout: 3000 },
    );

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() => expect(mocks.assistantBodies.length).toBe(2));
    expect(String(mocks.assistantBodies[1]?.message)).not.toContain("参考已确认需求");
  });
});

describe("MULT-291 其他分类会话与侧栏场景标注", () => {
  function setupOtherSession() {
    mocks.controller.activeSessionId = "session-other";
    mocks.controller.activeAgent = { id: MIKA_ID, name: "Mika" };
    mocks.controller.currentSession = { id: "session-other", title: "外部会话标题" };
    mocks.controller.messages = [
      { id: "u1", role: "user", content: "在全局聊天里问的问题" },
      { id: "a1", role: "assistant", content: "助手在全局聊天的回答" },
    ];
    mocks.controller.hasMessages = true;
  }

  it("shows the 其他 category, dedicated right panel and no scenario artifact or generating state", async () => {
    setupOtherSession();
    mocks.controller.pendingTaskId = "task-pending";
    const { container } = renderShell(PROJECT, {
      artifactContent: <div data-test-prd-content>不该展示的PRD</div>,
      renderScenarioArtifact: () => <div data-test-split-content>不该展示的拆分</div>,
    });

    await waitFor(() => expect(scenarioLabel(container)).toBe("其他"));
    expect(
      container.querySelector("[data-scenario-trigger]")?.getAttribute("data-scenario-category"),
    ).toBe("other");
    expect(container.querySelector("[data-scenario-header]")?.textContent).toContain("场景：其他");
    expect(container.querySelector("[data-chat-placeholder]")?.getAttribute("data-chat-placeholder")).toBe(
      "当前会话来自其他入口，请先选择文档场景后再发送",
    );
    expect(container.querySelector("[data-artifact-panel-title]")?.textContent?.trim()).toBe(
      "其他入口会话",
    );

    const panel = await waitFor(() => {
      const node = container.querySelector("[data-other-session-panel]") as HTMLElement | null;
      if (!node) throw new Error("other session panel missing");
      return node;
    });
    expect(panel.querySelector("[data-other-session-title]")?.textContent).toBe("其他入口会话");
    expect(panel.querySelector("[data-other-session-description]")?.textContent).toContain(
      "该会话来自全局聊天、悬浮聊天或其他工作台",
    );
    const summary = panel.querySelector("[data-other-session-summary]")?.textContent ?? "";
    expect(summary).toContain("外部会话标题");
    expect(summary).toContain("助手在全局聊天的回答");
    expect(summary).toContain("共 2 条消息");
    expect(panel.querySelector("[data-other-session-guidance]")?.textContent).toContain(
      "新开文档场景",
    );
    expect(panel.querySelector("[data-other-session-new]")).toBeTruthy();
    expect(panel.querySelectorAll("[data-other-session-convert]")).toHaveLength(5);

    expect(container.querySelector("[data-test-prd-content]")).toBeNull();
    expect(container.querySelector("[data-test-split-content]")).toBeNull();
    expect(container.querySelector("[data-scenario-document-artifact-id]")).toBeNull();
    expect(container.querySelector("[data-scenario-artifact-empty]")).toBeNull();
    expect(container.querySelector("[data-artifact-generating]")).toBeNull();
    expect(container.querySelector("[data-artifact-error]")).toBeNull();
    expect(container.querySelector("[data-scenario-unavailable]")).toBeNull();
    expect(container.querySelector("[data-other-session-notice]")).toBeTruthy();
  });

  it("keeps only the five writing scenarios in the menu with none checked and an other note", async () => {
    setupOtherSession();
    const { container } = renderShell(PROJECT);
    await waitFor(() => expect(scenarioLabel(container)).toBe("其他"));
    const menu = await openScenarioMenu(container);
    const options = Array.from(menu.querySelectorAll("[data-scenario-option]")) as HTMLElement[];
    expect(options.map((node) => node.getAttribute("data-scenario-option"))).toEqual([
      "prd",
      "spec",
      "research",
      "meeting",
      "split",
    ]);
    for (const option of options) {
      expect(option.getAttribute("aria-checked")).toBe("false");
    }
    expect(menu.querySelector('[data-scenario-option="other"]')).toBeNull();
    expect(menu.querySelector("[data-scenario-other-note]")?.textContent).toBe(
      "「其他」是只读分类，不是写作场景；请选择一个写作场景继续。",
    );
  });

  it("blocks sending from an other session without calling the assistant or writing a binding", async () => {
    setupOtherSession();
    const { container } = renderShell(PROJECT);
    await waitFor(() => expect(scenarioLabel(container)).toBe("其他"));
    const notice = container.querySelector("[data-other-session-notice]") as HTMLElement;
    expect(notice.getAttribute("data-other-session-blocked")).toBeNull();

    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector("[data-other-session-notice]")?.getAttribute(
          "data-other-session-blocked",
        ),
      ).toBe("true"),
    );
    expect(mocks.assistantBodies).toHaveLength(0);
    expect(mocks.createChatSession).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem(docsSessionScenarioStorageKey("ws-1", "p1", "session-other")),
    ).toBeNull();
    expect(scenarioLabel(container)).toBe("其他");
  });

  it("switches from 其他 to a writing scenario via the dialog hint and anchors the binding on continue", async () => {
    setupOtherSession();
    const { container } = renderShell(PROJECT);
    await waitFor(() => expect(scenarioLabel(container)).toBe("其他"));
    const menu = await openScenarioMenu(container);
    fireEvent.click(menu.querySelector('[data-scenario-option="spec"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog="scenario"]',
      ) as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("从「其他」切换到「写规格与契约」");
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(scenarioLabel(container)).toBe("写规格与契约"));
    expect(
      container.querySelector("[data-scenario-trigger]")?.getAttribute("data-scenario-category"),
    ).toBe("spec");
    expect(
      JSON.parse(
        window.localStorage.getItem(
          docsSessionScenarioStorageKey("ws-1", "p1", "session-other"),
        ) ?? "null",
      ),
    ).toEqual({ scenarioId: "spec", sinceMessageId: "a1" });
    expect(container.querySelector("[data-other-session-panel]")).toBeNull();
    expect(container.querySelector('[data-scenario-document-artifact-id="spec"]')).toBeTruthy();
  });

  it("converts the current other session from the panel and anchors at the last message", async () => {
    setupOtherSession();
    const { container } = renderShell(PROJECT);
    const convert = await waitFor(() => {
      const node = container.querySelector(
        '[data-other-session-convert="meeting"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("convert button missing");
      return node;
    });
    fireEvent.click(convert);
    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    expect(
      JSON.parse(
        window.localStorage.getItem(
          docsSessionScenarioStorageKey("ws-1", "p1", "session-other"),
        ) ?? "null",
      ),
    ).toEqual({ scenarioId: "meeting", sinceMessageId: "a1" });
    expect(mocks.assistantBodies).toHaveLength(0);
    expect(container.querySelector("[data-other-session-panel]")).toBeNull();
    expect(
      container.querySelector('[data-scenario-document-artifact-id="meeting"]'),
    ).toBeTruthy();
  });

  it("starts a new docs conversation from the other panel and keeps the writing preference", async () => {
    setupOtherSession();
    window.localStorage.setItem(docsScenarioStorageKey("ws-1", "p1", ""), "research");
    const { container } = renderShell(PROJECT);
    await waitFor(() => expect(scenarioLabel(container)).toBe("其他"));
    const startNew = await waitFor(() => {
      const node = container.querySelector("[data-other-session-new]") as HTMLElement | null;
      if (!node) throw new Error("start new button missing");
      return node;
    });
    fireEvent.click(startNew);
    await waitFor(() => expect(container.querySelector("[data-other-session-panel]")).toBeNull());
    expect(container.querySelector("[data-scenario-header]")?.textContent).toContain("场景：调研整理");
    expect(readStoredDocsScenario(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("research");
    expect(mocks.assistantBodies).toHaveLength(0);
  });

  it("labels sidebar sessions with their bound scenario or 其他", async () => {
    writeSessionDocsScenario("ws-1", "p1", "s-meeting", "meeting");
    const { container } = renderShell(PROJECT);
    await waitFor(() => expect(mocks.sessionRailMeta).toBeTruthy());
    const renderMeta = mocks.sessionRailMeta as (session: { id: string }) => ReactNode;
    const meeting = render(renderMeta({ id: "s-meeting" }));
    const meetingBadge = meeting.container.querySelector("[data-session-category]") as HTMLElement;
    expect(meetingBadge.getAttribute("data-session-category")).toBe("meeting");
    expect(meetingBadge.textContent).toBe("会议纪要");
    meeting.unmount();

    const other = render(renderMeta({ id: "s-other" }));
    const otherBadge = other.container.querySelector("[data-session-category]") as HTMLElement;
    expect(otherBadge.getAttribute("data-session-category")).toBe("other");
    expect(otherBadge.textContent).toBe("其他");
    other.unmount();
    expect(container.querySelector("[data-chat-sessions-rail]")).toBeTruthy();
  });

  it("does not bind or switch an unbound history session selected after confirming a new scenario", async () => {
    mocks.controller.activeSessionId = "s-bound";
    mocks.controller.activeAgent = { id: MIKA_ID, name: "Mika" };
    writeSessionDocsScenario("ws-1", "p1", "s-bound", "prd");
    mocks.railSessions = [{ id: "s-other" }];
    mocks.railSessionData = {
      "s-other": {
        title: "来自全局聊天",
        messages: [
          { id: "o1", role: "user", content: "全局聊天里的问题" },
          { id: "o2", role: "assistant", content: "全局聊天里的回答" },
        ],
      },
    };
    const { container } = renderShell(PROJECT, {
      artifactContent: <div data-test-prd-content>不该展示的PRD</div>,
      renderScenarioArtifact: () => <div data-test-split-content>不该展示的拆分</div>,
    });
    await waitFor(() => expect(scenarioLabel(container)).toBe("写需求文档"));

    // Confirm 新开会话 under another writing scenario before sending anything.
    await switchScenario(container, "meeting");
    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    expect(mocks.controller.activeSessionId).toBeNull();

    // Then pick an unbound history session from the sidebar.
    fireEvent.click(
      container.querySelector('[data-test-rail-session="s-other"]') as HTMLElement,
    );
    await waitFor(() => expect(scenarioLabel(container)).toBe("其他"));
    expect(
      container.querySelector("[data-scenario-trigger]")?.getAttribute("data-scenario-category"),
    ).toBe("other");
    expect(container.querySelector("[data-other-session-panel]")).toBeTruthy();
    expect(
      window.localStorage.getItem(docsSessionScenarioStorageKey("ws-1", "p1", "s-other")),
    ).toBeNull();
    expect(readStoredDocsScenario(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("meeting");
    expect(container.querySelector("[data-test-prd-content]")).toBeNull();
    expect(container.querySelector("[data-test-split-content]")).toBeNull();
    expect(container.querySelector("[data-scenario-document-artifact-id]")).toBeNull();
    expect(container.querySelector("[data-scenario-artifact-empty]")).toBeNull();
    expect(container.querySelector("[data-artifact-generating]")).toBeNull();
    expect(container.querySelector("[data-artifact-error]")).toBeNull();
  });

  it("opens a bound history session from the sidebar and restores its scenario and artifact", async () => {
    writeSessionDocsScenario("ws-1", "p1", "s-history-meeting", "meeting");
    mocks.railSessions = [{ id: "s-history-meeting" }];
    mocks.railSessionData = {
      "s-history-meeting": {
        title: "历史会议",
        messages: [
          { id: "h1", role: "user", content: "整理上次会议" },
          { id: "h2", role: "assistant", content: "历史会议回复" },
        ],
      },
    };
    const { container } = renderShell(PROJECT);
    await waitFor(() => expect(scenarioLabel(container)).toBe("写需求文档"));
    expect(
      container.querySelector(
        '[data-test-rail-session="s-history-meeting"] [data-session-category]',
      )?.textContent,
    ).toBe("会议纪要");

    fireEvent.click(
      container.querySelector('[data-test-rail-session="s-history-meeting"]') as HTMLElement,
    );
    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    expect(
      container.querySelector("[data-scenario-trigger]")?.getAttribute("data-scenario-category"),
    ).toBe("meeting");
    expect(container.querySelector("[data-other-session-panel]")).toBeNull();
    const panel = await waitFor(() => {
      const node = container.querySelector(
        '[data-scenario-document-artifact-id="meeting"]',
      ) as HTMLElement | null;
      if (!node) throw new Error("meeting panel missing");
      return node;
    });
    expect(panel.querySelector("[data-scenario-artifact-body]")?.textContent).toContain(
      "历史会议回复",
    );
  });
});
