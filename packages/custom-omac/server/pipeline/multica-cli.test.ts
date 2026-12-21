import { describe, expect, it } from "vitest";
import { MulticaCli, MulticaCliError } from "./multica-cli.ts";
import type { ExecResult, ProcessRunner, RunOptions } from "./runner.ts";

interface Invocation {
  bin: string;
  args: string[];
  input?: string;
}

function mockRunner(
  handler: (args: string[], input?: string) => ExecResult | Promise<ExecResult>,
): { runner: ProcessRunner; invocations: Invocation[] } {
  const invocations: Invocation[] = [];
  const runner: ProcessRunner = async (bin, args, options?: RunOptions) => {
    const input = options?.input;
    invocations.push({ bin, args: [...args], ...(input !== undefined ? { input } : {}) });
    return handler([...args], input);
  };
  return { runner, invocations };
}

function ok(value: unknown): ExecResult {
  return { stdout: JSON.stringify(value), stderr: "", exitCode: 0 };
}

describe("MulticaCli", () => {
  it("calls issue get and normalizes blocked_by ids", async () => {
    const { runner, invocations } = mockRunner(() =>
      ok({
        id: "issue-1",
        identifier: "MULT-1",
        title: "Demo",
        status: "todo",
        blocked_by: ["dep-1", { id: "dep-2" }],
        extra_field: "kept",
      }),
    );
    const cli = new MulticaCli({ bin: "multica-test", workspaceId: "ws-1", runner });
    const issue = await cli.issueGet("issue-1");
    expect(issue.blocked_by).toEqual(["dep-1", "dep-2"]);
    expect(issue.identifier).toBe("MULT-1");
    expect(invocations[0]).toMatchObject({
      bin: "multica-test",
      args: ["issue", "get", "issue-1", "--output", "json", "--workspace-id", "ws-1"],
    });
  });

  it("flattens children from stages and unstaged issues", async () => {
    const { runner } = mockRunner(() =>
      ok({
        stages: [
          { stage: 1, issues: [{ id: "a", status: "todo" }] },
          { stage: 2, issues: [{ id: "b", status: "done" }] },
        ],
        unstaged: [{ id: "c", status: "backlog" }],
      }),
    );
    const cli = new MulticaCli({ runner });
    const children = await cli.issueChildren("root");
    expect(children.map((child) => child.id)).toEqual(["a", "b", "c"]);
  });

  it("passes filters to issue list", async () => {
    const { runner, invocations } = mockRunner(() => ok([{ id: "a", status: "todo" }]));
    const cli = new MulticaCli({ runner });
    const issues = await cli.issueList({ project: "proj-1", status: "todo" });
    expect(issues).toHaveLength(1);
    expect(invocations[0]?.args).toEqual([
      "issue",
      "list",
      "--project",
      "proj-1",
      "--status",
      "todo",
      "--output",
      "json",
    ]);
  });

  it("reads the wrapped issue list shape and pages when has_more is set", async () => {
    const pages = [
      { issues: [{ id: "a", status: "todo" }], has_more: true, offset: 0 },
      { issues: [{ id: "b", status: "todo" }], has_more: false, offset: 1 },
    ];
    let call = 0;
    const { runner, invocations } = mockRunner(() => ok(pages[call++]));
    const cli = new MulticaCli({ runner, workspaceId: "ws-1" });
    const issues = await cli.issueList({ project: "proj-1" });
    expect(issues.map((issue) => issue.id)).toEqual(["a", "b"]);
    expect(invocations[0]?.args).toEqual([
      "issue",
      "list",
      "--project",
      "proj-1",
      "--output",
      "json",
      "--workspace-id",
      "ws-1",
    ]);
    expect(invocations[1]?.args).toEqual([
      "issue",
      "list",
      "--project",
      "proj-1",
      "--offset",
      "1",
      "--output",
      "json",
      "--workspace-id",
      "ws-1",
    ]);
  });

  it("lists issue wakeups and passes the CLI timeout option to the runner", async () => {
    const timeouts: Array<number | undefined> = [];
    const runner: ProcessRunner = async (_bin, args, options) => {
      timeouts.push(options?.timeoutMs);
      if (args[1] === "wakeup") {
        return ok([
          {
            id: "wakeup-1",
            event_types: ["comment.created"],
            filter_actor_type: "member",
            filter_actor_id: "member-1",
            enabled: true,
          },
        ]);
      }
      return ok([]);
    };
    const cli = new MulticaCli({ runner, timeoutMs: 1234 });
    const wakeups = await cli.issueWakeupList("issue-1");
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0]).toMatchObject({ filter_actor_type: "member", filter_actor_id: "member-1" });
    expect(timeouts).toEqual([1234]);
  });

  it("reads the wrapped wakeup list shape returned by newer CLI versions", async () => {
    const { runner } = mockRunner(() =>
      ok({
        wakeups: [
          {
            id: "wakeup-2",
            event_types: ["comment.created"],
            filter_actor_type: "member",
            filter_actor_id: "member-1",
            enabled: true,
          },
        ],
      }),
    );
    const cli = new MulticaCli({ runner });
    const wakeups = await cli.issueWakeupList("issue-1");
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0]).toMatchObject({ id: "wakeup-2", filter_actor_type: "member" });
  });

  it("adds comments through stdin with parent and idempotency key", async () => {
    const { runner, invocations } = mockRunner(() => ok({ id: "comment-1" }));
    const cli = new MulticaCli({ runner });
    await cli.issueCommentAdd("issue-1", "中文评论\n第二行", {
      parent: "comment-0",
      idempotencyKey: "pipeline:run:node:gate:abc",
    });
    expect(invocations[0]?.input).toBe("中文评论\n第二行");
    expect(invocations[0]?.args).toEqual([
      "issue",
      "comment",
      "add",
      "issue-1",
      "--content-stdin",
      "--parent",
      "comment-0",
      "--idempotency-key",
      "pipeline:run:node:gate:abc",
      "--output",
      "json",
    ]);
  });

  it("builds status, assign and wakeup arguments", async () => {
    const { runner, invocations } = mockRunner(() => ok({ ok: true }));
    const cli = new MulticaCli({ runner });
    await cli.issueStatus("issue-1", "flow_design", { noStart: true });
    await cli.issueAssign("issue-1", "agent-1", { noStart: true });
    await cli.issueWakeupCreate("issue-1", {
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: "member-1",
      agentId: "agent-wake",
      instruction: "sign off",
      parent: "comment-9",
      expiresIn: "72h",
    });
    expect(invocations[0]?.args).toEqual([
      "issue",
      "status",
      "issue-1",
      "flow_design",
      "--no-start",
      "--output",
      "json",
    ]);
    expect(invocations[1]?.args).toEqual([
      "issue",
      "assign",
      "issue-1",
      "--to-id",
      "agent-1",
      "--no-start",
      "--output",
      "json",
    ]);
    expect(invocations[2]?.args).toEqual([
      "issue",
      "wakeup",
      "create",
      "issue-1",
      "--event",
      "comment.created",
      "--filter-actor-type",
      "member",
      "--filter-actor-id",
      "member-1",
      "--agent-id",
      "agent-wake",
      "--parent",
      "comment-9",
      "--instruction",
      "sign off",
      "--expires-in",
      "72h",
      "--output",
      "json",
    ]);
  });

  it("creates issues and rewires blocked_by dependencies", async () => {
    const { runner, invocations } = mockRunner((args) =>
      args[1] === "create"
        ? ok({ id: "fix-1", identifier: "MULT-300", status: "todo", blocked_by: ["dep-1"] })
        : ok({ ok: true }),
    );
    const cli = new MulticaCli({ runner, workspaceId: "ws-1" });
    const created = await cli.issueCreate({
      title: "fix node",
      description: "返工实现",
      parent: "root",
      project: "proj-1",
      blockedBy: ["dep-1"],
      status: "todo",
    });
    expect(created.id).toBe("fix-1");
    expect(invocations[0]?.args).toEqual([
      "issue",
      "create",
      "--title",
      "fix node",
      "--description-stdin",
      "--parent",
      "root",
      "--blocked-by",
      "dep-1",
      "--project",
      "proj-1",
      "--status",
      "todo",
      "--output",
      "json",
      "--workspace-id",
      "ws-1",
    ]);
    expect(invocations[0]?.input).toBe("返工实现");

    await cli.issueUpdate("downstream-1", {
      addBlockedBy: ["fix-1"],
      removeBlockedBy: ["failed-1"],
      noStart: true,
    });
    expect(invocations[1]?.args).toEqual([
      "issue",
      "update",
      "downstream-1",
      "--blocked-by",
      "fix-1",
      "--remove-blocked-by",
      "failed-1",
      "--no-start",
      "--output",
      "json",
      "--workspace-id",
      "ws-1",
    ]);
  });

  it("throws MulticaCliError on non-zero exit and invalid JSON", async () => {
    const failing = mockRunner(() => ({ stdout: "", stderr: "boom", exitCode: 2 }));
    const cli = new MulticaCli({ runner: failing.runner });
    await expect(cli.issueGet("x")).rejects.toBeInstanceOf(MulticaCliError);
    await expect(cli.issueGet("x")).rejects.toMatchObject({ exitCode: 2 });

    const invalid = mockRunner(() => ({ stdout: "not json", stderr: "", exitCode: 0 }));
    const invalidCli = new MulticaCli({ runner: invalid.runner });
    await expect(invalidCli.issueGet("x")).rejects.toThrow("invalid JSON");
  });

  it("runs version without --output json", async () => {
    const { runner, invocations } = mockRunner(() => ({
      stdout: "multica 1.2.3",
      stderr: "",
      exitCode: 0,
    }));
    const cli = new MulticaCli({ bin: "multica-test", runner });
    const result = await cli.version();
    expect(result.stdout).toBe("multica 1.2.3");
    expect(invocations[0]?.args).toEqual(["--version"]);
  });
});
