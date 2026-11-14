import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Issue, IssueBlocker } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { SubIssueGraph } from "./sub-issue-graph";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ issueDetail: (id: string) => `/ws/issues/${id}` }),
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({
    colorOf: () => undefined,
    iconOf: () => undefined,
    categoryOf: (status: string) =>
      status === "done" ? "done" : status === "cancelled" ? "closed" : status === "in_progress" ? "started" : "unstarted",
  }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, title, children }: { href: string; title?: string; children: React.ReactNode }) => (
    <a href={href} title={title}>
      {children}
    </a>
  ),
}));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("./issue-agent-activity-indicator", () => ({ IssueAgentActivityIndicator: () => null }));
vi.mock("./status-icon", () => ({ StatusIcon: () => null }));

const issue = (n: number, status: string, title: string, blockedBy: IssueBlocker[] = []): Issue =>
  ({
    id: `issue-${n}`,
    number: n,
    identifier: `MUL-${n}`,
    title,
    status,
    assignee_type: null,
    assignee_id: null,
    parent_issue_id: "parent",
    blocked_by: blockedBy,
  }) as unknown as Issue;

const ref = (n: number, status: string, title = `Issue ${n}`, via = "manual"): IssueBlocker => ({
  id: `issue-${n}`,
  identifier: `MUL-${n}`,
  title,
  status: status as IssueBlocker["status"],
  via,
  closed: status === "done" || status === "cancelled",
});

function renderGraph(issues: Issue[], locale: "en" | "zh-Hans" = "en") {
  return renderWithI18n(<SubIssueGraph issues={issues} />, { locale });
}

/** Each node's state by identifier, as the graph marks it. */
function states(graph: HTMLElement): Record<string, string | null> {
  return Object.fromEntries(
    within(graph)
      .getAllByRole("listitem")
      .map((item) => [item.textContent?.match(/MUL-\d+/)?.[0] ?? "", item.getAttribute("data-state")]),
  );
}

/** The drawn edges as "source>target kind", sorted. */
function edges(graph: HTMLElement): string[] {
  return [...graph.querySelectorAll("[data-edge]")]
    .map(
      (edge) =>
        `${edge.getAttribute("data-from")}>${edge.getAttribute("data-to")} ${edge.getAttribute("data-edge")}`,
    )
    .sort();
}

describe("SubIssueGraph", () => {
  it("shows what is done, running, ready and waiting, and for which issue", async () => {
    renderGraph([
      issue(1, "done", "Design"),
      issue(2, "in_progress", "API", [ref(1, "done")]),
      issue(3, "todo", "UI", [ref(1, "done")]),
      issue(4, "todo", "Integration test", [ref(2, "in_progress"), ref(3, "todo")]),
      issue(5, "todo", "Docs"),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({
      "MUL-1": "done",
      "MUL-2": "active",
      "MUL-3": "ready",
      "MUL-4": "waiting",
      "MUL-5": "ready",
    });
    const waiting = within(graph).getByRole("link", { name: /MUL-4\s*Integration test/ });
    expect(waiting).toHaveAttribute("title", "Waiting for MUL-2, MUL-3");
    expect(waiting).toHaveAttribute("href", "/ws/issues/MUL-4");
    // Two edges out of the done design are met; the two into the test are not.
    expect(graph.querySelectorAll('[data-edge="met"]')).toHaveLength(2);
    expect(graph.querySelectorAll('[data-edge="pending"]')).toHaveLength(2);
  });

  // A blocker's ref can lag behind the sub-issue the host passes, which is live.
  it("trusts the live sub-issue status over a stale blocker ref", async () => {
    renderGraph([issue(1, "done", "Design"), issue(2, "todo", "API", [ref(1, "todo")])]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "done", "MUL-2": "ready" });
  });

  // A cancelled blocker ends the wait, but what it was to deliver never came.
  it("marks the edge from a cancelled issue as broken and the waiter as ready", async () => {
    renderGraph([issue(1, "cancelled", "Design"), issue(2, "todo", "API", [ref(1, "cancelled")])]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "cancelled", "MUL-2": "ready" });
    expect(graph.querySelectorAll('[data-edge="broken"]')).toHaveLength(1);
  });

  it("draws stage waits like any other blocker", async () => {
    renderGraph([issue(1, "todo", "Research"), issue(2, "backlog", "Build", [ref(1, "todo", "Research", "stage")])]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "ready", "MUL-2": "waiting" });
  });

  // A stage waits for every earlier one; the edge past the middle stage says nothing new.
  it("draws stages as a chain, without the waits the chain implies", async () => {
    const stage = (n: number, status: string) => ref(n, status, `Issue ${n}`, "stage");
    renderGraph([
      issue(1, "done", "Research"),
      issue(2, "todo", "Build", [stage(1, "done")]),
      issue(3, "todo", "Ship", [stage(1, "done"), stage(2, "todo")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    // Research to Ship would be a second met edge.
    expect(edges(graph)).toEqual(["MUL-1>MUL-2 met", "MUL-2>MUL-3 pending"]);
  });

  it("draws stages with a finished prefix as the same chain", async () => {
    const stage = (n: number, status: string) => ref(n, status, `Issue ${n}`, "stage");
    const statuses = ["done", "done", "in_progress", "todo", "todo"];
    renderGraph(
      statuses.map((status, index) =>
        issue(
          index + 1,
          status,
          `Stage ${index + 1}`,
          statuses.slice(0, index).map((earlier, at) => stage(at + 1, earlier)),
        ),
      ),
    );

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({
      "MUL-1": "done",
      "MUL-2": "done",
      "MUL-3": "active",
      "MUL-4": "waiting",
      "MUL-5": "waiting",
    });
    expect(edges(graph)).toEqual([
      "MUL-1>MUL-2 met",
      "MUL-2>MUL-3 met",
      "MUL-3>MUL-4 pending",
      "MUL-4>MUL-5 pending",
    ]);
  });

  // The chain through a done issue holds nothing back: the wait past it is the one in force.
  it("draws a wait whose chain passes through a done issue", async () => {
    const stage = (n: number, status: string) => ref(n, status, `Issue ${n}`, "stage");
    renderGraph([
      issue(1, "in_progress", "Research"),
      issue(2, "done", "Build", [stage(1, "in_progress")]),
      issue(3, "todo", "Ship", [stage(1, "in_progress"), stage(2, "done")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "active", "MUL-2": "stale", "MUL-3": "waiting" });
    expect(within(graph).getByRole("link", { name: /MUL-3\s*Ship/ })).toHaveAttribute("title", "Waiting for MUL-1");
    expect(edges(graph)).toEqual(["MUL-1>MUL-2 stale", "MUL-1>MUL-3 pending", "MUL-2>MUL-3 met"]);
  });

  // Without it the only edge into the waiter would be the broken one.
  it("draws a wait whose chain passes through a cancelled issue", async () => {
    renderGraph([
      issue(1, "todo", "Research"),
      issue(2, "cancelled", "Build", [ref(1, "todo")]),
      issue(3, "todo", "Ship", [ref(1, "todo"), ref(2, "cancelled")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "ready", "MUL-2": "cancelled", "MUL-3": "waiting" });
    expect(edges(graph)).toEqual(["MUL-1>MUL-2 pending", "MUL-1>MUL-3 pending", "MUL-2>MUL-3 broken"]);
  });

  it("drops a wait on a finished issue whatever the chain passes through", async () => {
    renderGraph([
      issue(1, "done", "Research"),
      issue(2, "cancelled", "Build", [ref(1, "done")]),
      issue(3, "todo", "Ship", [ref(1, "done"), ref(2, "cancelled")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)["MUL-3"]).toBe("ready");
    expect(edges(graph)).toEqual(["MUL-1>MUL-2 met", "MUL-2>MUL-3 broken"]);
  });

  it("drops a wait implied by a longer chain", async () => {
    renderGraph([
      issue(1, "todo", "Design"),
      issue(2, "todo", "API", [ref(1, "todo")]),
      issue(3, "todo", "UI", [ref(2, "todo")]),
      issue(4, "todo", "Docs", [ref(3, "todo"), ref(1, "todo")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(edges(graph)).toEqual(["MUL-1>MUL-2 pending", "MUL-2>MUL-3 pending", "MUL-3>MUL-4 pending"]);
    expect(within(graph).getByRole("link", { name: /MUL-4\s*Docs/ })).toHaveAttribute(
      "title",
      "Waiting for MUL-3, MUL-1",
    );
  });

  // Only the far end of the chain is finished; up to it the chain still holds.
  it("draws a wait past a finished issue deeper in a longer chain", async () => {
    renderGraph([
      issue(1, "todo", "Design"),
      issue(2, "todo", "API", [ref(1, "todo")]),
      issue(3, "done", "UI", [ref(1, "todo"), ref(2, "todo")]),
      issue(4, "todo", "Docs", [ref(1, "todo"), ref(3, "done")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(edges(graph)).toEqual([
      "MUL-1>MUL-2 pending",
      "MUL-1>MUL-4 pending",
      "MUL-2>MUL-3 stale",
      "MUL-3>MUL-4 met",
    ]);
  });

  // Neither path through a diamond implies an edge of the other.
  it("keeps every edge of a diamond", async () => {
    renderGraph([
      issue(1, "todo", "Design"),
      issue(2, "todo", "API", [ref(1, "todo")]),
      issue(3, "todo", "UI", [ref(1, "todo")]),
      issue(4, "todo", "Integration test", [ref(2, "todo"), ref(3, "todo")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(edges(graph)).toEqual([
      "MUL-1>MUL-2 pending",
      "MUL-1>MUL-3 pending",
      "MUL-2>MUL-4 pending",
      "MUL-3>MUL-4 pending",
    ]);
  });

  it("draws a manual wait that the stages do not imply", async () => {
    const stage = (n: number) => ref(n, "todo", `Issue ${n}`, "stage");
    renderGraph([
      issue(1, "todo", "Research"),
      issue(2, "todo", "Build", [stage(1)]),
      issue(3, "todo", "Ship", [stage(1), stage(2)]),
      issue(4, "todo", "Announce", [ref(1, "todo")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    // The chain of stages, and Research to Announce beside it.
    expect(edges(graph)).toEqual(["MUL-1>MUL-2 pending", "MUL-1>MUL-4 pending", "MUL-2>MUL-3 pending"]);
    expect(states(graph)["MUL-4"]).toBe("waiting");
  });

  // The server refuses cycles; one that arrives anyway must not erase the graph.
  it("keeps the edges of a cycle, and those into what waits for it", async () => {
    renderGraph([
      issue(1, "todo", "Server", [ref(2, "todo")]),
      issue(2, "todo", "Client", [ref(1, "todo")]),
      issue(3, "todo", "Docs", [ref(1, "todo"), ref(2, "todo")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(edges(graph)).toEqual([
      "MUL-1>MUL-2 pending",
      "MUL-1>MUL-3 pending",
      "MUL-2>MUL-1 pending",
      "MUL-2>MUL-3 pending",
    ]);
  });

  // A reopened upstream: what was built on it is not waiting, it went ahead.
  it("marks work that went ahead while what it depends on is not done", async () => {
    renderGraph([
      issue(1, "in_progress", "Contract"),
      issue(2, "in_progress", "Server", [ref(1, "in_progress")]),
      issue(3, "done", "Client", [ref(1, "in_progress")]),
      issue(4, "todo", "Docs", [ref(1, "in_progress")]),
    ]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "active", "MUL-2": "stale", "MUL-3": "stale", "MUL-4": "waiting" });
    expect(within(graph).getByRole("link", { name: /MUL-3\s*Client/ })).toHaveAttribute(
      "title",
      "Upstream not done: MUL-1",
    );
    expect(graph.querySelectorAll('[data-edge="stale"]')).toHaveLength(2);
    expect(graph.querySelectorAll('[data-edge="pending"]')).toHaveLength(1);
  });

  // Starting after a cancelled blocker is what the release is for.
  it("does not mark work that went ahead after its blocker was cancelled", async () => {
    renderGraph([issue(1, "cancelled", "Contract"), issue(2, "in_progress", "Server", [ref(1, "cancelled")])]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-1": "cancelled", "MUL-2": "active" });
    expect(graph.querySelectorAll('[data-edge="broken"]')).toHaveLength(1);
  });

  it("draws an issue from elsewhere that a sub-issue waits for", async () => {
    renderGraph([issue(2, "todo", "API", [ref(90, "todo", "Shared library")])], "zh-Hans");

    const graph = await screen.findByRole("region", { name: "依赖图" });
    expect(within(graph).getByRole("link", { name: /MUL-90\s*Shared library/ })).toHaveAttribute(
      "title",
      "不是本任务的子任务",
    );
    expect(within(graph).getByRole("link", { name: /MUL-2\s*API/ })).toHaveAttribute("title", "等待 MUL-90");
    expect(edges(graph)).toEqual(["MUL-90>MUL-2 pending"]);
  });

  it("draws a wait for an unfinished issue from elsewhere past a done sub-issue", async () => {
    const shared = ref(90, "todo", "Shared library");
    renderGraph([issue(2, "done", "API", [shared]), issue(3, "todo", "UI", [shared, ref(2, "done")])]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-90": "ready", "MUL-2": "stale", "MUL-3": "waiting" });
    expect(edges(graph)).toEqual(["MUL-2>MUL-3 met", "MUL-90>MUL-2 stale", "MUL-90>MUL-3 pending"]);
  });

  it("drops a wait for a finished issue from elsewhere that a chain implies", async () => {
    const shared = ref(90, "done", "Shared library");
    renderGraph([issue(2, "todo", "API", [shared]), issue(3, "todo", "UI", [shared, ref(2, "todo")])]);

    const graph = await screen.findByRole("region", { name: "Dependency graph" });
    expect(states(graph)).toEqual({ "MUL-90": "done", "MUL-2": "ready", "MUL-3": "waiting" });
    expect(edges(graph)).toEqual(["MUL-2>MUL-3 pending", "MUL-90>MUL-2 met"]);
  });

  it("opens the whole graph in a dialog, and closes it when a node is followed", async () => {
    renderGraph([issue(1, "todo", "Design"), issue(2, "todo", "API", [ref(1, "todo")])]);

    await userEvent.click(await screen.findByRole("button", { name: "Expand" }));

    const dialog = await screen.findByRole("dialog", { name: "Dependency graph" });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    const node = within(dialog).getByRole("link", { name: /MUL-2\s*API/ });
    node.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(node);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("can be folded away", async () => {
    renderGraph([issue(1, "todo", "Design"), issue(2, "todo", "API", [ref(1, "todo")])]);

    const toggle = await screen.findByRole("button", { name: "Dependency graph", expanded: true });
    await userEvent.click(toggle);

    expect(screen.getByRole("button", { name: "Dependency graph", expanded: false })).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("renders nothing while no sub-issue waits for anything", () => {
    const { container } = renderGraph([issue(1, "todo", "Design"), issue(2, "todo", "API")]);
    expect(container).toBeEmptyDOMElement();
  });
});
