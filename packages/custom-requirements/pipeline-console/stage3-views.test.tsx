// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import type { WorkflowLoadEnvelope, WorkflowStep } from "./workflow-definition";

const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
const WF_COPY = CONSOLE_COPY.workflowPage;
const AGENT_ID = "b7cf74dd-afb8-434f-82db-0afc77308232";
const MEMBER_ID = "30dc0192-201a-4ca2-8435-622c1fd8ae24";

const apiMock = vi.hoisted(() => ({
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: apiMock.request },
}));

function baseSteps(): WorkflowStep[] {
  return [
    {
      status_key: "todo",
      name: "待办",
      handler_type: "none",
      handler_id: "",
      instructions: "确认需求后进入方案设计。",
      next_status_key: "flow_design",
      back_status_key: "",
      confirm_before_advance: false,
      skippable: false,
      manual_gate: false,
    },
    {
      status_key: "flow_design",
      name: "方案设计",
      handler_type: "agent",
      handler_id: AGENT_ID,
      instructions: "输出方案设计。",
      next_status_key: "flow_review",
      back_status_key: "todo",
      confirm_before_advance: true,
      skippable: true,
      manual_gate: true,
    },
    {
      status_key: "flow_review",
      name: "人工审核",
      handler_type: "member",
      handler_id: MEMBER_ID,
      instructions: "人工审核交付物。",
      next_status_key: "done",
      back_status_key: "flow_design",
      confirm_before_advance: false,
      skippable: true,
      manual_gate: true,
    },
    {
      status_key: "done",
      name: "完成",
      handler_type: "none",
      handler_id: "",
      instructions: "",
      next_status_key: "",
      back_status_key: "",
      confirm_before_advance: false,
      skippable: false,
      manual_gate: false,
    },
  ];
}

function workflowEnvelope(overrides: Partial<WorkflowLoadEnvelope> = {}): WorkflowLoadEnvelope {
  const steps = baseSteps();
  return {
    available: true,
    repo: "",
    branch: "",
    revision: "rev-1",
    active_id: "wf-linear",
    workflows: [
      {
        id: "wf-linear",
        name: "线性研发流水线",
        description: "",
        project: "",
        project_id: "",
        version: "原生工作流",
        source: "workflow_api",
        editable: true,
        read_only_reason: null,
        steps,
        yaml: "",
      },
    ],
    ...overrides,
  };
}

let currentWorkflow = workflowEnvelope();

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <PipelineConsolePage initialDemo />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  currentWorkflow = workflowEnvelope();
  apiMock.request.mockReset();
  apiMock.request.mockImplementation(async (url: unknown, init?: unknown) => {
    const raw = String(url);
    if (raw.includes("/pipeline-console/snapshot")) return demoEnvelope;
    if (raw.includes("/pipeline-console/workflow")) {
      const method = (init as { method?: string } | undefined)?.method;
      if (method === "POST") {
        const body = JSON.parse(String((init as { body?: string }).body ?? "{}")) as {
          steps: WorkflowStep[];
        };
        const base = currentWorkflow.workflows[0]!;
        const updated = { ...base, steps: body.steps };
        return { ok: true, workflow: updated, revision: "rev-2" };
      }
      return currentWorkflow;
    }
    return { available: false, code: "unexpected", message: "unexpected url" };
  });
  window.history.replaceState(null, "", "/acme/cockpit/pipeline");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

async function openWorkflow() {
  renderPage();
  await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
  fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.navWorkflow) }));
  expect(await screen.findByRole("heading", { name: WF_COPY.title })).toBeTruthy();
}

describe("Stage 3 workflow definition page", () => {
  it("renders the step table, selection, step preview and validates edits before diff confirm", async () => {
    await openWorkflow();
    expect(screen.getAllByText("线性研发流水线").length).toBeGreaterThan(0);
    expect(screen.getByText(WF_COPY.handlerManual)).toBeTruthy();
    expect(screen.getAllByText(WF_COPY.handlerAuto).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText("方案设计"));
    expect(screen.getByRole("heading", { name: "工位 2 · 方案设计" })).toBeTruthy();

    const instructions = screen.getByLabelText(new RegExp(WF_COPY.fieldInstructions));
    fireEvent.change(instructions, { target: { value: "按新方案输出设计与契约。" } });
    expect(screen.getAllByText(WF_COPY.dirtyBadge).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("tab", { name: WF_COPY.tabYaml }));
    expect(screen.getByText(/按新方案输出设计与契约/)).toBeTruthy();

    const saveButtons = screen.getAllByRole("button", { name: new RegExp(WF_COPY.save) });
    fireEvent.click(saveButtons[0]!);
    expect(screen.getByRole("dialog", { name: WF_COPY.diffTitle })).toBeTruthy();
    expect(screen.getByText(WF_COPY.diffBefore)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: WF_COPY.diffConfirm }));

    await waitFor(() => {
      expect(screen.getByText(WF_COPY.saved("rev-2"))).toBeTruthy();
    });
    const post = apiMock.request.mock.calls.find((call) => {
      const init = call[1] as { method?: string } | undefined;
      return String(call[0]).includes("/pipeline-console/workflow") && init?.method === "POST";
    });
    expect(post).toBeTruthy();
    const payload = JSON.parse(String((post![1] as { body?: string }).body)) as {
      base_revision: string;
      workflow_id: string;
      steps: WorkflowStep[];
    };
    expect(payload.base_revision).toBe("rev-1");
    expect(payload.workflow_id).toBe("wf-linear");
    expect(payload.steps.find((step) => step.status_key === "flow_design")?.instructions).toBe(
      "按新方案输出设计与契约。",
    );
  });

  it("blocks saving when a handler id or status reference is invalid", async () => {
    await openWorkflow();
    fireEvent.click(screen.getByText("方案设计"));
    const handlerId = screen.getByLabelText(WF_COPY.fieldHandlerId);
    fireEvent.change(handlerId, { target: { value: "not-a-uuid" } });
    expect(screen.getAllByText(/负责人 ID 必须是有效的 UUID/).length).toBeGreaterThan(0);
    const saveButtons = screen.getAllByRole("button", { name: new RegExp(WF_COPY.save) });
    for (const button of saveButtons) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("shows an explicit read-only reason instead of pretending edits can be saved", async () => {
    currentWorkflow = workflowEnvelope({
      workflows: [
        {
          ...workflowEnvelope().workflows[0]!,
          editable: false,
          source: "demo",
          read_only_reason: "演示数据模式：仅预览",
        },
      ],
    });
    await openWorkflow();
    expect(screen.getByText(/只读原因：演示数据模式/)).toBeTruthy();
    const instructions = screen.getByLabelText(new RegExp(WF_COPY.fieldInstructions));
    expect((instructions as HTMLTextAreaElement).disabled).toBe(true);
  });
});
