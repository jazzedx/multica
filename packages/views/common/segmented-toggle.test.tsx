import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UI_EASE_OUT } from "@multica/ui/lib/motion";

const motionState = vi.hoisted(() => ({ reducedMotion: false }));

// jsdom cannot run layout animations, so record the transition each indicator
// asks for instead.
vi.mock("motion/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("motion/react")>()),
  motion: {
    span: ({
      children,
      transition,
      layoutId: _layoutId,
      ...rest
    }: { children?: ReactNode; transition?: unknown; layoutId?: string } & Record<string, unknown>) => (
      <span data-transition={JSON.stringify(transition)} {...rest}>
        {children}
      </span>
    ),
  },
}));
vi.mock("@multica/core/appearance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/appearance")>()),
  useReducedMotion: () => motionState.reducedMotion,
}));

import { SegmentedToggle } from "./segmented-toggle";

const options = [["week", "Week"], ["month", "Month"]] as const;

describe("SegmentedToggle", () => {
  afterEach(cleanup);

  it.each(["default", "board"] as const)("names the %s group and marks the pressed option", async (size) => {
    const onChange = vi.fn();
    const { container } = render(
      <SegmentedToggle size={size} aria-label="Range" value="week" options={options} onChange={onChange} />,
    );
    const group = screen.getByRole("group", { name: "Range" });
    expect(container.querySelectorAll("[aria-label]")).toHaveLength(1);
    expect(within(group).getByRole("button", { name: "Week" })).toHaveAttribute("aria-pressed", "true");
    const month = within(group).getByRole("button", { name: "Month" });
    expect(month).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(month);
    expect(onChange).toHaveBeenCalledWith("month");
  });

  it("takes the name from the visible label when it has one", () => {
    render(<SegmentedToggle size="board" label="Group by" aria-label="Range" value="week" options={options} onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "Group by" })).toBeInTheDocument();
  });

  it("keeps every board option at least as wide as its label", () => {
    render(<SegmentedToggle size="board" aria-label="Range" value="week" options={options} onChange={() => {}} />);
    const track = screen.getByRole("group", { name: "Range" }).firstElementChild!;
    expect(track.className).toContain("auto-cols-[minmax(max-content,1fr)]");
    expect(track.className).not.toContain("auto-cols-fr");
  });

  it("glides the indicator with a short ease-out and stops it for reduced motion", () => {
    motionState.reducedMotion = false;
    const first = render(
      <SegmentedToggle aria-label="Range" value="week" options={options} onChange={() => {}} />,
    );
    const indicator = first.container.querySelector("[data-slot='segmented-toggle-indicator']")!;
    expect(JSON.parse(indicator.getAttribute("data-transition")!)).toEqual({
      duration: 0.16,
      ease: UI_EASE_OUT,
    });
    first.unmount();

    motionState.reducedMotion = true;
    const second = render(
      <SegmentedToggle aria-label="Range" value="week" options={options} onChange={() => {}} />,
    );
    const stopped = second.container.querySelector("[data-slot='segmented-toggle-indicator']")!;
    expect(JSON.parse(stopped.getAttribute("data-transition")!)).toEqual({ duration: 0 });
    motionState.reducedMotion = false;
  });
});
