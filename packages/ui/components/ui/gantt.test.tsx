import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "./tooltip";
import { GanttChart, type GanttRow } from "./gantt";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const rows: GanttRow[] = [
  {
    id: "a",
    label: <span>Task A</span>,
    ariaLabel: "Task A",
    onActivate: () => {},
    right: <span>12h</span>,
    segments: [
      { id: "a-1", start: 100, end: 400, tone: "bg-chart-cat-1", tooltip: "Stage one 3h" },
      { id: "a-2", start: 400, end: 600, tone: "bg-chart-cat-2", inProgress: true },
    ],
  },
  {
    id: "b",
    label: <span>Task B</span>,
    segments: [{ id: "b-1", start: 200, end: 900, tone: "bg-chart-cat-3", dimmed: true }],
  },
];

function chart(over: Partial<Parameters<typeof GanttChart>[0]> = {}) {
  return (
    <TooltipProvider delay={0}>
      <GanttChart
        range={{ start: 0, end: 1000 }}
        pxPerMs={0.1}
        ticks={[
          { at: 0, label: "Day 0", major: true },
          { at: 500, label: "Day 5" },
          { at: 1000, label: "Day 10" },
        ]}
        rows={rows}
        leftHeader="Task"
        rightWidth={64}
        rightHeader="Total"
        today={500}
        ariaLabel="Delivery timeline"
        {...over}
      />
    </TooltipProvider>
  );
}

describe("GanttChart", () => {
  it("places each segment at its real dates and marks the current one", () => {
    const { container } = render(chart());
    const first = container.querySelector('[data-gantt-segment="a-1"]') as HTMLElement;
    expect(first.style.left).toBe("11px");
    expect(first.style.width).toBe("28px");
    const second = container.querySelector('[data-gantt-segment="a-2"]') as HTMLElement;
    expect(second).not.toHaveClass("ring-1");
    expect(container.querySelector('[data-gantt-segment="b-1"]')).toHaveClass("opacity-15", "grayscale");
    expect(container.querySelector('[data-gantt-today]')).not.toBeNull();
    expect(screen.getByText("Task A")).toBeInTheDocument();
    expect(screen.getByText("Day 5")).toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getByText("12h")).toBeInTheDocument();
  });

  it("activates a row by click and by keyboard", async () => {
    const onActivate = vi.fn();
    render(chart({ rows: [{ ...rows[0]!, onActivate }] }));
    const row = screen.getByRole("button", { name: "Task A" });
    await act(async () => {
      fireEvent.click(row);
    });
    expect(onActivate).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.keyDown(row, { key: "Enter" });
    });
    expect(onActivate).toHaveBeenCalledTimes(2);
  });

  it("shows a segment's tooltip on hover", async () => {
    const { container } = render(chart());
    const segment = container.querySelector('[data-gantt-segment="a-1"]') as HTMLElement;
    await act(async () => {
      fireEvent.pointerEnter(segment, { pointerType: "mouse" });
      fireEvent.mouseEnter(segment);
      fireEvent.pointerMove(segment, { pointerType: "mouse" });
      fireEvent.mouseMove(segment);
    });
    const popup = document.querySelector("[data-slot='tooltip-content']");
    expect(popup).toHaveTextContent("Stage one 3h");
  });

  it("reports the hovered segment and clears on leave", () => {
    const onSegmentHover = vi.fn();
    const { container } = render(chart({ onSegmentHover }));
    const segment = container.querySelector('[data-gantt-segment="a-1"]') as HTMLElement;
    fireEvent.mouseEnter(segment);
    expect(onSegmentHover).toHaveBeenCalledWith(expect.objectContaining({ id: "a-1" }));
    fireEvent.mouseLeave(segment);
    expect(onSegmentHover).toHaveBeenLastCalledWith(null);
  });

  it("renders month bands above the ticks and keeps the last label", () => {
    const { container } = render(
      chart({
        range: { start: 0, end: 1000 },
        pxPerMs: 0.1,
        ticks: [
          { at: 0, label: "1日" },
          { at: 100, label: "2日" },
          { at: 900, label: "30日" },
          { at: 1000, label: "31日" },
        ],
        bands: [{ start: 0, end: 1000, label: "2026年12月" }],
        bandHeight: 24,
      }),
    );
    expect(container.querySelector('[data-gantt-band="2026年12月"]')).not.toBeNull();
    expect(screen.getByText("2026年12月")).toBeInTheDocument();
    expect(screen.getByText("31日")).toBeInTheDocument();
    expect(screen.queryByText("30日")).toBeNull();
  });

  it("renders the empty state when there are no rows", () => {
    render(chart({ rows: [], empty: <span>Nothing here</span> }));
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });
});
