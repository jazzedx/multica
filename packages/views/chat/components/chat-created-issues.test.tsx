import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { ChatCreatedIssues } from "./chat-created-issues";

const list = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", () => ({ api: { listChatCreatedIssues: list } }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/issue-statuses/hooks", () => ({ useIssueStatuses: () => ({ entryOf: () => undefined }) }));
vi.mock("@multica/core/paths", async (original) => ({
  ...(await original<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ issueDetail: (key: string) => "/demo/issues/" + key }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

it("loads on demand and closes the previous session's list before switching chats", async () => {
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const content = (id: string) => (
    <QueryClientProvider client={client}>
      <ChatCreatedIssues sessionId={id} />
    </QueryClientProvider>
  );
  list.mockResolvedValueOnce([{ id: "id1", identifier: "DEV-5", title: "Prototype", status: "done" }])
    .mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce([]);
  const view = renderWithI18n(content("a"));
  expect(list).not.toHaveBeenCalled();
  const trigger = () => screen.getByRole("button", { name: "Issues created in this chat" });
  await user.click(trigger());
  expect(await screen.findByRole("link", { name: /Prototype/ })).toHaveAttribute("href", "/demo/issues/DEV-5");
  expect(list).toHaveBeenCalledWith("a");
  view.rerender(content("b"));
  await waitFor(() => expect(screen.queryByText("Prototype")).toBeNull());
  await user.click(trigger());
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load issues");
  expect(list).toHaveBeenLastCalledWith("b");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No issues created in this chat yet")).toBeInTheDocument();
});
