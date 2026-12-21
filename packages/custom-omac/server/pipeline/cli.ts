import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultConfig,
  parseConfigYaml,
  pipelineConfigSchema,
  type PipelineConfig,
} from "./config.ts";
import {
  advanceState,
  doctorPipeline,
  ensureRunsLayout,
  gateNode,
  initPipeline,
  loadState,
  mergeNode,
  PipelineError,
  resumeState,
  startRun,
  syncState,
  computeReadyNodes,
  createPipelineDeps,
  type PipelineDeps,
} from "./engine.ts";
import type { CiConclusion } from "./gate.ts";
import { MulticaCli } from "./multica-cli.ts";
import { exportJsonSchemas } from "./schemas.ts";
import { GitStateBranch } from "./state-branch.ts";
import { publishStateBranch, resolveConsoleStateRemote } from "./state-sync.ts";

export const USAGE = `Usage: pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts <command> [options]

Commands:
  init            Write .pipeline/config.yaml and initialise the pipeline/state branch
  start           Start a new run under runs/<run-id>/state.json without overwriting others
  sync            Align local state with multica issue get/children and record drift
  next            Print ready nodes for the DAG under max_parallel
  gate <node>     Collect node evidence, run gate rules, append gate report
  advance         One loop round: sync -> judge -> act -> persist
  resume          Resume after interruption: sync facts first, never re-dispatch
  merge <node>    Squash-merge source branch into target branch and append merge evidence
  state-sync      Merge the local state branch with the console state repo and push
  doctor          Check multica CLI, git, state branch and schema availability
  schema          Print exported JSON Schemas for the three evidence types

Common options:
  --config <path>        Config file (default .pipeline/config.yaml)
  --issue <id>           Root issue id (overrides config.root_issue)
  --run <run-id>         Target run (defaults to runs/index.json active_run)
  --title <text>         Display title when starting a run before syncing the root issue
  --project <name>       Project name/id (init/config override)
  --workflow <name>      Workflow name/id (init/config override)
  --workspace-id <id>    Workspace id passed to multica CLI
  --multica-bin <path>   multica executable (default MULTICA_CLI_PATH or multica)
  --ci <status>          CI conclusion for gate/advance (e.g. success, failure)
  --ci-url <url>         CI conclusion URL
  --source-branch <ref>  Source branch for merge
  --target-branch <ref>  Target local branch for merge
  --pr-url <url>         Pull/merge request URL recorded in merge evidence
  --merged-by <name>     Actor recorded in merge evidence (default pipeline)
  --merge-message <msg>  Commit message for the squash merge commit
  --state-remote <url>   Console state repo override (default git remote console or PIPELINE_CONSOLE_STATE_REMOTE)
  --no-start             Do not start agent runs on status/assign changes
  --max-parallel <n>     Override max_parallel
  --max-retries <n>      Override max_retries

Exit codes: 0 normal/complete; 20 escalation requiring a human decision; other non-zero runtime error.
`;

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Record<string, string[]>;
  booleans: Set<string>;
}

const BOOLEAN_FLAGS = new Set(["no-start", "help"]);
const REPEATED_FLAGS = new Set(["agent"]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string[]> = {};
  const booleans = new Set<string>();
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]!;
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      booleans.add(name);
      continue;
    }
    const value = rest[index + 1];
    if (value === undefined) throw new PipelineError(`Missing value for --${name}`);
    if (REPEATED_FLAGS.has(name)) {
      flags[name] = [...(flags[name] ?? []), value];
    } else {
      flags[name] = [value];
    }
    index += 1;
  }
  return { command, positional, flags, booleans };
}

function flag(args: ParsedArgs, name: string): string | undefined {
  return args.flags[name]?.[0];
}

function parseIntegerFlag(args: ParsedArgs, name: string): number | undefined {
  const raw = flag(args, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new PipelineError(`--${name} must be an integer`);
  return value;
}

function parseAgents(args: ParsedArgs): Record<string, string> {
  const agents: Record<string, string> = {};
  for (const entry of args.flags.agent ?? []) {
    const separator = entry.indexOf("=");
    if (separator <= 0) throw new PipelineError(`Invalid --agent entry: ${entry} (expected key=agent-id)`);
    agents[entry.slice(0, separator).trim()] = entry.slice(separator + 1).trim();
  }
  return agents;
}

async function loadCliConfig(args: ParsedArgs, cwd: string): Promise<PipelineConfig> {
  const configPath = path.resolve(cwd, flag(args, "config") ?? ".pipeline/config.yaml");
  let base = defaultConfig();
  try {
    base = parseConfigYaml(await readFile(configPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const agents = { ...base.agents, ...parseAgents(args) };
  return pipelineConfigSchema.parse({
    ...base,
    ...(flag(args, "project") !== undefined ? { project: flag(args, "project") } : {}),
    ...(flag(args, "workflow") !== undefined ? { workflow: flag(args, "workflow") } : {}),
    ...(flag(args, "issue") !== undefined ? { root_issue: flag(args, "issue") } : {}),
    ...(flag(args, "workspace-id") !== undefined ? { workspace_id: flag(args, "workspace-id") } : {}),
    ...(flag(args, "multica-bin") !== undefined ? { multica_bin: flag(args, "multica-bin") } : {}),
    ...(parseIntegerFlag(args, "max-parallel") !== undefined
      ? { max_parallel: parseIntegerFlag(args, "max-parallel") }
      : {}),
    ...(parseIntegerFlag(args, "max-retries") !== undefined
      ? { max_retries: parseIntegerFlag(args, "max-retries") }
      : {}),
    ...(Object.keys(agents).length > 0 ? { agents } : {}),
  });
}

function ciFromArgs(args: ParsedArgs): CiConclusion | null {
  const status = flag(args, "ci");
  if (!status) return null;
  const url = flag(args, "ci-url");
  return { status, ...(url ? { url } : {}) };
}

function buildDeps(cwd: string, config: PipelineConfig, publishRemote: string | null): PipelineDeps {
  const multica = new MulticaCli({
    bin: config.multica_bin,
    workspaceId: config.workspace_id,
    cwd,
  });
  return createPipelineDeps({
    cwd,
    config,
    multica,
    store: new GitStateBranch({
      cwd,
      branch: config.state_branch,
      ...(publishRemote ? { publishRemote } : {}),
    }),
  });
}

export interface CliIo {
  cwd?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

export async function runCli(argv: readonly string[], io: CliIo = {}): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
  const args = parseArgs(argv);
  if (
    args.booleans.has("help") ||
    args.command === "help" ||
    args.command === "--help" ||
    args.command === "-h"
  ) {
    stdout(USAGE.trimEnd());
    return 0;
  }
  if (args.command === "schema") {
    stdout(JSON.stringify(exportJsonSchemas(), null, 2));
    return 0;
  }
  const config = await loadCliConfig(args, cwd);
  const stateRemoteFlag = flag(args, "state-remote");
  const publishRemote = await resolveConsoleStateRemote({
    repoDir: cwd,
    ...(stateRemoteFlag ? { override: stateRemoteFlag } : {}),
  });
  const deps = buildDeps(cwd, config, publishRemote);

  switch (args.command) {
    case "init": {
      const result = await initPipeline(deps, flag(args, "issue"), {
        ...(flag(args, "run") ? { runId: flag(args, "run") } : {}),
      });
      stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    case "start": {
      const result = await startRun(deps, {
        ...(flag(args, "run") ? { runId: flag(args, "run") } : {}),
        ...(flag(args, "issue") ? { rootIssue: flag(args, "issue") } : {}),
        ...(flag(args, "title") ? { title: flag(args, "title") } : {}),
      });
      stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    case "sync": {
      const result = await syncState(deps, flag(args, "issue"), flag(args, "run"));
      stdout(JSON.stringify({ changed: result.changed, drift: result.drift, state: result.state }, null, 2));
      return 0;
    }
    case "next": {
      await ensureRunsLayout(deps.store, config, new Date().toISOString());
      const runId = flag(args, "run");
      const state = await loadState(deps.store, config, runId);
      if (!state) {
        throw new PipelineError(
          runId ? `Unknown run: ${runId}` : "No pipeline state yet; run init and sync first",
        );
      }
      const ready = computeReadyNodes(state, config.max_parallel);
      stdout(
        JSON.stringify(
          { max_parallel: config.max_parallel, ready: ready.map((node) => ({
            node_id: node.node_id,
            issue_id: node.issue_id,
            identifier: node.identifier,
            title: node.title,
            deps: node.deps,
          })) },
          null,
          2,
        ),
      );
      return 0;
    }
    case "gate": {
      const node = args.positional[0];
      if (!node) throw new PipelineError("gate requires a node argument");
      const result = await gateNode(deps, {
        node,
        ci: ciFromArgs(args),
        ...(flag(args, "run") ? { runId: flag(args, "run") } : {}),
      });
      stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    case "advance": {
      const result = await advanceState(deps, {
        rootIssue: flag(args, "issue"),
        ci: ciFromArgs(args),
        noStart: args.booleans.has("no-start"),
        ...(flag(args, "run") ? { runId: flag(args, "run") } : {}),
      });
      stdout(
        JSON.stringify(
          { exitCode: result.exitCode, changed: result.changed, actions: result.actions },
          null,
          2,
        ),
      );
      return result.exitCode;
    }
    case "resume": {
      const result = await resumeState(deps, {
        rootIssue: flag(args, "issue"),
        ci: ciFromArgs(args),
        noStart: args.booleans.has("no-start"),
        ...(flag(args, "run") ? { runId: flag(args, "run") } : {}),
      });
      stdout(
        JSON.stringify(
          { exitCode: result.exitCode, changed: result.changed, actions: result.actions },
          null,
          2,
        ),
      );
      return result.exitCode;
    }
    case "merge": {
      const node = args.positional[0];
      if (!node) throw new PipelineError("merge requires a node argument");
      const sourceBranch = flag(args, "source-branch");
      const targetBranch = flag(args, "target-branch");
      const prUrl = flag(args, "pr-url");
      if (!sourceBranch || !targetBranch || !prUrl) {
        throw new PipelineError("merge requires --source-branch, --target-branch and --pr-url");
      }
      const mergedBy = flag(args, "merged-by");
      const mergeMessage = flag(args, "merge-message");
      const result = await mergeNode(deps, {
        node,
        sourceBranch,
        targetBranch,
        prUrl,
        ...(mergedBy ? { mergedBy } : {}),
        ...(mergeMessage ? { commitMessage: mergeMessage } : {}),
        ...(flag(args, "run") ? { runId: flag(args, "run") } : {}),
      });
      stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    case "state-sync": {
      if (!publishRemote) {
        throw new PipelineError(
          "No console state remote configured: add `git remote console <url>` or set PIPELINE_CONSOLE_STATE_REMOTE",
        );
      }
      const result = await publishStateBranch({
        repoDir: cwd,
        remote: publishRemote,
        branch: config.state_branch,
      });
      stdout(JSON.stringify(result, null, 2));
      return result.status === "conflict" || result.status === "rejected" ? 1 : 0;
    }
    case "doctor": {
      const result = await doctorPipeline(deps);
      stdout(JSON.stringify(result, null, 2));
      return result.passed ? 0 : 1;
    }
    default:
      throw new PipelineError(`Unknown command: ${args.command}`);
  }
}

async function main(): Promise<void> {
  try {
    const exitCode = await runCli(process.argv.slice(2));
    process.exitCode = exitCode;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
const self = fileURLToPath(import.meta.url);
if (entry === self) {
  await main();
}
