// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Attachment, TimelineEntry } from "@multica/core/types";
import { buildTraceChain, type TraceSource } from "./trace-model";
import type { PullRequestFact, RunFact } from "./candidate-model";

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

function comment(overrides: Partial<TimelineEntry> = {}): TimelineEntry {
  return {
    type: "comment",
    id: "c-1",
    actor_type: "member",
    actor_id: "m-1",
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function run(overrides: Partial<RunFact> = {}): RunFact {
  return {
    id: "run-1",
    agent_id: "agent-dev",
    status: "completed",
    completed_at: "2026-01-05T00:00:00Z",
    created_at: "2026-01-04T00:00:00Z",
    ...overrides,
  };
}

function pr(overrides: Partial<PullRequestFact> = {}): PullRequestFact {
  return {
    id: "pr-1",
    number: 7,
    repo_owner: "acme",
    repo_name: "widget",
    branch: "fix/login",
    head_sha: "aaa111",
    html_url: "https://github.com/acme/widget/pull/7",
    state: "open",
    pr_updated_at: "2026-01-06T00:00:00Z",
    ...overrides,
  };
}

function source(overrides: Partial<TraceSource> = {}): TraceSource {
  return {
    attachments: [],
    timeline: [],
    runs: [],
    children: [],
    pullRequests: [],
    ...overrides,
  };
}

function ring(src: TraceSource, key: string, runsRead = true) {
  const found = buildTraceChain(src, runsRead).find((entry) => entry.key === key);
  if (!found) throw new Error(`no ring for ${key}`);
  return found;
}

describe("buildTraceChain", () => {
  it("reads needs and cases from the files uploaded before the first run", () => {
    const src = source({
      attachments: [
        attachment({ id: "att-needs", filename: "needs.md", created_at: "2026-01-01T00:00:00Z" }),
        attachment({ id: "att-cases", filename: "cases.md", created_at: "2026-01-02T00:00:00Z" }),
        attachment({ id: "att-report", filename: "report.md", created_at: "2026-01-08T00:00:00Z" }),
      ],
      runs: [run({ created_at: "2026-01-04T00:00:00Z" })],
    });
    const filenames = ring(src, "needs").entries.map((entry) =>
      entry.kind === "file" ? entry.filename : entry.kind,
    );
    expect(filenames).toEqual(["cases.md", "needs.md"]);
  });

  it("will not call a file uploaded in the very second the first run started a baseline record", () => {
    const src = source({
      attachments: [attachment({ created_at: "2026-01-04T00:00:00Z" })],
      runs: [run({ created_at: "2026-01-04T00:00:00Z" })],
    });
    expect(ring(src, "needs").entries).toEqual([]);
  });

  it("keeps a file an agent uploaded out of the baseline", () => {
    const src = source({
      attachments: [
        attachment({
          id: "att-human",
          filename: "needs.md",
          uploader_type: "member",
          created_at: "2026-01-01T00:00:00Z",
        }),
        attachment({
          id: "att-agent",
          filename: "report.md",
          uploader_type: "agent",
          comment_author_type: "agent",
          created_at: "2026-01-02T00:00:00Z",
        }),
      ],
      runs: [run({ created_at: "2026-01-04T00:00:00Z" })],
    });
    const filenames = ring(src, "needs").entries.map((entry) =>
      entry.kind === "file" ? entry.filename : entry.kind,
    );
    expect(filenames).toEqual(["needs.md"]);
    // The agent's file is still a deliverable of this issue.
    expect(ring(src, "artifact").entries).toHaveLength(2);
  });

  it("records nothing for the baseline while the runs could not be read", () => {
    const src = source({
      attachments: [attachment({ created_at: "2026-01-01T00:00:00Z" })],
      runs: [],
    });
    const needs = ring(src, "needs", false);
    expect(needs.entries).toEqual([]);
    expect(needs.empty).toBe("unread");
    const cases = ring(src, "cases", false);
    expect(cases.entries).toEqual([]);
    expect(cases.empty).toBe("unread");
  });

  it("never presents the needs files as 用例", () => {
    const src = source({
      attachments: [attachment({ created_at: "2026-01-01T00:00:00Z" })],
      runs: [run({ created_at: "2026-01-04T00:00:00Z" })],
    });
    expect(ring(src, "needs").entries).toHaveLength(1);
    const cases = ring(src, "cases");
    expect(cases.entries).toEqual([]);
    expect(cases.empty).toBe("indistinguishable");
  });

  it("records nothing for needs and cases when no file predates the first run", () => {
    const src = source({
      attachments: [attachment({ created_at: "2026-01-08T00:00:00Z" })],
      runs: [run({ created_at: "2026-01-04T00:00:00Z" })],
    });
    expect(ring(src, "needs").entries).toEqual([]);
    expect(ring(src, "cases").entries).toEqual([]);
  });

  it("takes every file as baseline while no run has started", () => {
    const src = source({ attachments: [attachment()] });
    expect(ring(src, "needs").entries).toHaveLength(1);
  });

  it("lists every requirement as the issue's child issues", () => {
    const src = source({
      children: [
        { id: "i-2", identifier: "MUL-2", title: "登录表单可复用" },
        { id: "i-3", identifier: "MUL-3", title: "错误提示文案" },
      ],
    });
    expect(ring(src, "requirements").entries).toEqual([
      { kind: "issue", id: "i-2", identifier: "MUL-2", title: "登录表单可复用" },
      { kind: "issue", id: "i-3", identifier: "MUL-3", title: "错误提示文案" },
    ]);
  });

  it("links every merge request the issue carries", () => {
    const src = source({ pullRequests: [pr(), pr({ id: "pr-2", number: 9 })] });
    const entries = ring(src, "mergeRequest").entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ kind: "pullRequest", url: "https://github.com/acme/widget/pull/7" });
  });

  it("names the artifact by its newest version and says how many there are", () => {
    const src = source({
      attachments: [
        attachment({ id: "att-v1", created_at: "2026-01-01T00:00:00Z" }),
        attachment({ id: "att-v2", created_at: "2026-01-09T00:00:00Z" }),
      ],
    });
    const entries = ring(src, "artifact").entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "file", filename: "needs.md", version: 2, versions: 2 });
  });

  it("drops a file whose comment was deleted", () => {
    const src = source({
      attachments: [attachment()],
      timeline: [comment({ id: "c-1", deleted_at: "2026-01-03T00:00:00Z" })],
    });
    expect(ring(src, "artifact").entries).toEqual([]);
  });

  it("reads files a loaded comment carries that the inventory does not", () => {
    const src = source({
      timeline: [
        comment({
          id: "c-2",
          created_at: "2026-01-03T00:00:00Z",
          attachments: [attachment({ id: "att-live", comment_id: "c-2", filename: "regression.log" })],
        }),
      ],
    });
    expect(ring(src, "artifact").entries).toHaveLength(1);
  });

  it("reports an empty ring rather than inventing an entry", () => {
    const src = source();
    expect(buildTraceChain(src, true).map((entry) => entry.key)).toEqual([
      "needs",
      "requirements",
      "cases",
      "mergeRequest",
      "artifact",
    ]);
    expect(buildTraceChain(src, true).every((entry) => entry.entries.length === 0)).toBe(true);
  });
});
