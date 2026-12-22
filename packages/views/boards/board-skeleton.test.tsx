/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./i18n", () => ({
  useBoardsT: () => ({
    t: (selector: (o: { loading: string }) => string) => selector({ loading: "Loading board…" }),
  }),
}));

import {
  OpsBoardSkeleton,
  PipelineBoardSkeleton,
  TaskBoardSkeleton,
} from "./board-skeleton";

afterEach(cleanup);

function skeletonCount(container: HTMLElement) {
  return container.querySelectorAll('[data-slot="skeleton"]').length;
}

describe("board skeletons", () => {
  it("announces a single loading status and hides placeholder shapes", () => {
    const { container } = render(<PipelineBoardSkeleton />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Loading board…")).toHaveClass("sr-only");

    const hidden = container.querySelector('[aria-hidden="true"]');
    expect(hidden).not.toBeNull();
    expect(hidden!.querySelectorAll('[data-slot="skeleton"]').length).toBe(
      skeletonCount(container),
    );
  });

  it("renders structured placeholders for the pipeline board", () => {
    const { container } = render(<PipelineBoardSkeleton />);
    // Toolbar + summary strip + scatter + merge table + chart + open section.
    expect(container.querySelectorAll(".rounded-xl.border").length).toBeGreaterThanOrEqual(4);
    expect(skeletonCount(container)).toBeGreaterThan(20);
  });

  it("renders the fleet summary and server grid for the ops board", () => {
    const { container } = render(<OpsBoardSkeleton />);
    const grid = container.querySelector(".\\@xl\\/board\\:grid-cols-2");
    expect(grid).not.toBeNull();
    expect(grid!.children.length).toBe(6);
    expect(skeletonCount(container)).toBeGreaterThan(20);
  });

  it("renders tab-appropriate geometry for the task board", () => {
    const list = render(<TaskBoardSkeleton tab="list" />);
    expect(list.container.querySelectorAll(".rounded-xl.border").length).toBeGreaterThanOrEqual(1);
    list.unmount();

    const stats = render(<TaskBoardSkeleton tab="stats" />);
    expect(stats.container.querySelectorAll(".rounded-xl.border").length).toBeGreaterThanOrEqual(2);
    stats.unmount();

    const panel = render(<TaskBoardSkeleton tab="panel" />);
    const columns = panel.container.querySelector(".min-\\[1280px\\]\\:grid-cols-7");
    expect(columns).not.toBeNull();
    expect(columns!.children.length).toBe(7);
  });
});
