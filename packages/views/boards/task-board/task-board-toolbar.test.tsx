/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string, values: Record<string, unknown> = {}) =>
        selector(en).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name])),
    }),
  };
});

vi.mock("../../common/board-select", () => ({ BoardSelect: () => <div /> }));
vi.mock("../../common/segmented-toggle", () => ({ SegmentedToggle: () => <div /> }));

import { TaskBoardToolbar } from "./task-board-toolbar";

afterEach(cleanup);

function renderToolbar(initial = "") {
  let value = initial;
  const onSearchChange = vi.fn((next: string) => {
    value = next;
  });
  const view = render(
    <TaskBoardToolbar
      workflows={undefined}
      scope={{ kind: "all" }}
      onScopeChange={vi.fn()}
      search={value}
      onSearchChange={onSearchChange}
      windowHours={168}
      onWindowHoursChange={vi.fn()}
    />,
  );
  return { view, onSearchChange };
}

describe("TaskBoardToolbar", () => {
  it("shows a task search box that forwards typing and clears", () => {
    const { view, onSearchChange } = renderToolbar();
    const box = screen.getByRole("searchbox", { name: "Search task title or content" });
    fireEvent.change(box, { target: { value: "交付" } });
    expect(onSearchChange).toHaveBeenLastCalledWith("交付");

    view.rerender(
      <TaskBoardToolbar
        workflows={undefined}
        scope={{ kind: "all" }}
        onScopeChange={vi.fn()}
        search="交付"
        onSearchChange={onSearchChange}
        windowHours={168}
        onWindowHoursChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onSearchChange).toHaveBeenLastCalledWith("");
  });
});
