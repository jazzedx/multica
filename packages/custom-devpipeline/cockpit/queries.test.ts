// @vitest-environment node

import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  devPipelineIssuesKey,
  devPipelineIssuesOptions,
  invalidateDevPipelineIssues,
} from "./queries";

describe("devPipelineIssuesOptions", () => {
  it("hangs under the upstream issue prefix and carries its ordering in the key", () => {
    // Upstream's last-activity invalidation only refetches the issue keys
    // whose objects encode `sort_by: "last_activity"`; without that object in
    // the key a new comment never re-sorts the cockpit queue.
    expect(devPipelineIssuesOptions("ws-1", ["p-2", "p-1"]).queryKey).toEqual([
      "issues",
      "ws-1",
      "dev-pipeline",
      "list",
      ["p-1", "p-2"],
      { sort_by: "last_activity", sort_direction: "desc" },
    ]);
  });

  it("asks for nothing without a workspace or a project to read", () => {
    expect(devPipelineIssuesOptions("", ["p-1"]).enabled).toBe(false);
    expect(devPipelineIssuesOptions("ws-1", []).enabled).toBe(false);
  });

  it("refetches when the window regains focus", () => {
    // A title edited in another tab arrives as an issue:updated event that
    // patches the upstream list caches only; this key is not one of them, so
    // coming back to the tab is what refreshes it.
    const options = devPipelineIssuesOptions("ws-1", ["p-1"]);
    expect(options.refetchOnWindowFocus).toBe(true);
    expect(options.staleTime).toBe(0);
  });
});

describe("invalidateDevPipelineIssues", () => {
  it("marks the cockpit's own entry stale after a local write", async () => {
    const qc = new QueryClient();
    const key = devPipelineIssuesKey("ws-1", ["p-1"]);
    qc.setQueryData(key, { issues: [], total: 0 });

    await invalidateDevPipelineIssues(qc, "ws-1", ["p-1"]);

    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("leaves another workspace's entry alone", async () => {
    const qc = new QueryClient();
    const key = devPipelineIssuesKey("ws-1", ["p-1"]);
    qc.setQueryData(key, { issues: [], total: 0 });

    await invalidateDevPipelineIssues(qc, "ws-2", ["p-1"]);

    expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
  });
});
