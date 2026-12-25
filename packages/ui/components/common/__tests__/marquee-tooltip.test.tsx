import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isMarqueeTitleTruncated, MarqueeText, TruncatedMarqueeTooltip } from "../marquee-tooltip";
import { TooltipProvider } from "../../ui/tooltip";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function renderWithTooltips(ui: ReactNode) {
  return render(<TooltipProvider delay={0}>{ui}</TooltipProvider>);
}

async function hover(element: HTMLElement) {
  vi.useFakeTimers();
  try {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    await act(async () => {
      vi.advanceTimersByTime(550);
    });
  } finally {
    vi.useRealTimers();
  }
}

function setBox(el: Element, box: { scrollWidth: number; clientWidth: number }) {
  Object.defineProperties(el, {
    scrollWidth: { configurable: true, value: box.scrollWidth },
    clientWidth: { configurable: true, value: box.clientWidth },
  });
}

const tooltipPopup = () => document.querySelector("[data-slot='tooltip-content']");

function Row({ label }: { label: string }) {
  return (
    <TruncatedMarqueeTooltip content={label}>
      <button type="button">
        <span data-marquee-title="" style={{ overflowX: "hidden", overflowY: "hidden" }}>
          {label}
        </span>
      </button>
    </TruncatedMarqueeTooltip>
  );
}

describe("MarqueeText", () => {
  it("stays still when the text fits", () => {
    renderWithTooltips(<MarqueeText text="Short title" />);
    const track = screen.getByText("Short title");
    const viewport = track.parentElement!;
    setBox(track, { scrollWidth: 80, clientWidth: 80 });
    setBox(viewport, { scrollWidth: 80, clientWidth: 120 });
    act(() => triggerResizeObservers());
    expect(track).not.toHaveClass("marquee-track");
    expect(track).not.toHaveAttribute("data-marquee-scroll");
  });

  it("scrolls a title wider than the bubble and back", () => {
    renderWithTooltips(<MarqueeText text="A title too long for the bubble" />);
    const track = screen.getByText("A title too long for the bubble");
    const viewport = track.parentElement!;
    setBox(track, { scrollWidth: 320, clientWidth: 320 });
    setBox(viewport, { scrollWidth: 320, clientWidth: 120 });
    act(() => triggerResizeObservers());
    expect(track).toHaveClass("marquee-track");
    expect(track).toHaveAttribute("data-marquee-scroll");
    expect(track.style.getPropertyValue("--marquee-shift")).toBe("-200px");
    expect(parseFloat(track.style.getPropertyValue("--marquee-duration"))).toBeGreaterThan(0);
  });
});

describe("TruncatedMarqueeTooltip", () => {
  it("shows the full title in a marquee bubble when the title is cut off", async () => {
    renderWithTooltips(<Row label="A very long issue title that is cut off" />);
    setBox(screen.getByText("A very long issue title that is cut off"), { scrollWidth: 320, clientWidth: 120 });

    await hover(screen.getByRole("button"));
    expect(tooltipPopup()).toHaveTextContent("A very long issue title that is cut off");
    expect(tooltipPopup()?.querySelector("[data-marquee-track]")).not.toBeNull();
  });

  it("stays closed when the title fits", async () => {
    renderWithTooltips(<Row label="Short" />);
    setBox(screen.getByText("Short"), { scrollWidth: 40, clientWidth: 120 });

    await hover(screen.getByRole("button"));
    expect(tooltipPopup()).toBeNull();
  });

  it("measures only the title text, not the running-agent shimmer copy", () => {
    renderWithTooltips(
      <button type="button">
        <span data-marquee-title="" style={{ overflowX: "hidden" }}>
          Short
          <span aria-hidden="true">Short</span>
        </span>
      </button>,
    );
    const title = document.querySelector<HTMLElement>("[data-marquee-title]")!;
    // The shimmer's decorative copy makes scrollWidth huge while the title fits.
    setBox(title, { scrollWidth: 600, clientWidth: 120 });
    const proto = Range.prototype as Range & { getBoundingClientRect?: () => DOMRect };
    const original = proto.getBoundingClientRect;
    proto.getBoundingClientRect = () => ({ width: 40 }) as DOMRect;
    try {
      expect(isMarqueeTitleTruncated(screen.getByRole("button"))).toBe(false);
    } finally {
      if (original) proto.getBoundingClientRect = original;
      else Reflect.deleteProperty(proto, "getBoundingClientRect");
    }
  });
});
