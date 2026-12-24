// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Project } from "@multica/core/types";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  controller: null as {
    activeSessionId: string | null;
    availableAgents: { id: string; name: string }[];
    handleNewChat: ReturnType<typeof vi.fn>;
    handleStartNewChat: ReturnType<typeof vi.fn>;
    setSelectedAgentId: ReturnType<typeof vi.fn>;
    insertIntoDraft: ReturnType<typeof vi.fn>;
  } | null,
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
  },
}));

vi.mock("@multica/views/chat/components/use-chat-controller", () => ({
  useChatController: () => mocks.controller,
}));

vi.mock("../../pipeline-console/chat-surface", () => ({
  ChatSessionsRail: () => <div data-chat-sessions-rail />,
  ChatSurface: ({
    beforeInput,
    emptyState,
  }: {
    beforeInput?: ReactNode;
    emptyState?: ReactNode;
  }) => (
    <div data-chat-surface>
      {emptyState}
      {beforeInput}
    </div>
  ),
}));

import { DocsChatShell } from "./docs-chat-shell";
import { docsScenarioStorageKey, readSessionDocsScenario } from "./scenario-model";
import { assistantStorageKey } from "../assistant-picker-model";

const MIKA_ID = "11111111-1111-1111-1111-111111111111";
const SPLIT_ID = "22222222-2222-2222-2222-222222222222";
const OFFLINE_ID = "33333333-3333-3333-3333-333333333333";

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

function makeController(overrides?: Partial<NonNullable<typeof mocks.controller>>) {
  return {
    activeSessionId: null as string | null,
    availableAgents: [
      { id: MIKA_ID, name: "Mika" },
      { id: SPLIT_ID, name: "需求拆分助手" },
    ],
    handleNewChat: vi.fn(),
    handleStartNewChat: vi.fn(),
    setSelectedAgentId: vi.fn(),
    insertIntoDraft: vi.fn(),
    ...overrides,
  };
}

function renderShell(project: Project = PROJECT) {
  return render(
    <DocsChatShell
      wsId="ws-1"
      project={project}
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

beforeEach(() => {
  window.localStorage.clear();
  mocks.request.mockReset();
  mocks.request.mockResolvedValue(agentsConfig());
  mocks.controller = makeController();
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

  it("confirms a scenario switch in a dialog defaulting to 新开会话 and starts a new chat", async () => {
    const { container } = renderShell();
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
    expect(mocks.controller?.handleNewChat).toHaveBeenCalledTimes(1);
    expect(mocks.controller?.handleStartNewChat).not.toHaveBeenCalled();
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
    expect(
      window.localStorage.getItem(docsScenarioStorageKey("ws-1", "p1", "")),
    ).toBe("spec");
    expect(container.querySelector("[data-scenario-header]")?.textContent).toContain(
      "写规格与契约",
    );
  });

  it("cancelling the dialog leaves the scenario unchanged and starts no new chat", async () => {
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
    expect(mocks.controller?.handleNewChat).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem(docsScenarioStorageKey("ws-1", "p1", "")),
    ).toBeNull();
  });

  it("keeps the current session when 在当前会话继续 is chosen and binds the scenario to it", async () => {
    mocks.controller = makeController({ activeSessionId: "session-1" });
    const { container } = renderShell();
    const menu = await openScenarioMenu(container);
    fireEvent.click(menu.querySelector('[data-scenario-option="meeting"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-scenario-switch-dialog]") as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);

    await waitFor(() => expect(scenarioLabel(container)).toBe("会议纪要"));
    expect(mocks.controller?.handleNewChat).not.toHaveBeenCalled();
    expect(readSessionDocsScenario("ws-1", "p1", "session-1")).toBe("meeting");
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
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

  it("switches the agent after confirm, starts a new session bound to it and persists the choice per scenario", async () => {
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
    expect(dialog.getAttribute("aria-label")).toBe("切换智能体");
    expect(
      (dialog.querySelector('[data-switch-option="new"]') as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);

    await waitFor(() =>
      expect(mocks.controller?.handleStartNewChat).toHaveBeenCalledTimes(1),
    );
    expect(mocks.controller?.handleStartNewChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: SPLIT_ID, name: "需求拆分助手" }),
    );
    expect(mocks.controller?.handleNewChat).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem(
        assistantStorageKey("ws-1", "p1", "docs_scenario:prd"),
      ),
    ).toBe(JSON.stringify({ id: SPLIT_ID, name: "需求拆分助手" }));
    expect(container.querySelector("[data-scenario-switch-dialog]")).toBeNull();
  });

  it("continues in the current session when switching agent with 在当前会话继续", async () => {
    mocks.controller = makeController({ activeSessionId: "session-1" });
    const { container } = renderShell();
    const option = await openAgentMenu(container);
    fireEvent.click(option);
    const dialog = await waitFor(() => {
      const found = container.querySelector("[data-scenario-switch-dialog]") as HTMLElement | null;
      if (!found) throw new Error("agent switch dialog missing");
      return found;
    });
    fireEvent.click(dialog.querySelector('[data-switch-option="continue"]') as HTMLElement);
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);

    await waitFor(() =>
      expect(mocks.controller?.setSelectedAgentId).toHaveBeenCalledWith(SPLIT_ID),
    );
    expect(mocks.controller?.handleStartNewChat).not.toHaveBeenCalled();
    expect(mocks.controller?.handleNewChat).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem(
        assistantStorageKey("ws-1", "p1", "docs_scenario:prd"),
      ),
    ).toBe(JSON.stringify({ id: SPLIT_ID, name: "需求拆分助手" }));
  });

  it("fills the current scenario starter into the draft and confirms when the starter belongs to another scenario", async () => {
    const { container } = renderShell();
    fireEvent.click(container.querySelector('[data-scenario-starter="prd"]') as HTMLElement);
    expect(mocks.controller?.insertIntoDraft).toHaveBeenCalledTimes(1);
    expect(mocks.controller?.insertIntoDraft).toHaveBeenCalledWith(
      expect.stringContaining("PRD"),
    );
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
    expect(mocks.controller?.handleNewChat).toHaveBeenCalledTimes(1);
    expect(mocks.controller?.insertIntoDraft).toHaveBeenLastCalledWith(
      expect.stringContaining("Feature / Story"),
    );
  });

  it("keeps scenario and agent choices isolated between projects", async () => {
    const first = renderShell(PROJECT);
    const menu = await openScenarioMenu(first.container);
    fireEvent.click(menu.querySelector('[data-scenario-option="spec"]') as HTMLElement);
    const dialog = await waitFor(() => {
      const found = first.container.querySelector(
        "[data-scenario-switch-dialog]",
      ) as HTMLElement | null;
      if (!found) throw new Error("switch dialog missing");
      return found;
    });
    fireEvent.click(dialog.querySelector("[data-switch-confirm]") as HTMLElement);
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
  });
});
