/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardViewSearch } from "../../boards/board-views";
import { CollabBoardLinks } from "./boards-section";

vi.mock("../../boards/i18n", () => ({
  useBoardsT: () => ({
    t: (selector: (o: { nav: Record<string, string> }) => string) =>
      selector({
        nav: {
          task: "Task board",
          pipeline: "Pipeline board",
          ops: "Ops board",
          delivery: "Project delivery",
          workbench: "My workbench",
        },
      }),
  }),
}));

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ boards: () => "/ws/boards" }),
}));

vi.mock("../../navigation", () => ({
  useNavigation: () => ({
    searchParams: new URLSearchParams("view=pipeline"),
    replace: vi.fn(),
  }),
}));

vi.mock("../panel-nav", () => ({
  PanelLink: ({
    href,
    label,
    active,
    onNavigate,
  }: {
    href: string;
    label: string;
    active?: boolean;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      onClick={(event) => onNavigate?.(event)}
    >
      {label}
    </a>
  ),
  isPathWithin: (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`),
}));

function renderLinks(pathname: string, search = "") {
  return render(
    <CollabBoardLinks pathname={pathname} searchParams={new URLSearchParams(search)} />,
  );
}

describe("CollabBoardLinks", () => {
  afterEach(() => cleanup());

  it("links task and pipeline boards", () => {
    renderLinks("/ws/issues");
    expect(screen.getByRole("link", { name: "Task board" })).toHaveAttribute("href", "/ws/boards");
    expect(screen.getByRole("link", { name: "My workbench" })).toHaveAttribute("href", "/ws/boards?view=workbench");
    expect(screen.getByRole("link", { name: "Pipeline board" })).toHaveAttribute(
      "href",
      `/ws/boards${boardViewSearch("pipeline")}`,
    );
    expect(screen.getByRole("link", { name: "Ops board" })).toHaveAttribute(
      "href",
      `/ws/boards${boardViewSearch("ops")}`,
    );
  });

  it("highlights pipeline when view=pipeline", () => {
    renderLinks("/ws/boards", "view=pipeline");
    expect(screen.getByRole("link", { name: "Pipeline board" })).toHaveAttribute("aria-current", "page");
  });

  it("treats legacy view as task board", () => {
    renderLinks("/ws/boards", "view=squads");
    expect(screen.getByRole("link", { name: "Task board" })).toHaveAttribute("aria-current", "page");
  });
});