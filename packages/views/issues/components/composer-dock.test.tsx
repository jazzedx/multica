import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComposerDock, JumpToLatestButton } from "./composer-dock";

describe("JumpToLatestButton", () => {
  it("shows the dark Jump to latest pill off the bottom and calls onClick", () => {
    const onClick = vi.fn();
    render(<JumpToLatestButton onClick={onClick} label="Jump to latest" atBottomLabel="Back to top" />);

    const button = screen.getByRole("button", { name: "Jump to latest" });
    expect(button).toHaveClass("rounded-full", "h-8");
    expect(button).toHaveAttribute("data-jump-direction", "latest");
    expect(button.querySelector("[data-jump-label]")).toHaveTextContent("Jump to latest");

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("turns into the light Back to top pill at the bottom", () => {
    const onClick = vi.fn();
    render(<JumpToLatestButton onClick={onClick} label="Jump to latest" atBottomLabel="Back to top" atBottom />);

    const button = screen.getByRole("button", { name: "Back to top" });
    expect(button).toHaveAttribute("data-jump-direction", "top");
    expect(button.querySelector("[data-jump-label]")).toHaveTextContent("Back to top");
    expect(button.className).toContain("bg-card");
    expect(button.className).not.toContain("bg-foreground");

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("marks new comments while away and shows the unread count badge", () => {
    render(
      <JumpToLatestButton
        onClick={() => {}}
        label="3 new comments"
        atBottomLabel="Back to top"
        count={3}
        unreadCount={2}
      />,
    );

    const button = screen.getByRole("button", { name: "3 new comments" });
    expect(button.querySelector("[data-jump-new-pill]")).not.toBeNull();
    expect(button.querySelector("[data-jump-label]")).toHaveTextContent("3 new comments");
    expect(button.querySelector("[data-jump-unread-count]")).toHaveTextContent("2");
  });

  it("shows only the Jump to latest label at the bottom, even with unread comments", () => {
    render(
      <JumpToLatestButton
        onClick={() => {}}
        label="3 new comments"
        atBottomLabel="Back to top"
        count={3}
        unreadCount={2}
        atBottom
      />,
    );
    const button = screen.getByRole("button", { name: "Back to top" });
    expect(button.querySelector("[data-jump-new-pill]")).toBeNull();
    expect(button.querySelector("[data-jump-unread-count]")).toBeNull();
  });

  it("can mount without entrance animation for initial page load", () => {
    const { container } = render(
      <JumpToLatestButton onClick={() => {}} label="Jump to latest" atBottomLabel="Back to top" animateEnter={false} />,
    );
    expect(container.querySelector("[data-jump-animate-enter='false']")).not.toBeNull();
  });
});

describe("ComposerDock", () => {
  it("pins the single scroll button to the bottom-right", () => {
    const { container } = render(
      <ComposerDock
        className="bottom-full"
        jump={<JumpToLatestButton key="jump" onClick={() => {}} label="Jump to latest" atBottomLabel="Back to top" />}
      />,
    );

    const dock = container.querySelector<HTMLElement>("[data-composer-dock]")!;
    expect(dock).toHaveClass("justify-end", "bottom-full");
    expect(dock).toContainElement(screen.getByRole("button", { name: "Jump to latest" }));
  });
});
