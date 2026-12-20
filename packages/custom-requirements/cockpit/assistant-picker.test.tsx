// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
  },
}));

import {
  ASSISTANT_AGENTS_ENDPOINT,
  assistantStorageKey,
  writeStoredAssistantSelection,
} from "./assistant-picker-model";
import { useAssistantAgent, type UseAssistantAgentInput } from "./assistant-picker";

const MIKA_ID = "11111111-1111-1111-1111-111111111111";
const EXPERT_ID = "22222222-2222-2222-2222-222222222222";
const OFFLINE_ID = "33333333-3333-3333-3333-333333333333";

function agentsConfig() {
  return {
    defaultAgentKey: "mika",
    defaultAgentId: MIKA_ID,
    defaultAgentName: "Mika",
    defaultAvailable: true,
    canEdit: false,
    assistants: [
      {
        kind: "research_question",
        group: "research",
        groupLabel: "调研工作台",
        name: "调研问答助手",
        description: "",
        agentId: MIKA_ID,
        agentName: "Mika",
        source: "default",
        available: true,
      },
      {
        kind: "requirement_analysis",
        group: "docs",
        groupLabel: "文档工作台",
        name: "需求分析助手",
        description: "",
        agentId: MIKA_ID,
        agentName: "Mika",
        source: "default",
        available: true,
      },
    ],
    agents: [
      {
        id: MIKA_ID,
        name: "Mika",
        description: "内置默认智能体",
        runtimeStatus: "online",
        available: true,
      },
      {
        id: EXPERT_ID,
        name: "调研专家",
        description: "擅长行业调研",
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

function PickerHarness(input: UseAssistantAgentInput) {
  const assistant = useAssistantAgent(input);
  return (
    <div>
      <output data-testid="agent-id">{assistant.agentId ?? ""}</output>
      {assistant.picker}
    </div>
  );
}

function renderHarness(overrides: Partial<UseAssistantAgentInput> = {}) {
  return render(
    <PickerHarness wsId="ws-1" requirementKey="req-1" kind="research_question" {...overrides} />,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.request.mockReset();
  mocks.request.mockResolvedValue(agentsConfig());
});

afterEach(() => {
  cleanup();
});

describe("in-chat assistant picker", () => {
  it("defaults to built-in Mika and lists agents with runtime status", async () => {
    renderHarness();
    await waitFor(() => {
      expect(screen.getByText("Mika")).toBeTruthy();
    });
    expect(screen.getByTestId("agent-id").textContent).toBe("");
    expect(screen.getByText("默认")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "选择当前助手智能体" }));
    const listbox = await screen.findByRole("listbox", { name: "可选智能体" });
    expect(listbox.textContent).toContain("调研专家");
    expect(listbox.textContent).toContain("运行时在线");
    expect(listbox.textContent).toContain("离线助手");
    expect(listbox.textContent).toContain("不可用：助手智能体运行时离线");
    const offlineOption = screen.getByRole("option", { name: /离线助手/ });
    expect((offlineOption as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索智能体" }), {
      target: { value: "调研专家" },
    });
    expect(screen.getByRole("option", { name: /调研专家/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /离线助手/ })).toBeNull();
  });

  it("keeps a selection per workspace, requirement and assistant kind", async () => {
    const first = renderHarness();
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "选择当前助手智能体" }));
    fireEvent.click(await screen.findByRole("option", { name: /调研专家/ }));
    expect(screen.getByTestId("agent-id").textContent).toBe(EXPERT_ID);
    expect(screen.getByText("调研专家")).toBeTruthy();
    expect(
      window.localStorage.getItem(assistantStorageKey("ws-1", "req-1", "research_question")),
    ).toContain(EXPERT_ID);

    first.unmount();
    renderHarness();
    await waitFor(() => expect(screen.getByTestId("agent-id").textContent).toBe(EXPERT_ID));
    expect(screen.getByText("调研专家")).toBeTruthy();
    cleanup();

    renderHarness({ kind: "requirement_analysis" });
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());
    expect(screen.getByTestId("agent-id").textContent).toBe("");
    cleanup();

    renderHarness({ requirementKey: "req-2" });
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());
    expect(screen.getByTestId("agent-id").textContent).toBe("");
  });

  it("explains an unavailable selection and switches back to Mika", async () => {
    writeStoredAssistantSelection(assistantStorageKey("ws-1", "req-1", "research_question"), {
      id: OFFLINE_ID,
      name: "离线助手",
    });
    renderHarness();
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("助手智能体运行时离线");
    });
    expect(screen.getByTestId("agent-id").textContent).toBe(OFFLINE_ID);

    fireEvent.click(screen.getByRole("button", { name: "切回 Mika" }));
    expect(screen.getByTestId("agent-id").textContent).toBe(MIKA_ID);
    expect(screen.getByText("Mika")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports a deleted or hidden selection and lets the user switch back", async () => {
    writeStoredAssistantSelection(assistantStorageKey("ws-1", "req-1", "research_question"), {
      id: "44444444-4444-4444-4444-444444444444",
      name: "已删除助手",
    });
    renderHarness();
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已停用、删除或当前成员不可见");
    });
    fireEvent.click(screen.getByRole("button", { name: "切回 Mika" }));
    expect(screen.getByTestId("agent-id").textContent).toBe(MIKA_ID);
  });

  it("shows a retryable load failure instead of failing the composer", async () => {
    mocks.request.mockRejectedValueOnce(new Error("network"));
    renderHarness();
    fireEvent.click(screen.getByRole("button", { name: "选择当前助手智能体" }));
    await waitFor(() => expect(screen.getByText("智能体列表加载失败")).toBeTruthy());
    mocks.request.mockResolvedValueOnce(agentsConfig());
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    expect(mocks.request).toHaveBeenCalledWith(ASSISTANT_AGENTS_ENDPOINT);
  });
});
