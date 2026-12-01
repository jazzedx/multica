import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithI18n } from "../../test/i18n";
import { boardViewSearch } from "../../boards/board-views";
import { BoardsSection } from "./boards-section";

vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ boards: () => "/ws/boards" }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode; "aria-current"?: "page" }) => (
    <a href={href} aria-current={rest["aria-current"]}>
      {children}
    </a>
  ),
}));

const renderSection = (pathname: string, search = "") =>
  renderWithI18n(<BoardsSection pathname={pathname} searchParams={new URLSearchParams(search)} />);

describe("BoardsSection", () => {
  it("links each board, the default one without a param", () => {
    renderSection("/ws/issues");
    expect(screen.getByRole("link", { name: "Agent collaboration" })).toHaveAttribute("href", "/ws/boards");
    expect(screen.getByRole("link", { name: "Squad collaboration" })).toHaveAttribute("href", "/ws/boards?view=squads");
    expect(screen.getByRole("link", { name: "Issue progress" })).toHaveAttribute("href", "/ws/boards?view=tasks");
    // Away from the boards, no row is the page.
    expect(screen.queryByRole("link", { current: "page" })).toBeNull();
  });

  it("lights the row of the board the URL names", () => {
    renderSection("/ws/boards", boardViewSearch("tasks").slice(1));
    expect(screen.getByRole("link", { current: "page" })).toHaveTextContent("Issue progress");
  });

  it("lights the default board for a bare or unknown view", () => {
    renderSection("/ws/boards", "view=nonsense");
    expect(screen.getByRole("link", { current: "page" })).toHaveTextContent("Agent collaboration");
  });
});
