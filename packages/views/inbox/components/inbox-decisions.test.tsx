import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import type { InboxDecision } from "@multica/core/api/schemas";
import { NavigationProvider } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { InboxDecisions } from "./inbox-decisions";

vi.mock("@multica/core/api", () => ({ api: { listInboxDecisions: vi.fn() } }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ role: "member" }) }));
vi.mock("@multica/core/paths", () => ({
  issueRouteRef: (issue: { identifier: string }) => issue.identifier,
  useWorkspacePaths: () => ({ issueDetail: (ref: string) => `/acme/issues/${ref}` }),
}));

const list = vi.mocked(api.listInboxDecisions);
const review: InboxDecision = {
  kind: "review", id: "i1", title: "Check the release", summary: "", issue_id: "i1", identifier: "TEST-7", session_id: "",
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  list.mockReset();
});
afterEach(() => vi.useRealTimers());

function show() {
  renderWithI18n(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider value={{
        push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: (p) => p,
        pathname: "/acme/inbox", searchParams: new URLSearchParams(), hash: "",
      }}>
        <InboxDecisions wsId="ws" />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

it("keeps the count and the loaded rows when one poll fails", async () => {
  list.mockResolvedValueOnce([review]).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue([]);
  show();
  const button = await screen.findByRole("button", { name: /1$/ });
  await act(() => vi.advanceTimersByTimeAsync(90_100));
  expect(list).toHaveBeenCalledTimes(2);
  expect(button).toHaveTextContent(/1$/);
  fireEvent.click(button);
  expect(await screen.findByText(/last version that loaded/)).toBeInTheDocument();
  expect(screen.getByText("Check the release")).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(15_100));
  await waitFor(() => expect(screen.queryByText("Check the release")).toBeNull());
  expect(screen.queryByText(/last version that loaded/)).toBeNull();
});

it("offers a retry and no count when nothing has loaded", async () => {
  list.mockRejectedValue(new TypeError("Failed to fetch"));
  show();
  const button = screen.getByRole("button");
  await waitFor(() => expect(list).toHaveBeenCalled());
  expect(button).not.toHaveTextContent(/\d/);
  fireEvent.click(button);
  const retry = await screen.findByRole("button", { name: "Try again" });
  list.mockResolvedValue([review]);
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  expect(await screen.findByText("Check the release")).toBeInTheDocument();
});
