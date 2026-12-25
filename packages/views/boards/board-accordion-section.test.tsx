/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";
import { BoardAccordionSection } from "./board-accordion-section";

afterEach(cleanup);

describe("BoardAccordionSection", () => {
  it("starts collapsed and expands on trigger click, unmounting content when closed", async () => {
    render(
      <BoardAccordionSection title="Stage × reason" highlight="Cap" testId="stage-matrix">
        <p>Panel body</p>
      </BoardAccordionSection>,
    );
    const trigger = screen.getByTestId("section-toggle-stage-matrix");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("section-stage-matrix")).toHaveAttribute("data-open", "false");
    expect(screen.queryByText("Panel body")).toBeNull();

    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
    expect(screen.getByTestId("section-stage-matrix")).toHaveAttribute("data-open", "true");
    expect(screen.getByText("Panel body")).toBeVisible();

    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    await waitFor(() => expect(screen.queryByText("Panel body")).toBeNull());
  });

  it("honours defaultOpen for independent sections", () => {
    render(
      <BoardAccordionSection title="Stale tasks" highlight="Cap" testId="stale" defaultOpen>
        <p>Stale body</p>
      </BoardAccordionSection>,
    );
    expect(screen.getByTestId("section-toggle-stale")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Stale body")).toBeVisible();
  });

  it("keeps one section open at a time when controlled", async () => {
    const onChange = vi.fn();
    function Harness() {
      const [open, setOpen] = useState<"a" | "b" | null>("a");
      const props = (id: "a" | "b") => ({
        title: id.toUpperCase(),
        testId: id,
        open: open === id,
        onOpenChange: () => {
          onChange(id, open === id);
          setOpen((current) => (current === id ? null : id));
        },
      });
      return (
        <>
          <BoardAccordionSection {...props("a")}>
            <p>Body A</p>
          </BoardAccordionSection>
          <BoardAccordionSection {...props("b")}>
            <p>Body B</p>
          </BoardAccordionSection>
        </>
      );
    }
    render(<Harness />);
    expect(screen.getByTestId("section-a")).toHaveAttribute("data-open", "true");
    expect(screen.getByTestId("section-b")).toHaveAttribute("data-open", "false");

    fireEvent.click(screen.getByTestId("section-toggle-b"));
    await waitFor(() => expect(screen.getByTestId("section-b")).toHaveAttribute("data-open", "true"));
    expect(screen.getByTestId("section-a")).toHaveAttribute("data-open", "false");
    expect(onChange).toHaveBeenLastCalledWith("b", false);

    fireEvent.click(screen.getByTestId("section-toggle-b"));
    await waitFor(() => expect(screen.getByTestId("section-b")).toHaveAttribute("data-open", "false"));
    expect(onChange).toHaveBeenLastCalledWith("b", true);
  });

  it("hides the summary only while open and only when asked, keeping the spacer", async () => {
    render(
      <BoardAccordionSection title="Agents" highlight="42 agents" testId="agents" hideHighlightWhenOpen defaultOpen>
        <p>Agents body</p>
      </BoardAccordionSection>,
    );
    const trigger = screen.getByTestId("section-toggle-agents");
    expect(trigger.textContent).not.toContain("42 agents");
    expect(trigger.textContent).toContain("Agents");

    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    expect(trigger.textContent).toContain("42 agents");
  });

  it("keeps the summary visible while open by default", async () => {
    render(
      <BoardAccordionSection title="Activity" highlight="12 chats" testId="activity" defaultOpen>
        <p>Activity body</p>
      </BoardAccordionSection>,
    );
    expect(screen.getByTestId("section-toggle-activity").textContent).toContain("12 chats");
    fireEvent.click(screen.getByTestId("section-toggle-activity"));
    await waitFor(() =>
      expect(screen.getByTestId("section-toggle-activity")).toHaveAttribute("aria-expanded", "false"),
    );
    expect(screen.getByTestId("section-toggle-activity").textContent).toContain("12 chats");
  });

  it("animates height and opacity but turns the transition off under reduced motion", () => {
    render(
      <BoardAccordionSection title="Activity" testId="activity" defaultOpen>
        <p>Activity body</p>
      </BoardAccordionSection>,
    );
    const panel = screen.getByText("Activity body").closest("[data-slot='collapsible-content']");
    expect(panel).not.toBeNull();
    expect(panel!.className).toContain("transition-[height,opacity]");
    expect(panel!.className).toContain("motion-reduce:transition-none");
    expect(panel!.className).toContain("ease-ui-out");
    // The chevron stays a single icon and rotates with the same motion token.
    const chevron = screen.getByTestId("section-toggle-activity").querySelector("svg");
    expect(chevron!.getAttribute("class")).toContain("rotate-180");
    expect(chevron!.getAttribute("class")).toContain("motion-reduce:transition-none");
  });

  it("renders an optional leading icon and help tooltip", () => {
    render(
      <TooltipProvider delay={0}>
        <BoardAccordionSection
          title="Models"
          icon={<span data-testid="section-icon">I</span>}
          help="What this section counts"
          defaultOpen
        >
          <p>Models body</p>
        </BoardAccordionSection>
      </TooltipProvider>,
    );
    expect(screen.getByTestId("section-icon")).toBeVisible();
    expect(screen.getByRole("button", { name: "What this section counts" })).toBeInTheDocument();
  });
});
