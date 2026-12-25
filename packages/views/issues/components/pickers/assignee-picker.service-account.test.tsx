// The workspace service account is a machine login, never a person to assign.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import enIssues from "../../../locales/en/issues.json";
import { AssigneePicker } from "./assignee-picker";

const MEMBERS = [
  { user_id: "user-1", name: "Ada Lovelace", role: "member", kind: "human" },
  { user_id: "user-2", name: "Grace Hopper", role: "member" },
  { user_id: "svc-1", name: "Self-hosted cloud · Acme", role: "member", kind: "service" },
];

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    if (queryKey[0] === "members") return { data: MEMBERS };
    return { data: [] };
  },
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "workspace-1" }));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "user-1" } };
  return {
    useAuthStore: Object.assign(
      (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
      { getState: () => state },
    ),
  };
});
vi.mock("@multica/core/agents", () => ({
  isAgentRuntimeBound: (a: { runtime_id: string | null }) => !!a.runtime_id,
}));
vi.mock("@multica/core/permissions", async () => ({
  canAssignAgentToIssue: (await import("@multica/core/permissions/rules")).canAssignAgentToIssue,
}));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "" }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: () => ({ queryKey: ["members"] }),
  agentListOptions: () => ({ queryKey: ["agents"] }),
  squadListOptions: () => ({ queryKey: ["squads"] }),
}));
vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
}));

describe("AssigneePicker and the service account", () => {
  it("lists people only", async () => {
    render(
      <I18nProvider locale="en" resources={{ en: { issues: enIssues } }}>
        <AssigneePicker assigneeType={null} assigneeId={null} onUpdate={() => {}} open onOpenChange={() => {}} />
      </I18nProvider>,
    );

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
    expect(screen.queryByText("Self-hosted cloud · Acme")).toBeNull();
  });
});
