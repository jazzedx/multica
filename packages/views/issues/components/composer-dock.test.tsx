import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { I18nProvider } from "@multica/core/i18n/react";
import { describe, expect, it, vi } from "vitest";
import enIssues from "../../locales/en/issues.json";
import { ComposerDock, IssueTimelineIsland, JumpToLatestButton, OpenQuestionDockPill } from "./composer-dock";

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

describe("OpenQuestionDockPill", () => {
  it("renders the offscreen question label, direction, and action and invokes onClick", () => {
    const onClick = vi.fn();
    render(
      <OpenQuestionDockPill
        direction="above"
        label="Lambda has an unanswered question"
        actionLabel="View"
        onClick={onClick}
      />,
    );

    const button = screen.getByTestId("issue-question-dock-pill");
    expect(button.getAttribute("data-direction")).toBe("above");
    expect(button).toHaveTextContent("Lambda has an unanswered question");
    expect(button).toHaveTextContent("View");

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("supports below direction and instant mount without entrance animation", () => {
    const { container } = render(
      <OpenQuestionDockPill
        direction="below"
        label="2 unanswered questions"
        actionLabel="View"
        onClick={() => {}}
        animateEnter={false}
      />,
    );
    expect(container.querySelector("[data-question-animate-enter='false']")).not.toBeNull();
    expect(screen.getByTestId("issue-question-dock-pill").getAttribute("data-direction")).toBe("below");
  });
});

describe("ComposerDock", () => {
  it("centers the floating island above the composer", () => {
    const { container } = render(
      <ComposerDock
        className="bottom-full"
        jump={<JumpToLatestButton key="jump" onClick={() => {}} label="Jump to latest" atBottomLabel="Back to top" />}
      />,
    );

    const dock = container.querySelector<HTMLElement>("[data-composer-dock]")!;
    expect(dock).toHaveClass("justify-center", "bottom-full");
    expect(dock).toContainElement(screen.getByRole("button", { name: "Jump to latest" }));
  });

  it("keeps the dark pill label light on hover", () => {
    render(<JumpToLatestButton onClick={() => {}} label="Jump to latest" atBottomLabel="Back to top" />);
    const button = screen.getByRole("button", { name: "Jump to latest" });
    expect(button.className).toContain("hover:text-background");
  });
});

const RESOURCES = { en: { issues: enIssues } } as never;
const renderIsland = (ui: ReactElement) =>
  render(
    <I18nProvider locale="en" resources={RESOURCES}>
      {ui}
    </I18nProvider>,
  );

describe("IssueTimelineIsland", () => {
  it("shows only the waiting capsule when the agent is working", () => {
    const { container } = renderIsland(
      <IssueTimelineIsland
        waiting="processing"
        jumpVisible={false}
        onClick={() => {}}
        label="Jump to latest"
        atBottomLabel="Back to top"
      />,
    );
    const island = container.querySelector("[data-issue-island]")!;
    expect(island).toHaveAttribute("data-issue-island", "waiting");
    expect(screen.getByRole("status")).toHaveTextContent("Agent is working, please wait");
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("shows only the jump capsule off the bottom", () => {
    const { container } = renderIsland(
      <IssueTimelineIsland
        waiting={null}
        jumpVisible
        onClick={() => {}}
        label="Jump to latest"
        atBottomLabel="Back to top"
      />,
    );
    expect(container.querySelector("[data-issue-island]")).toBeNull();
    expect(screen.getByRole("button", { name: "Jump to latest" })).toHaveAttribute("data-jump-direction", "latest");
  });

  it("merges the waiting hint and jump label into one centered capsule", () => {
    const onClick = vi.fn();
    const { container } = renderIsland(
      <IssueTimelineIsland
        waiting="processing"
        jumpVisible
        onClick={onClick}
        label="Jump to latest"
        atBottomLabel="Back to top"
      />,
    );
    const merged = container.querySelector('[data-issue-island="merged"]')!;
    expect(merged).toContainElement(screen.getByRole("status"));
    expect(merged).toContainElement(screen.getByRole("button", { name: "Jump to latest" }));
    expect(merged.querySelector("[data-waiting-dots]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("turns the merged capsule light with Back to top at the bottom", () => {
    const { container } = renderIsland(
      <IssueTimelineIsland
        waiting="processing"
        jumpVisible
        atBottom
        onClick={() => {}}
        label="Jump to latest"
        atBottomLabel="Back to top"
      />,
    );
    const merged = container.querySelector('[data-issue-island="merged"]')!;
    expect(merged.className).toContain("bg-card");
    expect(merged.className).not.toContain("bg-foreground");
    expect(screen.getByRole("button", { name: "Back to top" })).toHaveAttribute("data-jump-direction", "top");
  });
});

describe("ComposerDock question controls", () => {
  it("renders the offscreen open-question pill alongside Jump to latest without overlap", () => {
    const { container } = render(
      <ComposerDock
        className="bottom-full"
        question={(
          <OpenQuestionDockPill
            key="open-question"
            direction="above"
            label="Lambda has an unanswered question"
            actionLabel="View"
            onClick={() => {}}
          />
        )}
        jump={<JumpToLatestButton key="jump" onClick={() => {}} label="Jump to latest" atBottomLabel="Back to top" />}
      />,
    );

    const dock = container.querySelector<HTMLElement>("[data-composer-dock]")!;
    expect(dock).toContainElement(screen.getByTestId("issue-question-dock-pill"));
    expect(dock).toContainElement(screen.getByRole("button", { name: "Jump to latest" }));
  });

  it("renders a self-contained questionSlot alongside Jump to latest", () => {
    const { container } = render(
      <ComposerDock
        className="bottom-full"
        questionSlot={(
          <OpenQuestionDockPill
            key="open-question-slot"
            direction="below"
            label="Lambda has an unanswered question"
            actionLabel="View"
            onClick={() => {}}
          />
        )}
        jump={<JumpToLatestButton key="jump" onClick={() => {}} label="Jump to latest" atBottomLabel="Back to top" />}
      />,
    );

    const dock = container.querySelector<HTMLElement>("[data-composer-dock]")!;
    expect(dock).toContainElement(screen.getByTestId("issue-question-dock-pill"));
    expect(dock).toContainElement(screen.getByRole("button", { name: "Jump to latest" }));
  });
});
