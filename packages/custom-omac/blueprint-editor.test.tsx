// @vitest-environment jsdom

import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BlueprintEditor } from "./blueprint-editor";
import { createDraftBlueprint, type WishBlueprint } from "./model";

afterEach(() => {
  cleanup();
});

function ControlledEditor({ initial, onChange }: {
  initial: WishBlueprint;
  onChange?: (blueprint: WishBlueprint) => void;
}) {
  const [blueprint, setBlueprint] = useState(initial);
  return (
    <BlueprintEditor
      blueprint={blueprint}
      onChange={(next) => {
        setBlueprint(next);
        onChange?.(next);
      }}
    />
  );
}

describe("BlueprintEditor DAG view", () => {
  it("renders task nodes with dependency edges and switches the editor when selecting a node", () => {
    const initial = createDraftBlueprint("实现控制台");
    const { container } = render(<ControlledEditor initial={initial} />);

    expect(screen.getByRole("group", { name: "任务依赖图" })).toBeTruthy();
    expect(container.querySelector('[data-edge="TASK-1->TASK-2"]')).not.toBeNull();
    expect(screen.getByText("1 个前置依赖")).toBeTruthy();
    expect(screen.getByLabelText("TASK-1 任务标题")).toHaveProperty("value", "实现控制台");

    fireEvent.click(screen.getByRole("button", { name: "选择任务 TASK-2：验证交付证据" }));

    expect(screen.queryByLabelText("TASK-1 任务标题")).toBeNull();
    expect(screen.getByLabelText("TASK-2 任务标题")).toHaveProperty("value", "验证交付证据");
    expect(screen.getByLabelText("TASK-2 前置依赖")).toHaveProperty("value", "TASK-1");
  });

  it("adds a selected task to the graph and removes stale dependencies when deleting one", () => {
    const initial = createDraftBlueprint("实现控制台");
    const changes: WishBlueprint[] = [];
    render(<ControlledEditor initial={initial} onChange={(next) => { changes.push(next); }} />);

    fireEvent.click(screen.getByRole("button", { name: "新增任务" }));
    expect(screen.getByLabelText("TASK-3 任务标题")).toHaveProperty("value", "新任务");
    expect(screen.getByRole("button", { name: "选择任务 TASK-3：新任务" })).toBeTruthy();
    expect(changes.at(-1)?.tasks).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "选择任务 TASK-1：实现控制台" }));
    fireEvent.click(screen.getByRole("button", { name: "删除 TASK-1" }));

    expect(changes.at(-1)?.tasks.map((task) => task.id)).toEqual(["TASK-2", "TASK-3"]);
    expect(changes.at(-1)?.tasks[0]?.deps).toEqual([]);
    expect(screen.queryByRole("button", { name: "选择任务 TASK-1：实现控制台" })).toBeNull();
    expect(screen.getByLabelText("TASK-2 任务标题")).toBeTruthy();
  });

  it("renders wave swimlanes and connects tasks by dragging one node onto another", () => {
    const initial = createDraftBlueprint("拖拽编排");
    const changes: WishBlueprint[] = [];
    const { container } = render(
      <ControlledEditor initial={initial} onChange={(next) => { changes.push(next); }} />,
    );
    expect(container.querySelector('[data-wave="1"]')).not.toBeNull();
    expect(screen.getByText("第 1 波 · 1 个任务")).toBeTruthy();
    expect(screen.getByText("第 2 波 · 1 个任务")).toBeTruthy();

    const source = screen.getByRole("button", { name: "选择任务 TASK-1：拖拽编排" });
    const target = screen.getByRole("button", { name: "选择任务 TASK-2：验证交付证据" });
    fireEvent.dragStart(source);
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    expect(screen.getByRole("alert").textContent).toContain("无法建立依赖");

    fireEvent.click(screen.getByRole("button", { name: "新增任务" }));
    const tasks = changes.at(-1)!.tasks;
    const added = tasks.find((task) => task.id === "TASK-3")!;
    const sourceNode = screen.getByRole("button", { name: `选择任务 ${added.id}：${added.title}` });
    fireEvent.dragStart(sourceNode);
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    expect(changes.at(-1)?.tasks.find((task) => task.id === "TASK-3")?.deps).toEqual(["TASK-2"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
