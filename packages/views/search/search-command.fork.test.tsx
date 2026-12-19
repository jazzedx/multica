import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSearchStore } from "@multica/core/command-bar";
import { configStore } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { I18nProvider } from "@multica/core/i18n/react";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses/queries";
import { createQueryClient } from "@multica/core/query-client";
import { RESOURCES } from "../locales";
import { SearchCommand } from "./search-command";

// Fork palette behaviour: the feedback command's hub naming.

const state = vi.hoisted(() => ({
  role: "member" as string,
  push: vi.fn(),
  openModal: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    getBaseUrl: () => "http://localhost",
    getInboxUnreadSummary: async () => [],
    listWorkspaces: async () => [],
    listMembers: async () => [],
    search: async () => ({ issues: [], projects: [], total: 0 }),
  },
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
  useCurrentMember: () => ({ userId: "u1", role: state.role, member: null, isLoading: false }),
  useIsGuest: () => state.role === "guest",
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
vi.mock("@multica/core/modals", async (importOriginal) => {
  const store = { open: state.openModal };
  return {
    ...(await importOriginal<typeof import("@multica/core/modals")>()),
    useModalStore: Object.assign((selector?: (s: typeof store) => unknown) => (selector ? selector(store) : store), {
      getState: () => store,
    }),
  };
});
vi.mock("../navigation/context", () => {
  const adapter = () => ({
    push: state.push,
    pathname: "/acme/issues",
    getShareableUrl: (path: string) => path,
  });
  return { useNavigation: adapter, useOptionalNavigation: adapter };
});
vi.mock("../common/use-composio-available", () => ({ useComposioAvailable: () => false }));
vi.mock("@multica/ui/components/common/theme-provider", () => ({
  useTheme: () => ({ theme: "system", setTheme: vi.fn() }),
}));
vi.mock("./issue-shortcuts", () => ({ IssueShortcuts: () => null }));

function renderPalette(locale: "en" | "zh-Hans" = "en") {
  const qc = createQueryClient();
  useSearchStore.setState({ open: true });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale} resources={{ [locale]: RESOURCES[locale] }}>
        <SearchCommand />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function type(text: string) {
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: text } });
}

beforeEach(() => {
  state.role = "member";
  state.push.mockReset();
  state.openModal.mockReset();
});

afterEach(() => {
  cleanup();
  useSearchStore.setState({ open: false });
  configStore.getState().setFeatureFlags({});
});

describe("palette feedback command", () => {
  it("keeps the upstream label with the feedback hub off", () => {
    renderPalette();
    type("feedback");
    expect(screen.getByRole("option", { name: /^Send feedback$/ })).toBeInTheDocument();
  });

  it("is named after the hub with the flag on and opens the same modal slot", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderPalette();
    type("feedback");
    const row = screen.getByRole("option", { name: /^Send to Feedback hub$/ });
    act(() => fireEvent.click(row));
    expect(state.openModal).toHaveBeenCalledWith("feedback");
  });
});

describe("palette for guests", () => {
  it("keeps the upstream label for a guest even with the hub on", () => {
    state.role = "guest";
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderPalette();
    type("feedback");
    expect(screen.getByRole("option", { name: /^Send feedback$/ })).toBeInTheDocument();
  });
});
