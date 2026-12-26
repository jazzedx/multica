// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { WorkbenchRequirement } from "../workbench-model";
import { EpicPickerDialog, EpicSelector } from "./epic-selector";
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

describe("EpicSelector", () => {
  it("默认只列最近 3 个 Epic，并提供全部 Epic 入口", () => {
    const onSelect = vi.fn();
    const onOpenAll = vi.fn();
    render(
      <EpicSelector trees={TREES} selectedId={null} onSelect={onSelect} onOpenAll={onOpenAll} />,
    );
    const selector = document.querySelector("[data-epic-selector]") as HTMLElement;
    expect(screen.getByRole("region", { name: "Epic" })).toBe(selector);
    expect(selector.querySelectorAll("[data-epic-pick]")).toHaveLength(3);
    expect(selector.querySelector('[data-epic-pick="EPIC-4"]')).toBeNull();
    expect(selector.querySelector('[data-epic-pick="FEAT-1"]')).toBeNull();

    fireEvent.click(selector.querySelector("[data-epic-open-all]") as HTMLElement);
    expect(onOpenAll).toHaveBeenCalledTimes(1);
  });

  it("展示每个 Epic 的真实阶段、下一步与已拆分子项数，并标出当前选中项", () => {
    render(
      <EpicSelector
        trees={TREES}
        selectedId="EPIC-1"
        onSelect={() => undefined}
        onOpenAll={() => undefined}
      />,
    );
    const selector = document.querySelector("[data-epic-selector]") as HTMLElement;
    const active = selector.querySelector('[data-epic-pick="EPIC-1"]') as HTMLButtonElement;
    expect(active.getAttribute("aria-pressed")).toBe("true");
    expect(selector.querySelector('[data-epic-status="EPIC-1"]')?.textContent).toBe("PRD/UED");
    expect(selector.querySelector('[data-epic-gate="EPIC-1"]')?.textContent).toContain("PRD 确认");
    expect(selector.querySelector('[data-epic-children="EPIC-1"]')?.textContent).toBe("已拆分 1 条");
    expect(selector.querySelector('[data-epic-next-action="EPIC-2"]')?.textContent).toContain(
      "等待方案设计完成",
    );
    expect(selector.querySelector('[data-epic-status="EPIC-3"]')?.textContent).toBe("已交付");
    expect(selector.querySelector('[data-epic-gate="EPIC-3"]')).toBeNull();
  });

  it("搜索按编号或标题过滤全部 Epic，无匹配时给出空态", () => {
    render(
      <EpicSelector
        trees={TREES}
        selectedId={null}
        onSelect={() => undefined}
        onOpenAll={() => undefined}
      />,
    );
    const selector = document.querySelector("[data-epic-selector]") as HTMLElement;
    const search = selector.querySelector("[data-epic-search]") as HTMLInputElement;

    fireEvent.change(search, { target: { value: "EPIC-4" } });
    expect(selector.querySelectorAll("[data-epic-pick]")).toHaveLength(1);
    expect(selector.querySelector('[data-epic-pick="EPIC-4"]')).toBeTruthy();

    fireEvent.change(search, { target: { value: "积分" } });
    expect(selector.querySelector('[data-epic-pick="EPIC-2"]')).toBeTruthy();

    fireEvent.change(search, { target: { value: "不存在的需求" } });
    expect(selector.querySelectorAll("[data-epic-pick]")).toHaveLength(0);
    expect(selector.querySelector("[data-epic-selector-empty]")?.textContent).toBe(
      "没有匹配的 Epic",
    );
  });

  it("没有 Epic 时给出空态", () => {
    render(
      <EpicSelector trees={[]} selectedId={null} onSelect={() => undefined} onOpenAll={() => undefined} />,
    );
    expect(document.querySelector("[data-epic-selector-empty]")?.textContent).toBe(
      "当前项目还没有 Epic 需求",
    );
  });

  it("点击 Epic 行触发选择回调", () => {
    const onSelect = vi.fn();
    render(
      <EpicSelector trees={TREES} selectedId={null} onSelect={onSelect} onOpenAll={() => undefined} />,
    );
    fireEvent.click(document.querySelector('[data-epic-pick="EPIC-2"]') as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith("EPIC-2");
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
