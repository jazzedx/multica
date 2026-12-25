/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { FeedbackColumnFilter } from "./feedback-filter-controls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderFilter(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(<QueryClientProvider client={client}>{node}</QueryClientProvider>, { locale: "zh-Hans" });
}

function stubIssueStatuses() {
  vi.stubGlobal("fetch", async (url: string) => {
    if (new URL(url).pathname.endsWith("/issue-statuses")) {
      return Response.json({
        statuses: [
          { id: "s1", workspace_id: "ws", key: "in_progress", name: "In Progress", category: "started", color: "#000", created_at: "", updated_at: "" },
          { id: "s2", workspace_id: "ws", key: "done", name: "Done", category: "done", color: "#000", created_at: "", updated_at: "" },
        ],
      });
    }
    return Response.json({});
  });
  setApiInstance(new ApiClient("https://example.test"));
}

describe("FeedbackColumnFilter for linked task status", () => {
  it("offers the workspace issue statuses under the 关联任务号 header", async () => {
    stubIssueStatuses();
    const onChange = vi.fn();
    renderFilter(
      <FeedbackColumnFilter
        wsId="ws"
        kind="linked-status"
        label="关联任务号"
        ariaLabel="筛选关联任务状态"
        selected={[]}
        onChange={onChange}
      />,
    );

    expect(screen.getByText("关联任务号")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "筛选关联任务状态" }));
    fireEvent.click(await screen.findByText("Done"));
    expect(onChange).toHaveBeenCalledWith(["done"]);
  });

  it("clears the selected linked task statuses from the popover", async () => {
    stubIssueStatuses();
    const onChange = vi.fn();
    renderFilter(
      <FeedbackColumnFilter
        wsId="ws"
        kind="linked-status"
        label="关联任务号"
        ariaLabel="筛选关联任务状态"
        selected={["done"]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "筛选关联任务状态" }));
    fireEvent.click(await screen.findByRole("button", { name: "清除" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
