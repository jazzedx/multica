// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OmacBridge } from "./bridge-client";
import {
  requirementChangeState,
  requirementSnapshot,
  type ContractRecord,
  type ContractTask,
  type OmacRequirementContext,
} from "./model";
import { TaskDetail } from "./task-detail";

afterEach(() => {
  cleanup();
});

const sourceContext: OmacRequirementContext = {
  id: "REQ-1",
  issueId: "issue-1",
  title: "导出报表",
  issueContent: "支持选择字段",
  prdContent: "## 验收标准\n- 支持选择字段",
  openQuestions: [],
};

function makeTask(overrides: Partial<ContractTask> = {}): ContractTask {
  return {
    id: "TASK-1",
    title: "实现导出",
    role: "Worker",
    deps: [],
    stage: "exec",
    acceptance: [
      {
        text: "演示可用",
        status: "passed",
        evidence: "视频 https://cdn.example.com/demo.mp4 沙箱 https://sandbox.example.com/preview/1",
      },
    ],
    logs: [],
    ...overrides,
  };
}

function makeContract(tasks: ContractTask[] = [makeTask()]): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "导出报表",
    attachments: [],
    sourceRequirement: requirementSnapshot(sourceContext),
    createdAt: 1,
    contractPath: "/tmp/contract-1.json",
    execution: "started",
    sync: "disabled",
    tasks,
  };
}

function makeBridge(updated: ContractRecord): OmacBridge {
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
    ackRequirementChange: vi.fn().mockResolvedValue(updated),
    planWish: vi.fn(),
    dispatch: vi.fn(),
    injectHitl: vi.fn(),
    refresh: vi.fn(),
    uploadAttachment: vi.fn(),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
  };
}

describe("TaskDetail P2 evidence and requirement-change circuit breaker", () => {
  it("renders video and sandbox evidence cards as external links", () => {
    const contract = makeContract();
    const task = contract.tasks[0]!;
    render(
      <TaskDetail
        bridge={makeBridge(contract)}
        contract={contract}
        task={task}
        onState={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("视频")).toBeTruthy();
    expect(screen.getByText("沙箱")).toBeTruthy();
    expect(screen.getByRole("link", { name: "打开证据链接 https://cdn.example.com/demo.mp4" }))
      .toHaveProperty("href", "https://cdn.example.com/demo.mp4");
  });

  it("suspends affected tasks on requirement change and resumes after acknowledgement", async () => {
    const contract = makeContract();
    const task = contract.tasks[0]!;
    const changedContext = { ...sourceContext, prdContent: "## 验收标准\n- 支持选择字段并排序" };
    const change = requirementChangeState(contract, changedContext);
    expect(change?.suspended).toBe(true);
    const acknowledgedContract: ContractRecord = {
      ...contract,
      changeAck: { fingerprint: change!.currentFingerprint, acknowledgedAt: 100 },
    };
    const onContractUpdated = vi.fn();
    const bridge = makeBridge(acknowledgedContract);
    render(
      <TaskDetail
        bridge={bridge}
        contract={contract}
        task={task}
        changeState={change}
        onState={vi.fn()}
        onContractUpdated={onContractUpdated}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("需求已变更，关联任务已挂起")).toBeTruthy();
    expect(screen.getByText(/PRD 文档/)).toBeTruthy();
    expect(screen.getByText("需求已变更，此任务已挂起；确认需求变更后才能继续人工介入。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "注入人工指令" })).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("button", { name: "确认变更并恢复任务" }));
    await waitFor(() => {
      expect(bridge.ackRequirementChange).toHaveBeenCalledWith(
        "contract-1",
        change!.currentFingerprint,
      );
    });
    expect(onContractUpdated).toHaveBeenCalledWith(acknowledgedContract);
    expect(await screen.findByText("已确认需求变更，受影响任务恢复执行。")).toBeTruthy();
  });
});
