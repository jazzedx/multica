// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTestResources } from "../../test/i18n";
import en from "../shared-agent-outcome/locales/en.json";

const createComment = vi.hoisted(() => vi.fn());
const warning = vi.hoisted(() => vi.fn());

vi.mock("@multica/core/issues/mutations", () => {
  const mutation = () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false });
  return {
    useCreateComment: () => ({ ...mutation(), mutateAsync: createComment }),
    useUpdateComment: mutation,
    useDeleteComment: mutation,
    useResolveComment: mutation,
    usePinComment: mutation,
    useToggleCommentReaction: mutation,
  };
});
vi.mock("@multica/core/issues/queries", () => {
  const options = (id: string) => ({ queryKey: ["timeline", id], queryFn: async () => [] });
  return { issueTimelineOptions: options, issueCommentThreadOptions: options, issueKeys: { timeline: (id: string) => ["timeline", id] } };
});
vi.mock("@multica/core/realtime", () => ({ useWSEvent: vi.fn(), useWSReconnect: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning } }));

import { useIssueTimeline } from "./use-issue-timeline";

const client = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider locale="en" resources={getTestResources("en")}>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  </I18nProvider>
);

async function post(content: string) {
  createComment.mockResolvedValue({
    id: "c",
    content,
    trigger_outcomes: [{ target_type: "agent", target_id: "a1", status: "blocked", reason_code: "shared_agent_unavailable" }],
  });
  const { result } = renderHook(() => useIssueTimeline("issue-1", "user-1"), { wrapper });
  await act(async () => {
    await result.current.submitComment(content);
  });
}

describe("useIssueTimeline with a refused personal copy", () => {
  beforeEach(() => warning.mockClear());

  it("says why a comment without a mention started nothing", async () => {
    await post("Please begin");
    expect(warning).toHaveBeenCalledExactlyOnceWith(`Comment posted, but no agent started. ${en.unavailable}`);
  });

  it("names a mentioned target", async () => {
    await post("[@Lead](mention://agent/a1) go");
    expect(warning).toHaveBeenCalledExactlyOnceWith(`Comment posted, but Lead wasn't triggered (${en.unavailable_short})`);
  });
});
