import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { BuildDeployment } from "@multica/core/resources";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import zhHans from "../locales/zh-Hans.json";
import { PipelineCicdPanel } from "./pipeline-cicd-panel";

vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ role: "member" }) }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-123" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Render the tooltip contents inline so the copy the hover shows is asserted
// directly, the way gantt-view.test.tsx treats its tooltips.
vi.mock("@multica/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({
    render,
    children,
  }: {
    render: ReactNode;
    children?: ReactNode;
  }) => (
    <>
      {render}
      {children}
    </>
  ),
  TooltipContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function failedBuild(overrides: Partial<BuildDeployment> = {}): BuildDeployment {
  return {
    id: "b-1",
    workspace_id: "ws",
    repository_id: null,
    version: "v0.12.9",
    year_offset: 0,
    month: 12,
    seq: 1,
    commit_sha: null,
    commit_subject: null,
    commit_author: null,
    branch: null,
    started_at: "2026-12-18T11:00:00Z",
    finished_at: "2026-12-18T11:16:00Z",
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
    failure_reason: "build_stalled",
    created_at: null,
    status: "failed",
    ...overrides,
  } as BuildDeployment;
}

describe("PipelineCicdPanel failed builds", () => {
  it("explains a stalled build on hover over the failed badge", () => {
    renderWithI18n(<PipelineCicdPanel deployments={[failedBuild()]} tz="UTC" />);
    expect(screen.getByText(en.pipeline.cicd_failure_stalled)).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.cicd_status.failed)).toBeInTheDocument();
  });

  it("uses the localized copy for a stalled build in Chinese", () => {
    renderWithI18n(<PipelineCicdPanel deployments={[failedBuild()]} tz="UTC" />, {
      locale: "zh-Hans",
    });
    expect(screen.getByText(zhHans.pipeline.cicd_failure_stalled)).toBeInTheDocument();
  });

  it("keeps a plain failed badge when no reason was reported", () => {
    renderWithI18n(
      <PipelineCicdPanel deployments={[failedBuild({ failure_reason: null })]} tz="UTC" />,
    );
    expect(screen.getByText(en.pipeline.cicd_status.failed)).toBeInTheDocument();
    expect(screen.queryByText(en.pipeline.cicd_failure_stalled)).toBeNull();
  });
});
