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
  timeoutMs?: number;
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
    let timer: NodeJS.Timeout | undefined;
    let closeGrace: NodeJS.Timeout | undefined;
    let timedOut = false;
    const finish = (result: ExecResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (closeGrace) clearTimeout(closeGrace);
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
    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // process already exited
        }
        const force = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // process already exited
          }
        }, 2000);
        force.unref?.();
      }, options.timeoutMs);
      timer.unref?.();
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
    child.on("exit", (code) => {
      // Detached grandchildren (e.g. git auto-maintenance) can keep stdio pipes
      // open after the direct child exits; do not wait on them forever.
      closeGrace = setTimeout(() => {
        const timeoutNote = timedOut
          ? `${stderr}${stderr ? "\n" : ""}timed out after ${options.timeoutMs}ms`
          : stderr;
        finish({ stdout, stderr: timeoutNote, exitCode: timedOut ? 124 : (code ?? 1) });
      }, 500);
      closeGrace.unref?.();
    });
    child.on("close", (code) => {
      const timeoutNote = timedOut ? `${stderr}${stderr ? "\n" : ""}timed out after ${options.timeoutMs}ms` : stderr;
      finish({ stdout, stderr: timeoutNote, exitCode: timedOut ? 124 : (code ?? 1) });
    });
    if (options.input !== undefined) {
      child.stdin?.end(options.input, "utf8");
    } else {
      child.stdin?.end();
    }
  });
