import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "@multica/core/api";
import { NavigationProvider } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { SharedChatPage } from "./chat-share";

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: { readChatShare: vi.fn() },
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "viewer" } }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ chat: () => "/acme/chat" }) }));

const read = vi.mocked(api.readChatShare);
const excerpt = () => ({
  messages: [{ role: "assistant" as const, content: "The answer" }],
  created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
});
const UNAVAILABLE = /This link is unavailable/;
const STALE = /last version that loaded/;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  read.mockReset();
});
afterEach(() => vi.useRealTimers());

function open() {
  renderWithI18n(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider value={{
        push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: (p) => p,
        pathname: "/acme/chat", searchParams: new URLSearchParams(), hash: "",
      }}>
        <SharedChatPage shareId="a9585f77-6334-4c5e-a5ca-28215def2702" />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}
const nextPoll = () => act(() => vi.advanceTimersByTimeAsync(15_100));

it("keeps a loaded excerpt through a failed poll and goes on polling", async () => {
  read.mockResolvedValueOnce(excerpt())
    .mockRejectedValueOnce(new ApiError("unavailable", 503, "Service Unavailable"))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue(excerpt());
  open();
  expect(await screen.findByText("The answer")).toBeInTheDocument();
  for (let i = 0; i < 2; i++) {
    await nextPoll();
    expect(await screen.findByText(STALE)).toBeInTheDocument();
    expect(screen.getByText("The answer")).toBeInTheDocument();
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
  }
  await nextPoll();
  await waitFor(() => expect(screen.queryByText(STALE)).toBeNull());
  expect(screen.getByText("The answer")).toBeInTheDocument();
});

it.each([403, 404])("removes the excerpt on %s and does not bring it back", async (status) => {
  read.mockResolvedValueOnce(excerpt())
    .mockRejectedValueOnce(new ApiError("unavailable", status, ""))
    .mockRejectedValue(new TypeError("Failed to fetch"));
  open();
  expect(await screen.findByText("The answer")).toBeInTheDocument();
  await nextPoll();
  expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
  expect(screen.queryByText("The answer")).toBeNull();
  act(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await nextPoll();
  expect(screen.queryByText("The answer")).toBeNull();
  expect(screen.getByText(UNAVAILABLE)).toBeInTheDocument();
});

it("offers a retry when the first read fails", async () => {
  read.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(excerpt());
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("The answer")).toBeInTheDocument();
  expect(screen.queryByText(UNAVAILABLE)).toBeNull();
});
