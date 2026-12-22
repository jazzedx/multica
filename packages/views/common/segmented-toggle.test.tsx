import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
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
});
