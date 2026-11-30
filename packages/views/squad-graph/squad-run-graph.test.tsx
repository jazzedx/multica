import { useMemo, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SquadGraph, SquadGraphIssue, SquadGraphRun } from "@multica/core/squads";
import type { SupportedLocale } from "@multica/core/i18n";
import { renderWithI18n } from "../test/i18n";
import { SquadRunGraphPanel, SquadRunGraphSection } from "./squad-run-graph";
import { buildSquadGraphModel, type SquadGraphMemberInput } from "./squad-graph-model";
import type { SquadRunGraph } from "./use-squad-run-graph";

const NAMES: Record<string, string> = { lead: "Ada", dev: "Turing", qa: "Kepler", jazzed: "jazzed", lin: "Lin" };

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: (_type: string, id: string) => NAMES[id] ?? id }),
}));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({
    issueDetail: (ref: string) => `/ws/issues/${ref}`,
    agentDetail: (id: string) => `/ws/agents/${id}`,
  }),
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({ colorOf: () => undefined, iconOf: () => undefined, categoryOf: () => "started" }),
}));
vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("../navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("../issues/components/status-icon", () => ({ StatusIcon: () => null }));
vi.mock("../issues/utils/status-label", () => ({ useStatusLabel: () => (status: string) => status }));
vi.mock("../common/task-transcript/transcript-button", () => ({
  TranscriptButton: ({ title }: { title: string }) => <button type="button">{title}</button>,
}));

const issue = (id: string, over: Partial<SquadGraphIssue> = {}): SquadGraphIssue => ({
  id,
  identifier: `MUL-${id}`,
  title: `Issue ${id}`,
  status: "in_progress",
  status_category: "in_progress",
  assignee_type: "squad",
  assignee_id: "squad-1",
  parent_issue_id: null,
  creator_type: "member",
  creator_id: "jazzed",
  assigned_to_squad: true,
  blocked_by: [],
  blocked_count: 0,
  updated_at: "2026-11-30T10:00:00Z",
  ...over,
});

let clock = 0;
const run = (id: string, agent: string, on: string, status: string, over: Partial<SquadGraphRun> = {}): SquadGraphRun => ({
  id,
  agent_id: agent,
  restricted: false,
  runtime_id: "runtime-1",
  issue_id: on,
  status,
  is_leader_task: agent === "lead",
  sources: [],
  trigger_author_type: null,
  trigger_author_id: null,
  retry_of_task_id: null,
  rerun_of_task_id: null,
  originator_user_id: null,
  accountable_user_id: null,
  created_at: new Date(Date.UTC(2026, 10, 30, 10, clock++)).toISOString(),
  started_at: null,
  completed_at: null,
  failure_reason: null,
  tool_calls: 0,
  last_tool: null,
  last_tool_seq: 0,
  ...over,
});
const from = (agent: string): Pick<SquadGraphRun, "sources"> => ({
  sources: [{ task_id: `${agent}-run`, agent_id: agent, via: "trigger", comment_id: null }],
});

const ROSTER: SquadGraphMemberInput[] = ["lead", "dev", "qa"].map((id) => ({
  type: "agent",
  id,
  name: NAMES[id]!,
  role: "",
  presence: "idle",
}));

const snapshot = (issues: SquadGraphIssue[], runs: SquadGraphRun[], over: Partial<SquadGraph> = {}): SquadGraph => ({
  squad_id: "squad-1",
  window_hours: 24,
  generated_at: "2026-11-30T10:30:00Z",
  issues,
  runs,
  truncated: false,
  ...over,
});

// jazzed's issue 1 goes Ada -> Turing -> Kepler; Lin's issue 2 goes Ada -> Turing.
const TWO_REQUESTERS = () =>
  snapshot(
    [issue("1"), issue("2", { creator_id: "lin" })],
    [
      run("r1", "lead", "1", "completed"),
      run("r2", "dev", "1", "running", { ...from("lead"), tool_calls: 3, last_tool: "bash" }),
      run("r3", "qa", "1", "queued", from("dev")),
      run("r4", "lead", "2", "completed"),
      run("r5", "dev", "2", "queued", from("lead")),
    ],
  );

/** The page's wiring without the query: one graph, and what is picked on it. */
function Harness({ graph, over }: { graph: SquadGraph | null; over?: Partial<SquadRunGraph> }) {
  const [requester, setRequester] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const full = useMemo(
    () => (graph ? buildSquadGraphModel({ graph, leaderId: "lead", members: ROSTER, maxIssues: Number.POSITIVE_INFINITY }) : null),
    [graph],
  );
  const state: SquadRunGraph = {
    status: graph ? "ready" : "loading",
    refreshing: false,
    retry: () => {},
    graph,
    leaderId: "lead",
    roster: ROSTER,
    full,
    windowHours: 24,
    setWindowHours: () => {},
    requester,
    setRequester: (next) => {
      setRequester(next);
      setSelected(null);
    },
    selected,
    select: (id) => setSelected((current) => (current === id ? null : id)),
    ...over,
  };
  return (
    <>
      <SquadRunGraphSection run={state} />
      <aside aria-label="panel">
        <SquadRunGraphPanel run={state} />
      </aside>
    </>
  );
}

function renderGraph(graph: SquadGraph | null, over?: Partial<SquadRunGraph>, locale: SupportedLocale = "en") {
  return renderWithI18n(<Harness graph={graph} over={over} />, { locale });
}

const node = (id: string) => document.querySelector(`[data-node="${id}"]`) as HTMLElement;
const lit = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>("[data-node]")]
      .filter((element) => !element.dataset.node!.startsWith("outcome:"))
      .map((element) => [element.dataset.node, element.dataset.lit === "true"]),
  );

describe("SquadRunGraphSection", () => {
  it("says so when the window holds no work, and has nothing to expand", () => {
    renderGraph(snapshot([], []));
    expect(screen.getByText("No runs in this time window.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand graph" })).toBeDisabled();
    expect(document.querySelector("[data-node]")).toBeNull();
  });

  it("offers a retry when the snapshot could not be read", async () => {
    const retry = vi.fn();
    renderGraph(null, { status: "error", retry });
    expect(screen.getByText("Couldn't load the run graph.")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("draws issues, agents and the edges between them, with how many runs are going", () => {
    renderGraph(TWO_REQUESTERS());
    expect(screen.getByText("1 running")).toBeInTheDocument();
    expect(within(node("issue:1")).getByText("Issue 1")).toBeInTheDocument();
    expect(node("agent:dev")).toHaveAttribute("data-state", "running");
    expect(within(node("agent:dev")).getByText("MUL-1 · bash")).toBeInTheDocument();
    // Turing has a second run waiting behind the one it is on.
    expect(within(node("agent:dev")).getByText("+1")).toBeInTheDocument();
    expect(document.querySelector('[data-edge="handoff"][data-state="running"]')).not.toBeNull();
  });

  it("dims everyone else's work when a requester is picked, and lists theirs in the panel", async () => {
    const user = userEvent.setup();
    renderGraph(TWO_REQUESTERS());
    const filter = screen.getByRole("group", { name: "Requested by" });
    expect(within(filter).getByRole("button", { name: /All/ })).toHaveAttribute("aria-pressed", "true");

    await user.click(within(filter).getByRole("button", { name: /Lin/ }));

    expect(within(filter).getByRole("button", { name: /Lin/ })).toHaveAttribute("aria-pressed", "true");
    expect(lit()).toEqual({ "issue:1": false, "issue:2": true, "agent:lead": true, "agent:dev": true, "agent:qa": false });
    const panel = screen.getByRole("complementary", { name: "panel" });
    expect(within(panel).getByText("Issue 2")).toBeInTheDocument();
    expect(within(panel).queryByText("Issue 1")).toBeNull();

    // Picking the same requester again clears the filter.
    await user.click(within(filter).getByRole("button", { name: /Lin/ }));
    expect(Object.values(lit()).every(Boolean)).toBe(true);
  });

  it("has no requester filter when one person asked for everything", () => {
    renderGraph(snapshot([issue("1"), issue("2")], [run("r1", "lead", "1", "running")]));
    expect(screen.queryByRole("group", { name: "Requested by" })).toBeNull();
  });

  it("lights the whole chain of a selected issue and shows its runs in the panel", async () => {
    const user = userEvent.setup();
    renderGraph(TWO_REQUESTERS());

    await user.click(within(node("issue:1")).getByRole("button"));

    expect(within(node("issue:1")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(lit()).toEqual({ "issue:1": true, "issue:2": false, "agent:lead": true, "agent:dev": true, "agent:qa": true });
    const panel = screen.getByRole("complementary", { name: "panel" });
    expect(within(panel).getByRole("link", { name: "MUL-1" })).toHaveAttribute("href", "/ws/issues/MUL-1");
    expect(panel.querySelectorAll("[data-run]")).toHaveLength(3);
    // The run in flight says what it is doing; each one opens its transcript.
    expect(within(panel).getByText("bash")).toBeInTheDocument();
    expect(within(panel).getAllByRole("button", { name: "View transcript" })).toHaveLength(3);

    await user.click(within(panel).getByRole("button", { name: "Clear selection" }));
    expect(Object.values(lit()).every(Boolean)).toBe(true);
  });

  it("draws runs on issues the viewer may not see as one untitled node", async () => {
    const user = userEvent.setup();
    renderGraph(
      snapshot(
        [issue("1")],
        [
          run("r1", "lead", "1", "completed"),
          run("r2", "lead", "", "completed", { restricted: true, runtime_id: "" }),
          run("r3", "dev", "", "running", { restricted: true, runtime_id: "", ...from("lead") }),
        ],
      ),
    );
    const hidden = node("restricted:issues");
    expect(hidden).toHaveAttribute("data-state", "running");
    expect(within(hidden).getByText("Restricted issues")).toBeInTheDocument();
    expect(within(hidden).getByText("2 runs")).toBeInTheDocument();
    // The agent is shown as busy without naming what with.
    expect(within(node("agent:dev")).getByText("Restricted issues")).toBeInTheDocument();

    await user.click(within(hidden).getByRole("button"));

    expect(lit()).toEqual({ "issue:1": false, "restricted:issues": true, "agent:lead": true, "agent:dev": true, "agent:qa": false });
    const panel = screen.getByRole("complementary", { name: "panel" });
    expect(within(panel).getByText("You don't have access to the issues these runs belong to.")).toBeInTheDocument();
    expect(panel.querySelectorAll("[data-run]")).toHaveLength(2);
    // Nothing to link to and no transcript to open.
    expect(within(panel).queryByRole("link")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "View transcript" })).toBeNull();
  });

  it("says when the server left older activity out", () => {
    renderGraph(snapshot([issue("1")], [run("r1", "lead", "1", "running")], { truncated: true }));
    expect(screen.getByText("Showing the most recent activity only.")).toBeInTheDocument();
  });

  it("folds a long backlog into one node that opens the full graph", async () => {
    const issues = Array.from({ length: 8 }, (_, index) => issue(String(index + 1)));
    renderGraph(snapshot(issues, []));
    expect(document.querySelectorAll('[data-kind="issue"]')).toHaveLength(5);

    await userEvent.setup().click(screen.getByRole("button", { name: "3 more" }));

    const dialog = await screen.findByRole("dialog", { name: "Run graph" });
    expect(dialog.querySelectorAll('[data-kind="issue"]')).toHaveLength(8);
    expect(within(dialog).getByText("Select a node to see its runs.")).toBeInTheDocument();
  });

  it.each([
    ["zh-Hans", "运行图", "排队中"],
    // Written in English and Simplified Chinese only; the rest read the English.
    ["ja", "Run graph", "Queued"],
  ] as const)("reads its own copy in %s", (locale, title, queued) => {
    renderGraph(TWO_REQUESTERS(), undefined, locale);
    expect(screen.getByRole("heading", { level: 2, name: title })).toBeInTheDocument();
    expect(screen.getAllByText(queued).length).toBeGreaterThan(0);
  });
});
