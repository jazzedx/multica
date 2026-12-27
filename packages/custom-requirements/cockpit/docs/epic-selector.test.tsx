// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { WorkbenchRequirement } from "../workbench-model";
import { EpicMetaSummary, EpicPickerDialog } from "./epic-selector";
import { buildSplitTrees } from "./split-tree-model";

afterEach(() => cleanup());

function requirementRow(
  overrides: Partial<WorkbenchRequirement> & { id: string },
): WorkbenchRequirement {
  return {
    title: overrides.id,
    group: "human",
    statusKey: "station_2",
    status: "产品分析",
    priority: "必达",
    specStatus: "draft",
    approvedGates: [],
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${overrides.id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    ...overrides,
  };
}

const TREES = buildSplitTrees(
  [
    requirementRow({ id: "EPIC-1", title: "订单导出与批量对账", statusKey: "station_3" }),
    requirementRow({
      id: "FEAT-1",
      title: "导出任务异步执行",
      parentIssueId: "issue-EPIC-1",
      statusKey: "gate_3",
    }),
    requirementRow({ id: "EPIC-2", title: "会员积分互通", statusKey: "flow_design" }),
    requirementRow({ id: "EPIC-3", title: "发票抬头自动识别", statusKey: "done" }),
    requirementRow({ id: "EPIC-4", title: "对账单差异告警", statusKey: "station_4" }),
  ],
  null,
);

describe("EpicMetaSummary", () => {
  it("展示 Epic 的真实阶段、门禁、下一步与已拆分子项数", () => {
    const epic1 = TREES.find((tree) => tree.requirement.id === "EPIC-1")!;
    const epic2 = TREES.find((tree) => tree.requirement.id === "EPIC-2")!;
    const epic3 = TREES.find((tree) => tree.requirement.id === "EPIC-3")!;
    render(
      <>
        <EpicMetaSummary
          id={epic1.requirement.id}
          stageLabel={epic1.presentation.stageLabel}
          gate={epic1.presentation.gate}
          nextActionLabel={epic1.presentation.nextActionLabel}
          childCount={epic1.children.length}
        />
        <EpicMetaSummary
          id={epic2.requirement.id}
          stageLabel={epic2.presentation.stageLabel}
          gate={epic2.presentation.gate}
          nextActionLabel={epic2.presentation.nextActionLabel}
          childCount={epic2.children.length}
        />
        <EpicMetaSummary
          id={epic3.requirement.id}
          stageLabel={epic3.presentation.stageLabel}
          gate={epic3.presentation.gate}
          nextActionLabel={epic3.presentation.nextActionLabel}
          childCount={epic3.children.length}
        />
      </>,
    );

    expect(document.querySelector('[data-epic-status="EPIC-1"]')?.textContent).toBe("PRD/UED");
    expect(document.querySelector('[data-epic-gate="EPIC-1"]')?.textContent).toContain("PRD 确认");
    expect(document.querySelector('[data-epic-children="EPIC-1"]')?.textContent).toBe("已拆分 1 条");
    expect(document.querySelector('[data-epic-next-action="EPIC-2"]')?.textContent).toContain(
      "等待方案设计完成",
    );
    expect(document.querySelector('[data-epic-status="EPIC-3"]')?.textContent).toBe("已交付");
    expect(document.querySelector('[data-epic-gate="EPIC-3"]')).toBeNull();
  });

  it("没有子项时不展示子项计数", () => {
    render(
      <EpicMetaSummary
        id="EPIC-4"
        stageLabel="待分析"
        gate={null}
        nextActionLabel={null}
        childCount={0}
      />,
    );
    expect(document.querySelector('[data-epic-meta="EPIC-4"]')).toBeTruthy();
    expect(document.querySelector('[data-epic-status="EPIC-4"]')?.textContent).toBe("待分析");
    expect(document.querySelector('[data-epic-gate="EPIC-4"]')).toBeNull();
    expect(document.querySelector('[data-epic-next-action="EPIC-4"]')).toBeNull();
    expect(document.querySelector('[data-epic-children="EPIC-4"]')).toBeNull();
  });
});

describe("EpicPickerDialog", () => {
  it("关闭时不渲染；打开后列出全部 Epic 并支持搜索与选择", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <EpicPickerDialog
        open={false}
        trees={TREES}
        selectedId={null}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    expect(document.querySelector("[data-epic-picker]")).toBeNull();

    rerender(
      <EpicPickerDialog
        open
        trees={TREES}
        selectedId="EPIC-1"
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "全部 Epic" });
    expect(dialog.textContent).toContain("选择后切换当前 Epic 并留在文档工作台");
    expect(within(dialog).getAllByRole("button", { name: /EPIC-/ })).toHaveLength(4);
    expect(dialog.textContent).toContain("共 4 个 Epic");
    expect(
      dialog.querySelector('[data-epic-picker-row="EPIC-1"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    const search = dialog.querySelector("[data-epic-picker-search]") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "对账" } });
    expect(dialog.querySelectorAll("[data-epic-picker-row]")).toHaveLength(2);

    fireEvent.change(search, { target: { value: "zzz" } });
    expect(dialog.querySelectorAll("[data-epic-picker-row]")).toHaveLength(0);
    expect(dialog.querySelector("[data-epic-picker-empty]")?.textContent).toContain("没有符合条件");

    fireEvent.change(search, { target: { value: "会员" } });
    fireEvent.click(dialog.querySelector('[data-epic-picker-row="EPIC-2"]') as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith("EPIC-2");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("支持关闭按钮与 Escape 关闭", () => {
    const onClose = vi.fn();
    render(
      <EpicPickerDialog
        open
        trees={TREES}
        selectedId={null}
        onSelect={() => undefined}
        onClose={onClose}
      />,
    );
    fireEvent.click(document.querySelector("[data-epic-picker-close]") as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
