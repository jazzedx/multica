/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { PipelineMergeTable } from "./pipeline-merge-table";

afterEach(cleanup);

const longTitle = "Fix " + "x".repeat(200);

describe("PipelineMergeTable cell truncation", () => {
  it("gives the repository and merge request columns a width that auto layout respects", () => {
    renderWithI18n(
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
        showRepository
        ambiguousNames={new Set()}
        collaborationIndex={null}
      />,
    );

    const repositoryCell = screen.getByText("yf25006/a-very-long-repository-name").closest("td")!;
    expect(repositoryCell).toHaveClass("w-40");
    expect(repositoryCell).not.toHaveClass("max-w-40");
    const titleCell = screen.getByText(longTitle).closest("td")!;
    expect(titleCell).toHaveClass("w-70");
    const titleSpan = screen.getByText(longTitle).closest("span.truncate")!;
    expect(titleSpan).toHaveClass("truncate");
    expect(titleSpan).toHaveClass("min-w-0");
  });
});
