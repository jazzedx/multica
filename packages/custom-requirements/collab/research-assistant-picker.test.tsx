// @vitest-environment jsdom

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: (...args: unknown[]) => mocks.request(...args) },
}));

vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

import { useAssistantAgent } from "../cockpit/assistant-picker";
import {
  ASSISTANT_AGENTS_ENDPOINT,
  assistantStorageKey,
  writeStoredAssistantSelection,
} from "../cockpit/assistant-picker-model";
import { askWorkbenchAssistant } from "./assistant";
import { ChatPanel } from "./side-panel";
import { createDefaultFlow } from "./template";
import { withAssistantAgent, runWorkbenchEffect, type WorkbenchPorts } from "./workbench-effects";
import { initialWorkbenchState, workbenchReducer, type WorkbenchAction } from "./workbench-state";

const WS_ID = "ws-1";
const ISSUE_ID = "issue-1";
const MIKA_ID = "11111111-1111-1111-1111-111111111111";
const EXPERT_ID = "22222222-2222-2222-2222-222222222222";
const OFFLINE_ID = "33333333-3333-3333-3333-333333333333";

function agentsConfig() {
  return {
    defaultAgentKey: "mika",
    defaultAgentId: MIKA_ID,
    defaultAgentName: "Mika",
    defaultAvailable: true,
    assistants: [
      {
        kind: "research_question",
        agentId: MIKA_ID,
        agentName: "Mika",
        source: "default",
        available: true,
      },
    ],
    agents: [
      { id: MIKA_ID, name: "Mika", description: "内置默认智能体", runtimeStatus: "online", available: true },
      { id: EXPERT_ID, name: "调研专家", description: "擅长行业调研", runtimeStatus: "online", available: true },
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

interface RequestBody {
  issueId: string;
  stageId: string;
  message: string;
  agentId?: string;
}

const CONFIG = createDefaultFlow();

/**
 * Mirrors how the workbench session wires the research question assistant:
 * the selection hook is mounted per (workspace, issue, kind), the agent id is
 * read through a ref by the assistant port, and the picker is rendered in the
 * ChatPanel composer.
 */
function ResearchAssistantHarness({
  issueId,
  posted,
}: {
  issueId: string;
  posted: string[];
}) {
  const assistant = useAssistantAgent({
    wsId: WS_ID,
    requirementKey: issueId,
    kind: "research_question",
    compact: true,
  });
  const agentIdRef = useRef<string | null>(assistant.agentId);
  agentIdRef.current = assistant.agentId;

  const [state, setState] = useState(() =>
    initialWorkbenchState({
      config: CONFIG,
      position: { currentStep: "research", approvedGates: [] },
      rootIssueId: issueId,
      rootIssueKey: "MULT-229",
    }),
  );
  const latest = useRef(state);
  latest.current = state;

  const ports = useMemo<WorkbenchPorts>(
    () => ({
      adapter: {
        dispatch: vi.fn(),
        reconcile: vi.fn(),
        enterStep: vi.fn(),
        acceptStep: vi.fn(),
        recordReturn: vi.fn(),
      } as unknown as WorkbenchPorts["adapter"],
      rootIssueId: issueId,
      post: async (input) => {
        posted.push(input.content);
      },
      askAssistant: withAssistantAgent(askWorkbenchAssistant, () => agentIdRef.current),
      uploadMaterial: async () => ({ id: "", title: "", href: "" }),
      rework: () => null,
      saveHandler: async () => {},
      instructions: () => ({}),
      config: () => CONFIG,
      position: () => ({ currentStep: "research", approvedGates: [] }),
      artifacts: () => [],
    }),
    [issueId, posted],
  );

  const send = useCallback(
    (action: WorkbenchAction) => {
      const next = workbenchReducer(latest.current, action);
      latest.current = next.state;
      setState(next.state);
      for (const effect of next.effects) void runWorkbenchEffect(effect, ports, send);
    },
    [ports],
  );

  return (
    <ChatPanel
      state={state}
      comments={[]}
      dispatch={send}
      heading="调研追问助手"
      assistantPicker={assistant.picker}
    />
  );
}

let bodies: RequestBody[] = [];
let reply: unknown = { available: true, reply: "访谈里最痛的是对账。" };

function installRequestMock() {
  mocks.request.mockImplementation((path: unknown, init?: { body?: string }) => {
    if (path === ASSISTANT_AGENTS_ENDPOINT) return Promise.resolve(agentsConfig());
    if (path === "/api/workbench/assistant") {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as RequestBody);
      return Promise.resolve(reply);
    }
    return Promise.resolve(null);
  });
}

async function sendQuestion(text: string) {
  const box = screen.getByLabelText("协同对话");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
}

beforeEach(() => {
  window.localStorage.clear();
  bodies = [];
  reply = { available: true, reply: "访谈里最痛的是对账。" };
  mocks.request.mockReset();
  installRequestMock();
});

afterEach(() => {
  cleanup();
});

describe("调研追问助手智能体选择器", () => {
  it("默认 Mika，展开可见运行时状态，未选择时不传 agentId", async () => {
    render(<ResearchAssistantHarness issueId={ISSUE_ID} posted={[]} />);
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "选择当前助手智能体" }));
    const listbox = await screen.findByRole("listbox", { name: "可选智能体" });
    expect(listbox.textContent).toContain("调研专家");
    expect(listbox.textContent).toContain("运行时在线");
    expect(listbox.textContent).toContain("离线助手");
    expect(listbox.textContent).toContain("不可用：助手智能体运行时离线");
    expect((screen.getByRole("option", { name: /离线助手/ }) as HTMLButtonElement).disabled).toBe(true);
    // Close the list before typing into the composer.
    fireEvent.click(screen.getByRole("button", { name: "选择当前助手智能体" }));

    const posted: string[] = [];
    cleanup();
    render(<ResearchAssistantHarness issueId={ISSUE_ID} posted={posted} />);
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());
    await sendQuestion("现在最痛的是什么？");
    expect(bodies[0]).toEqual({
      issueId: ISSUE_ID,
      stageId: "research",
      message: "现在最痛的是什么？",
    });
    expect("agentId" in (bodies[0] ?? {})).toBe(false);
  });

  it("选择后请求携带 agentId，刷新保持且不同需求互不影响", async () => {
    const posted: string[] = [];
    const first = render(<ResearchAssistantHarness issueId={ISSUE_ID} posted={posted} />);
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "选择当前助手智能体" }));
    fireEvent.click(await screen.findByRole("option", { name: /调研专家/ }));
    await waitFor(() => expect(screen.getByText("调研专家")).toBeTruthy());
    expect(window.localStorage.getItem(assistantStorageKey(WS_ID, ISSUE_ID, "research_question"))).toContain(
      EXPERT_ID,
    );

    await sendQuestion("第二轮追问");
    expect(bodies.at(-1)).toMatchObject({ issueId: ISSUE_ID, agentId: EXPERT_ID });
    await waitFor(() => expect(posted).toHaveLength(2));

    first.unmount();
    bodies = [];
    render(<ResearchAssistantHarness issueId={ISSUE_ID} posted={posted} />);
    await waitFor(() => expect(screen.getByText("调研专家")).toBeTruthy());
    await sendQuestion("刷新后的追问");
    expect(bodies.at(-1)).toMatchObject({ issueId: ISSUE_ID, agentId: EXPERT_ID });

    cleanup();
    bodies = [];
    render(<ResearchAssistantHarness issueId="issue-2" posted={posted} />);
    await waitFor(() => expect(screen.getByText("Mika")).toBeTruthy());
    await sendQuestion("另一个需求的追问");
    expect(bodies.at(-1)?.issueId).toBe("issue-2");
    expect("agentId" in (bodies.at(-1) ?? {})).toBe(false);
  });

  it("所选智能体不可用时显示原因，请求沿用降级留痕且可切回 Mika", async () => {
    writeStoredAssistantSelection(assistantStorageKey(WS_ID, ISSUE_ID, "research_question"), {
      id: OFFLINE_ID,
      name: "离线助手",
    });
    reply = { available: false, reason: "助手智能体运行时离线" };
    const posted: string[] = [];
    render(<ResearchAssistantHarness issueId={ISSUE_ID} posted={posted} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("当前智能体不可用：助手智能体运行时离线");
    });
    expect(screen.getByRole("button", { name: "切回 Mika" })).toBeTruthy();

    await sendQuestion("离线时还能回答吗？");
    expect(bodies.at(-1)).toMatchObject({ issueId: ISSUE_ID, agentId: OFFLINE_ID });
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toContain("离线时还能回答吗？");
    await waitFor(() => {
      expect(screen.getByText(/助手暂时不可用：助手智能体运行时离线/)).toBeTruthy();
    });
    expect(screen.queryByText("正在思考…")).toBeNull();
    expect(screen.getByRole("button", { name: "发送" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "切回 Mika" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByText("Mika")).toBeTruthy();

    reply = { available: true, reply: "已切回 Mika。" };
    bodies = [];
    await sendQuestion("切回后的追问");
    expect(bodies.at(-1)).toMatchObject({ issueId: ISSUE_ID, agentId: MIKA_ID });
  });

  it("所选智能体被删除时给出不可用原因并提供切回入口", async () => {
    writeStoredAssistantSelection(assistantStorageKey(WS_ID, ISSUE_ID, "research_question"), {
      id: "44444444-4444-4444-4444-444444444444",
      name: "已删除助手",
    });
    render(<ResearchAssistantHarness issueId={ISSUE_ID} posted={[]} />);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已停用、删除或当前成员不可见");
    });
    fireEvent.click(screen.getByRole("button", { name: "切回 Mika" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
