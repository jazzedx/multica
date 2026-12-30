/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BuildDeployment } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import { PipelineSummaryStrip } from "./pipeline-summary-strip";

afterEach(cleanup);

const current = { id: "b1", version: "v0.12.44" } as BuildDeployment;
const share = { pct: 42, confirmedPct: 30 };
const lines = { added: 1200, removed: 340 };

function renderStrip(props: Partial<React.ComponentProps<typeof PipelineSummaryStrip>> = {}) {
  return renderWithI18n(
    <PipelineSummaryStrip
      commits={10}
      current={current}
      currentVersionSub="—"
      share={share}
      repos={2}
      lineChanges={lines}
      members={5}
      {...props}
    />,
  );
}

describe("PipelineSummaryStrip", () => {
  it("titles the version card with the product name it was given", () => {
    renderStrip({ versionTitle: en.pipeline.current_version_multica });

    expect(screen.getByText(en.pipeline.current_version_multica)).toBeInTheDocument();
    expect(screen.queryByText(en.pipeline.current_version)).toBeNull();
    expect(document.querySelector("dl")).toHaveClass("@4xl/board:grid-cols-6");
  });

  it("shows repository count, line changes and contributor count", () => {
    renderStrip();

    expect(screen.getByText(en.pipeline.repos_count)).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.line_changes)).toBeInTheDocument();
    expect(screen.getByText("+1,200")).toBeInTheDocument();
    expect(screen.getByText("−340")).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.members_count)).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
  });

  it("drops the version card and its column when one non-multica repo is selected", () => {
    renderStrip({ showVersion: false });

    expect(screen.queryByText(en.pipeline.current_version)).toBeNull();
    expect(screen.queryByText("v0.12.44")).toBeNull();
    const grid = document.querySelector("dl")!;
    expect(grid).toHaveClass("@4xl/board:grid-cols-5");
    expect(grid.children).toHaveLength(5);
  });

  it("shows dashes instead of zeros while repositories are still loading", () => {
    renderStrip({
      loading: true,
      commits: 0,
      share: { pct: null, confirmedPct: null },
      repos: 0,
      lineChanges: { added: 0, removed: 0 },
      members: 0,
    });

    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText("+0")).toBeNull();
  });
});
