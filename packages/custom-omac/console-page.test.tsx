// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BridgeSocketStatus, OmacBridge } from "./bridge-client";
import {
  applyLocalBlueprintFeedback,
  createDraftBlueprint,
  finalizeWishPlan,
  type ContractRecord,
  type WishPlanRequest,
  type WishPlanResult,
} from "./model";
import { OMAC_COPY } from "./copy";
import { OmacConsolePage } from "./console-page";

function localPlan(request: WishPlanRequest): WishPlanResult {
  const blueprint = request.blueprint
    ? applyLocalBlueprintFeedback(request.blueprint, request.feedback ?? "")
    : createDraftBlueprint(request.wish, request.attachments);
  return finalizeWishPlan(request, { blueprint, reply: "已刷新任务蓝图" }, "local");
}

const contract: ContractRecord = {
  id: "contract-1",
  version: 1,
  wish: "实现控制台",
  attachments: [],
  createdAt: 1,
  contractPath: "/tmp/contract-1.md",
  execution: "not_configured",
  sync: "synced",
  tasks: [{
    id: "TASK-1",
    title: "实现控制台",
    role: "Worker",
    deps: [],
    stage: "exec",
    issueId: "issue-1",
    issueIdentifier: "MUL-123",
    acceptance: [{ text: "页面可用", status: "passed", evidence: "Vitest 通过" }],
    logs: [{ ts: 1, level: "info", line: "runner started" }],
  }, {
    id: "TASK-2",
    title: "验证交付结果",
    role: "Reviewer",
    deps: ["TASK-1"],
    stage: "review",
    issueId: "issue-2",
    issueIdentifier: "MUL-124",
    acceptance: [{ text: "证据完整", status: "pending" }],
    logs: [],
  }],
};

function makeBridge(overrides: Partial<OmacBridge> = {}): OmacBridge {
  return {
    getState: vi.fn().mockResolvedValue({ contracts: [] }),
    getRepoFiles: vi.fn().mockResolvedValue(["src/app.ts"]),
    probeRepo: vi.fn().mockResolvedValue({
      terms: [],
      scannedFiles: 0,
      truncated: false,
      services: [],
      hits: [],
    }),
    ackRequirementChange: vi.fn(),
    planWish: vi.fn(async (request: WishPlanRequest) => localPlan(request)),
    dispatch: vi.fn().mockResolvedValue({ contract }),
    injectHitl: vi.fn().mockResolvedValue({ ok: true }),
    refresh: vi.fn().mockResolvedValue({ contracts: [contract] }),
    uploadAttachment: vi.fn(),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
    ...overrides,
  };
}

function createDraft() {
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "实现控制台" } });
  fireEvent.click(screen.getByRole("button", { name: "生成任务蓝图" }));
}

afterEach(() => {
  cleanup();
});

describe("OmacConsolePage", () => {
  it("refreshes the blueprint on each plan turn without dispatching", async () => {
    const bridge = makeBridge();
    render(<OmacConsolePage bridge={bridge} />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalledTimes(1));

    expect(screen.getByText(/每轮输入都会请求 Bridge 刷新任务蓝图/)).toBeTruthy();
    createDraft();
    expect(await screen.findByText(/已刷新任务蓝图/)).toBeTruthy();
    expect(screen.getByText("未配置拆解模型，当前使用本地规则拆解草稿。")).toBeTruthy();
    expect(screen.getByLabelText("TASK-1 任务标题")).toHaveProperty("value", "实现控制台");
    expect(bridge.dispatch).not.toHaveBeenCalled();
    expect(vi.mocked(bridge.planWish).mock.calls[0]?.[0]).toMatchObject({
      blueprint: null,
      wish: "实现控制台",
      attachments: [],
      history: [],
    });

    fireEvent.change(screen.getByLabelText("补充约束"), { target: { value: "必须保留键盘焦点" } });
    fireEvent.click(screen.getByRole("button", { name: "发送并刷新任务蓝图" }));

    expect(await screen.findByText(/新增 TASK-3/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "选择任务 TASK-3：落实约束：必须保留键盘焦点" })).toBeTruthy();
    expect(screen.getByText("草稿版本 2")).toBeTruthy();
    expect(vi.mocked(bridge.planWish).mock.calls[1]?.[0]).toMatchObject({
      feedback: "必须保留键盘焦点",
      history: [
        { role: "user", content: "实现控制台" },
        { role: "assistant", content: "已刷新任务蓝图" },
      ],
    });
    expect(bridge.dispatch).not.toHaveBeenCalled();
  });

  it("validates the edited blueprint before dispatch and keeps a failed draft editable", async () => {
    const bridge = makeBridge({ dispatch: vi.fn().mockRejectedValue(new Error("bridge offline")) });
    render(<OmacConsolePage bridge={bridge} />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalled());
    createDraft();
    await screen.findByLabelText("TASK-1 任务标题");

    fireEvent.change(screen.getByLabelText("TASK-1 任务标题"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "锁定并真实派发" }));
    expect(await screen.findByText(/蓝图校验失败/)).toBeTruthy();
    expect(bridge.dispatch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("TASK-1 任务标题"), { target: { value: "实现控制台" } });
    fireEvent.click(screen.getByRole("button", { name: "锁定并真实派发" }));
    expect(await screen.findByText("派发失败，草稿仍可继续编辑。 bridge offline")).toBeTruthy();
    expect(bridge.dispatch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "锁定并真实派发" })).toHaveProperty("disabled", false);
  });

  it("shows the real not-configured result, five stages and task evidence after dispatch", async () => {
    const bridge = makeBridge();
    render(<OmacConsolePage bridge={bridge} />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalled());
    createDraft();
    await screen.findByLabelText("TASK-1 任务标题");
    fireEvent.click(screen.getByRole("button", { name: "锁定并真实派发" }));

    expect(await screen.findByText("OMAC 未配置：合同已保存，但执行器没有启动。")).toBeTruthy();
    expect(bridge.dispatch).toHaveBeenCalledTimes(1);
    for (const stage of ["规格与设计", "就绪 / 排队", "执行中", "证据与评审", "合并与验收"]) {
      expect(screen.getByRole("heading", { name: stage })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: "打开 TASK-1：实现控制台" }));
    expect(await screen.findByText("Vitest 通过")).toBeTruthy();
    expect(screen.getByText("runner started")).toBeTruthy();
    expect(screen.getAllByText("MUL-123").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "刷新 Multica 状态" }));
    await waitFor(() => expect(bridge.refresh).toHaveBeenCalledWith("contract-1"));

    fireEvent.change(screen.getByLabelText("发送给执行任务的指令"), { target: { value: "请补充验证证据" } });
    fireEvent.click(screen.getByRole("button", { name: "注入人工指令" }));
    await waitFor(() => expect(bridge.injectHitl).toHaveBeenCalledWith("contract-1", "TASK-1", "请补充验证证据"));
    expect(await screen.findByText("人工指令已由 Bridge 接收。")).toBeTruthy();
  });

  it("resets the HITL draft when switching between task details", async () => {
    const bridge = makeBridge({ getState: vi.fn().mockResolvedValue({ contracts: [contract] }) });
    render(<OmacConsolePage bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "五阶段看板" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开 TASK-1：实现控制台" }));
    fireEvent.change(screen.getByLabelText("发送给执行任务的指令"), {
      target: { value: "只属于 TASK-1 的草稿" },
    });

    fireEvent.click(screen.getByRole("button", { name: "打开 TASK-2：验证交付结果" }));

    expect(screen.getByLabelText("发送给执行任务的指令")).toHaveProperty("value", "");
    expect(bridge.injectHitl).not.toHaveBeenCalled();
  });

  it("disambiguates duplicate task IDs from separate dispatch rounds", async () => {
    const secondRound: ContractRecord = {
      ...contract,
      id: "contract-2",
      createdAt: 2,
      tasks: [
        { ...contract.tasks[0]!, id: "TASK-1", title: "盘点菜单挂载", issueIdentifier: "MUL-124" },
      ],
    };
    const bridge = makeBridge({
      getState: vi.fn().mockResolvedValue({ contracts: [contract, secondRound] }),
    });
    render(<OmacConsolePage bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "五阶段看板" }));

    expect(await screen.findByRole("button", { name: "打开 第 1 轮 · TASK-1：实现控制台" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开 第 2 轮 · TASK-1：盘点菜单挂载" }));

    const detail = await screen.findByRole("complementary", { name: "任务详情" });
    expect(within(detail).getByText("第 2 轮 · TASK-1")).toBeTruthy();
    expect(screen.getByText("第 1 轮")).toBeTruthy();
    expect(screen.getByText("第 2 轮")).toBeTruthy();
  });

  it("keeps the disconnected state explicit instead of simulating server data", async () => {
    const bridge = makeBridge({ getState: vi.fn().mockRejectedValue(new Error("connection refused")) });
    render(<OmacConsolePage bridge={bridge} />);

    expect(await screen.findByText(/connection refused/)).toBeTruthy();
    expect(screen.getAllByText("Bridge 已断开").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "生成任务蓝图" })).toBeTruthy();
    expect(bridge.dispatch).not.toHaveBeenCalled();
  });

  it("shows a weak reconnecting notice and disables server actions while keeping the draft editable", async () => {
    let pushStatus: ((status: BridgeSocketStatus) => void) | undefined;
    const bridge = makeBridge({
      subscribe: vi.fn((_onState, _onError, onStatus) => {
        pushStatus = onStatus;
        return vi.fn();
      }) as unknown as OmacBridge["subscribe"],
    });
    render(<OmacConsolePage bridge={bridge} />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalled());

    act(() => {
      pushStatus?.({ phase: "reconnecting", attempt: 1, retryInMs: 1000, error: new Error("socket closed") });
    });

    expect(screen.getByText(OMAC_COPY.reconnectingNotice)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText(OMAC_COPY.reconnecting).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("需求描述")).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "生成任务蓝图" })).toHaveProperty("disabled", true);
    expect(screen.getAllByText(OMAC_COPY.waitingReconnect).length).toBeGreaterThan(0);
  });
});
