// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Project } from "@multica/core/types";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  createChatSession: vi.fn(),
  assistantBodies: [] as Record<string, unknown>[],
  controller: {
    activeSessionId: null as string | null,
    activeAgent: null as { id: string; name: string } | null,
    availableAgents: [] as { id: string; name: string }[],
    handleNewChat: () => {
      mocks.controller.activeSessionId = null;
      mocks.controller.activeAgent = null;
      mocks.controller.activeSessionId = null;
    },
    handleStartNewChat: (agent: { id: string; name: string }) => {
      mocks.controller.activeSessionId = null;
      mocks.controller.activeAgent = agent;
    },
    setSelectedAgentId: vi.fn(),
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
    beforeInput,
    emptyState,
    collapsed,
  }: {
    controller?: unknown;
    sendOverride?: (content: string) => Promise<boolean>;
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
      {controller ? null : null}
    </div>
  ),
}));

import { DocsChatShell } from "./docs-chat-shell";
import {
  docsScenarioStorageKey,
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
    renderScenarioArtifact?: Parameters<typeof DocsChatShell>[0]["renderScenarioArtifact"];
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
      progressRows={[]}
      workshopRows={[]}
      materials={[]}
      renderScenarioArtifact={props.renderScenarioArtifact}
      onSelectRequirement={vi.fn()}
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

let sessionSeq = 0;

beforeEach(() => {
  window.localStorage.clear();
  mocks.assistantBodies = [];
  sessionSeq = 0;
  mocks.controller.activeSessionId = null;
  mocks.controller.activeAgent = null;
  mocks.controller.availableAgents = [
    { id: MIKA_ID, name: "Mika" },
    { id: SPLIT_ID, name: "需求拆分助手" },
  ];
  mocks.controller.setSelectedAgentId.mockClear();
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
    await switchScenario(container, "meeting", "continue");
    expect(scenarioLabel(container)).toBe("会议纪要");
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

  it("keeps the session's own agent when switching agents with 在当前会话继续", async () => {
    const { container } = renderShell();
    const firstBody = await send(container);
    expect(firstBody.agentId).toBe(MIKA_ID);
    const option = await openAgentMenu(container);
    fireEvent.click(option);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog]',
      ) as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("当前对话仍使用原智能体");
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    // The open session keeps Mika; the header states the agent the
    // conversation is actually bound to, not the next-chat preference.
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(MIKA_ID),
    );
    expect(mocks.controller.setSelectedAgentId).toHaveBeenCalledWith(SPLIT_ID);
    // The open session stays bound to Mika: the request omits agentId and the
    // server derives the session's agent, so it can never mismatch the session.
    const body = await send(container);
    expect(body.chatSessionId).toBe(firstBody.chatSessionId);
    expect(body.agentId).toBeUndefined();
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

  it("fills the current scenario starter into the draft and confirms when the starter belongs to another scenario", async () => {
    const { container } = renderShell();
    fireEvent.click(container.querySelector('[data-scenario-starter="prd"]') as HTMLElement);
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();

    fireEvent.click(container.querySelector('[data-scenario-starter="split"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-scenario-switch-dialog]") as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    expect(dialog.textContent).toContain("需求拆分建议");
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(scenarioLabel(container)).toBe("需求拆分建议"));
    expect(readStoredDocsScenario(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("split");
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
