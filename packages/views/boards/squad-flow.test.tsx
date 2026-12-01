import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Collaboration, CollaborationIssue, CollaborationRun, CollaborationWindow } from "@multica/core/collaboration";
import type { SupportedLocale } from "@multica/core/i18n";
import type { Squad, SquadMember, SquadMemberStatus } from "@multica/core/types";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { renderWithI18n } from "../test/i18n";
import { OVERFLOW_NODE_ID, RESTRICTED_NODE_ID, agentNodeId, issueNodeId } from "./boards-model";
import { SquadFlowCard } from "./squad-flow";
import { useSquadFlow } from "./use-squad-flow";

const NAMES: Record<string, string> = { lead: "Ada", dev: "Turing", qa: "Kepler", jazzed: "jazzed", lin: "Lin" };
const SQUAD = "squad-1";

const backend = vi.hoisted(() => ({
  request: vi.fn(),
  listSquads: vi.fn(),
  getSquad: vi.fn(),
  listSquadMembers: vi.fn(),
  getSquadMemberStatus: vi.fn(),
}));
const live = vi.hoisted(() => vi.fn());
const { request } = backend;

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: backend,
}));
vi.mock("@multica/core/collaboration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/collaboration")>()),
  useCollaborationLive: live,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: (_type: string, id: string) => NAMES[id] ?? id }),
}));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({
    issueDetail: (ref: string) => `/ws/issues/${ref}`,
    agentDetail: (id: string) => `/ws/agents/${id}`,
    squadDetail: (id: string) => `/ws/squads/${id}`,
  }),
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({ colorOf: () => undefined, iconOf: () => undefined, categoryOf: () => "started" }),
}));
vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("../navigation", () => ({
  AppLink: ({ href, newTabTitle, children }: { href: string; newTabTitle?: string; children: React.ReactNode }) => (
    <a href={href} data-tab-title={newTabTitle}>
      {children}
    </a>
  ),
}));
vi.mock("../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("../issues/components/status-icon", () => ({ StatusIcon: () => null }));
vi.mock("../issues/utils/status-label", () => ({ useStatusLabel: () => (status: string) => status }));
vi.mock("../common/task-transcript/transcript-button", () => ({
  TranscriptButton: ({ title }: { title: string }) => <button type="button">{title}</button>,
}));

const issue = (id: string, over: Partial<CollaborationIssue> = {}): CollaborationIssue => ({
  id,
  identifier: `MUL-${id}`,
  title: `Issue ${id}`,
  status: "in_progress",
  status_category: "in_progress",
  assignee_type: "squad",
  assignee_id: SQUAD,
  parent_issue_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "jazzed",
  requester_id: null,
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-11-30T09:00:00Z",
  updated_at: "2026-11-30T10:00:00Z",
  ...over,
});

let clock = 0;
const run = (id: string, agent: string, on: string, status: string, over: Partial<CollaborationRun> = {}): CollaborationRun => ({
  id,
  agent_id: agent,
  squad_id: SQUAD,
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
const from = (agent: string): Pick<CollaborationRun, "sources"> => ({
  sources: [{ task_id: `${agent}-run`, agent_id: agent, via: "trigger", comment_id: null }],
});

const snapshot = (issues: CollaborationIssue[], runs: CollaborationRun[], over: Partial<Collaboration> = {}): Collaboration => ({
  window_hours: 24,
  generated_at: "2026-11-30T10:30:00Z",
  issues,
  runs,
  unattached: [],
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

const THE_SQUAD = { id: SQUAD, name: "Builders", leader_id: "lead" } as Squad;
const member = (id: string, type: SquadMember["member_type"] = "agent", role: string | null = null) =>
  ({ id: `m-${id}`, squad_id: SQUAD, member_type: type, member_id: id, role }) as SquadMember;
const presence = (id: string, status: string) => ({ member_id: id, status }) as SquadMemberStatus;

/** What the server knows of the squad: the list it is on, its roster, who could take work. */
function seed({
  squads = [THE_SQUAD],
  members = [member("lead"), member("dev"), member("qa")],
  statuses = members.filter((entry) => entry.member_type === "agent").map((entry) => presence(entry.member_id, "idle")),
}: { squads?: Squad[]; members?: SquadMember[]; statuses?: SquadMemberStatus[] } = {}) {
  backend.listSquads.mockResolvedValue(squads);
  backend.listSquadMembers.mockResolvedValue(members);
  backend.getSquadMemberStatus.mockResolvedValue({ members: statuses });
}

/** With no `data`, the test has said what the snapshot request answers. */
function renderCard(
  data: Collaboration | null,
  { locale = "en", reveal = false }: { locale?: SupportedLocale; reveal?: boolean } = {},
) {
  if (data) request.mockResolvedValue(data);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const card = (windowHours: CollaborationWindow) => (
    <QueryClientProvider client={qc}>
      <SquadFlowCard squadId={SQUAD} windowHours={windowHours} reveal={reveal} onClose={onClose} />
    </QueryClientProvider>
  );
  const view = renderWithI18n(card(24), { locale });
  return { qc, onClose, setWindow: (windowHours: CollaborationWindow) => view.rerender(card(windowHours)) };
}

/** The card once its graph is drawn. */
async function drawCard(data: Collaboration, options?: Parameters<typeof renderCard>[1]) {
  const view = renderCard(data, options);
  await waitFor(() => expect(document.querySelector("[data-node]")).not.toBeNull());
  return view;
}

const lead = agentNodeId(SQUAD, "lead");
const dev = agentNodeId(SQUAD, "dev");
const qa = agentNodeId(SQUAD, "qa");
const node = (id: string) => document.querySelector(`[data-node="${id}"]`) as HTMLElement;
const selection = () => screen.getByRole("complementary", { name: "Selection" });
const HINT = "Select a node to see what is behind it.";
const lit = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>("[data-node]")]
      .filter((element) => !element.dataset.node!.startsWith("outcome:"))
      .map((element) => [element.dataset.node, element.dataset.lit === "true"]),
  );

beforeEach(() => seed());

afterEach(() => {
  for (const mock of Object.values(backend)) mock.mockReset();
  live.mockClear();
});

describe("SquadFlowCard", () => {
  it("names the squad with a link to its page, and closes from its header", async () => {
    const { onClose } = await drawCard(TWO_REQUESTERS());
    const card = screen.getByRole("region", { name: "Run graph Builders" });
    const link = within(card).getByRole("link", { name: "Builders" });
    expect(link).toHaveAttribute("href", `/ws/squads/${SQUAD}`);
    expect(link).toHaveAttribute("data-tab-title", "Builders");
    // The page that opened it keeps the snapshots live; the card does not ask twice.
    expect(live).not.toHaveBeenCalled();

    await userEvent.setup().click(within(card).getByRole("button", { name: "Close run graph" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says so when the range holds no work", async () => {
    renderCard(snapshot([], []));
    expect(await screen.findByText("No runs in this time range.")).toBeInTheDocument();
    expect(document.querySelector("[data-node]")).toBeNull();
    // Still the squad's card: it can be closed, and the squad opened.
    expect(screen.getByRole("link", { name: "Builders" })).toBeInTheDocument();
    // A count of nothing running is not worth a place in the header.
    expect(screen.queryByText(/running/)).toBeNull();
  });

  it("draws a squad whose only work waits for review, with no run in the range", async () => {
    // Nothing ran and nothing is left to pick up, but the issue is still the squad's open business.
    await drawCard(snapshot([issue("1", { status_category: "in_review" })], []));
    expect(node("outcome:review")).toHaveTextContent("MUL-1");
    expect(document.querySelector('[data-kind="issue"]')).toBeNull();
    expect(screen.queryByText("No runs in this time range.")).toBeNull();
  });

  it("counts an issue finished before the range as no work in it", async () => {
    renderCard(snapshot([issue("1", { status_category: "done" })], []));
    expect(await screen.findByText("No runs in this time range.")).toBeInTheDocument();
  });

  it("holds the graph's place while the snapshot is on its way", async () => {
    let arrive!: (data: Collaboration) => void;
    request.mockReturnValue(new Promise<Collaboration>((resolve) => (arrive = resolve)));
    renderCard(null);
    const card = await screen.findByRole("region", { name: "Run graph Builders" });
    const placeholder = () => card.querySelector('[data-slot="skeleton"]');
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(placeholder()).not.toBeNull();
    expect(card.querySelector("[data-node]")).toBeNull();
    expect(screen.queryByText("Couldn't load the run graph.")).toBeNull();
    expect(screen.queryByText("No runs in this time range.")).toBeNull();

    await act(async () => arrive(TWO_REQUESTERS()));
    await waitFor(() => expect(node(lead)).not.toBeNull());
    expect(placeholder()).toBeNull();
  });

  it("offers a retry when the squad list could not be read", async () => {
    backend.listSquads.mockRejectedValueOnce(new Error("boom"));
    renderCard(TWO_REQUESTERS());
    expect(await screen.findByText("Couldn't load the run graph.")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(node(lead)).not.toBeNull());
    expect(backend.listSquads).toHaveBeenCalledTimes(2);
  });

  it("offers a retry when the snapshot could not be read", async () => {
    request.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(TWO_REQUESTERS());
    renderCard(null);
    expect(await screen.findByText("Couldn't load the run graph.")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(node(lead)).not.toBeNull());
  });

  it("draws issues, agents and the edges between them, with how many runs are going", async () => {
    await drawCard(TWO_REQUESTERS());
    expect(screen.getByText("1 running")).toBeInTheDocument();
    for (const column of ["Issues", "Leader", "Members", "Outcomes"]) expect(screen.getByText(column)).toBeInTheDocument();
    expect(within(node(issueNodeId("1"))).getByText("Issue 1")).toBeInTheDocument();
    expect(node(dev)).toHaveAttribute("data-state", "running");
    expect(within(node(dev)).getByText("MUL-1 · bash")).toBeInTheDocument();
    // Turing has a second run waiting behind the one it is on.
    expect(within(node(dev)).getByText("+1")).toBeInTheDocument();
    expect(document.querySelector('[data-edge="handoff"][data-state="running"]')).not.toBeNull();
    // Nothing is picked yet.
    expect(within(selection()).getByText(HINT)).toBeInTheDocument();
    // What each line says about the work on it.
    expect(document.querySelector("[data-squad-flow] [data-legend]")!.textContent).toBe("RunningQueuedDoneFailed");
  });

  it("draws an issue assigned to the squad that nobody has picked up", async () => {
    await drawCard(snapshot([issue("1"), issue("2")], [run("r1", "lead", "1", "running")]));
    expect(within(node(issueNodeId("2"))).getByText("Issue 2")).toBeInTheDocument();
    // No line leaves it: nobody ran on it.
    expect(document.querySelectorAll('[data-edge="assign"]')).toHaveLength(1);
  });

  it("says whether an agent at rest could take work, and draws a person on the roster", async () => {
    seed({
      members: [member("lead"), member("dev"), member("lin", "member")],
      statuses: [presence("lead", "idle"), presence("dev", "offline")],
    });
    await drawCard(snapshot([issue("1")], []));
    await waitFor(() => expect(within(node(dev)).getByText("Offline")).toBeInTheDocument());
    expect(within(node(lead)).getByText("Idle")).toBeInTheDocument();
    expect(node("member:lin")).toHaveTextContent("Lin");
    expect(within(node("member:lin")).getByText("Member")).toBeInTheDocument();

    // A person on the roster can be picked like anyone else.
    await userEvent.setup().click(within(node("member:lin")).getByRole("button"));
    expect(within(selection()).getByText("Lin")).toBeInTheDocument();
  });

  it("dims everyone else's work when a requester is picked, and lists theirs beside the graph", async () => {
    const user = userEvent.setup();
    await drawCard(TWO_REQUESTERS());
    const filter = screen.getByRole("group", { name: "Requested by" });
    // Each chip counts the open issues behind it.
    expect(within(filter).getAllByRole("button").map((chip) => chip.textContent)).toEqual(["All2", "jazzed1", "Lin1"]);
    expect(within(filter).getByRole("button", { name: /All/ })).toHaveAttribute("aria-pressed", "true");

    await user.click(within(filter).getByRole("button", { name: /Lin/ }));

    expect(within(filter).getByRole("button", { name: /Lin/ })).toHaveAttribute("aria-pressed", "true");
    expect(lit()).toEqual({ [issueNodeId("1")]: false, [issueNodeId("2")]: true, [lead]: true, [dev]: true, [qa]: false });
    expect(within(selection()).getByText("Issue 2")).toBeInTheDocument();
    expect(within(selection()).queryByText("Issue 1")).toBeNull();

    // Picking the same requester again clears the filter.
    await user.click(within(filter).getByRole("button", { name: /Lin/ }));
    expect(Object.values(lit()).every(Boolean)).toBe(true);
    expect(within(selection()).getByText(HINT)).toBeInTheDocument();

    // So does clearing the selection, which leaves focus on the filter.
    await user.click(within(filter).getByRole("button", { name: /Lin/ }));
    await user.click(within(selection()).getByRole("button", { name: "Clear selection" }));
    expect(Object.values(lit()).every(Boolean)).toBe(true);
    expect(within(filter).getByRole("button", { name: /All/ })).toHaveFocus();
  });

  it("has no requester filter when one person asked for everything", async () => {
    await drawCard(snapshot([issue("1"), issue("2")], [run("r1", "lead", "1", "running")]));
    expect(screen.queryByRole("group", { name: "Requested by" })).toBeNull();
  });

  it("lights the whole chain of a selected issue and shows its runs beside the graph", async () => {
    const user = userEvent.setup();
    await drawCard(TWO_REQUESTERS());
    const picked = within(node(issueNodeId("1"))).getByRole("button");

    await user.click(picked);
    // The pointer is still on the node; what is lit is the pick's either way.
    expect(picked).toHaveAttribute("aria-pressed", "true");
    expect(lit()).toEqual({ [issueNodeId("1")]: true, [issueNodeId("2")]: false, [lead]: true, [dev]: true, [qa]: true });
    const panel = selection();
    expect(within(panel).getByRole("link", { name: "MUL-1" })).toHaveAttribute("href", "/ws/issues/MUL-1");
    // What a desktop tab opened from the link is called.
    expect(within(panel).getByRole("link", { name: "MUL-1" })).toHaveAttribute("data-tab-title", "MUL-1");
    expect(within(panel).getByText("Requested by")).toBeInTheDocument();
    expect(panel.querySelectorAll("[data-run]")).toHaveLength(3);
    // The run in flight says what it is doing; each one opens its transcript.
    expect(within(panel).getByText("bash")).toBeInTheDocument();
    expect(within(panel).getAllByRole("button", { name: "View transcript" })).toHaveLength(3);

    await user.unhover(picked);
    await user.click(within(panel).getByRole("button", { name: "Clear selection" }));
    expect(Object.values(lit()).every(Boolean)).toBe(true);
    // The button left with the pick; focus is back on the node it was on.
    expect(picked).toHaveFocus();
  });

  it("previews what a node would light while it is pointed at", async () => {
    const user = userEvent.setup();
    await drawCard(TWO_REQUESTERS());

    await user.hover(within(node(qa)).getByRole("button"));
    expect(lit()).toEqual({ [issueNodeId("1")]: false, [issueNodeId("2")]: false, [lead]: false, [dev]: true, [qa]: true });
    // Nothing was picked.
    expect(within(selection()).getByText(HINT)).toBeInTheDocument();

    await user.unhover(within(node(qa)).getByRole("button"));
    expect(Object.values(lit()).every(Boolean)).toBe(true);
  });

  it("numbers a line between two agents by its hand-offs, and a blocker line not at all", async () => {
    await drawCard(
      snapshot(
        [issue("1"), issue("2", { blocked_by: ["1"], blocked_count: 1 })],
        [
          run("r1", "dev", "1", "completed", from("lead")),
          run("r2", "dev", "2", "completed", from("lead")),
          run("r3", "dev", "2", "completed", from("lead")),
        ],
      ),
    );
    // Three hand-offs over two issues.
    const handoffs = document.querySelectorAll('[data-edge="handoff"]');
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]!.querySelector("text")).toHaveTextContent(/^3$/);
    // A blocker line names two issues and counts nothing.
    const blocker = document.querySelector('[data-edge="blocker"]');
    expect(blocker).not.toBeNull();
    expect(blocker!.querySelector("text")).toBeNull();
  });

  it("draws an agent that ran for the squad without being on its roster, and says so", async () => {
    const user = userEvent.setup();
    await drawCard(snapshot([issue("1", { status_category: "done" })], [run("r1", "lead", "1", "completed"), run("r2", "rev", "1", "completed", from("lead"))]));
    const guest = node(agentNodeId(SQUAD, "rev"));
    // The roster does not say whether it could take work; its runs are what is known.
    expect(within(guest).getByText("1 run")).toBeInTheDocument();
    await waitFor(() => expect(within(node(dev)).getByText("Idle")).toBeInTheDocument());

    await user.click(within(guest).getByRole("button"));
    expect(within(selection()).getByText("Not a member of this squad")).toBeInTheDocument();
    expect(selection().querySelectorAll("[data-run]")).toHaveLength(1);

    // An outcome lists the issues behind it.
    await user.click(within(node("outcome:done")).getByRole("button"));
    expect(within(selection()).getByRole("heading", { name: "Done" })).toBeInTheDocument();
    expect(within(selection()).getByRole("link", { name: "MUL-1" })).toBeInTheDocument();
  });

  it("names who an issue waits for, and an agent's runs by their issue", async () => {
    const user = userEvent.setup();
    await drawCard(
      snapshot(
        [issue("1"), issue("2", { blocked_by: ["1"], blocked_count: 1 })],
        [run("r1", "dev", "1", "failed", { failure_reason: "timeout" })],
      ),
    );
    expect(document.querySelector('[data-edge="blocker"]')).not.toBeNull();

    await user.click(within(node(issueNodeId("2"))).getByRole("button"));
    expect(within(selection()).getByText("Waiting for")).toBeInTheDocument();
    expect(within(selection()).getByRole("link", { name: "MUL-1" })).toBeInTheDocument();

    await user.click(within(node(dev)).getByRole("button"));
    const panel = selection();
    expect(within(panel).getByRole("link", { name: "Turing" })).toHaveAttribute("href", "/ws/agents/dev");
    expect(within(panel).getByRole("link", { name: "Turing" })).toHaveAttribute("data-tab-title", "Turing");
    expect(within(panel).getByText("Agent")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "MUL-1" })).toBeInTheDocument();
    // Why the run failed, in words.
    expect(panel.querySelector('[data-run="r1"]')).toHaveTextContent("Run timed out");
  });

  it("draws runs on issues the viewer may not see as one untitled node", async () => {
    const user = userEvent.setup();
    await drawCard(
      snapshot(
        [issue("1")],
        [
          run("r1", "lead", "1", "completed"),
          run("r2", "lead", "", "completed", { restricted: true, runtime_id: "" }),
          run("r3", "dev", "", "running", { restricted: true, runtime_id: "", ...from("lead") }),
        ],
      ),
    );
    const hidden = node(RESTRICTED_NODE_ID);
    expect(hidden).toHaveAttribute("data-state", "running");
    expect(within(hidden).getByText("Restricted issues")).toBeInTheDocument();
    expect(within(hidden).getByText("2 runs")).toBeInTheDocument();
    // The agent is shown as busy without naming what with.
    expect(within(node(dev)).getByText("Issue you cannot see")).toBeInTheDocument();

    await user.click(within(hidden).getByRole("button"));

    expect(lit()).toEqual({ [issueNodeId("1")]: false, [RESTRICTED_NODE_ID]: true, [lead]: true, [dev]: true, [qa]: false });
    const panel = selection();
    expect(within(panel).getByText("You don't have access to the issues these runs belong to.")).toBeInTheDocument();
    expect(panel.querySelectorAll("[data-run]")).toHaveLength(2);
    // Nothing to link to and no transcript to open.
    expect(within(panel).queryByRole("link")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "View transcript" })).toBeNull();
  });

  it("says when the server left older activity out", async () => {
    await drawCard(snapshot([issue("1")], [run("r1", "lead", "1", "running")], { truncated: true }));
    expect(screen.getByText("Showing recent activity only.")).toBeInTheDocument();
  });

  it("folds a long backlog into one node that shows the rest in place, and folds back", async () => {
    const user = userEvent.setup();
    const issues = Array.from({ length: 16 }, (_, index) => issue(String(index + 1)));
    await drawCard(snapshot(issues, []));
    expect(document.querySelectorAll('[data-kind="issue"]')).toHaveLength(13);
    expect(screen.queryByRole("button", { name: "Show fewer issues" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "3 more" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelectorAll('[data-kind="issue"]')).toHaveLength(16);
    expect(node(OVERFLOW_NODE_ID)).toBeNull();
    // The pressed node is gone; focus is on the way back.
    const fold = screen.getByRole("button", { name: "Show fewer issues" });
    expect(fold).toHaveFocus();

    // An issue the fold would hide is picked: folding drops the pick with it.
    await user.click(within(node(issueNodeId("16"))).getByRole("button"));
    expect(within(selection()).getByRole("link", { name: "MUL-16" })).toBeInTheDocument();
    await user.click(fold);

    expect(document.querySelectorAll('[data-kind="issue"]')).toHaveLength(13);
    expect(screen.queryByRole("button", { name: "Show fewer issues" })).toBeNull();
    expect(screen.getByRole("button", { name: "3 more" })).toHaveFocus();
    expect(within(selection()).getByText(HINT)).toBeInTheDocument();
  });

  it("lists a requester's issues whole beside a folded backlog", async () => {
    // Lin asked for more than the fold draws.
    const issues = Array.from({ length: 16 }, (_, index) => issue(String(index + 1), { creator_id: index === 0 ? "jazzed" : "lin" }));
    await drawCard(snapshot(issues, []));
    const filter = screen.getByRole("group", { name: "Requested by" });
    expect(within(filter).getAllByRole("button").map((chip) => chip.textContent)).toEqual(["All16", "Lin15", "jazzed1"]);

    await userEvent.setup().click(within(filter).getByRole("button", { name: /Lin/ }));
    expect(document.querySelectorAll('[data-kind="issue"]').length).toBeLessThan(15);
    // The list names ten and counts the rest: all fifteen are behind it, not just the ones drawn.
    expect(within(selection()).getAllByText(/^Issue \d+$/)).toHaveLength(10);
    expect(within(selection()).getByText("5 more")).toBeInTheDocument();
  });

  it("offers no fold for a backlog short enough to draw whole", async () => {
    const issues = Array.from({ length: 14 }, (_, index) => issue(String(index + 1)));
    await drawCard(snapshot(issues, []));
    expect(document.querySelectorAll('[data-kind="issue"]')).toHaveLength(14);
    expect(node(OVERFLOW_NODE_ID)).toBeNull();
  });

  it("asks again when the page's time range changes, dimmed until the new snapshot is in", async () => {
    const { qc, setWindow } = await drawCard(TWO_REQUESTERS());
    expect(request).toHaveBeenLastCalledWith(`/api/dashboard/collaboration?window_hours=24&squad_id=${SQUAD}`);
    const busy = () => document.querySelector('[data-squad-flow] [aria-busy="true"]');
    expect(busy()).toBeNull();

    let arrive!: (data: Collaboration) => void;
    request.mockReturnValue(new Promise<Collaboration>((resolve) => (arrive = resolve)));
    setWindow(168);

    await waitFor(() =>
      expect(request).toHaveBeenLastCalledWith(`/api/dashboard/collaboration?window_hours=168&squad_id=${SQUAD}`),
    );
    // The last range's graph stays up, marked as on its way out.
    expect(node(lead)).not.toBeNull();
    expect(busy()).not.toBeNull();

    await act(async () => arrive(snapshot([issue("9")], [run("r9", "lead", "9", "running")])));
    await waitFor(() => expect(node(issueNodeId("9"))).not.toBeNull());
    expect(busy()).toBeNull();
    // The range is a number in the query key, so the first snapshot stays cached under its own.
    const ranges = qc.getQueryCache().findAll({ queryKey: ["workspaces", "ws-1", "collaboration"] });
    expect(ranges.map((entry) => entry.queryKey.at(-1))).toEqual([24, 168]);
  });

  it("opens a squad the list leaves out by asking for it alone", async () => {
    seed({ squads: [] });
    backend.getSquad.mockResolvedValue({ ...THE_SQUAD, name: "Retired" });
    await drawCard(TWO_REQUESTERS());
    expect(backend.getSquad).toHaveBeenCalledWith(SQUAD);
    expect(screen.getByRole("link", { name: "Retired" })).toBeInTheDocument();
    expect(node(lead)).toHaveTextContent("Ada");
  });

  it("says the graph could not be loaded for a squad that does not exist", async () => {
    seed({ squads: [] });
    backend.getSquad.mockRejectedValue(new Error("not found"));
    renderCard(TWO_REQUESTERS());
    expect(await screen.findByText("Couldn't load the run graph.")).toBeInTheDocument();
    expect(screen.getByText("Unknown squad")).toBeInTheDocument();
    // No leader to draw around: the snapshot is not asked for.
    expect(request).not.toHaveBeenCalled();
  });

  it("asks for an unlisted squad again on retry", async () => {
    seed({ squads: [] });
    backend.getSquad.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(THE_SQUAD);
    renderCard(TWO_REQUESTERS());
    expect(await screen.findByText("Couldn't load the run graph.")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(node(lead)).not.toBeNull());
    expect(backend.getSquad).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("link", { name: "Builders" })).toBeInTheDocument();
  });

  describe("fitted to the room it has", () => {
    const stub = globalThis.ResizeObserver;
    let observed: { element: Element; resize: (width: number) => void }[] = [];
    beforeEach(() => {
      observed = [];
      globalThis.ResizeObserver = class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(element: Element) {
          const resize = (width: number) =>
            this.callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
          observed.push({ element, resize });
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    });
    afterEach(() => {
      globalThis.ResizeObserver = stub;
    });

    it("narrows its columns to the width of the scroller it is in, and widens them back", async () => {
      await drawCard(TWO_REQUESTERS());
      // What is measured is the box the canvas scrolls in, not the canvas, which is as wide as its columns.
      const scroller = node(lead).closest(".overflow-x-auto")!;
      const measured = observed.filter((entry) => entry.element.contains(node(lead)));
      expect(measured.map((entry) => entry.element)).toEqual([scroller]);
      expect(node(lead).style.width).toBe("196px");

      // 600 wide, less the inset that keeps focus rings in: the gaps give way first, then the nodes.
      act(() => measured[0]!.resize(600));
      expect(node(lead).style.width).toBe("126px");
      expect(node(issueNodeId("1")).style.width).toBe("126px");

      act(() => measured[0]!.resize(1200));
      expect(node(lead).style.width).toBe("196px");
    });
  });

  describe("brought into view", () => {
    const scrollIntoView = vi.fn();
    let stub: typeof Element.prototype.scrollIntoView;
    beforeEach(() => {
      stub = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scrollIntoView;
    });
    afterEach(() => {
      scrollIntoView.mockReset();
      Element.prototype.scrollIntoView = stub;
    });

    it("scrolls to the card once its graph is drawn, when asked to", async () => {
      renderCard(TWO_REQUESTERS(), { reveal: true });
      // The skeleton is not what to scroll to.
      expect(scrollIntoView).not.toHaveBeenCalled();
      await waitFor(() => expect(node(lead)).not.toBeNull());
      expect(scrollIntoView).toHaveBeenCalledOnce();
      expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole("region", { name: /Run graph/ }));
    });

    it("leaves the scroll alone otherwise", async () => {
      await drawCard(TWO_REQUESTERS());
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("brings the detail of a pick into view, not the column it sits in", async () => {
      await drawCard(TWO_REQUESTERS());
      await userEvent.setup().click(within(node(dev)).getByRole("button"));
      // Beside the canvas the column is as tall as the canvas, and scrolling
      // to it would move the page under the pointer.
      expect(scrollIntoView.mock.contexts).toEqual([selection().firstElementChild]);
    });
  });

  it.each([
    ["zh-Hans", "运行图", "排队中", "关闭运行图"],
    // Written in English and Simplified Chinese only; the rest read the English.
    ["ja", "Run graph", "Queued", "Close run graph"],
  ] as const)("reads its own copy in %s", async (locale, title, queued, close) => {
    await drawCard(TWO_REQUESTERS(), { locale });
    expect(screen.getByRole("heading", { level: 2, name: title })).toBeInTheDocument();
    expect(screen.getAllByText(queued).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: close })).toBeInTheDocument();
  });
});

describe("useSquadFlow", () => {
  function mount(initialProps: { windowHours: CollaborationWindow } = { windowHours: 24 }) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hook = renderHook(
      (props: { windowHours: CollaborationWindow }) => useSquadFlow({ wsId: "ws-1", squadId: SQUAD, windowHours: props.windowHours }),
      {
        initialProps,
        wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
      },
    );
    return { ...hook, qc };
  }

  it("asks for the squad's own snapshot over the range it is given, and draws the squad's roster", async () => {
    seed({
      members: [member("lead"), member("dev", "agent", "Backend"), member("lin", "member")],
      statuses: [presence("dev", "offline")],
    });
    request.mockResolvedValue(TWO_REQUESTERS());
    const { result, rerender, qc } = mount();
    expect(result.current.status).toBe("loading");

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(request).toHaveBeenCalledWith(`/api/dashboard/collaboration?window_hours=24&squad_id=${SQUAD}`);
    expect(backend.listSquadMembers).toHaveBeenCalledWith(SQUAD);
    expect(backend.getSquadMemberStatus).toHaveBeenCalledWith(SQUAD);
    // The roster and who could take work are the squad page's own queries, so
    // a change made on that page reaches an open run graph.
    await waitFor(() => expect(qc.getQueryData(workspaceKeys.squadMemberStatus("ws-1", SQUAD))).toEqual({ members: [presence("dev", "offline")] }));
    expect(qc.getQueryData([...workspaceKeys.squads("ws-1"), SQUAD, "members"])).toHaveLength(3);
    await waitFor(() =>
      expect(result.current.roster).toEqual([
        { type: "agent", id: "lead", role: "", presence: null },
        { type: "agent", id: "dev", role: "Backend", presence: "offline" },
        { type: "member", id: "lin", role: "", presence: null },
      ]),
    );
    expect(result.current).toMatchObject({ name: "Builders", leaderId: "lead" });
    expect(result.current.full!.nodes.some((entry) => entry.id === "member:lin")).toBe(true);
    // Kepler has runs for the squad and is not on that roster.
    expect(result.current.full!.nodes.find((entry) => entry.id === qa)).toMatchObject({ guest: true });
    expect(result.current.full!.running).toBe(1);
    // Keeping the snapshot live is the mounting page's job.
    expect(live).not.toHaveBeenCalled();

    rerender({ windowHours: 168 });
    await waitFor(() =>
      expect(request).toHaveBeenLastCalledWith(`/api/dashboard/collaboration?window_hours=168&squad_id=${SQUAD}`),
    );
  });

  it("waits for the squad's leader before asking", async () => {
    let list!: (squads: Squad[]) => void;
    backend.listSquads.mockReturnValue(new Promise<Squad[]>((resolve) => (list = resolve)));
    request.mockResolvedValue(TWO_REQUESTERS());
    const { result } = mount();
    await waitFor(() => expect(backend.listSquadMembers).toHaveBeenCalled());
    expect(request).not.toHaveBeenCalled();
    expect(result.current.status).toBe("loading");

    await act(async () => list([THE_SQUAD]));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    // The list knew the squad: it is not asked for alone.
    expect(backend.getSquad).not.toHaveBeenCalled();
  });

  it("is not ready until the roster is in, so no member is drawn as a guest", async () => {
    let roster!: (members: SquadMember[]) => void;
    backend.listSquadMembers.mockReturnValue(new Promise<SquadMember[]>((resolve) => (roster = resolve)));
    request.mockResolvedValue(TWO_REQUESTERS());
    const { result } = mount();
    await waitFor(() => expect(result.current.index).not.toBeNull());
    expect(result.current).toMatchObject({ status: "loading", full: null });

    await act(async () => roster([member("lead"), member("dev"), member("qa")]));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.full!.nodes.find((entry) => entry.id === qa)).toMatchObject({ guest: false });
  });

  it("keeps a pick only while its node is on the graph", async () => {
    const later = TWO_REQUESTERS();
    later.issues = later.issues.filter((entry) => entry.id !== "2");
    later.runs = later.runs.filter((entry) => entry.issue_id !== "2");
    request.mockResolvedValueOnce(TWO_REQUESTERS()).mockResolvedValue(later);
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.setRequester("lin"));
    act(() => result.current.select(issueNodeId("2")));
    expect(result.current).toMatchObject({ requester: "lin", selected: issueNodeId("2") });
    // Selecting the selected node again clears it.
    act(() => result.current.select(issueNodeId("2")));
    expect(result.current.selected).toBeNull();
    act(() => result.current.select(issueNodeId("2")));

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.full!.requesters).toHaveLength(1));
    expect(result.current).toMatchObject({ requester: null, selected: null });

    // Picking a requester drops the node picked under the last one.
    act(() => result.current.select(issueNodeId("1")));
    act(() => result.current.setRequester(null));
    expect(result.current.selected).toBeNull();
  });

  it("offers a retry when the snapshot fails to load", async () => {
    request.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(TWO_REQUESTERS());
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("error"));

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe("ready"));
  });

  it("offers a retry when the roster fails to load", async () => {
    backend.listSquadMembers.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([member("lead")]);
    request.mockResolvedValue(TWO_REQUESTERS());
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("error"));

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe("ready"));
  });
});
