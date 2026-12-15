// @vitest-environment jsdom

/**
 * The workspace service account is a machine login, not a person: the
 * assignee and creator filters never offer it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore } from "zustand/vanilla";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import { createAuthStore, registerAuthStore } from "@multica/core/auth";
import { type IssueViewState, viewStoreSlice } from "@multica/core/issues/stores/view-store";
import { ViewStoreProvider } from "@multica/core/issues/stores/view-store-context";
import { renderWithI18n } from "../../test/i18n";
import { IssueFilterMenu } from "./issues-header";

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: () => null,
}));

function renderFilterMenu() {
  setApiInstance({
    listIssueStatuses: async () => ({ statuses: [], categories: [], total: 0 }),
    listProperties: async () => ({ properties: [] }),
    listMembers: async () => [
      { id: "m-1", user_id: "u-alice", name: "Alice", email: "alice@example.com", role: "member", kind: "human" },
      { id: "m-2", user_id: "u-svc", name: "Self-hosted cloud", email: "svc@service.multica.invalid", role: "member", kind: "service" },
    ],
    listAgents: async () => [],
    listSquads: async () => [],
    listProjects: async () => ({ projects: [], total: 0 }),
    listLabels: async () => ({ labels: [], total: 0 }),
  } as unknown as ApiClient);
  registerAuthStore(
    createAuthStore({
      api: {} as ApiClient,
      storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const store = createStore<IssueViewState>()(viewStoreSlice);
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <ViewStoreProvider store={store}>
        <IssueFilterMenu trigger={<button type="button">Filter</button>} />
      </ViewStoreProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("IssueFilterMenu and the service account", () => {
  it.each(["Assignee", "Creator"])("leaves it out of the %s submenu", async (field) => {
    renderFilterMenu();
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: field }));
    expect(await screen.findByRole("menuitemcheckbox", { name: "Alice" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitemcheckbox", { name: "Self-hosted cloud" })).not.toBeInTheDocument();
  });

  it("does not offer it as a searched condition", async () => {
    renderFilterMenu();
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    const search = await screen.findByRole("textbox", { name: "Filter by field or value..." });
    await userEvent.type(search, "Ali");
    expect(await screen.findByRole("menuitemcheckbox", { name: /Assignee\s*is\s*Alice/ })).toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, "Self-hosted");
    expect(screen.queryByRole("menuitemcheckbox", { name: /Assignee\s*is\s*Self-hosted/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitemcheckbox", { name: /Creator\s*is\s*Self-hosted/ })).not.toBeInTheDocument();
  });
});
