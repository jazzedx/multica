import { mkdir } from "node:fs/promises";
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
