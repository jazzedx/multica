/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { PipelineCommitTable } from "./pipeline-commit-table";

afterEach(cleanup);

const longSubject = "Fix " + "y".repeat(200);

describe("PipelineCommitTable cell truncation", () => {
  it("gives the repository, commit and author columns a width that auto layout respects", () => {
    renderWithI18n(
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
        showRepository
        ambiguousNames={new Set()}
        collaborationIndex={null}
      />,
    );

    const repositoryCell = screen.getByText("yf25006/a-very-long-repository-name").closest("td")!;
    expect(repositoryCell).toHaveClass("w-40");
    expect(repositoryCell).not.toHaveClass("max-w-40");
    const commitCell = screen.getByText(longSubject).closest("td")!;
    expect(commitCell).toHaveClass("w-75");
    const authorCell = screen.getByText("Ada Lovelace with a long display name").closest("td")!;
    expect(authorCell).toHaveClass("w-40");
    expect(screen.getByText(longSubject).closest("span.truncate")).not.toBeNull();
    expect(screen.getByText("Ada Lovelace with a long display name")).toHaveClass("truncate");
  });
});
