import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs, runCli } from "./cli.ts";
import { spawnRunner } from "./runner.ts";

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await spawnRunner("git", args, { cwd });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

async function createRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-cli-"));
  await git(dir, ["init"]);
  await git(dir, ["config", "user.name", "Pipeline Test"]);
  await git(dir, ["config", "user.email", "pipeline@test.local"]);
  return dir;
}

function capture(): { lines: string[]; stdout: (text: string) => void } {
  const lines: string[] = [];
  return { lines, stdout: (text: string) => lines.push(text) };
}

describe("pipeline CLI", () => {
  it("parses commands, flags, repeated flags and boolean flags", () => {
    const parsed = parseArgs([
      "advance",
      "--issue",
      "root",
      "--max-parallel",
      "2",
      "--agent",
      "a=agent-1",
      "--agent",
      "b=agent-2",
      "--no-start",
    ]);
    expect(parsed.command).toBe("advance");
    expect(parsed.flags.issue).toEqual(["root"]);
    expect(parsed.flags.agent).toEqual(["a=agent-1", "b=agent-2"]);
    expect(parsed.booleans.has("no-start")).toBe(true);
  });

  it("prints help and exports JSON schemas", async () => {
    const help = capture();
    expect(await runCli(["--help"], { stdout: help.stdout })).toBe(0);
    expect(help.lines.join("\n")).toContain("init");

    const schema = capture();
    expect(await runCli(["schema"], { stdout: schema.stdout })).toBe(0);
    const parsed = JSON.parse(schema.lines.join("\n")) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      "evidence_record",
      "gate",
      "implementation",
      "merge",
      "review",
    ]);
  });

  it("runs init idempotently against a real git repository", async () => {
    const dir = await createRepo();
    try {
      const firstOut = capture();
      const firstCode = await runCli(
        [
          "init",
          "--project",
          "流水线定制",
          "--workflow",
          "线性研发流水线",
          "--issue",
          "root",
        ],
        { cwd: dir, stdout: firstOut.stdout },
      );
      expect(firstCode).toBe(0);
      const first = JSON.parse(firstOut.lines.join("\n")) as {
        configWritten: boolean;
        stateBranchChanged: boolean;
      };
      expect(first.configWritten).toBe(true);
      expect(first.stateBranchChanged).toBe(true);
      const configYaml = await readFile(path.join(dir, ".pipeline", "config.yaml"), "utf8");
      expect(configYaml).toContain("project: 流水线定制");
      expect(configYaml).toContain("root_issue: root");

      const workflow = await git(dir, ["show", "pipeline/state:pipeline/workflow.yaml"]);
      expect(workflow).toContain("flow_review:");
      const state = await git(dir, ["show", "pipeline/state:pipeline/state.json"]);
      expect(JSON.parse(state)).toMatchObject({ version: 1, run: "run-root", root_issue: "root" });

      const secondOut = capture();
      const secondCode = await runCli(["init"], { cwd: dir, stdout: secondOut.stdout });
      expect(secondCode).toBe(0);
      const second = JSON.parse(secondOut.lines.join("\n")) as {
        configWritten: boolean;
        stateBranchChanged: boolean;
      };
      expect(second.configWritten).toBe(false);
      expect(second.stateBranchChanged).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails with a clear error when next runs before init", async () => {
    const dir = await createRepo();
    try {
      await expect(runCli(["next"], { cwd: dir, stdout: () => undefined })).rejects.toThrow(
        "No pipeline state yet",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
