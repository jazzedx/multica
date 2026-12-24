// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Project } from "@multica/core/types";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  assistantBodies: [] as Record<string, unknown>[],
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
  },
}));

vi.mock("../../pipeline-console/chat-surface", () => ({
  ChatSurface: ({
    controller,
    beforeInput,
    emptyState,
    collapsed,
  }: {
    controller?: {
      messages: { id: string; role: string; content: string }[];
      handleSend: (content: string) => unknown;
    };
    beforeInput?: ReactNode;
    emptyState?: ReactNode;
    collapsed?: boolean;
  }) => (
    <div data-chat-surface data-chat-collapsed={collapsed ? "true" : "false"}>
      {emptyState}
      {beforeInput}
      {controller ? (
        <>
          <button
            type="button"
            data-test-send
            onClick={() => void controller.handleSend(TEST_MESSAGE)}
          >
            send
          </button>
          <div data-test-messages>
            {controller.messages.map((message) => (
              <p key={message.id} data-test-message={message.role}>
                {message.content}
              </p>
            ))}
          </div>
        </>
      ) : null}
    </div>
  ),
}));

import { DocsChatShell } from "./docs-chat-shell";
import {
  docsConversationsStorageKey,
  docsScenarioStorageKey,
  readDocsConversations,
  readStoredDocsScenario,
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
  props: { requirementId?: string | null; requirementIssueId?: string | null } = {},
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
  const before = mocks.assistantBodies.length;
  fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
  await waitFor(() => expect(mocks.assistantBodies.length).toBe(before + 1));
  await waitFor(() =>
    expect(container.querySelector('[data-test-message="assistant"]')?.textContent).toBe("助手回复"),
  );
  return mocks.assistantBodies[mocks.assistantBodies.length - 1]!;
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.assistantBodies = [];
  mocks.request.mockReset();
  mocks.request.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
    if (path === "/api/workbench/assistant" && init?.method === "POST") {
      mocks.assistantBodies.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
      return Promise.resolve({ available: true, reply: "助手回复" });
    }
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

  it("confirms a scenario switch in a dialog defaulting to 新开会话 and starts a new conversation", async () => {
    const { container } = renderShell();
    await send(container);
    expect(container.querySelectorAll("[data-docs-conversation]")).toHaveLength(1);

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
    expect(
      (dialog.querySelector('[data-switch-option="continue"]') as HTMLInputElement).checked,
    ).toBe(false);

    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() => expect(scenarioLabel(container)).toBe("写规格与契约"));
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
    expect(window.localStorage.getItem(docsScenarioStorageKey("ws-1", "p1", ""))).toBe("spec");
    expect(container.querySelector("[data-scenario-header]")?.textContent).toContain(
      "写规格与契约",
    );
    // The new scenario starts on a blank thread while the old conversation stays in the rail.
    expect(container.querySelectorAll("[data-test-message]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-docs-conversation]")).toHaveLength(1);

    await send(container);
    expect(container.querySelectorAll("[data-docs-conversation]")).toHaveLength(2);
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

  it("keeps the current conversation when 在当前会话继续 is chosen and rebinds its scenario", async () => {
    const { container } = renderShell();
    await send(container);
    await switchScenario(container, "meeting", "continue");
    expect(scenarioLabel(container)).toBe("会议纪要");
    expect(container.querySelectorAll("[data-test-message]")).toHaveLength(2);
    const stored = readDocsConversations(docsConversationsStorageKey("ws-1", "p1", ""));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.scenarioId).toBe("meeting");
    await waitFor(() =>
      expect(
        container.querySelector("[data-conversation-meta]")?.textContent,
      ).toContain("会议纪要"),
    );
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
    expect(
      offline.querySelector("[data-assistant-runtime-status]")?.getAttribute(
        "data-assistant-runtime-status",
      ),
    ).toBe("offline");
    expect(offline.textContent).toContain("不可用：助手智能体运行时离线");
  });

  it("sends the scenario capability and agentId on every request and keeps them across reloads", async () => {
    const { container } = renderShell(PROJECT, {
      requirementId: "REQ-0241",
      requirementIssueId: "issue-REQ-0241",
    });

    // 写需求文档 → the existing spec_draft PRD capability over the requirement.
    const prdBody = await send(container);
    expect(prdBody).toMatchObject({
      projectId: "p1",
      issueId: "issue-REQ-0241",
      requirementId: "REQ-0241",
      stageId: "docs.spec",
      intent: "spec_draft",
      draftKind: "prd",
      message: TEST_MESSAGE,
    });
    expect(prdBody.agentId).toBeUndefined();

    // 写规格与契约 → pick agent A and send: the request carries agentId.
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
    expect(
      (dialog.querySelector('[data-switch-option="new"]') as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(
        "需求拆分助手",
      ),
    );
    expect(
      window.localStorage.getItem(assistantStorageKey("ws-1", "p1:REQ-0241", "docs_scenario:spec")),
    ).toBe(JSON.stringify({ id: SPLIT_ID, name: "需求拆分助手" }));
    const specBody = await send(container);
    expect(specBody).toMatchObject({ stageId: "docs.spec", intent: "question", agentId: SPLIT_ID });

    // 写需求文档 (default Mika) → send uses Mika, not agent A.
    await switchScenario(container, "prd");
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe("Mika"),
    );
    const prdAgain = await send(container);
    expect(prdAgain.agentId).toBeUndefined();
    expect(prdAgain.intent).toBe("spec_draft");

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
    window.localStorage.removeItem(docsConversationsStorageKey("ws-1", "p1", "REQ-0241"));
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
      stageId: "docs.spec",
      intent: "question",
      agentId: SPLIT_ID,
    });
    expect(afterReload.issueId).toBeUndefined();
  });

  it("shows the assistant's unavailable reason in the conversation when the call is refused", async () => {
    mocks.request.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
      if (path === "/api/workbench/assistant/config") return Promise.resolve(agentsConfig());
      if (path === "/api/workbench/assistant" && init?.method === "POST") {
        return Promise.resolve({ available: false, reason: "助手智能体运行时离线" });
      }
      return Promise.resolve(null);
    });
    const { container } = renderShell();
    fireEvent.click(container.querySelector("[data-test-send]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-test-message="assistant"]')?.textContent).toBe(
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

  it("sends the scenario-saved agent when switching agents with 在当前会话继续", async () => {
    const { container } = renderShell();
    await send(container);
    const option = await openAgentMenu(container);
    fireEvent.click(option);
    const dialog = await waitFor(() => {
      const found = container.querySelector(
        '[data-scenario-switch-dialog]',
      ) as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-assistant-current]")?.textContent).toBe(
        "需求拆分助手",
      ),
    );
    const body = await send(container);
    expect(body.agentId).toBe(SPLIT_ID);
    expect(container.querySelectorAll("[data-test-message]")).toHaveLength(4);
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

  it("restores the persisted scenario, agent and conversation after a reload", async () => {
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
});
