/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { PipelineMergeTable } from "./pipeline-merge-table";

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    boards: () => "/acme/boards",
    repositoryActivity: (repo: string, sha: string) => `/acme/repositories/${repo}/activity/${sha}`,
  }),
}));

afterEach(cleanup);

const longTitle = "Fix " + "x".repeat(200);

function renderTable(showRepository: boolean) {
  return renderWithI18n(
    <PipelineMergeTable
      tab="merged"
      onTabChange={() => {}}
      mergedCount={1}
      openCount={0}
      merges={[
        {
          key: "m1",
          number: 12,
          title: longTitle,
          createdAt: null,
          mergedAt: "2026-12-18T10:00:00Z",
          author: "Ada",
          origin: "other",
          additions: 1,
          deletions: 1,
          taskId: null,
          waitHours: null,
          repositoryName: "yf25006/a-very-long-repository-name",
          repositoryProvider: "gitlab",
        },
      ]}
      openRows={[]}
      tz="UTC"
      showRepository={showRepository}
      ambiguousNames={new Set()}
      collaborationIndex={null}
    />,
  );
}

describe("PipelineMergeTable fixed layout", () => {
  it("pins column widths in a colgroup under table-fixed so cell text truncates", () => {
    const { container } = renderTable(true);

    // Auto layout treated a `w-*` on the cell as a preference and let a long
    // title widen the table; fixed layout plus colgroup widths binds them.
    // The actual pixel widths are measured in pipeline-table-layout.test.tsx.
    const table = container.querySelector("table")!;
    expect(table).toHaveClass("table-fixed");
    const columns = Array.from(table.querySelectorAll("colgroup > col"));
    expect(columns.map((col) => col.className)).toEqual([
      "w-44",
      "w-40",
      "",
      "w-36",
      "w-36",
      "w-32",
      "w-30",
    ]);

    const titleCell = screen.getByText(longTitle).closest("td")!;
    expect(titleCell).not.toHaveClass("w-70");
    const titleSpan = titleCell.querySelector("span.truncate");
    expect(titleSpan).not.toBeNull();
    expect(titleSpan).toHaveClass("min-w-0");
  });

  it("drops the repository column from the colgroup when repositories are not shown", () => {
    const { container } = renderTable(false);
    // The header and body are separate tables, each carrying its own colgroup;
    // one of them decides what the columns are.
    const columns = Array.from(container.querySelector("table")!.querySelectorAll("colgroup > col"));
    expect(columns.map((col) => col.className)).toEqual([
      "w-44",
      "",
      "w-36",
      "w-36",
      "w-32",
      "w-30",
    ]);
  });
});
