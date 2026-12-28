// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkflowView } from "./workflow-view";
import type { WorkflowLoadEnvelope, WorkflowStep } from "./workflow-definition";

const apiMock = vi.hoisted(() => ({
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: apiMock.request },
}));

function makeSteps(keys: readonly [string, string][]): WorkflowStep[] {
  return keys.map(([statusKey, name], index) => ({
    status_key: statusKey,
    name,
    handler_type: "none",
    handler_id: "",
    instructions: `step-${index}`,
    next_status_key: "",
    back_status_key: "",
    confirm_before_advance: false,
    skippable: false,
    manual_gate: false,
  }));
}

const DEFAULT_KEYS: readonly [string, string][] = [
  ["backlog", "待办池"],
  ["todo", "待办"],
  ["in_progress", "进行中"],
  ["in_review", "评审中"],
  ["blocked", "阻塞"],
  ["done", "完成"],
  ["cancelled", "已取消"],
];

const LINEAR_KEYS: readonly [string, string][] = [
  ["backlog", "待办池"],
  ["todo", "待办"],
  ["flow_design", "方案设计"],
  ["flow_design_review", "方案确认"],
  ["flow_dev", "开发中"],
  ["flow_self_review", "AI 代码自审"],
  ["stage_4", "业务验证"],
  ["flow_review", "人工验收"],
  ["flow_merge", "待合并"],
  ["flow_blocked", "阻塞/需介入"],
  ["done", "完成"],
  ["cancelled", "已取消"],
];

function dualWorkflowEnvelope(): WorkflowLoadEnvelope {
  return {
    available: true,
    repo: "",
    branch: "",
    revision: "rev-1",
    active_id: "wf-linear",
    workflows: [
      {
        id: "wf-default",
        name: "Default",
        description: "默认工作流",
        project: "流水线定制、流水线测试",
        project_id: "proj-a",
        version: "原生工作流",
        source: "workflow_api",
        editable: true,
        read_only_reason: null,
        steps: makeSteps(DEFAULT_KEYS),
        yaml: "",
      },
      {
        id: "wf-linear",
        name: "线性研发流水线",
        description: "线性研发流水线",
        project: "线性研发流水线",
        project_id: "proj-linear",
        version: "原生工作流",
        source: "workflow_api",
        editable: true,
        read_only_reason: null,
        steps: makeSteps(LINEAR_KEYS),
        yaml: "",
      },
    ],
  };
}

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkflowView demo={false} />
    </QueryClientProvider>,
  );
}

function boundProjectTexts(): string[] {
  return Array.from(document.querySelectorAll("b")).map((el) => el.textContent ?? "");
}

beforeEach(() => {
  apiMock.request.mockReset();
  apiMock.request.mockResolvedValue(dualWorkflowEnvelope());
});

afterEach(() => {
  cleanup();
});

describe("WorkflowView bound project display", () => {
  it("opens the active linear pipeline with 12 stations and shows its bound project", async () => {
    renderView();
    expect(await screen.findByRole("tab", { name: /线性研发流水线/ })).toBeTruthy();

    expect(boundProjectTexts()).toContain("线性研发流水线");
    // header row + 12 linear stations
    expect(screen.getAllByRole("row")).toHaveLength(13);
    expect(screen.getByText("方案设计")).toBeTruthy();
    expect(screen.queryByText("评审中")).toBeNull();

    const defaultTab = screen.getByRole("tab", { name: /Default/ });
    const linearTab = screen.getByRole("tab", { name: /线性研发流水线/ });
    expect(within(defaultTab).getByText("流水线定制、流水线测试")).toBeTruthy();
    expect(within(linearTab).getByTitle("线性研发流水线")).toBeTruthy();
  });

  it("switches to Default and shows its bound projects and 7 stations", async () => {
    renderView();
    const defaultTab = await screen.findByRole("tab", { name: /Default/ });
    fireEvent.click(defaultTab);

    await waitFor(() => {
      expect(boundProjectTexts()).toContain("流水线定制、流水线测试");
    });
    // header row + 7 default stations
    expect(screen.getAllByRole("row")).toHaveLength(8);
    expect(screen.getByText("评审中")).toBeTruthy();
    expect(screen.queryByText("方案设计")).toBeNull();
  });
});
