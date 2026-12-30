import type { ReactNode } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { BoardsPanel } from "./boards-panel";

const state = vi.hoisted(() => ({
  pathname: "/acme/overview",
  search: "",
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useCurrentWorkspace: () => ({ id: "ws-1", name: "Acme", slug: "acme" }),
    useWorkspacePaths: () => actual.paths.workspace("acme"),
  };
});
vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u-1", role: "member", member: null, isLoading: false }),
}));
vi.mock("../../common/use-composio-available", () => ({ useComposioAvailable: () => false }));
vi.mock("../../navigation", () => ({
  AppLink: ({
    children,
    href,
    newTabTitle: _newTabTitle,
    ...props
  }: { children: ReactNode; href: string; newTabTitle?: string } & React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useNavigation: () => ({
    pathname: state.pathname,
    searchParams: new URLSearchParams(state.search),
    replace: state.replace,
    push: state.push,
  }),
}));

// English row names, as the locale files spell them.
const N = {
  platformAdmin: "Platform admin",
  aiDelivery: "AI delivery board",
  overview: "Workspace overview",
  workbench: "My workbench",
  delivery: "Project delivery",
  efficiency: "Delivery efficiency",
  missions: "Task breakdown",
  agents: "Agent collaboration",
  squads: "Squad activity",
  tasks: "Task timeline",
  pipeline: "Code pipeline",
  codeActivity: "Code activity",
  ops: "Ops board",
  servers: "Servers",
  usage: "Usage & cost",
};

function renderPanel(pathname: string, search = "") {
  state.pathname = pathname;
  state.search = search;
  return renderWithI18n(<BoardsPanel />);
}

const row = (name: string) => screen.getByRole("link", { name });
const current = () =>
  screen.queryAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent);

beforeEach(() => {
  state.replace.mockReset();
  state.push.mockReset();
});

afterEach(() => {
  state.pathname = "/acme/overview";
  state.search = "";
});

describe("BoardsPanel", () => {
  it("lists the rows under labelled sections in order", () => {
    renderPanel("/acme/overview");
    const sections = screen.getAllByRole("region").map((section) => [
      within(section).getByRole("heading").textContent,
      within(section).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
    ]);
    expect(sections).toEqual([
      [
        "Platform",
        [
          [N.platformAdmin, "/acme/boards?view=platform"],
          [N.aiDelivery, "/acme/boards?view=ai-delivery"],
        ],
      ],
      ["Overview", [[N.overview, "/acme/overview"], [N.workbench, "/acme/boards?view=workbench"]]],
      [
        "Delivery",
        [
          [N.delivery, "/acme/boards?view=delivery"],
          [N.efficiency, "/acme/boards"],
          [N.missions, "/acme/overview?board=missions"],
        ],
      ],
      [
        "Collaboration",
        [
          [N.agents, "/acme/overview?board=agents"],
          [N.squads, "/acme/overview?board=squads"],
          [N.tasks, "/acme/overview?board=tasks"],
        ],
      ],
      [
        "Engineering & ops",
        [
          [N.pipeline, "/acme/boards?view=pipeline"],
          [N.codeActivity, "/acme/repositories"],
          [N.ops, "/acme/boards?view=ops"],
          [N.servers, "/acme/servers"],
        ],
      ],
      ["Usage", [[N.usage, "/acme/overview?board=usage"]]],
    ]);
  });

  it.each([
    ["/acme/overview", "", N.overview],
    ["/acme/overview", "board=unknown", N.overview],
    ["/acme/overview", "board=agents", N.agents],
    ["/acme/overview", "board=missions", N.missions],
    ["/acme/boards", "", N.efficiency],
    ["/acme/boards", "view=squads", N.efficiency],
    ["/acme/boards", "view=pipeline", N.pipeline],
    ["/acme/boards", "view=workbench", N.workbench],
    ["/acme/boards", "view=ai-delivery", N.aiDelivery],
    ["/acme/repositories", "", N.codeActivity],
    ["/acme/repositories/r-1/activity/a-1", "", N.codeActivity],
    ["/acme/servers", "", N.servers],
    ["/acme/servers/s-1", "", N.servers],
  ])("lights one row on %s?%s", (pathname, search, name) => {
    renderPanel(pathname, search);
    expect(current()).toEqual([name]);
  });

  it("keeps the global scope when switching overview boards", () => {
    renderPanel("/acme/overview", "board=agents&scope=global");
    expect(row(N.squads)).toHaveAttribute("href", "/acme/overview?board=squads&scope=global");
    expect(row(N.overview)).toHaveAttribute("href", "/acme/overview?scope=global");
    expect(row(N.pipeline)).toHaveAttribute("href", "/acme/boards?view=pipeline");
  });

  it("drops ?view= in a new history entry when opening the task board from another board", () => {
    renderPanel("/acme/boards", "view=pipeline&filter=failed");
    fireEvent.click(row(N.efficiency));
    expect(state.push).toHaveBeenCalledWith("/acme/boards?filter=failed");
    expect(state.replace).not.toHaveBeenCalled();
  });

  it("starts the task board clean from the workbench", () => {
    renderPanel("/acme/boards", "view=workbench&scope=mine");
    fireEvent.click(row(N.efficiency));
    expect(state.push).toHaveBeenCalledWith("/acme/boards");
    expect(state.replace).not.toHaveBeenCalled();
  });

  it("follows the link normally when no board view is set", () => {
    renderPanel("/acme/overview");
    fireEvent.click(row(N.efficiency));
    expect(state.replace).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });
});
