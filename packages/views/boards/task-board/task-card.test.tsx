/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string) => selector(en),
    }),
  };
});

vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => false }));

// The card's status glyph and relay strip reach for issue statuses and board
// context; neither is what this test is about.
vi.mock("../board-issue-link", () => ({
  BoardStatusIcon: () => <span aria-hidden />,
}));
vi.mock("./task-relay-progress", () => ({ TaskRelayProgress: () => null }));

import { TaskCard, TaskLaneRowItem } from "./task-card";
import type { TaskBoardEntry } from "./task-board-data";

afterEach(cleanup);

const nowIso = "2026-12-11T00:00:00Z";

const entry: TaskBoardEntry = {
  issueId: "0f0f0f0f-0000-4000-8000-000000000001",
  identifier: "VTX-58",
  title: "定位流水线看板各代码仓提交记录偏少的原因",
  status: "in_progress",
  columnId: "running",
  row: null,
};

function makeAdapter(): NavigationAdapter {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/boards",
    searchParams: new URLSearchParams("view=task"),
    hash: "",
    getShareableUrl: (path) => path,
  };
}

function renderCard(node: React.ReactNode) {
  const navigation = makeAdapter();
  render(
    <WorkspaceSlugProvider slug="acme">
      <NavigationProvider value={navigation}>{node}</NavigationProvider>
    </WorkspaceSlugProvider>,
  );
  return navigation;
}

describe("TaskCard", () => {
  it("is a link straight to the task's own page, not a button that opens a drawer", () => {
    renderCard(<TaskCard entry={entry} nowIso={nowIso} />);

    const link = screen.getByRole("link", { name: new RegExp(entry.identifier) });
    expect(link).toHaveAttribute("href", "/acme/issues/VTX-58");
    // The card itself is the link: nothing opens a drawer beside the board.
    expect(screen.queryByRole("button", { name: new RegExp(entry.identifier) })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("navigates to the task page on click", async () => {
    const navigation = renderCard(<TaskCard entry={entry} nowIso={nowIso} />);

    await userEvent.click(screen.getByRole("link", { name: new RegExp(entry.identifier) }));

    expect(navigation.push).toHaveBeenCalledWith("/acme/issues/VTX-58");
  });
});

describe("TaskLaneRowItem", () => {
  it("is a link to the task's own page as well", () => {
    renderCard(<TaskLaneRowItem entry={{ ...entry, columnId: "inbox" }} nowIso={nowIso} />);

    const link = screen.getByRole("link", { name: new RegExp(entry.identifier) });
    expect(link).toHaveAttribute("href", "/acme/issues/VTX-58");
  });

  it("navigates to the task page on click", async () => {
    const navigation = renderCard(
      <TaskLaneRowItem entry={{ ...entry, columnId: "confirm" }} nowIso={nowIso} />,
    );

    await userEvent.click(screen.getByRole("link", { name: new RegExp(entry.identifier) }));

    expect(navigation.push).toHaveBeenCalledWith("/acme/issues/VTX-58");
  });
});
