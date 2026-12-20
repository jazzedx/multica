// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  DEFAULT_AGENT_LABEL,
  agentOptionLabel,
  bindingLabel,
  groupAssistantConfig,
  parseAssistantConfig,
  type AssistantConfig,
} from "./assistant-config-model";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (path: string, init?: { method?: string; body?: string }) => mocks.request(path, init),
  },
}));

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useRequiredWorkspaceSlug: () => "acme" };
});

vi.mock("@multica/views/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/views/navigation")>();
  return {
    ...actual,
    useOptionalNavigation: () => ({
      push: mocks.push,
      replace: vi.fn(),
      pathname: "/acme/cockpit/assistants",
      searchParams: new URLSearchParams(),
      hash: "",
    }),
  };
});

vi.mock("@multica/views/layout/page-header", () => ({
  PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>,
}));

import { ASSISTANT_CONFIG_ENDPOINT, CockpitAssistantConfigPage } from "./assistant-config";

function baseConfig(overrides: Partial<AssistantConfig> = {}): AssistantConfig {
  return {
    defaultAgentKey: "mika",
    canEdit: true,
    assistants: [
      {
        kind: "research_question",
        group: "research",
        groupLabel: "调研工作台",
        name: "调研问答助手",
        description: "回答问题",
        agentId: null,
        agentName: "Mika",
        source: "default",
        available: true,
        reason: null,
        retryable: false,
      },
      {
        kind: "gap_scan",
        group: "research",
        groupLabel: "调研工作台",
        name: "主动追问 / 缺口扫描",
        description: "扫描缺口",
        agentId: "agent-research",
        agentName: "调研专家",
        source: "configured",
        available: true,
        reason: null,
        retryable: false,
      },
    ],
    agents: [
      { id: "agent-mika", name: "Mika", description: null, runtimeStatus: "online", available: true, reason: null },
      { id: "agent-research", name: "调研专家", description: null, runtimeStatus: "online", available: true, reason: null },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  mocks.request.mockReset();
  mocks.push.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("assistant config model", () => {
  it("parses the server config and groups assistants by workbench", () => {
    const parsed = parseAssistantConfig(baseConfig());
    expect(parsed).not.toBeNull();
    const assistants = parsed!.assistants;
    const agents = parsed!.agents;
    expect(assistants).toHaveLength(2);
    const groups = groupAssistantConfig(assistants);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.groupLabel).toBe("调研工作台");
    expect(bindingLabel(assistants[0]!)).toBe(DEFAULT_AGENT_LABEL);
    expect(bindingLabel(assistants[1]!)).toBe("调研专家");
    expect(agentOptionLabel(agents[0]!)).toBe("Mika（运行时在线）");
    expect(agentOptionLabel({ ...agents[0]!, available: false, runtimeStatus: "offline" })).toContain(
      "运行时不可用",
    );
  });

  it("rejects malformed payloads", () => {
    expect(parseAssistantConfig(null)).toBeNull();
    expect(parseAssistantConfig({ agents: [] })).toBeNull();
  });
});

describe("CockpitAssistantConfigPage", () => {
  it("saves a per-kind binding and clears it back to the default Mika", async () => {
    let config = baseConfig({
      assistants: baseConfig().assistants.map((item) =>
        item.kind === "gap_scan"
          ? { ...item, agentId: null, agentName: "Mika", source: "default" as const }
          : item,
      ),
    });
    mocks.request.mockImplementation(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(init.body ?? "{}") as { kind: string; agentId: string };
        config = baseConfig({
          assistants: config.assistants.map((item) =>
            item.kind === body.kind
              ? body.agentId
                ? {
                    ...item,
                    agentId: body.agentId,
                    agentName: "调研专家",
                    source: "configured" as const,
                  }
                : { ...item, agentId: null, agentName: "Mika", source: "default" as const }
              : item,
          ),
        });
      }
      return config;
    });

    render(<CockpitAssistantConfigPage />);
    const gapRow = await screen.findByText("主动追问 / 缺口扫描");
    const row = gapRow.closest("[data-assistant-kind]") as HTMLElement;
    const select = within(row).getByRole("combobox") as HTMLSelectElement;
    expect(within(row).getAllByText(DEFAULT_AGENT_LABEL).length).toBeGreaterThan(0);
    fireEvent.change(select, { target: { value: "agent-research" } });
    fireEvent.click(within(row).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(ASSISTANT_CONFIG_ENDPOINT, {
        method: "PUT",
        body: JSON.stringify({ kind: "gap_scan", agentId: "agent-research" }),
      });
    });
    await waitFor(() => {
      expect(within(row).getByText("调研专家")).toBeTruthy();
      expect(within(row).getByRole("button", { name: "恢复默认 Mika" })).toBeTruthy();
    });

    fireEvent.click(within(row).getByRole("button", { name: "恢复默认 Mika" }));
    await waitFor(() => {
      expect(mocks.request).toHaveBeenLastCalledWith(ASSISTANT_CONFIG_ENDPOINT, {
        method: "PUT",
        body: JSON.stringify({ kind: "gap_scan", agentId: "" }),
      });
    });
    await waitFor(() => {
      expect(within(row).getAllByText(DEFAULT_AGENT_LABEL).length).toBeGreaterThan(0);
    });
  });

  it("shows abnormal binding status and keeps members read-only", async () => {
    const config = baseConfig({
      canEdit: false,
      assistants: baseConfig().assistants.map((item) =>
        item.kind === "gap_scan"
          ? { ...item, available: false, reason: "助手智能体运行时离线", retryable: true }
          : item,
      ),
    });
    mocks.request.mockResolvedValue(config);

    render(<CockpitAssistantConfigPage />);
    const row = (await screen.findByText("主动追问 / 缺口扫描")).closest(
      "[data-assistant-kind]",
    ) as HTMLElement;
    expect(within(row).getByText(/助手智能体运行时离线/)).toBeTruthy();
    expect((within(row).getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
    expect(within(row).queryByRole("button", { name: "保存" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "恢复默认 Mika" })).toBeNull();
    expect(screen.getByText(/仅工作区管理员或拥有者可修改/)).toBeTruthy();
  });

  it("navigates back to the cockpit shell", async () => {
    mocks.request.mockResolvedValue(baseConfig());
    render(<CockpitAssistantConfigPage />);
    fireEvent.click(await screen.findByRole("button", { name: "返回工作台" }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/cockpit");
  });
});
