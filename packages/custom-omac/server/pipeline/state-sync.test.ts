import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnRunner } from "./runner.ts";
import { GitStateBranch } from "./state-branch.ts";
import { RemoteStateSync } from "./state-sync.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(prefix = "flowpilot-sync-"): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await spawnRunner("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@local",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@local",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "maintenance.auto",
      GIT_CONFIG_VALUE_0: "false",
      GIT_CONFIG_KEY_1: "gc.auto",
      GIT_CONFIG_VALUE_1: "0",
    },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

async function createConsoleRepo(): Promise<{ remote: string; seed: string }> {
  const remote = await tempDir("flowpilot-remote-");
  await git(remote, ["init", "--bare"]);
  const seed = await tempDir("flowpilot-seed-");
  await git(seed, ["init", "-b", "pipeline/state"]);
  await writeFile(path.join(seed, "runs-index.json"), '{"runs":[]}\n', "utf8");
  await git(seed, ["add", "runs-index.json"]);
  await git(seed, ["commit", "-m", "initial state"]);
  await git(seed, ["remote", "add", "console", remote]);
  await git(seed, ["push", "console", "pipeline/state:refs/heads/pipeline/state"]);
  return { remote, seed };
}

async function remoteHead(remote: string): Promise<string> {
  return git(remote, ["--git-dir", remote, "rev-parse", "refs/heads/pipeline/state"]);
}

async function showFile(repo: string, file: string): Promise<string> {
  return git(repo, ["show", `refs/heads/pipeline/state:${file}`]);
}

describe("RemoteStateSync", () => {
  it(
    "initializes, fast-forwards, merges concurrent commits, and pushes without force",
    async () => {
    const { remote, seed } = await createConsoleRepo();
    const repoDir = path.join(await tempDir(), "state-repo");
    const sync = new RemoteStateSync({ repoDir, remotePath: remote, branch: "pipeline/state" });

    const init = await sync.pullAndMerge();
    expect(init.status).toBe("initialized");
    expect(init.local).toBe(await remoteHead(remote));
    expect((await sync.push()).status).toBe("up_to_date");

    await writeFile(path.join(seed, "decisions.json"), '{"ok":true}\n', "utf8");
    await git(seed, ["add", "decisions.json"]);
    await git(seed, ["commit", "-m", "console decision"]);
    await git(seed, ["push", "console", "pipeline/state:refs/heads/pipeline/state"]);
    const fastForward = await sync.pullAndMerge();
    expect(fastForward.status).toBe("fast_forward");
    expect(fastForward.local).toBe(await remoteHead(remote));

    const store = new GitStateBranch({ cwd: repoDir, branch: "pipeline/state" });
    const localWrite = await store.writeFiles([
      { path: "decisions/local.json", content: '{"local":true}\n' },
    ]);
    expect(localWrite.changed).toBe(true);
    expect((await sync.pullAndMerge()).status).toBe("local_ahead");
    const pushed = await sync.push();
    expect(pushed.status).toBe("pushed");
    expect(await remoteHead(remote)).toBe(localWrite.commit);

    await writeFile(path.join(seed, "decisions-remote.json"), '{"remote":true}\n', "utf8");
    await git(seed, ["pull", "--ff-only", "console", "pipeline/state"]);
    await git(seed, ["add", "decisions-remote.json"]);
    await git(seed, ["commit", "-m", "remote concurrent"]);
    await git(seed, ["push", "console", "pipeline/state:refs/heads/pipeline/state"]);
    const secondLocal = await store.writeFiles([
      { path: "decisions/local-2.json", content: '{"local":2}\n' },
    ]);
    const merged = await sync.pullAndMerge();
    expect(merged.status).toBe("merged");
    expect(await showFile(repoDir, "decisions-remote.json")).toBe('{"remote":true}');
    expect(await showFile(repoDir, "decisions/local-2.json")).toBe('{"local":2}');
    expect(secondLocal.changed).toBe(true);
    expect((await sync.push()).status).toBe("pushed");
    expect(await remoteHead(remote)).toBe(merged.local);
    },
    60_000,
  );

  it(
    "aborts on conflict and keeps the remote version",
    async () => {
    const { remote, seed } = await createConsoleRepo();
    const repoDir = path.join(await tempDir(), "state-repo");
    const sync = new RemoteStateSync({ repoDir, remotePath: remote, branch: "pipeline/state" });
    await sync.pullAndMerge();

    const store = new GitStateBranch({ cwd: repoDir, branch: "pipeline/state" });
    const localWrite = await store.writeFiles([{ path: "runs-index.json", content: '{"runs":["local"]}\n' }]);
    const localSha = localWrite.commit;

    await writeFile(path.join(seed, "runs-index.json"), '{"runs":["remote"]}\n', "utf8");
    await git(seed, ["add", "runs-index.json"]);
    await git(seed, ["commit", "-m", "remote conflict"]);
    await git(seed, ["push", "console", "pipeline/state:refs/heads/pipeline/state"]);
    const remoteSha = await remoteHead(remote);

    const result = await sync.pullAndMerge();
    expect(result.status).toBe("conflict");
    expect(result.local).toBe(remoteSha);
    expect(result.detail).toContain(localSha);
    expect(result.detail).toContain("refs/flowpilot-backup/");
    expect(await git(repoDir, ["rev-parse", "refs/heads/pipeline/state"])).toBe(remoteSha);
    expect(await showFile(repoDir, "runs-index.json")).toBe('{"runs":["remote"]}');
    // The unpushed local commit is preserved in a backup ref before the reset.
    const backupRefs = await git(repoDir, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/flowpilot-backup/"]);
    expect(backupRefs.split(/\r?\n/).some((line) => line.startsWith(`${localSha} `))).toBe(true);
    expect((await sync.push()).status).toBe("up_to_date");
    },
    60_000,
  );

  it(
    "reports rejected non-fast-forward pushes and never overwrites remote history",
    async () => {
    const { remote, seed } = await createConsoleRepo();
    const repoDir = path.join(await tempDir(), "state-repo");
    const sync = new RemoteStateSync({ repoDir, remotePath: remote, branch: "pipeline/state" });
    await sync.pullAndMerge();

    const store = new GitStateBranch({ cwd: repoDir, branch: "pipeline/state" });
    await store.writeFiles([{ path: "local.json", content: '{"local":true}\n' }]);
    await writeFile(path.join(seed, "remote.json"), '{"remote":true}\n', "utf8");
    await git(seed, ["add", "remote.json"]);
    await git(seed, ["commit", "-m", "remote advance"]);
    await git(seed, ["push", "console", "pipeline/state:refs/heads/pipeline/state"]);
    const remoteSha = await remoteHead(remote);

    const rejected = await sync.push();
    expect(rejected.status).toBe("rejected");
    expect(await remoteHead(remote)).toBe(remoteSha);

    const merged = await sync.pullAndMerge();
    expect(merged.status).toBe("merged");
    expect((await sync.push()).status).toBe("pushed");
    expect(await showFile(repoDir, "remote.json")).toBe('{"remote":true}');
    expect(await showFile(repoDir, "local.json")).toBe('{"local":true}');
    expect((await readFile(path.join(repoDir, "local.json"), "utf8")).replace(/\r\n/g, "\n")).toBe(
      '{"local":true}\n',
    );
    },
    60_000,
  );
});
