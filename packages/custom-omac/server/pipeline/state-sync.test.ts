import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnRunner } from "./runner.ts";
import { GitStateBranch } from "./state-branch.ts";
import { RemoteStateSync, publishStateBranch } from "./state-sync.ts";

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

async function cloneRemoteState(remote: string): Promise<string> {
  const parent = await tempDir("flowpilot-clone-");
  const dir = path.join(parent, "seed");
  await git(parent, ["clone", "-b", "pipeline/state", remote, dir]);
  return dir;
}

describe("publishStateBranch", () => {
  it(
    "pushes local state, pulls remote commits, and merges diverged histories without touching the worktree",
    async () => {
      const remote = await tempDir("flowpilot-remote-");
      await git(remote, ["init", "--bare"]);
      const repoDir = await tempDir("flowpilot-local-");
      await git(repoDir, ["init", "-b", "main"]);
      await writeFile(path.join(repoDir, "README.md"), "worktree\n", "utf8");
      await git(repoDir, ["add", "README.md"]);
      await git(repoDir, ["commit", "-m", "main initial"]);
      const mainHead = await git(repoDir, ["rev-parse", "HEAD"]);

      const store = new GitStateBranch({ cwd: repoDir, branch: "pipeline/state" });
      const first = await store.writeFiles([
        { path: "runs-index.json", content: '{"runs":[]}\n' },
      ]);
      expect(first.changed).toBe(true);

      const pushed = await publishStateBranch({ repoDir, remote, branch: "pipeline/state" });
      expect(pushed.status).toBe("pushed");
      expect(pushed.remote).toBe(await remoteHead(remote));
      expect((await publishStateBranch({ repoDir, remote, branch: "pipeline/state" })).status).toBe(
        "up_to_date",
      );

      const seed = await cloneRemoteState(remote);
      await writeFile(path.join(seed, "remote.json"), '{"remote":true}\n', "utf8");
      await git(seed, ["add", "remote.json"]);
      await git(seed, ["commit", "-m", "remote update"]);
      await git(seed, ["push"]);
      const pulled = await publishStateBranch({ repoDir, remote, branch: "pipeline/state" });
      expect(pulled.status).toBe("pulled");
      expect(pulled.local).toBe(await remoteHead(remote));
      expect(await showFile(repoDir, "remote.json")).toBe('{"remote":true}');

      const second = await store.writeFiles([{ path: "local.json", content: '{"local":true}\n' }]);
      expect(second.changed).toBe(true);
      await writeFile(path.join(seed, "remote-2.json"), '{"remote":2}\n', "utf8");
      await git(seed, ["add", "remote-2.json"]);
      await git(seed, ["commit", "-m", "remote concurrent"]);
      await git(seed, ["push"]);
      const merged = await publishStateBranch({ repoDir, remote, branch: "pipeline/state" });
      expect(merged.status).toBe("merged");
      expect(merged.remote).toBe(await remoteHead(remote));
      expect(await showFile(repoDir, "remote-2.json")).toBe('{"remote":2}');
      expect(await showFile(repoDir, "local.json")).toBe('{"local":true}');

      // The main worktree and checked-out branch are untouched by publishing.
      expect(await git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
      expect(await git(repoDir, ["rev-parse", "HEAD"])).toBe(mainHead);
      expect(await git(repoDir, ["status", "--porcelain"])).toBe("");

      const autoStore = new GitStateBranch({
        cwd: repoDir,
        branch: "pipeline/state",
        publishRemote: remote,
      });
      const autoWrite = await autoStore.writeFiles([
        { path: "auto.json", content: '{"auto":true}\n' },
      ]);
      expect(autoWrite.changed).toBe(true);
      expect(await remoteHead(remote)).toBe(autoWrite.commit);
      expect(await showFile(repoDir, "auto.json")).toBe('{"auto":true}');
    },
    120_000,
  );

  it(
    "reports conflicts without rewriting either branch",
    async () => {
      const remote = await tempDir("flowpilot-remote-");
      await git(remote, ["init", "--bare"]);
      const repoDir = await tempDir("flowpilot-local-");
      await git(repoDir, ["init", "-b", "main"]);
      await writeFile(path.join(repoDir, "README.md"), "worktree\n", "utf8");
      await git(repoDir, ["add", "README.md"]);
      await git(repoDir, ["commit", "-m", "main initial"]);

      const store = new GitStateBranch({ cwd: repoDir, branch: "pipeline/state" });
      await store.writeFiles([{ path: "runs-index.json", content: '{"runs":[]}\n' }]);
      expect((await publishStateBranch({ repoDir, remote, branch: "pipeline/state" })).status).toBe(
        "pushed",
      );

      const seed = await cloneRemoteState(remote);
      const localWrite = await store.writeFiles([
        { path: "runs-index.json", content: '{"runs":["local"]}\n' },
      ]);
      await writeFile(path.join(seed, "runs-index.json"), '{"runs":["remote"]}\n', "utf8");
      await git(seed, ["add", "runs-index.json"]);
      await git(seed, ["commit", "-m", "remote conflict"]);
      await git(seed, ["push"]);
      const remoteSha = await remoteHead(remote);

      const result = await publishStateBranch({ repoDir, remote, branch: "pipeline/state" });
      expect(result.status).toBe("conflict");
      expect(result.conflicts).toContain("runs-index.json");
      expect(await git(repoDir, ["rev-parse", "refs/heads/pipeline/state"])).toBe(localWrite.commit);
      expect(await remoteHead(remote)).toBe(remoteSha);
    },
    90_000,
  );
});
