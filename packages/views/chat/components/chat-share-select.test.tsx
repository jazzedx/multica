import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessage } from "@multica/core/types";
import { NavigationProvider } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { ChatShareButton } from "./chat-share";

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: {
    listChatShares: vi.fn(),
    previewChatShare: vi.fn(),
    createChatShare: vi.fn(),
    revokeChatShare: vi.fn(),
  },
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "viewer" } }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ chat: () => "/acme/chat" }) }));

afterEach(cleanup);

function messages(count: number): ChatMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index + 1}`,
    chat_session_id: "s1",
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Message ${index + 1}`,
    task_id: null,
    created_at: "2026-12-24T00:00:00Z",
  }));
}

function openShare(list: ChatMessage[], opts?: { hasOlder?: boolean; loadingOlder?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <NavigationProvider value={{
        push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: (p) => p,
        pathname: "/acme/chat", searchParams: new URLSearchParams(), hash: "",
      }}>
        <ChatShareButton
          wsId="ws"
          sessionId="s1"
          messages={list}
          hasOlder={opts?.hasOlder ?? false}
          loadingOlder={opts?.loadingOlder ?? false}
          loadOlder={vi.fn()}
        />
      </NavigationProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Share chat" }));
}

const selectAll = () => screen.getByRole("checkbox", { name: "Select all" });
const messageCheckbox = (n: number) => screen.getByRole("checkbox", { name: new RegExp(`Message ${n}$`) });

it("selects every loaded message with one click and clears the selection again", () => {
  openShare(messages(5));
  expect(selectAll()).not.toBeChecked();

  fireEvent.click(selectAll());
  expect(screen.getByText("Selected 5 / 100")).toBeInTheDocument();
  for (let n = 1; n <= 5; n++) expect(messageCheckbox(n)).toBeChecked();
  expect(selectAll()).toBeChecked();

  fireEvent.click(selectAll());
  expect(screen.getByText("Selected 0 / 100")).toBeInTheDocument();
  for (let n = 1; n <= 5; n++) expect(messageCheckbox(n)).not.toBeChecked();
});

it("keeps unconfirmed sends out of the share selection", () => {
  const list = messages(3);
  list[2]!.id = "optimistic:1:123";
  openShare(list);
  fireEvent.click(selectAll());
  expect(screen.getByText("Selected 2 / 100")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /Message 3$/ })).toBeNull();
});

it("shows a partial selection as indeterminate on the select-all checkbox", () => {
  openShare(messages(4));
  fireEvent.click(messageCheckbox(2));
  expect(selectAll()).toHaveAttribute("aria-checked", "mixed");
  expect(screen.getByText("Selected 1 / 100")).toBeInTheDocument();
});

it("caps select all at 100 messages and keeps the newest ones", () => {
  openShare(messages(120));
  fireEvent.click(selectAll());
  expect(screen.getByText("Selected 100 / 100")).toBeInTheDocument();
  expect(selectAll()).toBeChecked();
  expect(messageCheckbox(20)).not.toBeChecked();
  expect(messageCheckbox(20)).toHaveAttribute("aria-disabled", "true");
  expect(messageCheckbox(21)).toBeChecked();
  expect(messageCheckbox(120)).toBeChecked();
});

it("keeps the message list scrollbar visible at rest and disables select all while older messages load", () => {
  openShare(messages(3), { hasOlder: true, loadingOlder: true });
  const scroller = document.querySelector("[data-slot=dialog-content] .overflow-y-auto");
  expect(scroller).toHaveClass(
    "overflow-y-auto",
    "[scrollbar-gutter:stable]",
    "[--sb-thumb:var(--scrollbar-thumb)]",
  );
  expect(selectAll()).toHaveAttribute("aria-disabled", "true");
});
