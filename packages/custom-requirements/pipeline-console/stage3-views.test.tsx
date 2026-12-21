// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console/git";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import { DEFAULT_SETTINGS_CONFIG, type SettingsEnvelopeAvailable } from "./settings-model";
import type { WorkflowLoadEnvelope, WorkflowStep } from "./workflow-definition";

const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
const WF_COPY = CONSOLE_COPY.workflowPage;
const SET_COPY = CONSOLE_COPY.settingsPage;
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
      evidence_required: [],
      evidence_format: "无需证据。",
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
      manual_gate: false,
      evidence_required: ["implementation"],
      evidence_format: "implementation 证据。",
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
      evidence_required: ["review", "gate"],
      evidence_format: "人工评审评论。",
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
      evidence_required: [],
      evidence_format: "",
    },
  ];
}

function workflowEnvelope(overrides: Partial<WorkflowLoadEnvelope> = {}): WorkflowLoadEnvelope {
  const steps = baseSteps();
  return {
    available: true,
    repo: "ps-harness-platform",
    branch: "pipeline/state",
    revision: "rev-1",
    active_id: "wf-linear",
    workflows: [
      {
        id: "wf-linear",
        name: "线性研发流水线",
        description: "",
        project: "线性研发流水线",
        project_id: "project-1",
        version: "声明式 v1",
        source: "state_branch",
        editable: true,
        read_only_reason: null,
        steps,
        yaml: "statuses: {}",
      },
    ],
    ...overrides,
  };
}

function settingsEnvelope(
  overrides: Partial<SettingsEnvelopeAvailable> = {},
): SettingsEnvelopeAvailable {
  return {
    available: true,
    repo: "ps-harness-platform",
    path: ".pipeline/config.yaml",
    exists: true,
    config: {
      ...DEFAULT_SETTINGS_CONFIG,
      project: "流水线定制",
      workflow: "线性研发流水线",
      max_parallel: 2,
      max_retries: 2,
      merge_strategy: "squash",
    },
    yaml: "max_parallel: 2\n",
    editable: true,
    read_only_reason: null,
    saved_at: "2026-12-20T12:00:00.000Z",
    ...overrides,
  };
}

let currentWorkflow = workflowEnvelope();
let currentSettings = settingsEnvelope();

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
  currentSettings = settingsEnvelope();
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
    if (raw.includes("/pipeline-console/config")) {
      const method = (init as { method?: string } | undefined)?.method;
      if (method === "PUT") {
        const body = JSON.parse(String((init as { body?: string }).body ?? "{}")) as {
          config: SettingsEnvelopeAvailable["config"];
        };
        return {
          ok: true,
          config: body.config,
          yaml: "max_parallel: 4\n",
          saved_at: "2026-12-20T12:05:00.000Z",
        };
      }
      return currentSettings;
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

async function openSettings() {
  renderPage();
  await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
  fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.navSettings) }));
  expect(await screen.findByRole("heading", { name: SET_COPY.title })).toBeTruthy();
}

describe("Stage 3 workflow definition page", () => {
  it("renders the step table, selection, YAML preview and validates edits before diff confirm", async () => {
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
      expect(screen.getByText(/已保存到 pipeline\/workflow\.yaml/)).toBeTruthy();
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

describe("Stage 3 settings page", () => {
  it("reads config, rejects illegal values, confirms diff and saves", async () => {
    await openSettings();
    const maxParallel = screen.getByLabelText(SET_COPY.maxParallel) as HTMLInputElement;
    expect(maxParallel.value).toBe("2");
    const merge = screen.getByLabelText(SET_COPY.mergeStrategy) as HTMLSelectElement;
    expect(merge.value).toBe("squash");

    fireEvent.change(maxParallel, { target: { value: "0" } });
    expect(screen.getByText(/max_parallel 必须在 1–64 之间/)).toBeTruthy();
    expect(screen.getByText(SET_COPY.validationFailed)).toBeTruthy();
    const saveButton = screen.getByRole("button", { name: new RegExp(SET_COPY.save) });
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(maxParallel, { target: { value: "4" } });
    fireEvent.change(merge, { target: { value: "rebase" } });
    expect(screen.getByText(SET_COPY.saveBarDirty(2))).toBeTruthy();
    expect(screen.getAllByText(/合并策略/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(SET_COPY.save) }));
    expect(screen.getByRole("dialog", { name: SET_COPY.diffTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SET_COPY.diffConfirm }));

    await waitFor(() => {
      expect(screen.getByText(SET_COPY.saved)).toBeTruthy();
    });
    const put = apiMock.request.mock.calls.find((call) => {
      const init = call[1] as { method?: string } | undefined;
      return String(call[0]).includes("/pipeline-console/config") && init?.method === "PUT";
    });
    expect(put).toBeTruthy();
    const payload = JSON.parse(String((put![1] as { body?: string }).body)) as {
      config: SettingsEnvelopeAvailable["config"];
    };
    expect(payload.config.max_parallel).toBe(4);
    expect(payload.config.merge_strategy).toBe("rebase");
    expect(payload.config.gate.rules.independent_review).toBe(true);
    expect(payload.config.gate.rules.evidence_chain).toBe(true);
  });

  it("degrades to read-only with a reason when the role is not permitted", async () => {
    currentSettings = settingsEnvelope({
      editable: false,
      read_only_reason: "当前工作区角色为 member，仅 owner / admin 可修改流水线配置",
    });
    await openSettings();
    expect(screen.getByText(/只读原因：当前工作区角色为 member/)).toBeTruthy();
    const maxParallel = screen.getByLabelText(SET_COPY.maxParallel) as HTMLInputElement;
    expect(maxParallel.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: new RegExp(SET_COPY.save) })).toBeNull();
  });

  it("shows locked gate rules as checked and disabled", async () => {
    await openSettings();
    const locked = [
      screen.getByLabelText(new RegExp("强制独立评审")) as HTMLInputElement,
      screen.getByLabelText(new RegExp("证据只追加不可改写")) as HTMLInputElement,
    ];
    for (const checkbox of locked) {
      expect(checkbox.checked).toBe(true);
      expect(checkbox.disabled).toBe(true);
    }
  });
});
