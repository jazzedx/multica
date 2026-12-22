import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import type { NotificationPreferences } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider } from "../navigation";
import { WATCH_BUNDLES } from "./i18n";
import { WatchButton } from "./repository-watch";

vi.mock("@multica/core/api", () => ({
  api: { request: vi.fn(), listMembers: vi.fn(), getNotificationPreferences: vi.fn() },
}));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ settings: () => "/acme/settings" }),
}));

const settings = {
  preference: "on", branches: ["main"], email: false, lark: false,
  owners: [], can_manage: false, is_owner: false, available: true,
};

function mockPreferences(preferences: NotificationPreferences) {
  vi.mocked(api.getNotificationPreferences).mockResolvedValue({
    workspace_id: "ws", preferences, auto_archive_prompt: false,
  });
}

beforeEach(() => {
  vi.mocked(api.request).mockResolvedValue(settings);
  vi.mocked(api.listMembers).mockResolvedValue([]);
  mockPreferences({});
});

function openDialog(locale: "en" | "zh-Hans" = "en") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <NavigationProvider value={{
        push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: (p) => p,
        pathname: "/acme/repositories/repo", searchParams: new URLSearchParams(), hash: "",
      }}>
        <WatchButton ws="ws" id="repo" />
      </NavigationProvider>
    </QueryClientProvider>,
    { locale },
  );
  fireEvent.click(screen.getByRole("button"));
}

it.each(["en", "zh-Hans"] as const)("states what the alerts cover (%s)", async (locale) => {
  openDialog(locale);
  expect(await screen.findByText(WATCH_BUNDLES[locale].coverage)).toBeInTheDocument();
});

it("says when muted agent activity keeps every alert from being sent", async () => {
  mockPreferences({ agent_activity: "muted" });
  openDialog();
  expect(await screen.findByText(WATCH_BUNDLES.en.muted, { exact: false })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: WATCH_BUNDLES.en.muted_link }))
    .toHaveAttribute("href", "/acme/settings?tab=notifications&section=agent_activity");
});

it.each([{}, { agent_activity: "all" }, { status_changes: "muted" }] as const)(
  "stays quiet while agent activity is on (%o)", async (preferences) => {
    mockPreferences(preferences);
    openDialog();
    await screen.findByText(WATCH_BUNDLES.en.coverage);
    await waitFor(() => expect(api.getNotificationPreferences).toHaveBeenCalled());
    expect(screen.queryByText(WATCH_BUNDLES.en.muted, { exact: false })).toBeNull();
  },
);

it("has the same keys in both languages and leaves none empty", () => {
  expect(Object.keys(WATCH_BUNDLES["zh-Hans"]).sort()).toEqual(Object.keys(WATCH_BUNDLES.en).sort());
  for (const bundle of Object.values(WATCH_BUNDLES)) {
    expect(Object.values(bundle).every((value) => value.trim())).toBe(true);
  }
});
