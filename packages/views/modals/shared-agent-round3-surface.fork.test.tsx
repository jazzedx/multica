// @vitest-environment jsdom
// What members see around shared agents: leaving a composer that holds more than
// its draft keeps, and refusals worded by code. The modal store, its registry
// and the draft store are real.

import { forwardRef, useImperativeHandle, type ReactNode } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { useModalStore } from "@multica/core/modals";
import { ApiError } from "@multica/core/api";
import type { CommandBarContext } from "@multica/core/command-bar";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider } from "../navigation";
import { useSharedSaveError } from "../agents/shared/save-error";
import { useAutopilotCommandGroup } from "../search/commands/context-commands";
import { ModalRegistry } from "./registry";

const mocks = vi.hoisted(() => ({ push: vi.fn(), openInNewTab: vi.fn(), createIssue: vi.fn(), updateAutopilot: vi.fn(), toastError: vi.fn() }));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: vi.fn() } }));

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: new Proxy({
    getSquadPersonalSetup: async () => ({
      workspace_id: "ws-1", user_id: "me", missing: [{ id: "lead", name: "Shared reviewer" }],
    }),
    createIssue: mocks.createIssue,
    suggestIssueRelations: async () => ({ items: [], degraded: false }),
    updateAutopilot: mocks.updateAutopilot,
    listAgents: async () => [{
      id: "lead", name: "Shared reviewer", workspace_id: "ws-1", owner_id: "author", runtime_id: "rt", share_definition: true,
      permission_mode: "public_to", invocation_targets: [{ target_type: "workspace", target_id: "ws-1" }], skills: [],
    }],
    listSquads: async () => [{ id: "team", name: "Team", workspace_id: "ws-1", leader_id: "lead" }],
    listMembers: async () => [{ user_id: "me", name: "Me", role: "member" }],
    listProperties: async () => ({ properties: [] }),
    listProjects: async () => ({ projects: [] }),
  } as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? (async () => []),
  }),
}));
vi.mock("@multica/core/auth", async (original) => {
  const state = { user: { id: "me", name: "Me" } };
  return {
    ...(await original<typeof import("@multica/core/auth")>()),
    useAuthStore: Object.assign((select?: (s: typeof state) => unknown) => (select ? select(state) : state), {
      getState: () => state,
    }),
  };
});
vi.mock("@multica/core/hooks", async (original) => ({
  ...(await original<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));
vi.mock("@multica/core/paths", async (original) => {
  const actual = await original<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
  };
});
vi.mock("../voice", () => ({
  useComposerVoice: () => ({ rootRef: () => {}, onFocusCapture: () => {} }),
  VoiceDialogFooter: ({ children }: { children: ReactNode }) => children,
  VoiceMicButton: () => null,
}));
vi.mock("../editor", async (original) => {
  const editor = forwardRef<unknown, { defaultValue?: string }>(function Editor({ defaultValue }, ref) {
    useImperativeHandle(ref, () => ({
      getMarkdown: () => defaultValue ?? "",
      getText: () => defaultValue ?? "",
      flushPendingUpdate: () => undefined,
      hasActiveUploads: () => false,
      focus: () => {},
    }));
    return <div>{defaultValue}</div>;
  });
  return { ...(await original<typeof import("../editor")>()), ContentEditor: editor, TitleEditor: editor };
});
vi.mock("./issue-picker-modal", () => ({
  IssuePickerCommand: ({ open, onSelect, onOpenChange }: { open: boolean; onSelect: (issue: unknown) => void; onOpenChange: (next: boolean) => void }) =>
    open ? <button type="button" onClick={() => {
      onSelect({ id: "child-1", identifier: "MUL-2", title: "Child", status: "todo" });
      onOpenChange(false);
    }}>Add sub-issue</button> : null,
}));

function renderPage(page: ReactNode, locale?: "zh-Hans") {
  const navigation = {
    push: mocks.push, openInNewTab: mocks.openInNewTab, replace: vi.fn(), back: vi.fn(), pathname: "/acme/issues",
    searchParams: new URLSearchParams(), hash: "", getShareableUrl: (path: string) => path,
  };
  renderWithI18n(
    <NavigationProvider value={navigation}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {page}
      </QueryClientProvider>
    </NavigationProvider>,
    { locale },
  );
}

function openModal(modal: "create-issue" | "quick-create-issue", data: Record<string, unknown>) {
  renderPage(<ModalRegistry />);
  act(() => useModalStore.getState().open(modal, data));
}

const connect = async () => fireEvent.click(await screen.findByRole("link", { name: "Connect a computer" }));
const squad = { assignee_type: "squad", assignee_id: "team" };

beforeEach(() => {
  vi.clearAllMocks();
  useIssueDraftStore.setState({ isolatedDraftBackup: undefined });
  useIssueDraftStore.getState().clearDraft();
  useIssueDraftStore.getState().setDraft({ title: "Ship it", description: "Details" });
});
afterEach(() => {
  act(() => useModalStore.getState().close());
  cleanup();
});

function expectComposerKept(modal: string) {
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.openInNewTab).toHaveBeenCalledWith("/acme/runtimes", undefined, { activate: true });
  expect(useModalStore.getState().modal).toBe(modal);
}

describe("connecting a computer from a composer that holds more than its draft", () => {
  it("keeps a sub-issue's composer, with its parent", async () => {
    openModal("create-issue", { ...squad, parent_issue_id: "parent-1", stage: 2 });
    fireEvent.click(await screen.findByRole("button", { name: /Create issue/ }));
    await connect();
    expectComposerKept("create-issue");
    expect(useModalStore.getState().data).toMatchObject({ parent_issue_id: "parent-1", stage: 2 });
  });

  it("keeps a composer with chosen child issues", async () => {
    openModal("create-issue", squad);
    fireEvent.click(await screen.findByRole("button", { name: /More options/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Add sub-issue/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add sub-issue" }));
    await screen.findByText(/MUL-2/);
    fireEvent.click(screen.getByRole("button", { name: /Create issue/ }));
    await connect();
    expectComposerKept("create-issue");
    expect(screen.getByText(/MUL-2/)).toBeInTheDocument();
  });

  it("keeps the agent composer of a sub-issue", async () => {
    useIssueDraftStore.getState().setDraft({ description: "Do it" });
    openModal("quick-create-issue", { squad_id: "team", parent_issue_id: "parent-1", parent_issue_identifier: "MUL-1" });
    const create = await screen.findByRole("button", { name: "Create with agent" });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    await connect();
    expectComposerKept("quick-create-issue");
    expect(useModalStore.getState().data).toMatchObject({ parent_issue_id: "parent-1" });
  });
});

const refusal = (code?: string) => new ApiError("server text", 400, "Bad Request", { error: "server text", code });

function ResumeCommand() {
  const context = { kind: "autopilot", autopilot: { id: "ap-1", title: "Nightly", status: "paused" } };
  const group = useAutopilotCommandGroup(context as Extract<CommandBarContext, { kind: "autopilot" }>);
  return group?.commands.map((command) => (
    <button key={command.id} type="button" onClick={() => command.run?.()}>{command.id}</button>
  ));
}

describe("resuming an autopilot from the command palette", () => {
  it.each([
    [undefined, "autopilot_shared_agent", /Choose your own copy or an agent that isn't shared/],
    ["zh-Hans" as const, "autopilot_shared_squad", /请选择其他小队或智能体/],
    [undefined, undefined, /Failed to update autopilot/],
  ])("words the refusal (%s, %s)", async (locale, code, words) => {
    mocks.updateAutopilot.mockRejectedValue(refusal(code));
    renderPage(<ResumeCommand />, locale);
    fireEvent.click(screen.getByRole("button", { name: "autopilot-toggle" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(words)));
    expect(mocks.updateAutopilot).toHaveBeenCalledWith("ap-1", { status: "active" });
  });
});

function SquadRefusal() {
  return <p>{useSharedSaveError()(refusal("quick_action_shared_squad")) ?? "not ours"}</p>;
}

it.each([
  [undefined, /Share the leader with the whole workspace, choose another squad, or set the action to Just me/],
  ["zh-Hans" as const, /共享给整个工作区、选择其他小队，或改为“仅自己”/],
])("words a squad whose shared leader is not shared with everyone (%s)", (locale, words) => {
  renderPage(<SquadRefusal />, locale);
  expect(screen.getByText(words)).toBeVisible();
});
