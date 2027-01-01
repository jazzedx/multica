// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  replace: vi.fn(),
  allowed: true,
  ready: true,
  gateOn: false,
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});
vi.mock("@multica/views/navigation", () => ({
  useNavigation: () => ({
    replace: state.replace,
    push: vi.fn(),
    pathname: "/acme/boards",
    searchParams: new URLSearchParams(),
    hash: "",
  }),
}));
vi.mock("@multica/views/common/use-viewing-timezone", () => ({ useViewingTimezone: () => "UTC" }));
vi.mock("@multica/views/boards/board-live-sync", () => ({
  BoardLiveSync: () => <span data-testid="live-sync" />,
}));
vi.mock("../platform-board/use-platform-board-access", () => ({
  usePlatformBoardAccess: () => ({
    gateOn: state.gateOn,
    ready: state.ready,
    allowed: state.allowed,
  }),
}));
vi.mock("@multica/core/workspace/avatar-url", () => ({
  resolvePublicFileUrl: (url: string | null | undefined) => url ?? null,
}));
vi.mock("./queries", async () => {
  const { AI_DELIVERY_MOCK } = await import("./ai-delivery-board-mock");
  return {
    aiDeliveryBoardOptions: () => ({
      queryKey: ["ai-delivery-board-test"],
      queryFn: () => Promise.resolve(AI_DELIVERY_MOCK),
    }),
  };
});
vi.mock("@multica/views/i18n", async () => {
  const zh = (await import("./locales/zh-Hans.json")).default as Record<string, unknown>;
  const lookup = (obj: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((acc, key) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[key] : undefined), obj);
  function pathProxy(path: string): unknown {
    return new Proxy(() => path, {
      get: (_target, key) => {
        if (key === Symbol.toPrimitive || key === "toString") return () => path;
        return pathProxy(path ? `${path}.${String(key)}` : String(key));
      },
      apply: () => path,
    });
  }
  return {
    useT: () => ({
      t: (selector: (value: unknown) => unknown, opts?: Record<string, unknown>) => {
        const path = String(selector(pathProxy("")));
        const out = lookup(zh, path);
        const text = typeof out === "string" ? out : path;
        return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(opts?.[key] ?? ""));
      },
      i18n: {},
    }),
    invalidateTranslationNamespace: () => {},
  };
});

import { AiDeliveryBoardPage } from "./ai-delivery-board-page";

function page(children: React.ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  state.replace.mockReset();
  state.allowed = true;
  state.ready = true;
  state.gateOn = false;
});
afterEach(cleanup);

it("redirects away when the platform admin gate refuses access", async () => {
  state.allowed = false;
  render(page(<AiDeliveryBoardPage />));
  await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/acme/boards?view=delivery"));
  expect(screen.queryByTestId("board-content")).toBeNull();
});

it("renders the board for an allowed viewer without manual refresh controls", async () => {
  render(page(<AiDeliveryBoardPage />));
  await waitFor(() => expect(screen.getByTestId("board-content")).toBeTruthy());
  expect(screen.getAllByText("智能体").length).toBeGreaterThan(0);
  expect(screen.getByTestId("live-sync")).toBeTruthy();
  expect(screen.queryByTestId("ai-refresh")).toBeNull();
  expect(screen.queryByTestId("ai-auto-refresh")).toBeNull();
  expect(screen.getByTestId("ai-fullscreen")).toBeTruthy();
  expect(screen.getByTestId("cost-help-tip")).toBeTruthy();
  // Small screens scroll the board horizontally instead of clipping it.
  const scroll = screen.getByTestId("board-scroll");
  expect(scroll.className).toContain("overflow-auto");
  expect(scroll.className).not.toContain("overflow-y-auto");
});
