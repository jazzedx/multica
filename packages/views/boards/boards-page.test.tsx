import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Collaboration, CollaborationIssue, CollaborationRun } from "@multica/core/collaboration";
import type { SupportedLocale } from "@multica/core/i18n";
import { workspaceKeys } from "@multica/core/workspace/queries";
import {
  ScrollRestorationProvider,
  type ScrollRestorationAdapter,
  type ScrollRestorationEntry,
} from "../platform/scroll-restoration";
import { renderWithI18n } from "../test/i18n";
import { BoardsPage } from "./boards-page";
import { agentNodeId, issueNodeId, outcomeNodeId, requesterNodeId, squadNodeId } from "./boards-model";

const NAMES: Record<string, string> = { lead: "Ada", dev: "Turing", rev: "Kepler", solo: "Mika", ann: "Ann", bob: "Bob" };

const request = vi.hoisted(() => vi.fn());
const squads = vi.hoisted(() => ({ list: vi.fn(), single: vi.fn(), members: vi.fn() }));
// The URL as the app's router keeps it: a replace is what the page reads next.
const navigation = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    search: "",
    replace: vi.fn(),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    go: (url: string) => {
      navigation.search = url.split("?")[1] ?? "";
      for (const listener of listeners) listener();
    },
  };
});
// Called with the workspace and the id of the component that mounted it.
const live = vi.hoisted(() => vi.fn());
// One function for the life of the file, as the real hook's is between loads.
const getActorName = vi.hoisted(() => (_type: string, id: string): string => id);

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: {
    request,
    listSquads: squads.list,
    getSquad: squads.single,
    listSquadMembers: squads.members,
    getSquadMemberStatus: async () => ({ members: [] }),
  },
}));
vi.mock("@multica/core/collaboration", async (importOriginal) => {
  const { useId } = await import("react");
  return {
    ...(await importOriginal<typeof import("@multica/core/collaboration")>()),
    useCollaborationLive: (wsId: string) => live(wsId, useId()),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: (type: string, id: string) => NAMES[id] ?? getActorName(type, id) }),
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
vi.mock("../navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    AppLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
    useNavigation: () => ({
      pathname: "/ws/boards",
      searchParams: new URLSearchParams(useSyncExternalStore(navigation.subscribe, () => navigation.search)),
      replace: navigation.replace,
    }),
  };
});
vi.mock("../layout/page-header", () => ({
  PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>,
}));
vi.mock("../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("../issues/components/status-icon", () => ({ StatusIcon: () => null }));
vi.mock("../common/task-transcript/transcript-button", () => ({
  TranscriptButton: ({ title }: { title: string }) => <button type="button">{title}</button>,
}));

const issue = (id: string, over: Partial<CollaborationIssue> = {}): CollaborationIssue => ({
  id,
  identifier: `MUL-${id}`,
  title: `Issue ${id}`,
  status: "in_progress",
  status_category: "in_progress",
  assignee_type: null,
  assignee_id: null,
  parent_issue_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "ann",
  requester_id: null,
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-12-01T09:00:00Z",
  updated_at: "2026-12-01T09:00:00Z",
  ...over,
});

let clock = 0;
const run = (id: string, agent: string, on: string, over: Partial<CollaborationRun> = {}): CollaborationRun => {
  clock += 1;
  const minute = String(clock).padStart(2, "0");
  return {
    id,
    agent_id: agent,
    squad_id: "dev-squad",
    restricted: false,
    runtime_id: "runtime-1",
    issue_id: on,
    status: "completed",
    is_leader_task: false,
    sources: [],
    trigger_author_type: null,
    trigger_author_id: null,
    retry_of_task_id: null,
    rerun_of_task_id: null,
    originator_user_id: null,
    accountable_user_id: null,
    created_at: `2026-12-01T10:${minute}:00Z`,
    started_at: `2026-12-01T10:${minute}:10Z`,
    completed_at: `2026-12-01T10:${minute}:50Z`,
    failure_reason: null,
    tool_calls: 0,
    last_tool: null,
    last_tool_seq: 0,
    ...over,
  };
};

const from = (task: string, agent: string) => ({ task_id: task, agent_id: agent, via: "trigger", comment_id: null });

/** A feature the squad passes leader → developer → reviewer, and a bug one agent failed alone. */
const story = (): Collaboration => {
  clock = 0;
  return {
    window_hours: 24,
    generated_at: "2026-12-01T11:00:00Z",
    issues: [
      issue("1"),
      issue("2", { parent_issue_id: "1", root_issue_id: "1", status_category: "done" }),
      issue("3", { creator_id: "bob" }),
    ],
    runs: [
      run("r1", "lead", "1", { is_leader_task: true, accountable_user_id: "ann" }),
      run("r2", "dev", "2", { sources: [from("r1", "lead")] }),
      run("r3", "rev", "2", { sources: [from("r2", "dev")] }),
      run("r4", "dev", "1", { status: "running", completed_at: null, sources: [from("r1", "lead")], last_tool: "bash" }),
      run("r5", "solo", "3", { squad_id: null, status: "failed" }),
    ],
    unattached: [{ agent_id: "solo", kind: "chat", runs: 7, in_flight: 0, failed: 0 }],
    truncated: false,
  };
};

/** What the platform kept of the route when it was last left: a scroll offset, and the view's own entries. */
const platform = { scroll: undefined as ScrollRestorationEntry | undefined, view: new Map<string, string>() };
const restoration: ScrollRestorationAdapter = {
  get: (containerKey) => (containerKey === "boards" ? platform.scroll : undefined),
  getViewState: (entryKey) => platform.view.get(entryKey),
  setViewState: (entryKey, value) => {
    if (value === undefined) platform.view.delete(entryKey);
    else platform.view.set(entryKey, value);
  },
};

const page = (qc: QueryClient) => (
  <ScrollRestorationProvider adapter={restoration}>
    <QueryClientProvider client={qc}>
      <BoardsPage />
    </QueryClientProvider>
  </ScrollRestorationProvider>
);

function renderPage(search = "", locale: SupportedLocale = "en") {
  navigation.search = search;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = renderWithI18n(page(qc), { locale });
  return { ...view, qc };
}

/** What the squad's own snapshot holds: its runs, and the issues they are on. */
const squadStory = (): Collaboration => {
  const all = story();
  return {
    ...all,
    issues: all.issues.filter((entry) => entry.id !== "3"),
    runs: all.runs.filter((entry) => entry.squad_id === "dev-squad"),
    unattached: [],
  };
};
const SQUAD_URL = "/api/dashboard/collaboration?window_hours=24&squad_id=dev-squad";
/** The server: the workspace's snapshot, and each squad's own. */
const serve = (
  bySquad: Record<string, () => Collaboration | Promise<Collaboration>> = { "dev-squad": squadStory },
  workspace = story,
) =>
  request.mockImplementation(async (url: string) => {
    const squadId = new URL(url, "http://multica.test").searchParams.get("squad_id");
    return squadId ? bySquad[squadId]!() : workspace();
  });

const node = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-node="${id}"]`)!;
const summary = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(`[data-summary="${key}"] dd[data-value]`)!.dataset.value;
/** The opened squad's run graph, and what is picked on it. */
const card = () => screen.getByRole("region", { name: /^Run graph/ });
const findCard = (squad: string) => screen.findByRole("region", { name: `Run graph ${squad}` });
const cardSelection = () => within(card()).getByRole("complementary", { name: "Selection" });
const BUILDERS = squadNodeId("dev-squad");
const HINT = "Select a node to see what is behind it.";

beforeEach(() => {
  navigation.replace.mockImplementation(navigation.go);
  squads.list.mockResolvedValue([
    { id: "dev-squad", name: "Builders", leader_id: "lead" },
    { id: "quiet-squad", name: "Idlers", leader_id: "solo" },
  ]);
  squads.members.mockImplementation(async (squadId: string) =>
    (squadId === "dev-squad" ? ["lead", "dev", "rev"] : ["solo"]).map((id) => ({
      id: `m-${id}`,
      squad_id: squadId,
      member_type: "agent",
      member_id: id,
      role: null,
    })),
  );
});

afterEach(() => {
  cleanup();
  request.mockReset();
  navigation.replace.mockReset();
  squads.list.mockReset();
  squads.single.mockReset();
  squads.members.mockReset();
  platform.scroll = undefined;
  platform.view.clear();
  live.mockClear();
});

describe("BoardsPage", () => {
  it("draws the agents board by default, each agent under the squad it worked for", async () => {
    request.mockResolvedValue(story());
    const { container } = renderPage();

    expect(await screen.findByText("Builders")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/api/dashboard/collaboration?window_hours=24");
    // The page keeps itself live for the workspace it is on.
    expect(live).toHaveBeenCalledWith("ws-1", expect.any(String));
    expect(screen.getByText("No squad")).toBeInTheDocument();
    expect(node(container, agentNodeId("dev-squad", "lead"))).toHaveTextContent("Ada");
    // The running agent says what it is on and with which tool.
    expect(node(container, agentNodeId("dev-squad", "dev"))).toHaveTextContent("MUL-1 · bash");
    expect(node(container, agentNodeId("none", "solo"))).toHaveAttribute("data-state", "failed");
    expect(node(container, outcomeNodeId("attention"))).toHaveTextContent("MUL-3");

    expect(summary(container, "running")).toBe("1");
    expect(summary(container, "attention")).toBe("1");
    expect(summary(container, "handoffs")).toBe("3");
    expect(summary(container, "agents")).toBe("4");
    expect(summary(container, "unattached")).toBe("7");
    // What each line on the canvas says about the work on it.
    expect(container.querySelector("[data-legend]")!.textContent).toBe("RunningQueuedDoneFailed");
  });

  it("shows what is behind a picked node, and dims what it does not touch", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByText("Builders");
    expect(screen.getByText("Select a node to see what is behind it.")).toBeInTheDocument();

    await user.click(within(node(container, agentNodeId("dev-squad", "dev"))).getByRole("button"));

    const detail = container.querySelector("aside")!;
    expect(within(detail).getByRole("link", { name: "Turing" })).toHaveAttribute("href", "/ws/agents/dev");
    expect(within(detail).getByRole("link", { name: "MUL-2" })).toHaveAttribute("href", "/ws/issues/MUL-2");
    const runs = [...detail.querySelectorAll<HTMLElement>("[data-run]")];
    // The run still going comes before the finished one.
    expect(runs.map((row) => row.dataset.run)).toEqual(["r4", "r2"]);
    expect(node(container, agentNodeId("none", "solo"))).toHaveAttribute("data-lit", "false");
    expect(node(container, agentNodeId("dev-squad", "lead"))).toHaveAttribute("data-lit", "true");

    const picked = within(node(container, agentNodeId("dev-squad", "dev"))).getByRole("button");
    await user.click(within(detail).getByRole("button", { name: "Clear selection" }));
    expect(node(container, agentNodeId("none", "solo"))).toHaveAttribute("data-lit", "true");
    // The button left with the pick; focus is back on the node it was on.
    expect(picked).toHaveFocus();
  });

  it("previews a node's path on hover, and opens the issues that need attention from their number", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByText("Builders");

    await user.hover(within(node(container, agentNodeId("none", "solo"))).getByRole("button"));
    expect(node(container, agentNodeId("dev-squad", "lead"))).toHaveAttribute("data-lit", "false");
    await user.unhover(within(node(container, agentNodeId("none", "solo"))).getByRole("button"));
    expect(node(container, agentNodeId("dev-squad", "lead"))).toHaveAttribute("data-lit", "true");

    const scrolled = vi.fn();
    container.querySelector("aside")!.scrollIntoView = scrolled;
    await user.click(container.querySelector<HTMLElement>('[data-summary="attention"] button')!);
    const detail = container.querySelector("aside")!;
    // Under a tall canvas the detail is off screen: a pick brings it in.
    expect(scrolled).toHaveBeenCalled();
    // The number stays a definition of its term; the button is inside it.
    expect(container.querySelector('[data-summary="attention"] dd button')).not.toBeNull();
    expect(within(detail).getByRole("link", { name: "MUL-3" })).toBeInTheDocument();
    // The whole path of that issue is lit: who asked, who ran it.
    expect(node(container, agentNodeId("none", "solo"))).toHaveAttribute("data-lit", "true");
    expect(node(container, agentNodeId("dev-squad", "rev"))).toHaveAttribute("data-lit", "false");
  });

  it("names a squad the list does not know without linking to it, and still opens its run graph", async () => {
    const snapshot = story();
    snapshot.runs[2] = { ...snapshot.runs[2]!, squad_id: "gone-squad" };
    // The list leaves an archived squad out; asked for alone, it is still there.
    const archived = (): Collaboration => ({
      ...story(),
      issues: [issue("2")],
      runs: [run("g1", "rev", "2", { squad_id: "gone-squad" })],
      unattached: [],
    });
    serve({ "dev-squad": squadStory, "gone-squad": archived }, () => snapshot);
    squads.single.mockResolvedValue({ id: "gone-squad", name: "Retired", leader_id: "rev" });
    const user = userEvent.setup();
    const { container } = renderPage("view=squads");

    await user.click((await screen.findByText("Unknown squad")).closest("button")!);
    const detail = container.querySelector("aside")!;
    expect(within(detail).getByText("Unknown squad")).toBeInTheDocument();
    expect(within(detail).queryByRole("link", { name: "Unknown squad" })).toBeNull();

    expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads&squad=gone-squad");
    const graph = await findCard("Retired");
    expect(squads.single).toHaveBeenCalledWith("gone-squad");
    await waitFor(() => expect(node(graph, agentNodeId("gone-squad", "rev"))).toHaveTextContent("Kepler"));
    expect(within(node(container, squadNodeId("gone-squad"))).getByRole("button")).toHaveAttribute("aria-pressed", "true");
  });

  it("folds each squad into one node on the squads board", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    const { container } = renderPage("view=squads");

    const squad = await screen.findByText("Builders");
    expect(container.querySelectorAll('[data-kind="squad"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-kind="agent"]')).toHaveLength(0);
    expect(node(container, squadNodeId("dev-squad"))).toHaveTextContent("1 running");
    expect(node(container, squadNodeId("dev-squad"))).toHaveTextContent("3 agents");
    expect(node(container, squadNodeId("none"))).toHaveTextContent("1 needs attention");

    await user.click(squad.closest("button")!);
    const detail = container.querySelector("aside")!;
    expect(within(detail).getByRole("link", { name: "Builders" })).toHaveAttribute("href", "/ws/squads/dev-squad");
    expect(within(detail).getByRole("link", { name: "Kepler" })).toBeInTheDocument();
    // Leader to developer twice, developer to reviewer once: folded into the node.
    expect(within(detail).getByText("Handoffs inside the squad").nextElementSibling).toHaveTextContent("3");
  });

  describe("a squad's run graph", () => {
    it("opens under the board from the squad's node, with the squad in the URL", async () => {
      serve();
      const user = userEvent.setup();
      const { container } = renderPage("view=squads");
      await user.click((await screen.findByText("Builders")).closest("button")!);

      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads&squad=dev-squad");
      const graph = await findCard("Builders");
      expect(request).toHaveBeenCalledWith(SQUAD_URL);
      expect(within(node(container, BUILDERS)).getByRole("button")).toHaveAttribute("aria-pressed", "true");
      // The four columns of that one squad: its issue, its leader, its members.
      await waitFor(() => expect(node(graph, issueNodeId("1"))).toHaveTextContent("Issue 1"));
      expect(node(graph, agentNodeId("dev-squad", "lead"))).toHaveTextContent("Ada");
      expect(node(graph, agentNodeId("dev-squad", "dev"))).toHaveTextContent("MUL-1 · bash");
      expect(within(graph).getByText("1 running")).toBeInTheDocument();
      // It comes after the board's canvas and detail, not inside either.
      const detail = container.querySelector("aside")!;
      expect(detail.compareDocumentPosition(graph) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The board's detail keeps the squad's facts and its link, and draws no graph of its own.
      expect(within(detail).getByRole("link", { name: "Builders" })).toHaveAttribute("href", "/ws/squads/dev-squad");
      expect(within(detail).getByText("Handoffs inside the squad").nextElementSibling).toHaveTextContent("3");
      expect(within(detail).getByRole("link", { name: "Kepler" })).toBeInTheDocument();
      expect(detail.querySelector("[data-node]")).toBeNull();
      // One listener keeps both snapshots live.
      expect(new Set(live.mock.calls.map(([, mountedBy]) => mountedBy)).size).toBe(1);
    });

    it("closes when anything else is picked on the board", async () => {
      serve();
      const user = userEvent.setup();
      const { container } = renderPage("view=squads&squad=dev-squad");
      await findCard("Builders");

      await user.click(within(node(container, requesterNodeId("ann"))).getByRole("button"));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
      expect(within(node(container, requesterNodeId("ann"))).getByRole("button")).toHaveAttribute("aria-pressed", "true");

      // The squad's node again opens it; picking that node a second time closes it.
      await user.click(within(node(container, BUILDERS)).getByRole("button"));
      await findCard("Builders");
      await user.click(within(node(container, BUILDERS)).getByRole("button"));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
      expect(screen.getByText(HINT)).toBeInTheDocument();

      // So does the way to the issues that need attention.
      await user.click(within(node(container, BUILDERS)).getByRole("button"));
      await findCard("Builders");
      await user.click(container.querySelector<HTMLElement>('[data-summary="attention"] button')!);
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
      expect(within(node(container, outcomeNodeId("attention"))).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    });

    it("leaves nothing picked on the board when a squad opened from its node is closed", async () => {
      serve();
      const user = userEvent.setup();
      const { container } = renderPage("view=squads");
      await user.click((await screen.findByText("Builders")).closest("button")!);
      const graph = await findCard("Builders");
      const squad = within(node(container, BUILDERS)).getByRole("button");

      await user.click(within(graph).getByRole("button", { name: "Close run graph" }));

      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(squad).toHaveAttribute("aria-pressed", "false");
      expect(squad).toHaveFocus();
      expect(within(container.querySelector("aside")!).getByText(HINT)).toBeInTheDocument();

      // So one press on the node opens it again, rather than clearing a pick left behind.
      await user.click(squad);
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads&squad=dev-squad");
      expect(await findCard("Builders")).toBeInTheDocument();
    });

    it("starts afresh on the next squad when another squad's node is picked", async () => {
      // Mika's run was for a second squad, on an issue the first squad also works on.
      const twoSquads = (): Collaboration => {
        const all = story();
        all.runs[4] = { ...all.runs[4]!, squad_id: "quiet-squad" };
        return all;
      };
      const quiet: Collaboration = {
        ...story(),
        issues: [issue("1")],
        runs: [run("q1", "solo", "1", { squad_id: "quiet-squad" })],
        unattached: [],
      };
      let arrive!: (data: Collaboration) => void;
      const pending = new Promise<Collaboration>((resolve) => (arrive = resolve));
      serve({ "dev-squad": squadStory, "quiet-squad": () => pending }, twoSquads);
      const user = userEvent.setup();
      const { container, qc } = renderPage("view=squads");
      await user.click((await screen.findByText("Builders")).closest("button")!);
      const first = await findCard("Builders");
      await waitFor(() => expect(node(first, issueNodeId("1"))).not.toBeNull());
      await user.click(within(node(first, issueNodeId("1"))).getByRole("button"));
      expect(within(cardSelection()).getByRole("link", { name: "MUL-1" })).toBeInTheDocument();

      await user.click(within(node(container, squadNodeId("quiet-squad"))).getByRole("button"));

      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads&squad=quiet-squad");
      const next = await findCard("Idlers");
      expect(screen.getAllByRole("region", { name: /^Run graph/ })).toHaveLength(1);
      // Its roster is in and its snapshot is not: nothing of the squad before it is drawn under its name.
      await waitFor(() =>
        expect(qc.getQueryState([...workspaceKeys.squads("ws-1"), "quiet-squad", "members"])?.status).toBe("success"),
      );
      await waitFor(() => expect(request).toHaveBeenCalledWith("/api/dashboard/collaboration?window_hours=24&squad_id=quiet-squad"));
      expect(next.querySelector("[data-node]")).toBeNull();

      await act(async () => arrive(quiet));
      await waitFor(() => expect(node(next, agentNodeId("quiet-squad", "solo"))).toHaveTextContent("Mika"));
      expect(node(next, agentNodeId("dev-squad", "lead"))).toBeNull();
      // The issue picked on the first squad's graph is on this one too, and is not picked here.
      expect(within(node(next, issueNodeId("1"))).getByRole("button")).toHaveAttribute("aria-pressed", "false");
      expect(within(cardSelection()).getByText(HINT)).toBeInTheDocument();
    });

    it("is open on load for the squad the URL names", async () => {
      serve();
      const { container } = renderPage("view=squads&squad=dev-squad");

      const graph = await findCard("Builders");
      await waitFor(() => expect(node(graph, issueNodeId("1"))).not.toBeNull());
      expect(request).toHaveBeenCalledWith(SQUAD_URL);
      expect(within(node(container, BUILDERS)).getByRole("button")).toHaveAttribute("aria-pressed", "true");
      expect(navigation.replace).not.toHaveBeenCalled();
      // No time range of its own: the page header's is the only one.
      expect(within(graph).queryByRole("button", { name: "24 hours" })).toBeNull();
      expect(screen.getAllByRole("button", { name: "24 hours" })).toHaveLength(1);
    });

    it("opens for a squad that is not a node on the board, whose detail then has nothing to say", async () => {
      // Nothing ran for the squad in the range; an issue assigned to it waits.
      const waiting = (): Collaboration => ({
        ...story(),
        issues: [issue("7", { assignee_type: "squad", assignee_id: "quiet-squad" })],
        runs: [],
        unattached: [],
      });
      serve({ "quiet-squad": waiting });
      const { container } = renderPage("view=squads&squad=quiet-squad");

      const graph = await findCard("Idlers");
      await waitFor(() => expect(node(graph, issueNodeId("7"))).toHaveTextContent("Issue 7"));
      expect(node(graph, agentNodeId("quiet-squad", "solo"))).toHaveTextContent("Mika");
      expect(node(container, squadNodeId("quiet-squad"))).toBeNull();
      expect(container.querySelector('[data-kind="squad"] button[aria-pressed="true"]')).toBeNull();
      expect(within(container.querySelector("aside")!).getByText(HINT)).toBeInTheDocument();

      // Closing has no node to return to; the URL is cleared all the same.
      await userEvent.setup().click(within(graph).getByRole("button", { name: "Close run graph" }));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
    });

    it("opens under a board with nothing on it, and says so when the squad has nothing either", async () => {
      const nothing = (): Collaboration => ({ ...story(), issues: [], runs: [], unattached: [] });
      serve({ "dev-squad": nothing }, nothing);
      renderPage("view=squads&squad=dev-squad");

      expect(await screen.findByText("No runs on issues in this time range.")).toBeInTheDocument();
      const graph = await findCard("Builders");
      expect(await within(graph).findByText("No runs in this time range.")).toBeInTheDocument();
      expect(graph.querySelector("[data-node]")).toBeNull();
    });

    it("opens whatever became of the board's own snapshot", async () => {
      request.mockImplementation(async (url: string) => {
        if (new URL(url, "http://multica.test").searchParams.get("squad_id")) return squadStory();
        throw new Error("boom");
      });
      renderPage("view=squads&squad=dev-squad");

      expect(await screen.findByText("The boards failed to load.")).toBeInTheDocument();
      const graph = await findCard("Builders");
      await waitFor(() => expect(node(graph, issueNodeId("1"))).toHaveTextContent("Issue 1"));
    });

    it("clears the squad from the URL when closed, and returns focus to the squad's node", async () => {
      serve();
      const user = userEvent.setup();
      const { container } = renderPage("view=squads&squad=dev-squad");
      const graph = await findCard("Builders");

      await user.click(within(graph).getByRole("button", { name: "Close run graph" }));

      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
      const squad = within(node(container, BUILDERS)).getByRole("button");
      expect(squad).toHaveAttribute("aria-pressed", "false");
      expect(squad).toHaveFocus();
    });

    it("follows the time range picked in the page header", async () => {
      serve();
      const user = userEvent.setup();
      renderPage("view=squads&squad=dev-squad");
      const graph = await findCard("Builders");
      await waitFor(() => expect(node(graph, issueNodeId("1"))).not.toBeNull());

      await user.click(screen.getByRole("button", { name: "7 days" }));

      await waitFor(() =>
        expect(request).toHaveBeenCalledWith("/api/dashboard/collaboration?window_hours=168&squad_id=dev-squad"),
      );
      expect(request).toHaveBeenCalledWith("/api/dashboard/collaboration?window_hours=168");
      // The same squad stays open over the new range.
      expect(navigation.replace).not.toHaveBeenCalled();
      await waitFor(() => expect(node(card(), issueNodeId("1"))).not.toBeNull());
    });

    it("keeps a pick made on the graph to the graph's own selection", async () => {
      serve();
      const user = userEvent.setup();
      const { container } = renderPage("view=squads&squad=dev-squad");
      const graph = await findCard("Builders");
      await waitFor(() => expect(node(graph, issueNodeId("1"))).not.toBeNull());
      expect(within(cardSelection()).getByText(HINT)).toBeInTheDocument();

      await user.click(within(node(graph, issueNodeId("1"))).getByRole("button"));

      // The issue's whole chain is lit: the leader who took it, the developer it went to.
      expect(node(graph, agentNodeId("dev-squad", "lead"))).toHaveAttribute("data-lit", "true");
      expect(node(graph, agentNodeId("dev-squad", "dev"))).toHaveAttribute("data-lit", "true");
      expect(node(graph, agentNodeId("dev-squad", "rev"))).toHaveAttribute("data-lit", "false");
      expect(within(cardSelection()).getByRole("link", { name: "MUL-1" })).toHaveAttribute("href", "/ws/issues/MUL-1");
      expect([...cardSelection().querySelectorAll<HTMLElement>("[data-run]")].map((row) => row.dataset.run)).toEqual(["r4", "r1"]);

      await user.click(within(node(graph, agentNodeId("dev-squad", "rev"))).getByRole("button"));
      expect(within(cardSelection()).getByRole("link", { name: "Kepler" })).toHaveAttribute("href", "/ws/agents/rev");
      expect(within(cardSelection()).getByText("Agent")).toBeInTheDocument();

      // The board above is as it was: the squad picked, its facts beside it, nothing dimmed, the URL untouched.
      const detail = container.querySelector("aside")!;
      expect(within(node(container, BUILDERS)).getByRole("button")).toHaveAttribute("aria-pressed", "true");
      expect(within(detail).getByText("Handoffs inside the squad")).toBeInTheDocument();
      expect(within(detail).queryByText("Agent")).toBeNull();
      expect(navigation.replace).not.toHaveBeenCalled();

      // Clearing the graph's selection leaves the graph open.
      await user.click(within(cardSelection()).getByRole("button", { name: "Clear selection" }));
      expect(within(cardSelection()).getByText(HINT)).toBeInTheDocument();
      expect(card()).toBeInTheDocument();
      expect(navigation.replace).not.toHaveBeenCalled();
    });

    it("leaves the URL with the squads board and comes back with it", async () => {
      serve();
      const user = userEvent.setup();
      renderPage("view=squads&squad=dev-squad");
      await findCard("Builders");

      await user.click(screen.getByRole("tab", { name: "Issues" }));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=tasks");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();

      await user.click(screen.getByRole("tab", { name: "Agents" }));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards");

      await user.click(screen.getByRole("tab", { name: "Squads" }));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads&squad=dev-squad");
      const restored = await findCard("Builders");

      // A squad the viewer closed is not brought back.
      await user.click(within(restored).getByRole("button", { name: "Close run graph" }));
      await user.click(screen.getByRole("tab", { name: "Agents" }));
      await user.click(screen.getByRole("tab", { name: "Squads" }));
      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
    });

    it("comes back with what the squads board had open when it was left by a link, not by a tab", async () => {
      serve();
      const user = userEvent.setup();
      renderPage("view=squads&squad=dev-squad");
      await findCard("Builders");
      // Away and back by the tabs, which is when the squad was last put aside.
      await user.click(screen.getByRole("tab", { name: "Agents" }));
      await user.click(screen.getByRole("tab", { name: "Squads" }));
      await user.click(within(await findCard("Builders")).getByRole("button", { name: "Close run graph" }));

      // The sidebar's link to another board only changes the URL.
      act(() => navigation.go("/ws/boards?view=tasks"));
      await screen.findAllByText("Issue 3");
      await user.click(screen.getByRole("tab", { name: "Squads" }));

      expect(navigation.replace).toHaveBeenLastCalledWith("/ws/boards?view=squads");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
    });

    it("ignores a squad named on another board's URL", async () => {
      serve();
      renderPage("squad=dev-squad");
      await screen.findByText("Builders");
      expect(screen.queryByRole("region", { name: /^Run graph/ })).toBeNull();
      expect(request).not.toHaveBeenCalledWith(SQUAD_URL);
    });

    describe("brought into view", () => {
      const scrollIntoView = vi.fn();
      const revealed = () => scrollIntoView.mock.contexts.filter((element) => (element as HTMLElement).dataset.squadFlow);
      const scroller = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-tab-scroll-root="boards"]')!;
      let stub: typeof Element.prototype.scrollIntoView;
      beforeEach(() => {
        stub = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = scrollIntoView;
      });
      afterEach(() => {
        scrollIntoView.mockReset();
        Element.prototype.scrollIntoView = stub;
      });

      it("scrolls to a squad opened from the URL or from its node", async () => {
        serve();
        const user = userEvent.setup();
        const { container } = renderPage("view=squads&squad=dev-squad");
        const graph = await findCard("Builders");
        await waitFor(() => expect(revealed()).toEqual([graph]));
        // The route remembers which squad it has open, for the next time it is come back to.
        expect(platform.view.get("boards.squad")).toBe("dev-squad");

        await user.click(within(graph).getByRole("button", { name: "Close run graph" }));
        expect(platform.view.has("boards.squad")).toBe(false);
        await user.click(within(node(container, BUILDERS)).getByRole("button"));
        const reopened = await findCard("Builders");
        await waitFor(() => expect(revealed()).toEqual([graph, reopened]));
      });

      it("scrolls to a squad the route was not left with, over the offset an earlier visit left", async () => {
        // The viewer scrolled a board here before, with another squad open or none.
        platform.scroll = { top: 420, height: 2000 };
        platform.view.set("boards.squad", "quiet-squad");
        serve();
        const { container } = renderPage("view=squads&squad=dev-squad");

        const graph = await findCard("Builders");
        await waitFor(() => expect(revealed()).toEqual([graph]));
        expect(scroller(container).scrollTop).toBe(0);
      });

      it("leaves the scroll where the platform restored it on coming back to the squad the route was left with", async () => {
        platform.scroll = { top: 420, height: 2000 };
        platform.view.set("boards.squad", "dev-squad");
        serve();
        const user = userEvent.setup();
        const { container } = renderPage("view=squads&squad=dev-squad");
        const graph = await findCard("Builders");
        await waitFor(() => expect(node(graph, issueNodeId("1"))).not.toBeNull());
        expect(within(node(container, BUILDERS)).getByRole("button")).toHaveAttribute("aria-pressed", "true");
        expect(scroller(container).scrollTop).toBe(420);
        // Neither the graph nor the board's detail of the squad it arrived with is scrolled to.
        expect(scrollIntoView).not.toHaveBeenCalled();

        // A squad opened here is a new pick, and is shown.
        await user.click(within(graph).getByRole("button", { name: "Close run graph" }));
        await user.click(within(node(container, BUILDERS)).getByRole("button"));
        const reopened = await findCard("Builders");
        await waitFor(() => expect(revealed()).toEqual([reopened]));
      });
    });
  });

  it("lists the top-level issues on the issues board, what needs someone first, and puts the picked one on the timeline", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    const { container } = renderPage("view=tasks");

    await screen.findAllByText("Issue 3");
    const rows = [...container.querySelectorAll<HTMLElement>("[data-task]")];
    // The sub-issue is counted under its parent, not listed. The failed bug
    // comes before the feature that is only running.
    expect(rows.map((row) => row.dataset.task)).toEqual(["3", "1"]);
    expect(rows[0]).toHaveTextContent("1 failed");
    expect(rows[0]).toHaveTextContent("Needs attention");
    expect(rows[1]).toHaveTextContent("1/1");
    // A row reads as more than a string of bare numbers.
    expect(within(rows[1]!).getByRole("button").textContent).toMatch(/Runs\s*4[\s\S]*Handoffs\s*3/);

    // The first row is on the timeline until another is picked.
    expect(container.querySelector('[data-timeline="3"]')).not.toBeNull();
    expect(container.querySelectorAll("[data-bar]")).toHaveLength(1);

    await user.click(within(rows[1]!).getByRole("button"));
    expect(container.querySelector('[data-timeline="1"]')).not.toBeNull();
    expect(container.querySelectorAll("[data-bar]")).toHaveLength(4);
    expect(container.querySelectorAll("[data-link]")).toHaveLength(3);
    expect(container.querySelector('[data-bar="r4"]')).toHaveAttribute("data-state", "running");
    // Ten seconds in the queue before each run started.
    expect(container.querySelectorAll("[data-wait]")).toHaveLength(4);
  });

  it("names each bar for its run and shows the run a bar picks", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    const { container } = renderPage("view=tasks");
    await screen.findAllByText("Issue 3");

    const bar = screen.getByRole("button", { name: /MUL-3 · Mika · Failed · Waited 10s · Ran 40s/ });
    expect(container.querySelector("[data-picked-run]")).toBeNull();
    await user.click(bar);
    const picked = container.querySelector<HTMLElement>('[data-picked-run="r5"]')!;
    expect(within(picked).getByRole("heading", { name: "Selected run" })).toBeInTheDocument();
    expect(picked).toHaveTextContent("Mika");
    expect(picked).toHaveTextContent("Waited 10s · Ran 40s");
    expect(within(picked).getByRole("button", { name: "View transcript" })).toBeInTheDocument();
  });

  it("says why a run failed, and shows the runs a short list leaves out when asked", async () => {
    const snapshot = story();
    snapshot.runs[4] = { ...snapshot.runs[4]!, failure_reason: "timeout" };
    for (let n = 0; n < 9; n += 1) snapshot.runs.push(run(`extra-${n}`, "solo", "3", { squad_id: null }));
    request.mockResolvedValue(snapshot);
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByText("Builders");

    await user.click(within(node(container, agentNodeId("none", "solo"))).getByRole("button"));
    const detail = container.querySelector("aside")!;
    expect(detail.querySelectorAll("[data-run]")).toHaveLength(8);
    // The failed run comes first among the finished ones, with its reason in words.
    expect(detail.querySelector('[data-run="r5"]')).toHaveTextContent("Run timed out");

    await user.click(within(detail).getByRole("button", { name: "Show all 10 runs" }));
    expect(detail.querySelectorAll("[data-run]")).toHaveLength(10);
    expect(within(detail).queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("keeps the picked issue and run across a look at another board", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    const view = renderPage("view=tasks");
    await screen.findAllByText("Issue 3");
    await user.click(within(view.container.querySelector<HTMLElement>('[data-task="1"]')!).getByRole("button"));
    await user.click(view.container.querySelector<HTMLElement>('[data-bar="r2"]')!);
    expect(view.container.querySelector('[data-picked-run="r2"]')).not.toBeNull();

    // To the agents board and back, as the URL would take it.
    navigation.search = "";
    view.rerender(page(view.qc));
    await screen.findByText("Builders");
    navigation.search = "view=tasks";
    view.rerender(page(view.qc));
    expect(view.container.querySelector('[data-timeline="1"]')).not.toBeNull();
    expect(view.container.querySelector('[data-picked-run="r2"]')).not.toBeNull();
  });

  // A refresh reorders the rows; it must not swap the timeline being read.
  it("keeps the timeline on the same issue when a refresh moves another row to the top", async () => {
    const later = story();
    later.issues[2] = { ...later.issues[2]!, status_category: "done" };
    later.issues[0] = { ...later.issues[0]!, status_category: "blocked" };
    request.mockResolvedValueOnce(story()).mockResolvedValue(later);
    const { container, qc } = renderPage("view=tasks");
    await screen.findAllByText("Issue 3");
    expect(container.querySelector('[data-timeline="3"]')).not.toBeNull();

    await qc.invalidateQueries();
    await waitFor(() =>
      expect([...container.querySelectorAll<HTMLElement>("[data-task]")].map((row) => row.dataset.task)).toEqual(["1", "3"]),
    );
    expect(container.querySelector('[data-timeline="3"]')).not.toBeNull();
  });

  it("drops a pick whose node left the snapshot", async () => {
    const later = story();
    later.runs = later.runs.filter((entry) => entry.agent_id !== "solo");
    later.issues = later.issues.filter((entry) => entry.id !== "3");
    request.mockResolvedValueOnce(story()).mockResolvedValue(later);
    const user = userEvent.setup();
    const { container, qc } = renderPage();
    await screen.findByText("Builders");
    await user.click(within(node(container, agentNodeId("none", "solo"))).getByRole("button"));
    expect(screen.queryByText("Select a node to see what is behind it.")).toBeNull();

    await qc.invalidateQueries();
    expect(await screen.findByText("Select a node to see what is behind it.")).toBeInTheDocument();
  });

  it("puts the board in the URL and asks again when the window changes", async () => {
    request.mockResolvedValue(story());
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Builders");

    await user.click(screen.getByRole("tab", { name: "Issues" }));
    expect(navigation.replace).toHaveBeenCalledWith("/ws/boards?view=tasks");

    await user.click(screen.getByRole("button", { name: "7 days" }));
    expect(request).toHaveBeenLastCalledWith("/api/dashboard/collaboration?window_hours=168");
  });

  it("says so when nothing ran, and when the server cut the snapshot", async () => {
    request.mockResolvedValue({ ...story(), issues: [], runs: [], unattached: [], truncated: true });
    renderPage();
    expect(await screen.findByText("No runs on issues in this time range.")).toBeInTheDocument();
    expect(screen.getByText("Showing recent activity only.")).toBeInTheDocument();
  });

  it("says when everything that ran was outside issues", async () => {
    request.mockResolvedValue({
      ...story(),
      issues: [],
      runs: [],
      unattached: [{ agent_id: "solo", kind: "chat", runs: 7, in_flight: 2, failed: 1 }],
    });
    const { container } = renderPage();
    expect(await screen.findByText("7 runs in this time range, none on an issue.")).toBeInTheDocument();
    expect(container.querySelector('[data-summary="running"]')).toHaveTextContent("+2 outside issues");
    expect(container.querySelector('[data-summary="unattached"]')).toHaveTextContent("1 failed");
  });

  it("offers a retry when the snapshot fails to load", async () => {
    request.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(story());
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("The boards failed to load.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Builders")).toBeInTheDocument();
  });

  it("reads in Simplified Chinese", async () => {
    request.mockResolvedValue(story());
    renderPage("", "zh-Hans");
    expect(await screen.findByText("不属于小队")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "智能体" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "协作看板" })).toBeInTheDocument();
    expect(screen.getByText("任务外的运行")).toBeInTheDocument();
  });
});
