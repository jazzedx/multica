import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { spawnRunner } from "./runner.ts";
import { GitStateBranch } from "./state-branch.ts";

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await spawnRunner("git", args, { cwd });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

async function createRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-git-"));
  await git(dir, ["init"]);
  await git(dir, ["config", "user.name", "Pipeline Test"]);
  await git(dir, ["config", "user.email", "pipeline@test.local"]);
  await writeFile(path.join(dir, "README.md"), "# test\n", "utf8");
  await git(dir, ["add", "README.md"]);
  await git(dir, ["commit", "-m", "init"]);
  return dir;
}

describe("GitStateBranch", () => {
  it("commits plain files onto an orphan branch without touching the working tree", async () => {
    const dir = await createRepo();
    try {
      const store = new GitStateBranch({ cwd: dir });
      expect(await store.refExists()).toBe(false);
      expect(await store.readText("pipeline/state.json")).toBeNull();
      expect(await store.listFiles()).toEqual([]);

      const branchBefore = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
      const first = await store.writeFiles(
        [
          { path: "pipeline/state.json", content: '{"version":1}\n' },
          { path: "pipeline/workflow.yaml", content: "workflow:\n  id: test\n" },
        ],
        "pipeline: init",
      );
      expect(first.changed).toBe(true);
      expect(first.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(await store.refExists()).toBe(true);
      expect(await store.readText("pipeline/state.json")).toBe('{"version":1}\n');
      expect(await store.listFiles("pipeline/")).toEqual([
        "pipeline/state.json",
        "pipeline/workflow.yaml",
      ]);
      expect(await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(branchBefore);
      await expect(readFile(path.join(dir, "pipeline", "state.json"), "utf8")).rejects.toThrow();
      expect(await git(dir, ["rev-list", "--count", "pipeline/state"])).toBe("1");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("is a no-op when content is unchanged and appends commits on change", async () => {
    const dir = await createRepo();
    try {
      const store = new GitStateBranch({ cwd: dir, branch: "pipeline/custom" });
      const first = await store.writeFiles([{ path: "a.json", content: "{}\n" }], "one");
      expect(first.changed).toBe(true);
      const same = await store.writeFiles([{ path: "a.json", content: "{}\n" }], "same");
      expect(same.changed).toBe(false);
      expect(same.commit).toBe(first.commit);
      expect(await git(dir, ["rev-list", "--count", "pipeline/custom"])).toBe("1");

      const changed = await store.writeFiles([{ path: "a.json", content: '{"x":1}\n' }], "two");
      expect(changed.changed).toBe(true);
      expect(changed.commit).not.toBe(first.commit);
      expect(await git(dir, ["rev-list", "--count", "pipeline/custom"])).toBe("2");
      expect(await store.readText("a.json")).toBe('{"x":1}\n');

      const removed = await store.writeFiles([{ path: "a.json", content: null }], "three");
      expect(removed.changed).toBe(true);
      expect(await store.readText("a.json")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("creates the orphan branch even in a repository without commits", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-empty-"));
    try {
      await git(dir, ["init"]);
      await git(dir, ["config", "user.name", "Pipeline Test"]);
      await git(dir, ["config", "user.email", "pipeline@test.local"]);
      const store = new GitStateBranch({ cwd: dir });
      const result = await store.writeFiles([{ path: "pipeline/state.json", content: "{}\n" }]);
      expect(result.changed).toBe(true);
      expect(await store.readText("pipeline/state.json")).toBe("{}\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
