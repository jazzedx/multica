// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import { EVIDENCE_COPY } from "./copy";
import { EvidenceSection } from "./evidence-section";

/**
 * The section is the seam that turns seven reads into the panel's props, and
 * the failure it must never commit is reading "this role has no completed run"
 * out of an agent roster it has not read. Every query is stubbed here so the
 * test can hold one read in a chosen state and leave the rest settled.
 */
vi.mock("./queries", () => {
  const pending = () => new Promise<never>(() => {});
  return {
    issueTasksOptions: (issueId: string) => ({
      queryKey: ["issues", "tasks", issueId],
      queryFn: pending,
    }),
    issueEnvironmentsOptions: (wsId: string, issueId: string) => ({
      queryKey: ["issues", wsId, "environments", issueId],
      queryFn: pending,
    }),
    childIssuesOptions: (wsId: string, issueId: string) => ({
      queryKey: ["issues", wsId, "children", issueId],
      queryFn: pending,
    }),
    issueAttachmentsOptions: (issueId: string) => ({
      queryKey: ["issues", "attachments", issueId],
      queryFn: pending,
    }),
    issueTimelineOptions: (issueId: string) => ({
      queryKey: ["issues", "timeline", issueId],
      queryFn: pending,
    }),
    issuePullRequestsOptions: (issueId: string) => ({
      queryKey: ["github", "pull-requests", issueId],
      queryFn: pending,
    }),
    agentListOptions: (wsId: string) => ({
      queryKey: ["workspaces", wsId, "agents"],
      queryFn: pending,
    }),
  };
});

const WS_ID = "ws-1";
const ISSUE = {
  id: "i-1",
  identifier: "MUL-1",
  title: "把登录页拆成可复用的表单",
  status: "dev_candidate",
};

/** Web adapter: no openInNewTab, so anchors stay route-relative. */
const ADAPTER: NavigationAdapter = {
  push: () => {},
  replace: () => {},
  back: () => {},
  pathname: "/",
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (path) => path,
};

/** The text a reader gets: shadow templates and styles carry no copy. */
function text(html: string): string {
  return html
    .replace(/<template[\s\S]*?<\/template\s*>/g, "")
    .replace(/<style[\s\S]*?<\/style\s*>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function client(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnMount: false,
        // A mounted read that already failed stays failed: remounting would
        // otherwise put it back into pending and hide the failed state the
        // panel has to report.
        retryOnMount: false,
      },
    },
  });
}

/** Every read but the agent roster, settled and empty. */
function seedEverythingButTheRoster(qc: QueryClient) {
  qc.setQueryData(["issues", "tasks", ISSUE.id], [
    {
      id: "run-review",
      agent_id: "agent-reviewer",
      status: "completed",
      completed_at: "2026-01-03T00:00:00Z",
      created_at: "2026-01-02T12:00:00Z",
    },
  ]);
  qc.setQueryData(["issues", WS_ID, "environments", ISSUE.id], { environments: [] });
  qc.setQueryData(["issues", WS_ID, "children", ISSUE.id], []);
  qc.setQueryData(["issues", "attachments", ISSUE.id], []);
  qc.setQueryData(["issues", "timeline", ISSUE.id], []);
  qc.setQueryData(["github", "pull-requests", ISSUE.id], { pull_requests: [] });
}

function render(qc: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <WorkspaceSlugProvider slug="acme">
        <NavigationProvider value={ADAPTER}>
          <EvidenceSection wsId={WS_ID} issue={ISSUE} />
        </NavigationProvider>
      </WorkspaceSlugProvider>
    </QueryClientProvider>,
  );
}

describe("EvidenceSection", () => {
  it("says the roster was not read when the agent list query failed", async () => {
    const qc = client();
    seedEverythingButTheRoster(qc);
    await qc
      .fetchQuery({
        queryKey: ["workspaces", WS_ID, "agents"],
        queryFn: () => Promise.reject(new Error("agent list unavailable")),
        retry: false,
      })
      .catch(() => undefined);

    const copy = text(render(qc));
    expect(copy).toContain(EVIDENCE_COPY.loadError);
    expect(copy).toContain(EVIDENCE_COPY.evidence.items.review);
    expect(copy).toContain(EVIDENCE_COPY.evidence.missingReasons.roles_unread);
    expect(copy).not.toContain(EVIDENCE_COPY.evidence.missingReasons.no_run);
  });

  it("waits for the roster instead of reporting that no role ever ran", () => {
    const qc = client();
    seedEverythingButTheRoster(qc);

    const copy = text(render(qc));
    expect(copy).toContain(EVIDENCE_COPY.loading);
    expect(copy).not.toContain(EVIDENCE_COPY.evidence.missingReasons.no_run);
  });

  it("reads the roles once the roster is there", () => {
    const qc = client();
    seedEverythingButTheRoster(qc);
    qc.setQueryData(["workspaces", WS_ID, "agents"], [
      { id: "agent-reviewer", name: "质量审查 Reviewer" },
    ]);

    const copy = text(render(qc));
    expect(copy).not.toContain(EVIDENCE_COPY.loadError);
    expect(copy).toContain("质量审查 Reviewer");
    expect(copy).toContain("run-review");
  });
});
