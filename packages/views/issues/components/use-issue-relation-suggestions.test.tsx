// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";

const h = vi.hoisted(() => ({ suggest: vi.fn() }));

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return { ...actual, api: { suggestIssueRelations: h.suggest } };
});

import {
  useIssueRelationSuggestions,
  type IssueRelationSuggestionInput,
} from "./use-issue-relation-suggestions";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, children);
}

const suggestion = {
  issue: {
    id: "i-1",
    identifier: "VTX-1",
    title: "登录后页面空白",
    status: "in_progress",
    updated_at: "2026-12-24T16:20:00Z",
  },
  relation_type: "duplicate" as const,
  reason: "标题语义一致，均提到登录后页面空白",
  high_similarity: true,
};

function renderSuggestions(input: IssueRelationSuggestionInput, enabled = true) {
  return renderHook(
    ({ input: next }: { input: IssueRelationSuggestionInput }) =>
      useIssueRelationSuggestions({ workspaceId: "ws-1", input: next, enabled }),
    { wrapper, initialProps: { input } },
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  h.suggest.mockReset();
  h.suggest.mockResolvedValue({ items: [suggestion], degraded: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useIssueRelationSuggestions (VTX-447)", () => {
  it("does not query while the input is below the trigger threshold", async () => {
    const { result } = renderSuggestions({ title: "a", description: "", attachmentIds: [] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(h.suggest).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it("debounces typing and queries once after the pause", async () => {
    const { rerender } = renderSuggestions({ title: "登", description: "", attachmentIds: [] });
    rerender({ input: { title: "登录", description: "", attachmentIds: [] } });
    rerender({ input: { title: "登录后", description: "", attachmentIds: [] } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(h.suggest).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await waitFor(() => expect(h.suggest).toHaveBeenCalledTimes(1));
    expect(h.suggest.mock.calls[0]?.[1]).toMatchObject({ title: "登录后", attachment_ids: [] });
  });

  it("triggers a lookup from attachments alone and forwards attachment_ids", async () => {
    const { result } = renderSuggestions({ title: "", description: "", attachmentIds: ["att-1"] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await waitFor(() => expect(h.suggest).toHaveBeenCalledTimes(1));
    expect(h.suggest.mock.calls[0]?.[1]).toMatchObject({ attachment_ids: ["att-1"] });
    await waitFor(() => expect(result.current.items).toEqual([suggestion]));
    expect(result.current.items[0]?.reason).toContain("登录");
  });

  it("stays silent on failure so suggestions never block creation", async () => {
    h.suggest.mockRejectedValue(new Error("boom"));
    const { result } = renderSuggestions({ title: "登录后页面空白", description: "", attachmentIds: [] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.items).toEqual([]);
  });

  it("dismisses the current suggestion set until the draft changes again", async () => {
    const { result, rerender } = renderSuggestions({ title: "登录后页面空白", description: "", attachmentIds: [] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => result.current.dismiss());
    await waitFor(() => expect(result.current.items).toEqual([]));
    rerender({ input: { title: "登录后页面空白 刷新", description: "", attachmentIds: [] } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
  });
});
