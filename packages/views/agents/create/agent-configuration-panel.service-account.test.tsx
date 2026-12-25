// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import { EMPTY_AGENT_DRAFT } from "@multica/core/agents";
import type { MemberWithUser } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { AgentConfigurationPanel } from "./agent-configuration-panel";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("../../common/avatar-upload-control", () => ({ AvatarUploadControl: () => null }));
vi.mock("../components/runtime-picker", () => ({ RuntimePicker: () => null }));
vi.mock("../components/skill-multi-select", () => ({ SkillMultiSelect: () => null }));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspacePaths: () => ({ settings: () => "/acme/settings" }),
}));

const MEMBERS = [
  { user_id: "me", name: "Me", kind: "human" },
  { user_id: "u1", name: "Alice", kind: "human" },
  { user_id: "svc", name: "Self-hosted cloud", kind: "service" },
] as unknown as MemberWithUser[];

describe("AgentConfigurationPanel and the service account", () => {
  beforeEach(() => {
    setApiInstance({
      getWorkspaceFeatures: vi.fn(async () => ({ features: { agent_invocation_members: "available" } })),
    } as unknown as ApiClient);
  });
  afterEach(cleanup);

  it("never offers it as someone who may run the new agent", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(
      <QueryClientProvider client={qc}>
        <AgentConfigurationPanel
          draft={{ ...EMPTY_AGENT_DRAFT, name: "New agent", permissionScope: "members" }}
          onChange={vi.fn()}
          runtimes={[]}
          runtimesLoading={false}
          members={MEMBERS}
          currentUserId="me"
          nameError={null}
          onNameChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());
    expect(screen.queryByText("Self-hosted cloud")).not.toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  });
});
