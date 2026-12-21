import { publishStateBranch, resolveConsoleStateRemote } from "./state-sync.ts";

/**
 * Standalone publisher invoked by the repository's reference-transaction hook
 * after raw writes to `refs/heads/pipeline/state` (for example evidence commits
 * created with git plumbing). Runs directly under Node's type stripping so the
 * hook does not depend on the workspace toolchain.
 */
async function main(): Promise<number> {
  const repoDir = process.argv[2] ?? process.cwd();
  const branch = process.argv[3] ?? "pipeline/state";
  const remote = await resolveConsoleStateRemote({ repoDir });
  if (!remote) return 0;
  const result = await publishStateBranch({ repoDir, remote, branch });
  if (result.status === "conflict") {
    const paths = result.conflicts?.length ? ` (${result.conflicts.join(", ")})` : "";
    process.stderr.write(`[pipeline-state-sync] conflict: ${result.detail ?? "merge conflict"}${paths}\n`);
    return 1;
  }
  if (result.status === "rejected") {
    process.stderr.write(`[pipeline-state-sync] rejected: ${result.detail ?? "push rejected"}\n`);
    return 1;
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(
    `[pipeline-state-sync] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
