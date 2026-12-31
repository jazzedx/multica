// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextStepCard } from "./next-step-card";
import { stepCopy } from "./next-step";
import type { Requirement } from "../delivery-control/model";

const mock = vi.hoisted(() => ({
  user: "reader",
  detail: vi.fn(),
  evidence: vi.fn(),
}));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => mock.user }));
vi.mock("@multica/core/api", async (original) => ({
  ...await original<typeof import("@multica/core/api")>(),
  api: { getIssue: mock.detail, request: mock.evidence },
}));
vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: () => ({ queryKey: ["members"], queryFn: async () => [{ user_id: "reader", name: "Reader" }] }),
  agentListOptions: () => ({ queryKey: ["agents"], queryFn: async () => [] }),
  squadListOptions: () => ({ queryKey: ["squads"], queryFn: async () => [] }),
}));

const row: Requirement = {
  id: "LIB-25", issueId: "doc", projectId: "library", title: "Import", group: "human",
  specStatus: "draft", priority: "未设置", status: "in_review", slices: { total: 0, done: 0 }, todos: [], openQuestions: 0,
};
const issue = {
  id: "doc", identifier: "LIB-25", project_id: "library", workspace_id: "ws", status: "in_review",
  updated_at: "2026-01-01T00:00:00Z", revision: 8, description: "## 验收标准\n- Retain identifiers", assignee_type: "member", assignee_id: "reader",
};
afterEach(() => { cleanup(); vi.clearAllMocks(); mock.user = "reader"; });

describe("current requirement", () => {
  it("uses the source identifier and clears all evidence for another identity", async () => {
    mock.detail.mockResolvedValue(issue);
    mock.evidence.mockResolvedValueOnce({
      revision: 3, issue_revision: 8, updated_at: "2026-01-02T00:00:00Z", delivery: {}, receipt: { revision: 3, decision: "received" },
      acceptance: "pending", can_review: true,
    }).mockRejectedValueOnce(new Error("forbidden"));
    const client = new QueryClient();
    const open = vi.fn();
    const page = () => (
      <QueryClientProvider client={client}>
        <NextStepCard wsId="ws" slug="reading" row={row} open={open} />
      </QueryClientProvider>
    );
    const view = render(page());
    await screen.findByText("Retain identifiers");
    await screen.findByText("Reader");
    expect(view.container.querySelector("time")?.dateTime).toBe("2026-01-02T00:00:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: stepCopy.reviewOpen }));
    expect(open).toHaveBeenCalledWith("/reading/issues/LIB-25");
    mock.user = "new";
    view.rerender(page());
    expect(screen.queryByText("Retain identifiers")).toBeNull();
    await screen.findByRole("button", { name: stepCopy.refresh });
    expect(screen.queryByText("Reader")).toBeNull();
    expect(screen.queryByText(stepCopy.review)).toBeNull();
  });
});
