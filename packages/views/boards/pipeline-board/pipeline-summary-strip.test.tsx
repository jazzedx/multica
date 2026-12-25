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

describe("PipelineSummaryStrip version card", () => {
  it("titles the version card with the product name it was given", () => {
    renderWithI18n(
      <PipelineSummaryStrip
        commits={10}
        current={current}
        currentVersionSub="—"
        share={share}
        versionTitle={en.pipeline.current_version_multica}
      />,
    );

    expect(screen.getByText(en.pipeline.current_version_multica)).toBeInTheDocument();
    expect(screen.queryByText(en.pipeline.current_version)).toBeNull();
    expect(document.querySelector("dl")).toHaveClass("@2xl/board:grid-cols-3");
  });

  it("drops the version card and its column when one non-multica repo is selected", () => {
    renderWithI18n(
      <PipelineSummaryStrip
        commits={10}
        showVersion={false}
        current={current}
        currentVersionSub="—"
        share={share}
      />,
    );

    expect(screen.queryByText(en.pipeline.current_version)).toBeNull();
    expect(screen.queryByText("v0.12.44")).toBeNull();
    const grid = document.querySelector("dl")!;
    expect(grid).toHaveClass("@2xl/board:grid-cols-2");
    expect(grid.children).toHaveLength(2);
  });
});
