// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

interface MockAgent {
  id: string;
  system_key?: string | null;
  archived_at?: string | null;
}

const mocks = vi.hoisted(() => ({
  agents: { data: [] as MockAgent[], isLoading: false, isSuccess: true, isError: false },
  members: {
    data: [{ user_id: "user-1", role: "member" }],
    isLoading: false,
    isSuccess: true,
    isError: false,
  },
  runtimes: {
    data: [] as { id: string; status?: string; provider?: string }[],
    isLoading: false,
    isSuccess: true,
    isError: false,
  },
  push: vi.fn(),
  bootstrapMutate: vi.fn(),
  bootstrapPending: false,
  chatStore: {
    setInputDraft: vi.fn(),
    setSelectedAgentId: vi.fn(),
    setSelectedProjectId: vi.fn(),
    setActiveSession: vi.fn(),
  },
  canAssign: vi.fn((..._args: unknown[]): boolean => true),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const key = options.queryKey[0];
    if (key === "agents") return mocks.agents;
    if (key === "members") return mocks.members;
    if (key === "runtimes") return mocks.runtimes;
    return { data: undefined };
  },
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/paths", () => ({
  useRequiredWorkspaceSlug: () => "acme",
  useWorkspacePaths: () => ({
    chatWithAgent: (agentId: string) => `/acme/chat?agent=${agentId}`,
  }),
}));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: (selector: (state: { user: { id: string } }) => unknown) =>
    selector({ user: { id: "user-1" } }),
}));

vi.mock("@multica/core/chat", () => ({
  DRAFT_NEW_SESSION: "__new__",
  useChatStore: {
    getState: () => mocks.chatStore,
  },
}));

vi.mock("@multica/core/onboarding", () => ({
  isMikaAgent: (agent: MockAgent) => agent.system_key === "mika",
  useBootstrapMika: () => ({
    mutateAsync: mocks.bootstrapMutate,
    isPending: mocks.bootstrapPending,
  }),
}));

vi.mock("@multica/core/runtimes/queries", () => ({
  runtimeListOptions: () => ({ queryKey: ["runtimes"] }),
}));

vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"] }),
  memberListOptions: () => ({ queryKey: ["members"] }),
}));

vi.mock("@multica/core/permissions", () => ({
  canAssignAgentToIssue: (...args: unknown[]) => ({
    allowed: mocks.canAssign(...args),
    reason: "allowed",
    message: "",
  }),
}));

vi.mock("@multica/views/navigation", () => ({
  useOptionalNavigation: () => ({ push: mocks.push }),
}));

import { DELIVERY_COPY } from "./copy";
import { useMikaRequirementChat } from "./use-mika-requirement-chat";

function Probe() {
  const chat = useMikaRequirementChat();
  return (
    <div>
      <button type="button" onClick={() => void chat.start()}>
        start
      </button>
      <span data-testid="error">{chat.error ?? ""}</span>
      <span data-testid="pending">{String(chat.pending)}</span>
    </div>
  );
}

const MIKA: MockAgent = { id: "mika-1", system_key: "mika", archived_at: null };

beforeEach(() => {
  mocks.agents = { data: [MIKA], isLoading: false, isSuccess: true, isError: false };
  mocks.members = {
    data: [{ user_id: "user-1", role: "member" }],
    isLoading: false,
    isSuccess: true,
    isError: false,
  };
  mocks.runtimes = { data: [], isLoading: false, isSuccess: true, isError: false };
  mocks.bootstrapPending = false;
  mocks.canAssign.mockReset();
  mocks.canAssign.mockReturnValue(true);
  mocks.push.mockReset();
  mocks.bootstrapMutate.mockReset();
  mocks.chatStore.setInputDraft.mockReset();
  mocks.chatStore.setSelectedAgentId.mockReset();
  mocks.chatStore.setSelectedProjectId.mockReset();
  mocks.chatStore.setActiveSession.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useMikaRequirementChat", () => {
  it("opens an existing Mika chat with the requirement draft", () => {
    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));

    expect(mocks.chatStore.setInputDraft).toHaveBeenCalledWith(
      "__new__",
      DELIVERY_COPY.requirementChatDraft,
    );
    expect(mocks.chatStore.setSelectedAgentId).toHaveBeenCalledWith("mika-1");
    expect(mocks.chatStore.setSelectedProjectId).toHaveBeenCalledWith(null);
    expect(mocks.chatStore.setActiveSession).toHaveBeenCalledWith(null);
    expect(mocks.push).toHaveBeenCalledWith("/acme/chat?agent=mika-1");
    expect(mocks.canAssign).toHaveBeenCalledWith(MIKA, {
      userId: "user-1",
      role: "member",
    });
    expect(mocks.bootstrapMutate).not.toHaveBeenCalled();
  });

  it("bootstraps Mika on an online runtime when she does not exist yet", async () => {
    mocks.agents = { data: [], isLoading: false, isSuccess: true, isError: false };
    mocks.runtimes = {
      data: [
        { id: "rt-offline", status: "offline", provider: "codex" },
        { id: "rt-online", status: "online", provider: "claude" },
      ],
      isLoading: false,
      isSuccess: true,
      isError: false,
    };
    mocks.bootstrapMutate.mockResolvedValue({ agent: { id: "mika-new" } });

    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/acme/chat?agent=mika-new"));
    expect(mocks.bootstrapMutate).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      runtimeId: "rt-online",
      title: DELIVERY_COPY.requirementChatTitle,
      language: "zh",
    });
    expect(mocks.chatStore.setInputDraft).toHaveBeenCalledWith(
      "__new__",
      DELIVERY_COPY.requirementChatDraft,
    );
  });

  it("reports when no runtime is available to provision Mika", async () => {
    mocks.agents = { data: [], isLoading: false, isSuccess: true, isError: false };
    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));

    await waitFor(() =>
      expect(screen.getByTestId("error").textContent).toBe(DELIVERY_COPY.mikaNoRuntime),
    );
    expect(mocks.bootstrapMutate).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("reports an archived Mika and bootstrap failures", async () => {
    mocks.agents = {
      data: [{ ...MIKA, archived_at: "2026-12-15T00:00:00Z" }],
      isLoading: false,
      isSuccess: true,
      isError: false,
    };
    const { unmount } = render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));
    expect(screen.getByTestId("error").textContent).toBe(DELIVERY_COPY.mikaArchived);
    unmount();

    mocks.agents = { data: [], isLoading: false, isSuccess: true, isError: false };
    mocks.runtimes = {
      data: [{ id: "rt-online", status: "online", provider: "claude" }],
      isLoading: false,
      isSuccess: true,
      isError: false,
    };
    mocks.bootstrapMutate.mockRejectedValue(new Error("boom"));
    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));

    await waitFor(() =>
      expect(screen.getByTestId("error").textContent).toBe(
        `${DELIVERY_COPY.mikaStartFailed}boom`,
      ),
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("stays pending while agents load or Mika is being provisioned", () => {
    mocks.agents = { data: [], isLoading: true, isSuccess: false, isError: false };
    render(<Probe />);
    expect(screen.getByTestId("pending").textContent).toBe("true");
  });

  it("reports when the Mika lookup queries fail", async () => {
    mocks.agents = { data: [], isLoading: false, isSuccess: false, isError: true };
    mocks.runtimes = {
      data: [{ id: "rt-online", status: "online", provider: "claude" }],
      isLoading: false,
      isSuccess: true,
      isError: false,
    };
    render(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));

    expect(screen.getByTestId("error").textContent).toBe(DELIVERY_COPY.mikaLoadFailed);
    expect(mocks.bootstrapMutate).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
