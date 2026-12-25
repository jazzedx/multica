// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, it, expect, vi } from "vitest";
import { ApiClient, setApiInstance } from "../api";
import { issueReviewOptions, submitIssueReview, type ReviewDecision } from "./review";

afterEach(() => vi.unstubAllGlobals());
const at = "2026-12-15T09:30:00Z";
const good = {
  revision: 3,
  reply: {
    id: "source",
    author_id: "runner",
    revision: 1,
    excerpt: "Rechecked",
    truncated: false,
    updated_at: at,
  },
  approve: { status: "done", handoff: false },
  return: null,
  history: [
    {
      id: "old",
      reviewer_id: "me",
      created_at: at,
      status: "in_progress",
      decision: "return",
      note: "Check format",
    },
  ],
};
const decision: ReviewDecision = {
  decision: "approve",
  reply_id: "source",
  reply_revision: 1,
  handoff: false,
  note: "OK",
};
function mock(payload: unknown) {
  const fetch = vi.fn().mockResolvedValue(Response.json(payload));
  vi.stubGlobal("fetch", fetch);
  setApiInstance(new ApiClient("https://api.example.test"));
  return fetch;
}

describe("task reviews", () => {
  const config = issueReviewOptions("ws", "me", "a/b", 3);
  const read = () => new QueryClient({ defaultOptions: { queries: { retry: false } } }).fetchQuery(config);
  it("scopes previews by viewer and issue version and tolerates absent history fields", async () => {
    expect(config.queryKey).not.toEqual(issueReviewOptions("ws", "me", "a/b", 4).queryKey);
    expect(config.queryKey).not.toEqual(issueReviewOptions("ws", "you", "a/b", 3).queryKey);
    expect(issueReviewOptions("ws", "me", "a/b", undefined).enabled).toBe(false);
    const fetch = mock(good);
    expect(await read()).toEqual({ ...good, recorded_steps: [] });
    expect(fetch.mock.calls[0]?.[0]).toContain("/api/issues/a%2Fb/review");
  });
  it.each([
    {},
    null,
    { ...good, approve: { status: "done" } },
    { ...good, reply: { ...good.reply, revision: -1 } },
    { ...good, history: [{ decision: "unknown" }] },
    { ...good, recorded_steps: [null] },
  ])("rejects incomplete evidence %#", async (raw) => {
    mock(raw);
    await expect(read()).rejects.toThrow("Invalid review response");
  });
  it("sends only the dedicated review fields and rejects a missing receipt", async () => {
    const fetch = mock({});
    await expect(submitIssueReview("item", decision, { status: "done" })).rejects.toThrow(
      "Missing review target",
    );
    expect(fetch).not.toHaveBeenCalled();
    const fields = { status: "done", expected_revision: 3, title: "not an edit" };
    await expect(submitIssueReview("item", decision, fields)).rejects.toThrow("Invalid review receipt");
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toContain("/api/issues/item/review");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ ...decision, expected_revision: 3, status: "done" });
  });
});
