// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OmacBridge } from "./bridge-client";
import type { ContractRecord } from "./model";
import { OmacConsolePage } from "./console-page";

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
  fireEvent.click(screen.getByRole("button", { name: "生成本地草稿" }));
}

afterEach(() => {
  cleanup();
});

describe("OmacConsolePage", () => {
  it("builds a local structured draft and applies multiple rounds without dispatching", async () => {
    const bridge = makeBridge();
    render(<OmacConsolePage bridge={bridge} />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalledTimes(1));

    expect(screen.getByText(/这里生成的是本地结构化草稿，不是 AI 回复/)).toBeTruthy();
    createDraft();
    expect(screen.getByText("已生成第 1 版结构化草稿，共 2 个任务。")).toBeTruthy();
    expect(screen.getByLabelText("TASK-1 任务标题")).toHaveProperty("value", "实现控制台");
    expect(bridge.dispatch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("补充约束"), { target: { value: "必须保留键盘焦点" } });
    fireEvent.click(screen.getByRole("button", { name: "应用本轮反馈" }));

    expect(screen.getByText("已应用本轮反馈，更新为第 2 版草稿，共 2 个任务。")).toBeTruthy();
    expect(screen.getByLabelText("TASK-1 验收标准")).toHaveProperty(
      "value",
      "实现范围与上方需求描述一致\n补充并通过相关自动化测试\n补充约束：必须保留键盘焦点",
    );
    expect(bridge.dispatch).not.toHaveBeenCalled();
  });

  it("validates the edited blueprint before dispatch and keeps a failed draft editable", async () => {
    const bridge = makeBridge({ dispatch: vi.fn().mockRejectedValue(new Error("bridge offline")) });
    render(<OmacConsolePage bridge={bridge} />);
    await waitFor(() => expect(bridge.getState).toHaveBeenCalled());
    createDraft();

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

  it("keeps the disconnected state explicit instead of simulating server data", async () => {
    const bridge = makeBridge({ getState: vi.fn().mockRejectedValue(new Error("connection refused")) });
    render(<OmacConsolePage bridge={bridge} />);

    expect(await screen.findByText(/connection refused/)).toBeTruthy();
    expect(screen.getAllByText("Bridge 已断开").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "生成本地草稿" })).toBeTruthy();
    expect(bridge.dispatch).not.toHaveBeenCalled();
  });
});
