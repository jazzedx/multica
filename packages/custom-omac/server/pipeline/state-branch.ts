import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_STATE_BRANCH } from "./config.ts";
import { spawnRunner, type ExecResult, type ProcessRunner } from "./runner.ts";
import { publishStateBranch } from "./state-sync.ts";

export interface FileChange {
  path: string;
  content: string | null;
}

export interface WriteResult {
  changed: boolean;
  commit: string | null;
}

export interface StateStore {
  readText(filePath: string): Promise<string | null>;
  listFiles(prefix?: string): Promise<string[]>;
  writeFiles(changes: FileChange[], message?: string): Promise<WriteResult>;
}

const ZERO_SHA = "0".repeat(40);

function assertRelativePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").some((segment) => segment === "..")) {
    throw new Error(`Invalid state branch path: ${filePath}`);
  }
  return normalized;
}

/**
 * Git-backed `StateStore` that commits plain files onto an orphan branch
 * (`pipeline/state` by default) using plumbing commands and a temporary index,
 * so the working tree and checked-out branch are never touched.
 */
export class GitStateBranch implements StateStore {
  readonly cwd: string;
  readonly branch: string;
  private readonly runner: ProcessRunner;
  private readonly gitBin: string;
  private readonly publishRemote: string | null;
  private identityChecked = false;
  private identityEnv: NodeJS.ProcessEnv = {};

  constructor(options: {
    cwd: string;
    branch?: string;
    runner?: ProcessRunner;
    gitBin?: string;
    /** Console state repository to publish to after each committed write. */
    publishRemote?: string | null;
  }) {
    this.cwd = options.cwd;
    this.branch = options.branch ?? DEFAULT_STATE_BRANCH;
    this.runner = options.runner ?? spawnRunner;
    this.gitBin = options.gitBin ?? "git";
    this.publishRemote = options.publishRemote?.trim() || null;
  }

  private async runGit(args: string[], options: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
    return this.runner(this.gitBin, args, {
      cwd: this.cwd,
      input: options.input,
      env: { ...process.env, ...options.env },
    });
  }

  private async git(args: string[], options: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
    const result = await this.runGit(args, options);
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  }

  private ref(): string {
    return `refs/heads/${this.branch}`;
  }

  async refExists(): Promise<boolean> {
    const result = await this.runGit(["rev-parse", "--verify", "--quiet", this.ref()]);
    return result.exitCode === 0;
  }

  async head(): Promise<string | null> {
    const result = await this.runGit(["rev-parse", "--verify", "--quiet", this.ref()]);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  }

  async readText(filePath: string): Promise<string | null> {
    const relative = assertRelativePath(filePath);
    if (!(await this.refExists())) return null;
    const result = await this.runGit(["show", `${this.ref()}:${relative}`]);
    if (result.exitCode !== 0) return null;
    return result.stdout;
  }

  async listFiles(prefix = ""): Promise<string[]> {
    if (!(await this.refExists())) return [];
    const output = await this.git(["ls-tree", "-r", "--name-only", this.ref()]);
    if (!output) return [];
    const normalizedPrefix = prefix.replace(/\\/g, "/");
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && line.startsWith(normalizedPrefix));
  }

  private async ensureIdentity(): Promise<NodeJS.ProcessEnv> {
    if (this.identityChecked) return this.identityEnv;
    this.identityChecked = true;
    const env: NodeJS.ProcessEnv = {};
    const name = await this.runGit(["config", "user.name"]);
    if (name.exitCode !== 0 || !name.stdout.trim()) env.GIT_AUTHOR_NAME = "pipeline";
    const email = await this.runGit(["config", "user.email"]);
    if (email.exitCode !== 0 || !email.stdout.trim()) env.GIT_AUTHOR_EMAIL = "pipeline@local";
    if (env.GIT_AUTHOR_NAME) env.GIT_COMMITTER_NAME = env.GIT_AUTHOR_NAME;
    if (env.GIT_AUTHOR_EMAIL) env.GIT_COMMITTER_EMAIL = env.GIT_AUTHOR_EMAIL;
    this.identityEnv = env;
    return env;
  }

  async writeFiles(changes: FileChange[], message = "pipeline: update state"): Promise<WriteResult> {
    const parent = await this.head();
    if (changes.length === 0) return { changed: false, commit: parent };

    const indexPath = path.join(os.tmpdir(), `pipeline-index-${process.pid}-${randomUUID()}`);
    const env = { ...process.env, GIT_INDEX_FILE: indexPath };
    try {
      if (parent) {
        await this.git(["read-tree", parent], { env });
      } else {
        await this.git(["read-tree", "--empty"], { env });
      }
      for (const change of changes) {
        const relative = assertRelativePath(change.path);
        if (change.content === null) {
          await this.git(["update-index", "--force-remove", "--", relative], { env });
          continue;
        }
        const blob = await this.git(["hash-object", "-w", "--stdin"], {
          input: change.content,
          env,
        });
        await this.git(["update-index", "--add", "--cacheinfo", `100644,${blob},${relative}`], { env });
      }
      const tree = await this.git(["write-tree"], { env });
      if (parent) {
        const parentTree = await this.git(["rev-parse", `${parent}^{tree}`]);
        if (parentTree === tree) return { changed: false, commit: parent };
      }
      const identity = await this.ensureIdentity();
      const commitArgs = ["commit-tree", tree];
      if (parent) commitArgs.push("-p", parent);
      commitArgs.push("-m", message);
      const commit = await this.git(commitArgs, { env: { ...env, ...identity } });
      if (parent) {
        await this.git(["update-ref", this.ref(), commit, parent], {
          env: { ...env, PIPELINE_STATE_SYNC_ACTIVE: "1" },
        });
      } else {
        await this.git(["update-ref", this.ref(), commit, ZERO_SHA], {
          env: { ...env, PIPELINE_STATE_SYNC_ACTIVE: "1" },
        });
      }
      if (!this.publishRemote) return { changed: true, commit };
      const published = await publishStateBranch({
        repoDir: this.cwd,
        remote: this.publishRemote,
        branch: this.branch,
        runner: this.runner,
        gitBin: this.gitBin,
      });
      if (published.status === "conflict") {
        throw new Error(
          `Committed ${commit} locally but publishing ${this.branch} to ${this.publishRemote} conflicted${
            published.detail ? `: ${published.detail}` : ""
          }`,
        );
      }
      if (published.status === "rejected") {
        throw new Error(
          `Committed ${commit} locally but publishing ${this.branch} to ${this.publishRemote} failed: ${
            published.detail ?? "rejected"
          }`,
        );
      }
      return { changed: true, commit: published.local ?? commit };
    } finally {
      await unlink(indexPath).catch(() => undefined);
    }
  }
}

/** In-memory store used by engine tests; mirrors the git store contract. */
export class MemoryStateStore implements StateStore {
  readonly files = new Map<string, string>();
  commits = 0;

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.files.set(assertRelativePath(key), value);
    }
  }

  async readText(filePath: string): Promise<string | null> {
    return this.files.get(assertRelativePath(filePath)) ?? null;
  }

  async listFiles(prefix = ""): Promise<string[]> {
    const normalized = prefix.replace(/\\/g, "/");
    return [...this.files.keys()].filter((key) => key.startsWith(normalized)).sort();
  }

  async writeFiles(changes: FileChange[]): Promise<WriteResult> {
    let changed = false;
    for (const change of changes) {
      const relative = assertRelativePath(change.path);
      if (change.content === null) {
        if (this.files.delete(relative)) changed = true;
      } else if (this.files.get(relative) !== change.content) {
        this.files.set(relative, change.content);
        changed = true;
      }
    }
    if (changed) this.commits += 1;
    return { changed, commit: changed ? `memory-${this.commits}` : null };
  }
}
