// @vitest-environment jsdom
// Leaving the squad setup dialog for the Runtimes page, from the dialogs that
// really open it: the modal store, its registry and the draft store are real.

import { forwardRef, useImperativeHandle, type ReactNode } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { useModalStore } from "@multica/core/modals";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider } from "../navigation";
import { ModalRegistry } from "./registry";

const mocks = vi.hoisted(() => ({ push: vi.fn(), openInNewTab: vi.fn(), createIssue: vi.fn(), updateIssue: vi.fn() }));

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: new Proxy({
    getSquadPersonalSetup: async () => ({
      workspace_id: "ws-1", user_id: "me", missing: [{ id: "lead", name: "Shared reviewer" }],
    }),
    createIssue: mocks.createIssue,
    updateIssue: mocks.updateIssue,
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
vi.mock("./limit-recovery-dialog", () => ({ LimitRecoveryDialog: () => null }));

function openModal(modal: "create-issue" | "issue-run-confirm", data: Record<string, unknown>) {
  const navigation = {
    push: mocks.push, openInNewTab: mocks.openInNewTab, replace: vi.fn(), back: vi.fn(), pathname: "/acme/issues",
    searchParams: new URLSearchParams(), hash: "", getShareableUrl: (path: string) => path,
  };
  renderWithI18n(
    <NavigationProvider value={navigation}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ModalRegistry />
      </QueryClientProvider>
    </NavigationProvider>,
  );
  act(() => useModalStore.getState().open(modal, data));
}

const connect = async () => fireEvent.click(await screen.findByRole("link", { name: "Connect a computer" }));
const squad = { assignee_type: "squad", assignee_id: "team" };

beforeEach(() => {
  vi.clearAllMocks();
  useIssueDraftStore.setState({ isolatedDraftBackup: undefined });
  useIssueDraftStore.getState().clearDraft();
  useIssueDraftStore.getState().setManual({ title: "Ship it", description: "Details" });
});
afterEach(() => {
  act(() => useModalStore.getState().close());
  cleanup();
});

describe("connecting a computer from the squad setup dialog", () => {
  it("closes the run confirmation over the Runtimes page without assigning", async () => {
    openModal("issue-run-confirm", { issueIds: ["issue-1"], assigneeType: "squad", assigneeId: "team", assigneeName: "Team" });
    fireEvent.click(await screen.findByRole("button", { name: /Confirm assignment/ }));
    await connect();
    expect(mocks.push).toHaveBeenCalledWith("/acme/runtimes");
    expect(useModalStore.getState().modal).toBeNull();
    await waitFor(() => expect(screen.queryByText("Shared reviewer")).toBeNull());
    expect(mocks.updateIssue).not.toHaveBeenCalled();
  });

  it("closes the composer and keeps its draft", async () => {
    openModal("create-issue", squad);
    fireEvent.click(await screen.findByRole("button", { name: /Create issue/ }));
    await connect();
    expect(mocks.push).toHaveBeenCalledWith("/acme/runtimes");
    expect(useModalStore.getState().modal).toBeNull();
    expect(useIssueDraftStore.getState().draft.manual).toMatchObject({ title: "Ship it", description: "Details" });
    expect(mocks.createIssue).not.toHaveBeenCalled();
  });

  it("opens a new tab when the draft would end with the composer", async () => {
    openModal("create-issue", { ...squad, isolated_draft: true, initial_title: "From a document" });
    fireEvent.click(await screen.findByRole("button", { name: /Create issue/ }));
    await connect();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.openInNewTab).toHaveBeenCalledWith("/acme/runtimes", undefined, { activate: true });
    expect(useModalStore.getState().modal).toBe("create-issue");
    expect(useIssueDraftStore.getState().draft.manual.title).toBe("From a document");
  });
});
