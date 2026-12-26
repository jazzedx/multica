// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Project } from "@multica/core/types";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  createChatSession: vi.fn(),
  assistantBodies: [] as Record<string, unknown>[],
  chatStore: {
    selectedAgentId: null as string | null,
    setSelectedAgentId: vi.fn((id: string) => {
      mocks.chatStore.selectedAgentId = id;
    }),
  },
  controller: {
    activeSessionId: null as string | null,
    activeAgent: null as { id: string; name: string } | null,
    availableAgents: [] as { id: string; name: string }[],
    pendingTaskId: null as string | null,
    hasMessages: false,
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
    }),
  },
}));

vi.mock("@multica/views/chat/components/use-chat-controller", () => ({
  useChatController: () => mocks.controller,
}));

vi.mock("../../pipeline-console/chat-surface", () => ({
  ChatSessionsRail: () => <div data-chat-sessions-rail />,
  ChatSurface: ({
    controller,
    sendOverride,
    onStopOverride,
    beforeInput,
    emptyState,
    collapsed,
  }: {
    controller?: unknown;
    sendOverride?: (content: string) => Promise<boolean>;
    onStopOverride?: () => void;
    beforeInput?: ReactNode;
    emptyState?: ReactNode;
    collapsed?: boolean;
  }) => (
    <div data-chat-surface data-chat-collapsed={collapsed ? "true" : "false"}>
      {emptyState}
      {beforeInput}
      {sendOverride ? (
        <button
          type="button"
          data-test-send
          onClick={() => {
            void sendOverride(TEST_MESSAGE);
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
    artifactSummary?: Parameters<typeof DocsChatShell>[0]["artifactSummary"];
    artifactContentOwnsHeader?: boolean;
    renderScenarioArtifact?: Parameters<typeof DocsChatShell>[0]["renderScenarioArtifact"];
    initialScenario?: Parameters<typeof DocsChatShell>[0]["initialScenario"];
    deliverableRequirementIds?: readonly string[];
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
      selectedRequirement={props.selectedRequirement}
      focusReviewHighlight={props.focusReviewHighlight}
      onOpenFocusReview={props.onOpenFocusReview}
      tour={props.tour}
      artifactContent={props.artifactContent}
      artifactSummary={props.artifactSummary}
      artifactContentOwnsHeader={props.artifactContentOwnsHeader}
      renderScenarioArtifact={props.renderScenarioArtifact}
      onOpenEpicPicker={props.onOpenEpicPicker ?? vi.fn()}
      onOpenHistory={vi.fn()}
      onOpenKnowledge={vi.fn()}
      onOpenPending={vi.fn()}
      onOpenWorkshop={vi.fn()}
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
  sessionSeq = 0;
  mocks.controller.activeSessionId = null;
  mocks.controller.activeAgent = null;
  mocks.controller.pendingTaskId = null;
  mocks.controller.availableAgents = [
    { id: MIKA_ID, name: "Mika" },
    { id: SPLIT_ID, name: "需求拆分助手" },
  ];
  mocks.controller.hasMessages = false;
  mocks.chatStore.selectedAgentId = null;
  mocks.chatStore.setSelectedAgentId.mockClear();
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
    expect(sidebar.querySelector("[data-shell-sidebar-title]")?.textContent).toBe("文档工作台");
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
    expect(panelWithHeader.textContent).toContain("产物");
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
