/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";
import { BoardHelpTooltip } from "./board-help-tooltip";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

async function hover(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.pointerMove(element, { pointerType: "mouse" });
    fireEvent.mouseMove(element);
  });
}

const popup = () => document.querySelector("[data-slot='tooltip-content']") as HTMLElement | null;

describe("BoardHelpTooltip", () => {
  it("opens on hover with a bold title and one bullet per item", async () => {
    render(
      <TooltipProvider delay={0}>
        <BoardHelpTooltip title="How this is counted" items={["First rule", "Second rule"]} />
      </TooltipProvider>,
    );

    const trigger = screen.getByRole("button", { name: "How this is counted" });
    await hover(trigger);

    const content = popup();
    expect(content).not.toBeNull();
    expect(content!.querySelector("p")).toHaveTextContent("How this is counted");
    expect(content!.querySelector("p")).toHaveClass("font-medium");
    expect(content!.querySelector("ul")).toHaveClass("list-disc");
    expect(
      Array.from(content!.querySelectorAll("ul.list-disc > li")).map((li) => li.textContent),
    ).toEqual(["First rule", "Second rule"]);
  });

  it("hangs off a custom trigger element and keeps its label", async () => {
    render(
      <TooltipProvider delay={0}>
        <BoardHelpTooltip
          title="Express"
          items={["Skips the merge window"]}
          trigger={
            <button type="button" aria-label="Express">
              Express
            </button>
          }
        />
      </TooltipProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Express" });
    await hover(trigger);
    expect(popup()).toHaveTextContent("Skips the merge window");
  });

  it("renders no list when there is nothing to list", async () => {
    render(
      <TooltipProvider delay={0}>
        <BoardHelpTooltip title="Nothing" items={[]} />
      </TooltipProvider>,
    );

    await hover(screen.getByRole("button", { name: "Nothing" }));
    expect(popup()!.querySelector("ul")).toBeNull();
  });
});
