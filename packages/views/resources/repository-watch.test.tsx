import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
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

beforeEach(() => {
  vi.mocked(api.request).mockResolvedValue(settings);
  vi.mocked(api.listMembers).mockResolvedValue([]);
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

it("has the same keys in both languages and leaves none empty", () => {
  expect(Object.keys(WATCH_BUNDLES["zh-Hans"]).sort()).toEqual(Object.keys(WATCH_BUNDLES.en).sort());
  for (const bundle of Object.values(WATCH_BUNDLES)) {
    expect(Object.values(bundle).every((value) => value.trim())).toBe(true);
  }
});
