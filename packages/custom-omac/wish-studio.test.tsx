// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { OmacBridge } from "./bridge-client";
import type { WishBlueprint, WishPlanRequest, WishPlanResult } from "./model";
import { WishStudio } from "./wish-studio";

const baseTasks: WishBlueprint["tasks"] = [
  {
    id: "TASK-1",
    title: "实现控制台",
    role: "Worker",
    deps: [],
    acceptance: ["页面可用"],
  },
  {
    id: "TASK-2",
    title: "验证交付证据",
    role: "Reviewer",
    deps: ["TASK-1"],
    acceptance: ["证据完整"],
  },
];

function makeBlueprint(version: number, tasks = baseTasks): WishBlueprint {
  return {
    version,
    wish: "实现控制台",
    attachments: [],
    openQuestions: [],
    conflicts: [],
    tasks,
  };
}

function makeResult(
  request: WishPlanRequest,
  blueprint: WishBlueprint,
  reply: string,
): WishPlanResult {
  const previousIds = new Set((request.blueprint?.tasks ?? []).map((task) => task.id));
  const nextIds = new Set(blueprint.tasks.map((task) => task.id));
  return {
    blueprint,
    reply,
    planner: "model",
    changes: {
      added: blueprint.tasks.filter((task) => !previousIds.has(task.id)).map((task) => task.id),
      updated: [],
      removed: (request.blueprint?.tasks ?? [])
        .filter((task) => !nextIds.has(task.id))
        .map((task) => task.id),
    },
  };
}

function makeBridge(planWish: OmacBridge["planWish"]): OmacBridge {
  return {
    getState: vi.fn().mockResolvedValue({ contracts: [] }),
    getRepoFiles: vi.fn().mockResolvedValue([]),
    probeRepo: vi.fn().mockResolvedValue({
      terms: [],
      scannedFiles: 0,
      truncated: false,
      services: [],
      hits: [],
    }),
    ackRequirementChange: vi.fn(),
    planWish,
    dispatch: vi.fn(),
    injectHitl: vi.fn(),
    refresh: vi.fn(),
    uploadAttachment: vi.fn(),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
  };
}

function submitWish(text: string) {
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "生成任务蓝图" }));
}

function submitFeedback(text: string) {
  fireEvent.change(screen.getByLabelText("补充约束"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "发送并刷新任务蓝图" }));
}

afterEach(() => {
  cleanup();
});

describe("WishStudio multi-turn planning", () => {
  it("shows pending state and replaces the blueprint with the planned tasks", async () => {
    let resolvePlan: (value: WishPlanResult) => void = () => {};
    const planWish = vi.fn((_request: WishPlanRequest) => new Promise<WishPlanResult>((resolve) => {
      resolvePlan = resolve;
    }));
    render(<WishStudio bridge={makeBridge(planWish)} onDispatched={vi.fn()} />);

    submitWish("实现控制台");
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "正在刷新任务蓝图…");
    expect(screen.getByRole("button", { name: "正在刷新任务蓝图…" })).toHaveProperty("disabled", true);

    const planned = makeBlueprint(1, [
      { id: "TASK-1", title: "编排控制台页面", role: "Worker", deps: [], acceptance: ["页面可用"] },
      { id: "TASK-2", title: "独立评审交互", role: "Reviewer", deps: ["TASK-1"], acceptance: ["评审通过"] },
      { id: "TASK-3", title: "补充自动化测试", role: "Worker", deps: ["TASK-1"], acceptance: ["测试通过"] },
    ]);
    resolvePlan(makeResult(
      { blueprint: null, wish: "实现控制台", attachments: [], history: [] },
      planned,
      "已按三个工作切片刷新任务蓝图",
    ));

    expect(await screen.findByText(/已按三个工作切片刷新任务蓝图/)).toBeTruthy();
    expect(screen.getByLabelText("TASK-1 任务标题")).toHaveProperty("value", "编排控制台页面");
    expect(screen.getByRole("button", { name: "选择任务 TASK-3：补充自动化测试" })).toBeTruthy();
    expect(screen.getByText("草稿版本 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "发送并刷新任务蓝图" })).toBeTruthy();
  });

  it("keeps the previous blueprint on failure and retries the same request", async () => {
    const initial = makeBlueprint(1);
    const failedRequest: WishPlanRequest = {
      blueprint: initial,
      wish: "实现控制台",
      feedback: "弱网下最多重试 3 次",
      attachments: [],
      history: [
        { role: "user", content: "实现控制台" },
        { role: "assistant", content: "已生成初版蓝图" },
      ],
    };
    const planned = makeBlueprint(2, [
      ...baseTasks,
      {
        id: "TASK-3",
        title: "弱网下最多重试 3 次",
        role: "Worker",
        deps: ["TASK-1"],
        acceptance: ["弱网下最多重试 3 次"],
      },
    ]);
    const planWish = vi.fn()
      .mockResolvedValueOnce(makeResult(
        { blueprint: null, wish: "实现控制台", attachments: [], history: [] },
        initial,
        "已生成初版蓝图",
      ))
      .mockRejectedValueOnce(new Error("bridge offline"))
      .mockResolvedValueOnce(makeResult(failedRequest, planned, "已新增弱网重试任务"));
    render(<WishStudio bridge={makeBridge(planWish)} onDispatched={vi.fn()} />);

    submitWish("实现控制台");
    expect(await screen.findByText(/已生成初版蓝图/)).toBeTruthy();
    submitFeedback("弱网下最多重试 3 次");

    expect(await screen.findByText(/bridge offline/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选择任务 TASK-3：弱网下最多重试 3 次" })).toBeNull();
    expect(screen.getByText("草稿版本 1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试本轮拆解" }));
    expect(await screen.findByText(/已新增弱网重试任务/)).toBeTruthy();
    expect(planWish).toHaveBeenCalledTimes(3);
    expect(planWish.mock.calls[2]?.[0]).toEqual(planWish.mock.calls[1]?.[0]);
    expect(screen.getByRole("button", { name: "选择任务 TASK-3：弱网下最多重试 3 次" })).toBeTruthy();
    expect(screen.getByText("草稿版本 2")).toBeTruthy();
  });

  it("undoes the last applied turn and restores the previous blueprint and history", async () => {
    const initial = makeBlueprint(1);
    const planned = makeBlueprint(2, [
      ...baseTasks,
      {
        id: "TASK-3",
        title: "弱网重试",
        role: "Worker",
        deps: ["TASK-1"],
        acceptance: ["最多重试 3 次"],
      },
    ]);
    const planWish = vi.fn()
      .mockResolvedValueOnce(makeResult(
        { blueprint: null, wish: "实现控制台", attachments: [], history: [] },
        initial,
        "已生成初版蓝图",
      ))
      .mockResolvedValueOnce(makeResult(
        {
          blueprint: initial,
          wish: "实现控制台",
          feedback: "弱网重试",
          attachments: [],
          history: [
            { role: "user", content: "实现控制台" },
            { role: "assistant", content: "已生成初版蓝图" },
          ],
        },
        planned,
        "已新增弱网任务",
      ))
      .mockResolvedValueOnce(makeResult(
        { blueprint: initial, wish: "实现控制台", attachments: [], history: [] },
        planned,
        "已重新应用约束",
      ));
    render(<WishStudio bridge={makeBridge(planWish)} onDispatched={vi.fn()} />);

    submitWish("实现控制台");
    expect(await screen.findByText(/已生成初版蓝图/)).toBeTruthy();
    submitFeedback("弱网重试");
    expect(await screen.findByText(/已新增弱网任务/)).toBeTruthy();
    expect(screen.getByText("草稿版本 2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "撤销上一轮" }));
    expect(screen.getByText("已撤销上一轮，任务蓝图恢复到第 1 版，共 2 个任务。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选择任务 TASK-3：弱网重试" })).toBeNull();
    expect(screen.getByText("草稿版本 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤销上一轮" })).toBeTruthy();

    submitFeedback("弱网重试");
    expect(await screen.findByText(/已重新应用约束/)).toBeTruthy();
    expect(planWish.mock.calls[2]?.[0]).toMatchObject({
      blueprint: initial,
      wish: "实现控制台",
      feedback: "弱网重试",
      history: [
        { role: "user", content: "实现控制台" },
        { role: "assistant", content: "已生成初版蓝图" },
      ],
    });
  });

  it("dispatches a direct wish without a parent Epic or requirement context", async () => {
    const initial = makeBlueprint(1);
    const planWish = vi.fn().mockResolvedValue(makeResult(
      { blueprint: null, wish: "实现控制台", attachments: [], history: [] },
      initial,
      "已生成初版蓝图",
    ));
    const bridge = makeBridge(planWish);
    vi.mocked(bridge.dispatch).mockResolvedValue({
      contract: {
        id: "contract-1",
        version: 1,
        wish: "实现控制台",
        projectId: "p1",
        attachments: [],
        createdAt: 1,
        contractPath: "/tmp/contract.json",
        execution: "not_configured",
        sync: "disabled",
        tasks: [],
      },
    });
    const onDispatched = vi.fn();
    render(<WishStudio bridge={bridge} onDispatched={onDispatched} projectId="p1" />);

    submitWish("实现控制台");
    expect(await screen.findByText(/已生成初版蓝图/)).toBeTruthy();
    expect(planWish.mock.calls[0]?.[0]).not.toHaveProperty("requirementContext");

    fireEvent.click(screen.getByRole("button", { name: "锁定并真实派发" }));
    await vi.waitFor(() => expect(bridge.dispatch).toHaveBeenCalledTimes(1));
    const [blueprint, parentIssueId, projectId] = vi.mocked(bridge.dispatch).mock.calls[0]!;
    expect(blueprint.wish).toBe("实现控制台");
    expect(parentIssueId).toBeUndefined();
    expect(projectId).toBe("p1");
    expect(onDispatched).toHaveBeenCalledTimes(1);
  });

  it("blocks dispatch on unclear items, unblocks after resolution and sends the parent Epic", async () => {
    const blockedBlueprint: WishBlueprint = {
      ...makeBlueprint(1),
      openQuestions: [
        { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
      ],
      conflicts: [
        { id: "C-1", term: "订单", conflict: "与术语表冲突", blocking: true, resolution: "" },
      ],
    };
    const planWish = vi.fn().mockResolvedValue(makeResult(
      { blueprint: null, wish: "实现控制台", attachments: [], history: [] },
      blockedBlueprint,
      "已标出阻塞项",
    ));
    const bridge = makeBridge(planWish);
    render(<WishStudio bridge={bridge} onDispatched={vi.fn()} />);

    submitWish("实现控制台");
    expect(await screen.findByText(/已标出阻塞项/)).toBeTruthy();
    expect(screen.getByText("仍有阻塞项，无法派发")).toBeTruthy();
    expect(screen.getByText("Q-1：支付方式？")).toBeTruthy();
    expect(screen.getByText("C-1：订单 冲突尚未填写处理结论")).toBeTruthy();
    const chatLog = screen.getByRole("log");
    expect(within(chatLog).getByRole("region", { name: "待确认问题" })).toBeTruthy();
    expect(within(chatLog).getByLabelText("Q-1 默认假设")).toBeTruthy();
    expect(screen.getByRole("button", { name: "锁定并真实派发" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "锁定并真实派发" }));
    expect(bridge.dispatch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("C-1 处理结论"), { target: { value: "采用术语表定义" } });
    expect(screen.queryByText("C-1：订单 冲突尚未填写处理结论")).toBeNull();
    expect(screen.getByText("仍有阻塞项，无法派发")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Q-1 阻塞派发" }));
    expect(screen.queryByText("仍有阻塞项，无法派发")).toBeNull();
    expect(screen.getByRole("button", { name: "锁定并真实派发" })).toHaveProperty("disabled", false);

    fireEvent.change(screen.getByLabelText("父级 Epic（可选）"), { target: { value: " MUL-123 " } });
    fireEvent.click(screen.getByRole("button", { name: "锁定并真实派发" }));
    await vi.waitFor(() => expect(bridge.dispatch).toHaveBeenCalledTimes(1));
    const [dispatched, parentIssueId] = vi.mocked(bridge.dispatch).mock.calls[0]!;
    expect(parentIssueId).toBe("MUL-123");
    expect(dispatched.openQuestions[0]).toMatchObject({ id: "Q-1", blocking: false });
    expect(dispatched.conflicts[0]).toMatchObject({ id: "C-1", resolution: "采用术语表定义" });
  });
});
