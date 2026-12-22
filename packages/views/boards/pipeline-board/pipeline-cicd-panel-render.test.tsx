/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import type { BuildDeployment } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import { PipelineCicdPanel } from "./pipeline-cicd-panel";

afterEach(cleanup);

function build(index: number): BuildDeployment {
  const started = new Date(Date.UTC(2026, 11, 18, 11, 0, 0) - index * 60_000);
  return {
    id: `b${index}`,
    workspace_id: "ws",
    repository_id: null,
    version: `v0.12.${40 - index}`,
    year_offset: 0,
    month: 12,
    seq: 1,
    commit_sha: null,
    commit_subject: null,
    commit_author: null,
    branch: null,
    started_at: started.toISOString(),
    finished_at: null,
    deployed_at: null,
    image: null,
    environment: null,
    triggered_by: null,
    superseded_by: null,
    is_express: false,
    express_downgraded: false,
    queued_at: null,
    batch_head_sha: null,
    batch_commit_count: 0,
    created_at: null,
  } as BuildDeployment;
}

describe("PipelineCicdPanel build pagination", () => {
  it("shows 10 builds on the first page of a longer history and pages through it", () => {
    const deployments = Array.from({ length: 40 }, (_, index) => build(index));
    renderWithI18n(<PipelineCicdPanel deployments={deployments} tz="UTC" />);

    expect(document.querySelectorAll("tbody > tr[id^='build-row-']")).toHaveLength(10);
    expect(screen.getByText("40 total")).toBeInTheDocument();
    expect(screen.getByText("v0.12.40")).toBeInTheDocument();
    expect(screen.queryByText("v0.12.30")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: en.pager.next }));
    expect(document.querySelectorAll("tbody > tr[id^='build-row-']")).toHaveLength(10);
    expect(screen.getByText("v0.12.30")).toBeInTheDocument();
    expect(screen.queryByText("v0.12.40")).toBeNull();
  });
});

describe("PipelineCicdPanel +N commits tooltip", () => {
  it("lists every carried commit in the shared help tooltip on hover", async () => {
    const { act } = await import("@testing-library/react");
    const { TooltipProvider } = await import("@multica/ui/components/ui/tooltip");
    const bus = build(0);
    bus.version = "v0.12.40";
    bus.batch_commit_count = 2;
    bus.batch_commits = [
      { sha: "aaabbb111111111111111111111111111111111", author: "Ada", subject: "fix one" },
      { sha: "cccddd222222222222222222222222222222222", author: "Lin", subject: "fix two" },
    ];

    renderWithI18n(
      <TooltipProvider delay={0}>
        <PipelineCicdPanel deployments={[bus]} tz="UTC" />
      </TooltipProvider>,
    );

    const chip = screen.getByRole("button", { name: "This build carried 2 commits" });
    expect(chip).toHaveTextContent("+2 commits");
    await act(async () => {
      fireEvent.pointerEnter(chip, { pointerType: "mouse" });
      fireEvent.mouseEnter(chip);
      fireEvent.pointerMove(chip, { pointerType: "mouse" });
      fireEvent.mouseMove(chip);
    });

    const content = document.querySelector("[data-slot='tooltip-content']") as HTMLElement | null;
    expect(content).not.toBeNull();
    expect(content!.querySelector("p")).toHaveTextContent("This build carried 2 commits");
    expect(content!.querySelector("p")).toHaveClass("font-medium");
    expect(
      Array.from(content!.querySelectorAll("ul.list-disc > li")).map((li) => li.textContent),
    ).toEqual(["aaabbb1 fix one（Ada）", "cccddd2 fix two（Lin）"]);
  });
});
