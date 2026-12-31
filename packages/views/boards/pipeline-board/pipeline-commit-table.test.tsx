/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { PipelineCommitTable } from "./pipeline-commit-table";

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    boards: () => "/acme/boards",
    repositoryActivity: (repo: string, sha: string) => `/acme/repositories/${repo}/activity/${sha}`,
  }),
}));

afterEach(cleanup);

const longSubject = "Fix " + "y".repeat(200);

function renderTable(showRepository: boolean) {
  return renderWithI18n(
    <PipelineCommitTable
      rows={[
        {
          key: "c1",
          sha: "a".repeat(40),
          shortSha: "aaaaaaa",
          subject: longSubject,
          author: "Ada Lovelace with a long display name",
          origin: "other",
          isMerge: false,
          upstream: false,
          additions: 1,
          deletions: 1,
          taskId: null,
          committedAt: "2026-12-18T10:00:00Z",
          repositoryName: "yf25006/a-very-long-repository-name",
          repositoryProvider: "gitlab",
        },
      ]}
      origin={null}
      authors={[]}
      originFilter="all"
      onOriginFilterChange={() => {}}
      memberFilter={null}
      onMemberFilterChange={() => {}}
      page={1}
      perPage={10}
      onPageChange={() => {}}
      onPageSizeChange={() => {}}
      tz="UTC"
      showRepository={showRepository}
      ambiguousNames={new Set()}
      collaborationIndex={null}
    />,
  );
}

describe("PipelineCommitTable fixed layout", () => {
  it("pins column widths in a colgroup under table-fixed so cell text truncates", () => {
    const { container } = renderTable(true);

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

    const commitCell = screen.getByText(longSubject).closest("td")!;
    expect(commitCell).not.toHaveClass("w-75");
    expect(commitCell.querySelector("span.truncate")).not.toBeNull();
    expect(screen.getByText("Ada Lovelace with a long display name")).toHaveClass("truncate");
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
