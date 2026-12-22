// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import type { Project } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { ProjectLeadPicker } from "./project-lead-picker";

vi.mock("@multica/core/api", () => ({ api: {}, clientErrorMessage: () => null }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("@multica/core/projects/access", () => ({
  canChangeProjectLead: () => true,
  useProjectAccessManagerId: () => null,
}));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));

it("offers a shared agent but not its personal copies, and still names a saved copy", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(memberListOptions("ws-1").queryKey, [] as never);
  qc.setQueryData(agentListOptions("ws-1").queryKey, [
    { id: "source", name: "Reviewer", archived_at: null, share_definition: true },
    { id: "copy", name: "Reviewer · Me", archived_at: null, definition_source_id: "source" },
  ] as never);
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <ProjectLeadPicker
        project={{ id: "p", lead_type: "agent", lead_id: "copy" } as Project}
        handleUpdate={vi.fn()}
        renderTrigger={(name) => <button type="button" aria-label="lead">{name}</button>}
      />
    </QueryClientProvider>,
  );
  const trigger = screen.getByRole("button", { name: "lead" });
  expect(trigger).toHaveTextContent("Reviewer · Me");
  fireEvent.click(trigger);
  expect(await screen.findByRole("button", { name: "Reviewer" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reviewer · Me" })).toBeNull();
});
