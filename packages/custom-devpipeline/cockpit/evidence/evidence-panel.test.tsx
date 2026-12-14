// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import { EVIDENCE_COPY } from "./copy";
import { EvidencePanel } from "./evidence-panel";
import {
  buildEvidence,
  selectCandidate,
  type EnvironmentFact,
  type EvidenceSource,
} from "./candidate-model";
import { buildTraceChain, type TraceSource } from "./trace-model";
import type { Attachment } from "@multica/core/types";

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

function markup(node: ReactNode) {
  return renderToStaticMarkup(
    <NavigationProvider value={ADAPTER}>{node}</NavigationProvider>,
  );
}

/** The text a reader gets: shadow templates and styles carry no copy. */
function text(html: string): string {
  return html
    .replace(/<template[\s\S]*?<\/template\s*>/g, "")
    .replace(/<style[\s\S]*?<\/style\s*>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const AGENTS = [
  { id: "agent-reviewer", name: "质量审查 Reviewer" },
  { id: "agent-qa", name: "质量验证 QA" },
];

const ISSUE = { identifier: "MUL-1", title: "把登录页拆成可复用的表单" };

function source(overrides: Partial<EvidenceSource> = {}): EvidenceSource {
  return {
    statusKey: "dev_candidate",
    pullRequests: [
      {
        id: "pr-1",
        number: 7,
        repo_owner: "acme",
        repo_name: "widget",
        branch: "fix/login",
        head_sha: "aaa111bbb222",
        html_url: "https://github.com/acme/widget/pull/7",
        state: "open",
        pr_updated_at: "2026-01-02T00:00:00Z",
      },
    ],
    runs: [
      {
        id: "run-review",
        agent_id: "agent-reviewer",
        status: "completed",
        completed_at: "2026-01-03T00:00:00Z",
        // Started no earlier than the build run below, so it is this
        // candidate's review rather than an earlier version's.
        created_at: "2026-01-02T13:00:00Z",
      },
      {
        id: "run-qa",
        agent_id: "agent-qa",
        status: "completed",
        completed_at: "2026-01-03T01:00:00Z",
        created_at: "2026-01-02T13:00:00Z",
      },
    ],
    environments: [
      {
        id: "env-1",
        name: "isolated",
        label: "隔离回归",
        url: "http://127.0.0.1:3000",
        state: "running",
        task_id: "run-qa",
        started_at: "2026-01-03T02:00:00Z",
        ended_at: null,
      },
    ],
    agents: AGENTS,
    ...overrides,
  };
}

function trace(overrides: Partial<TraceSource> = {}): TraceSource {
  return {
    attachments: [],
    timeline: [],
    runs: [],
    children: [],
    pullRequests: [],
    ...overrides,
  };
}

function attachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: "att-1",
    workspace_id: "ws-1",
    issue_id: "i-1",
    comment_id: "c-1",
    chat_session_id: null,
    chat_message_id: null,
    uploader_type: "member",
    uploader_id: "m-1",
    filename: "needs.md",
    url: "/files/needs.md",
    download_url: "/files/needs.md?dl=1",
    markdown_url: "/api/attachments/att-1/download",
    content_type: "text/markdown",
    size_bytes: 12,
    created_at: "2026-01-01T00:00:00Z",
    comment_author_type: "member",
    comment_author_id: "m-1",
    comment_created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function render(src: EvidenceSource, traceSource: TraceSource = trace(), runsRead = true) {
  const candidate = selectCandidate(src);
  return markup(
    <EvidencePanel
      issue={ISSUE}
      loading={false}
      failed={false}
      candidate={candidate}
      evidence={buildEvidence(src, candidate)}
      trace={buildTraceChain(traceSource, runsRead)}
      agentName={(agentId) => AGENTS.find((agent) => agent.id === agentId)?.name ?? agentId}
      issueHref={(child) => `/issues/${child.identifier}`}
      deliverableHref={(filename) => `/issues/MUL-1/deliverables/${filename}`}
    />,
  );
}

describe("EvidencePanel", () => {
  it("asks for a selection when no task is chosen", () => {
    const html = markup(
      <EvidencePanel
        issue={null}
        loading={false}
      failed={false}
        candidate={null}
        evidence={[]}
        trace={[]}
        agentName={(id) => id}
        issueHref={() => "/"}
        deliverableHref={() => "/"}
      />,
    );
    expect(text(html)).toContain(EVIDENCE_COPY.empty);
  });

  it("says so while the task's records are still loading", () => {
    const html = markup(
      <EvidencePanel
        issue={ISSUE}
        loading
      failed={false}
        candidate={null}
        evidence={[]}
        trace={[]}
        agentName={(id) => id}
        issueHref={() => "/"}
        deliverableHref={() => "/"}
      />,
    );
    expect(text(html)).toContain(EVIDENCE_COPY.loading);
  });

  it("reports no candidate instead of assembling one before the candidate column", () => {
    const src = source({ statusKey: "dev_verify" });
    const html = markup(
      <EvidencePanel
        issue={ISSUE}
        loading={false}
      failed={false}
        candidate={null}
        evidence={buildEvidence(src, selectCandidate(src))}
        trace={buildTraceChain(trace(), true)}
        agentName={(id) => id}
        issueHref={() => "/"}
        deliverableHref={() => "/"}
      />,
    );
    const copy = text(html);
    expect(copy).toContain(EVIDENCE_COPY.noCandidate);
    expect(copy).not.toContain(EVIDENCE_COPY.codeVersion);
  });

  it("names the candidate by the records it is built from", () => {
    const copy = text(render(source()));
    expect(copy).toContain("MUL-1");
    expect(copy).toContain(EVIDENCE_COPY.codeVersion);
    expect(copy).toContain("aaa111bbb222");
    expect(copy).toContain("fix/login");
    expect(copy).toContain("隔离回归");
    expect(copy).toContain(EVIDENCE_COPY.shaNote);
  });

  it("lists the five evidence items and points each at its record", () => {
    const copy = text(render(source()));
    for (const label of Object.values(EVIDENCE_COPY.evidence.items)) {
      expect(copy).toContain(label);
    }
    expect(copy).toContain("run-review");
    expect(copy).toContain("run-qa");
    expect(copy).toContain("env-1");
  });

  it("marks an item without a record as unfinished rather than filling it in", () => {
    const copy = text(
      render(source({ runs: [], environments: [] })),
    );
    expect(copy).toContain(EVIDENCE_COPY.evidence.missing);
    expect(copy).toContain(EVIDENCE_COPY.evidence.missingReasons.no_run);
    expect(copy).toContain(EVIDENCE_COPY.evidence.missingReasons.no_environment);
  });

  it("says the old candidate is stale once the pull request moved on", () => {
    const copy = text(
      render(
        source({
          pullRequests: [
            {
              id: "pr-1",
              number: 7,
              repo_owner: "acme",
              repo_name: "widget",
              branch: "fix/login",
              head_sha: "aaa111bbb222",
              html_url: "https://github.com/acme/widget/pull/7",
              state: "open",
              pr_updated_at: "2026-01-09T00:00:00Z",
            },
          ],
        }),
      ),
    );
    expect(copy).toContain(EVIDENCE_COPY.stale);
    expect(copy).toContain(EVIDENCE_COPY.evidence.missingReasons.head_moved);
  });

  it("links every trace ring that has a record and marks the rest unrecorded", () => {
    const html = render(
      source(),
      trace({
        children: [{ id: "i-2", identifier: "MUL-2", title: "登录表单可复用" }],
        pullRequests: source().pullRequests,
      }),
    );
    const copy = text(html);
    expect(copy).toContain(EVIDENCE_COPY.trace.rings.requirements);
    expect(copy).toContain("MUL-2");
    expect(html).toContain('href="/issues/MUL-2"');
    expect(html).toContain('href="https://github.com/acme/widget/pull/7"');
    expect(copy).toContain(EVIDENCE_COPY.trace.unrecorded);
  });

  it("explains what the needs and cases rings are read from", () => {
    expect(text(render(source()))).toContain(EVIDENCE_COPY.trace.baselineNote);
  });
  it("says a failed read so an unread record is never taken for a missing one", () => {
    const html = markup(
      <EvidencePanel
        issue={ISSUE}
        loading={false}
        failed
        candidate={null}
        evidence={[]}
        trace={[]}
        agentName={(id) => id}
        issueHref={() => "/"}
        deliverableHref={() => "/"}
      />,
    );
    expect(text(html)).toContain(EVIDENCE_COPY.loadError);
  });

  it("says the role roster was not read instead of that the roles never ran", () => {
    const src = source();
    const candidate = selectCandidate(src);
    const html = markup(
      <EvidencePanel
        issue={ISSUE}
        loading={false}
        failed
        candidate={candidate}
        evidence={buildEvidence(src, candidate, { rolesRead: false })}
        trace={buildTraceChain(trace(), true)}
        agentName={(id) => id}
        issueHref={() => "/"}
        deliverableHref={() => "/"}
      />,
    );
    const copy = text(html);
    expect(copy).toContain(EVIDENCE_COPY.evidence.missingReasons.roles_unread);
    expect(copy).not.toContain(EVIDENCE_COPY.evidence.missingReasons.no_run);
  });

  it("says the platform cannot tell needs from 用例 instead of repeating the files", () => {
    const copy = text(
      render(
        source(),
        trace({
          attachments: [attachment()],
          runs: [
            {
              id: "run-1",
              agent_id: "agent-dev",
              status: "completed",
              completed_at: "2026-01-05T00:00:00Z",
              created_at: "2026-01-04T00:00:00Z",
            },
          ],
        }),
      ),
    );
    expect(copy).toContain(EVIDENCE_COPY.trace.rings.cases);
    expect(copy).toContain(EVIDENCE_COPY.trace.indistinguishable);
  });

  it("marks a ring whose records could not be read apart from one with no record", () => {
    const copy = text(render(source(), trace({ attachments: [attachment()] }), false));
    expect(copy).toContain(EVIDENCE_COPY.trace.unread);
  });

  it("says which version a ring points at when the link opens the newest one", () => {
    const copy = text(
      render(
        source(),
        trace({
          attachments: [
            attachment({ id: "att-v1", created_at: "2026-01-01T00:00:00Z" }),
            attachment({ id: "att-v2", created_at: "2026-01-09T00:00:00Z" }),
          ],
          runs: [
            {
              id: "run-1",
              agent_id: "agent-dev",
              status: "completed",
              completed_at: "2026-01-05T00:00:00Z",
              created_at: "2026-01-04T00:00:00Z",
            },
          ],
        }),
      ),
    );
    expect(copy).toContain(EVIDENCE_COPY.trace.pinnedVersion.replace("{version}", "1"));
  });

  it("names the environment state in Chinese rather than printing the wire enum", () => {
    const copy = text(render(source()));
    expect(copy).toContain(EVIDENCE_COPY.environmentStates.running);
    expect(copy).not.toContain("· running ·");
  });

  it("falls back for an environment state this build does not know", () => {
    const src = source({
      environments: [
        { ...source().environments[0]!, state: "hibernating" as EnvironmentFact["state"] },
      ],
    });
    expect(text(render(src))).toContain(EVIDENCE_COPY.unknownEnvironmentState);
  });
});
