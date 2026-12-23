import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnRunner, type ExecResult, type ProcessRunner } from "./runner.ts";

export interface StateSyncOptions {
  repoDir: string;
  remotePath: string;
  branch?: string;
  runner?: ProcessRunner;
  gitBin?: string;
}

export type PullStatus = "initialized" | "up_to_date" | "fast_forward" | "merged" | "local_ahead" | "conflict";

export interface PullResult {
  status: PullStatus;
  local: string | null;
  remote: string | null;
  detail?: string;
}

export interface PushResult {
  status: "pushed" | "up_to_date" | "rejected";
  detail?: string;
}

const MERGE_IDENTITY_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "pipeline",
  GIT_AUTHOR_EMAIL: "pipeline@local",
  GIT_COMMITTER_NAME: "pipeline",
  GIT_COMMITTER_EMAIL: "pipeline@local",
  // Background auto-maintenance can outlive git and keep stdio pipes open.
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
};

const BASE_GIT_ENV: NodeJS.ProcessEnv = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
};

/**
 * Spawned git processes carry this marker so the repository's
 * reference-transaction hook skips re-entrant publishing of nested state ref
 * updates.
 */
const PUBLISH_MARKER_ENV: NodeJS.ProcessEnv = {
  ...BASE_GIT_ENV,
  PIPELINE_STATE_SYNC_ACTIVE: "1",
};

/**
 * Keeps a local clone of the pipeline state branch in sync with the console
 * state repository. Pulls fast-forward or merges remote commits (console
 * sign-off / other terminals); conflicts abort the round and keep the remote
 * version. Pushes are always fast-forward — never forced.
 */
export class RemoteStateSync {
  readonly repoDir: string;
  readonly remotePath: string;
  readonly branch: string;
  private readonly runner: ProcessRunner;
  private readonly gitBin: string;
  private ensured = false;

  constructor(options: StateSyncOptions) {
    this.repoDir = options.repoDir;
    this.remotePath = options.remotePath;
    this.branch = options.branch ?? "pipeline/state";
    this.runner = options.runner ?? spawnRunner;
    this.gitBin = options.gitBin ?? "git";
  }

  private async git(
    args: string[],
    options: { env?: NodeJS.ProcessEnv } = {},
  ): Promise<ExecResult> {
    return this.runner(this.gitBin, args, {
      cwd: this.repoDir,
      env: { ...process.env, ...BASE_GIT_ENV, ...options.env },
    });
  }

  private async gitOk(args: string[], options: { env?: NodeJS.ProcessEnv } = {}): Promise<string> {
    const result = await this.git(args, options);
    if (result.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 1000)}`,
      );
    }
    return result.stdout.trim();
  }

  private localRef(): string {
    return `refs/heads/${this.branch}`;
  }

  private remoteRef(): string {
    return `refs/remotes/console/${this.branch}`;
  }

  async ensureRepo(): Promise<void> {
    if (this.ensured) return;
    await mkdir(this.repoDir, { recursive: true });
    const inside = await this.git(["rev-parse", "--git-dir"]);
    if (inside.exitCode !== 0) {
      const init = await this.git(["init", "-b", this.branch]);
      if (init.exitCode !== 0) {
        throw new Error(
          `git init failed (${init.exitCode}): ${(init.stderr || init.stdout).trim().slice(0, 1000)}`,
        );
      }
    }
    const url = await this.git(["remote", "get-url", "console"]);
    if (url.exitCode !== 0) {
      await this.gitOk(["remote", "add", "console", this.remotePath]);
    } else if (url.stdout.trim() !== this.remotePath) {
      await this.gitOk(["remote", "set-url", "console", this.remotePath]);
    }
    this.ensured = true;
  }

  private async revParse(ref: string): Promise<string | null> {
    const result = await this.git(["rev-parse", "--verify", "--quiet", ref]);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  }

  private async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const result = await this.git(["merge-base", "--is-ancestor", ancestor, descendant]);
    return result.exitCode === 0;
  }

  async pullAndMerge(): Promise<PullResult> {
    await this.ensureRepo();
    await this.gitOk([
      "fetch",
      "console",
      `${this.localRef()}:${this.remoteRef()}`,
    ]);
    const remote = await this.revParse(this.remoteRef());
    if (!remote) {
      throw new Error(`remote branch ${this.branch} is missing in ${this.remotePath}`);
    }
    const local = await this.revParse(this.localRef());
    if (!local) {
      await this.gitOk(["update-ref", this.localRef(), remote]);
      return { status: "initialized", local: remote, remote };
    }
    if (local === remote) return { status: "up_to_date", local, remote };
    if (await this.isAncestor(local, remote)) {
      await this.gitOk(["update-ref", this.localRef(), remote, local]);
      return { status: "fast_forward", local: remote, remote };
    }
    if (await this.isAncestor(remote, local)) {
      return { status: "local_ahead", local, remote };
    }

    await this.gitOk(["reset", "--hard", local]);
    const merge = await this.git(
      ["merge", "--no-edit", "-m", `pipeline: merge console state ${remote.slice(0, 12)}`, remote],
      { env: MERGE_IDENTITY_ENV },
    );
    if (merge.exitCode !== 0) {
      await this.git(["merge", "--abort"]);
      const stamp = new Date().toISOString().replace(/[^0-9A-Za-z]/g, "");
      const backupRef = `refs/flowpilot-backup/${this.branch.replace(/\//g, "-")}/${local.slice(0, 12)}-${stamp}`;
      const backup = await this.git(["update-ref", backupRef, local]);
      await this.gitOk(["update-ref", this.localRef(), remote, local]);
      await this.git(["reset", "--hard", remote]);
      const backupNote =
        backup.exitCode === 0
          ? `local commit ${local} preserved at ${backupRef}`
          : `local commit ${local} could not be saved to a backup ref`;
      const mergeError = (merge.stderr || merge.stdout).trim().slice(0, 400);
      return {
        status: "conflict",
        local: remote,
        remote,
        detail: `${backupNote}; ${mergeError}`,
      };
    }
    const merged = (await this.revParse(this.localRef())) ?? remote;
    return { status: "merged", local: merged, remote };
  }

  async push(): Promise<PushResult> {
    await this.ensureRepo();
    const result = await this.git([
      "push",
      "console",
      `${this.localRef()}:refs/heads/${this.branch}`,
    ]);
    const detail = (result.stderr || result.stdout).trim().slice(0, 500);
    if (result.exitCode === 0) {
      return detail.toLowerCase().includes("up-to-date")
        ? { status: "up_to_date", detail }
        : { status: "pushed", detail };
    }
    return { status: "rejected", detail };
  }
}

export interface ConsoleRemoteOptions {
  repoDir: string;
  env?: NodeJS.ProcessEnv;
  remoteName?: string;
  override?: string;
  runner?: ProcessRunner;
  gitBin?: string;
}

/**
 * Resolves where local pipeline/state writes should be published: an explicit
 * override, `PIPELINE_CONSOLE_STATE_REMOTE`, or the repository's `console`
 * remote. Returns null when none is configured so local-only checkouts keep
 * working without a state repository.
 */
export async function resolveConsoleStateRemote(options: ConsoleRemoteOptions): Promise<string | null> {
  const explicit = options.override?.trim();
  if (explicit) return explicit;
  const env = options.env ?? process.env;
  const fromEnv = env.PIPELINE_CONSOLE_STATE_REMOTE?.trim();
  if (fromEnv) return fromEnv;
  const remoteName = options.remoteName?.trim() || env.PIPELINE_CONSOLE_REMOTE?.trim() || "console";
  const runner = options.runner ?? spawnRunner;
  const result = await runner(options.gitBin ?? "git", ["remote", "get-url", remoteName], {
    cwd: options.repoDir,
    env: { ...process.env, ...BASE_GIT_ENV },
  });
  const url = result.stdout.trim();
  return result.exitCode === 0 && url ? url : null;
}

export type PublishStatus = "up_to_date" | "pushed" | "pulled" | "merged" | "conflict" | "rejected";

export interface PublishStateOptions {
  repoDir: string;
  remote: string;
  branch?: string;
  runner?: ProcessRunner;
  gitBin?: string;
  maxAttempts?: number;
}

export interface PublishStateResult {
  status: PublishStatus;
  local: string | null;
  remote: string | null;
  detail?: string;
  conflicts?: string[];
}

/**
 * Publishes the local state branch to the console state repository without
 * touching the working tree. Fast-forwards either side when possible, merges
 * diverged histories with a temporary index, and pushes without force. A merge
 * conflict leaves both sides unchanged and reports the conflicting paths.
 */
export async function publishStateBranch(options: PublishStateOptions): Promise<PublishStateResult> {
  const branch = options.branch ?? "pipeline/state";
  const localRef = `refs/heads/${branch}`;
  const remoteRef = `refs/heads/${branch}`;
  const trackingRef = `refs/pipeline-console/${branch}`;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const runner = options.runner ?? spawnRunner;
  const gitBin = options.gitBin ?? "git";

  const git = (args: string[], extraEnv?: NodeJS.ProcessEnv): Promise<ExecResult> =>
    runner(gitBin, args, {
      cwd: options.repoDir,
      env: { ...process.env, ...PUBLISH_MARKER_ENV, ...extraEnv },
    });
  const gitText = async (args: string[], extraEnv?: NodeJS.ProcessEnv): Promise<string> => {
    const result = await git(args, extraEnv);
    if (result.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 1000)}`,
      );
    }
    return result.stdout.trim();
  };
  const revParse = async (ref: string): Promise<string | null> => {
    const result = await git(["rev-parse", "--verify", "--quiet", ref]);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  };
  const isAncestor = async (ancestor: string, descendant: string): Promise<boolean> =>
    (await git(["merge-base", "--is-ancestor", ancestor, descendant])).exitCode === 0;

  const localHead = await revParse(localRef);
  if (!localHead) {
    throw new Error(`local state branch ${branch} is missing in ${options.repoDir}`);
  }

  let last: PublishStateResult | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const fetch = await git(["fetch", "--no-tags", options.remote, `+${remoteRef}:${trackingRef}`]);
    let remote: string | null = null;
    if (fetch.exitCode === 0) {
      remote = await revParse(trackingRef);
    } else {
      const probe = await git(["ls-remote", "--heads", options.remote, remoteRef]);
      if (probe.exitCode !== 0 || probe.stdout.trim() !== "") {
        return {
          status: "rejected",
          local: await revParse(localRef),
          remote: null,
          detail: (fetch.stderr || fetch.stdout || probe.stderr || probe.stdout).trim().slice(0, 500),
        };
      }
    }
    const local = await revParse(localRef);
    if (!local) {
      throw new Error(`local state branch ${branch} is missing in ${options.repoDir}`);
    }
    if (remote && local === remote) {
      return { status: "up_to_date", local, remote };
    }
    if (remote && (await isAncestor(local, remote))) {
      await gitText(["update-ref", localRef, remote, local]);
      return { status: "pulled", local: remote, remote };
    }

    let merged: string | null = null;
    if (remote && !(await isAncestor(remote, local))) {
      const merge = await mergeStateHistories(git, gitText, local, remote);
      if (merge.status === "conflict") {
        return {
          status: "conflict",
          local,
          remote,
          detail: merge.detail,
          ...(merge.conflicts.length > 0 ? { conflicts: merge.conflicts } : {}),
        };
      }
      await gitText(["update-ref", localRef, merge.commit, local]);
      merged = merge.commit;
    }

    const push = await git(["push", options.remote, `${localRef}:${remoteRef}`]);
    const pushDetail = (push.stderr || push.stdout).trim().slice(0, 500);
    if (push.exitCode === 0) {
      const head = merged ?? local;
      if (pushDetail.toLowerCase().includes("up-to-date") && !merged) {
        return { status: "up_to_date", local: head, remote: head };
      }
      return { status: merged ? "merged" : "pushed", local: head, remote: head };
    }
    last = {
      status: "rejected",
      local: merged ?? local,
      remote,
      detail: pushDetail,
    };
  }
  return last ?? {
    status: "rejected",
    local: await revParse(localRef),
    remote: null,
    detail: "publish attempts exhausted",
  };
}

async function mergeStateHistories(
  git: (args: string[], extraEnv?: NodeJS.ProcessEnv) => Promise<ExecResult>,
  gitText: (args: string[], extraEnv?: NodeJS.ProcessEnv) => Promise<string>,
  local: string,
  remote: string,
): Promise<{ status: "merged"; commit: string } | { status: "conflict"; detail: string; conflicts: string[] }> {
  const baseResult = await git(["merge-base", local, remote]);
  const base = baseResult.exitCode === 0 ? baseResult.stdout.trim() : "";
  if (!base) {
    return { status: "conflict", detail: "state branches have no common ancestor", conflicts: [] };
  }
  const indexPath = path.join(
    os.tmpdir(),
    `pipeline-publish-index-${process.pid}-${randomUUID()}`,
  );
  const indexEnv: NodeJS.ProcessEnv = { GIT_INDEX_FILE: indexPath };
  try {
    const read = await git(["read-tree", "-m", base, local, remote], indexEnv);
    const unmerged = await git(["ls-files", "-u", "-z"], indexEnv);
    const conflicts =
      unmerged.exitCode === 0
        ? [
            ...new Set(
              unmerged.stdout
                .split("\0")
                .filter(Boolean)
                .map((entry) => {
                  const tab = entry.indexOf("\t");
                  return tab >= 0 ? entry.slice(tab + 1) : entry;
                }),
            ),
          ]
        : [];
    if (read.exitCode !== 0 || conflicts.length > 0) {
      const detail = (
        (read.exitCode !== 0 ? read.stderr || read.stdout : "") ||
        `merge conflicts: ${conflicts.join(", ")}`
      )
        .trim()
        .slice(0, 500);
      return { status: "conflict", detail, conflicts };
    }
    const tree = await gitText(["write-tree"], indexEnv);
    const commit = await gitText(
      [
        "commit-tree",
        tree,
        "-p",
        local,
        "-p",
        remote,
        "-m",
        `pipeline: merge console state ${remote.slice(0, 12)}`,
      ],
      {
        GIT_AUTHOR_NAME: "pipeline",
        GIT_AUTHOR_EMAIL: "pipeline@local",
        GIT_COMMITTER_NAME: "pipeline",
        GIT_COMMITTER_EMAIL: "pipeline@local",
      },
    );
    return { status: "merged", commit };
  } finally {
    await unlink(indexPath).catch(() => undefined);
  }
}
