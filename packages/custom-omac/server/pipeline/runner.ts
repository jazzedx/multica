import { spawn } from "node:child_process";

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface RunOptions {
  cwd?: string;
  input?: string;
  env?: NodeJS.ProcessEnv;
}

export type ProcessRunner = (
  bin: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<ExecResult>;

/** Runs a binary directly (no shell) and collects UTF-8 output. */
export const spawnRunner: ProcessRunner = (bin, args, options = {}) =>
  new Promise<ExecResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: ExecResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawn(bin, [...args], {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      finish({ stdout: "", stderr: error instanceof Error ? error.message : String(error), exitCode: 127 });
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ stdout, stderr: `${stderr}${error.message}`, exitCode: 127 });
    });
    child.on("close", (code) => {
      finish({ stdout, stderr, exitCode: code ?? 1 });
    });
    if (options.input !== undefined) {
      child.stdin?.end(options.input, "utf8");
    } else {
      child.stdin?.end();
    }
  });
