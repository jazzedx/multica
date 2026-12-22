import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api";
import { useCommandBarContextStore, useSearchStore, type CommandBarContext } from "@multica/core/command-bar";
import { I18nProvider } from "@multica/core/i18n/react";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses/queries";
import { createQueryClient } from "@multica/core/query-client";
import { toast } from "sonner";
import enShared from "../agents/shared/locales/en.json";
import { RESOURCES } from "../locales";
import enAutopilots from "../locales/en/autopilots.json";
import enIssues from "../locales/en/issues.json";
import enSearch from "../locales/en/search.json";
import { SearchCommand } from "./search-command";

// A command runs after the palette closed, and its hooks unmount with the
// dialog. The answer must still reach the user, so these tests settle the
// request only once the palette is gone.

const server = vi.hoisted(() => ({
  updateAutopilot: vi.fn(),
  createPin: vi.fn(),
  deletePin: vi.fn(),
  pinChatAgent: vi.fn(),
  unpinChatAgent: vi.fn(),
  setChatSessionPinned: vi.fn(),
  listPins: vi.fn(),
  listChatPinnedAgents: vi.fn(),
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  // Every read stays pending; only the writes under test answer.
  api: new Proxy(server as Record<string, unknown>, {
    get: (target, name: string) =>
      name === "getBaseUrl" ? () => "http://localhost" : (target[name] ?? (() => new Promise(() => {}))),
  }),
}));
vi.mock("@multica/core", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", async (importOriginal) => {
  const auth = { user: { id: "u1", name: "Me", email: "me@example.com" } };
  return {
    ...(await importOriginal<typeof import("@multica/core/auth")>()),
    useAuthStore: Object.assign((selector?: (s: typeof auth) => unknown) => (selector ? selector(auth) : auth), {
      getState: () => auth,
    }),
  };
});
vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));
vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: "member", member: null, isLoading: false }),
  useIsGuest: () => false,
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog([]),
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
  };
});
vi.mock("../navigation/context", () => {
  const adapter = () => ({ push: vi.fn(), pathname: "/acme/issues", getShareableUrl: (path: string) => path });
  return { useNavigation: adapter, useOptionalNavigation: adapter };
});
vi.mock("../common/use-composio-available", () => ({ useComposioAvailable: () => false }));
vi.mock("@multica/ui/components/common/theme-provider", () => ({
  useTheme: () => ({ theme: "system", setTheme: vi.fn() }),
}));
vi.mock("./issue-shortcuts", () => ({ IssueShortcuts: () => null }));

// Well past --dialog-exit-duration (100ms).
const LONG_AFTER_EXIT_MS = 400;

const error = vi.spyOn(toast, "error");

beforeEach(() => {
  error.mockReset().mockReturnValue("");
  for (const call of Object.values(server)) call.mockReset();
  server.listPins.mockResolvedValue([]);
  server.listChatPinnedAgents.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  useSearchStore.setState({ open: false });
  useCommandBarContextStore.getState().unregister("page");
});

/** Runs `command` on `context` and hands back its request once the palette is gone. */
async function runAndLeave(call: keyof typeof server, context: unknown, command: string | RegExp) {
  let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
  server[call].mockImplementation(
    () => new Promise((resolve, reject) => {
      settle = { resolve, reject };
    }),
  );
  useCommandBarContextStore.getState().register("page", context as CommandBarContext);
  useSearchStore.setState({ open: true });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <I18nProvider locale="en" resources={{ en: RESOURCES.en }}>
        <SearchCommand />
      </I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: String(command) } });
  fireEvent.click(await screen.findByRole("option", { name: command }));
  await waitFor(() => {
    expect(screen.queryByRole("combobox", { hidden: true })).toBeNull();
    expect(server[call]).toHaveBeenCalledTimes(1);
  });
  expect(error).not.toHaveBeenCalled();
  return settle;
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const refusal = (status: number, code?: string) =>
  new ApiError("server sentence", status, "refused", code ? { error: "server sentence", code } : undefined);

describe("resuming an autopilot from the palette", () => {
  const paused = { kind: "autopilot", autopilot: { id: "ap-1", title: "Nightly", status: "paused", can_write: true } };
  const resume = () => runAndLeave("updateAutopilot", paused, enSearch.autopilot.resume);

  it.each([
    ["right after the palette is gone", 0],
    ["long after the palette is gone", LONG_AFTER_EXIT_MS],
  ])("says why a shared agent was refused %s", async (_, delay) => {
    const request = await resume();
    expect(server.updateAutopilot).toHaveBeenCalledWith("ap-1", { status: "active" });
    if (delay) await wait(delay);
    request.reject(refusal(400, "autopilot_shared_agent"));
    await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith(enShared.save_error.autopilot_shared_agent));
  });

  it("says the update failed for any other error", async () => {
    (await resume()).reject(refusal(500));
    await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith(enAutopilots.dialog.toast_update_failed));
  });

  it("shows no error when it worked", async () => {
    (await resume()).resolve({ ...paused.autopilot, status: "active" });
    await wait(50);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("pinning from the palette", () => {
  const project = { kind: "project", project: { id: "p-1", title: "Apollo" } };
  const agent = { kind: "agent", agent: { id: "a-1", name: "Reviewer", owner_id: "u1", archived_at: null } };
  const chat = (pinned: boolean) => ({ kind: "chat", session: { id: "c-1", title: "Plan", status: "active", pinned } });
  const issue = {
    kind: "issue",
    issue: { id: "i-1", identifier: "ACM-1", title: "Fix", status: "todo", creator_type: "member", creator_id: "u1" },
  };

  it.each([
    ["a project", "createPin", project, enSearch.project.pin],
    ["an issue", "createPin", issue, enIssues.actions.pin_to_sidebar],
    ["an agent", "pinChatAgent", agent, enSearch.agent.pin_in_chat],
    ["a chat", "setChatSessionPinned", chat(false), enSearch.chat.pin],
    ["a pinned chat", "setChatSessionPinned", chat(true), enSearch.chat.unpin],
    ["a pinned project", "deletePin", project, enSearch.project.unpin],
    ["a pinned issue", "deletePin", issue, enIssues.actions.unpin_from_sidebar],
    ["a pinned agent", "unpinChatAgent", agent, enSearch.agent.unpin_in_chat],
  ] as const)("says so when %s could not be changed", async (_, call, context, command) => {
    if (call === "deletePin") {
      server.listPins.mockResolvedValue([
        { id: "pin-1", item_type: "project", item_id: "p-1", position: 1 },
        { id: "pin-2", item_type: "issue", item_id: "i-1", position: 2 },
      ]);
    }
    if (call === "unpinChatAgent") server.listChatPinnedAgents.mockResolvedValue([{ agent_id: "a-1", position: 1 }]);
    const request = await runAndLeave(call, context, command);
    request.reject(refusal(500));
    await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith(enSearch.toast.update_failed));
  });
});
