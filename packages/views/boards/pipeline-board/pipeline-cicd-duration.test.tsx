import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BuildDeployment } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import { PipelineCicdPanel } from "./pipeline-cicd-panel";

describe("PipelineCicdPanel build durations", () => {
  it("shows none for a deploy that failed while it was still queued", () => {
    const stopped = {
      id: "b1",
      version: "v0.12.1",
      status: "failed",
      started_at: "2026-12-18T11:40:00Z",
      queued_at: "2026-12-18T11:40:00Z",
      finished_at: "2026-12-18T11:45:00Z",
      batch_head_sha: "",
      batch_commit_count: 0,
    } as BuildDeployment;
    const built = { ...stopped, id: "b2", version: "v0.12.2", batch_head_sha: "aaaa" };
    renderWithI18n(<PipelineCicdPanel deployments={[stopped, built]} tz="UTC" />);
    const duration = (version: string) =>
      within(screen.getByText(version, { selector: "td" }).closest("tr")!).getAllByRole("cell").at(-1);
    expect(duration("v0.12.1")).toHaveTextContent(/^—$/);
    expect(duration("v0.12.2")).toHaveTextContent(/^5m00s$/);
  });
});
