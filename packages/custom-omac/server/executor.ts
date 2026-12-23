import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { ContractRecord } from "../model.ts";
import { isMulticaDispatchConfigured, type BridgeConfig } from "./config.ts";

export type SpawnProcess = (
  command: string,
  args: readonly string[],
  options: { cwd: string; shell: false; stdio: ["ignore", "pipe", "pipe"] },
) => ChildProcessWithoutNullStreams;

export interface ExecutorHooks {
  onLog?: (contractId: string, level: "info" | "error", line: string) => void | Promise<void>;
  onStatus?: (
    contractId: string,
    status: ContractRecord["execution"],
  ) => void | Promise<void>;
}

export class ContractExecutor {
  readonly config: BridgeConfig;
  private readonly hooks: ExecutorHooks;
  private readonly spawnProcess: SpawnProcess;

  constructor(
    config: BridgeConfig,
    hooks: ExecutorHooks = {},
    spawnProcess: SpawnProcess = spawn as SpawnProcess,
  ) {
    this.config = config;
    this.hooks = hooks;
    this.spawnProcess = spawnProcess;
  }

  private report(
    callback: (() => void | Promise<void>) | undefined,
  ): void {
    if (!callback) return;
    void Promise.resolve().then(callback).catch(() => undefined);
  }

  dispatch(contract: ContractRecord): ContractRecord["execution"] {
    if (!this.config.omacBin) {
      // Built-in dispatch: Multica runs the contract through the agents the
      // synchronized issues are assigned to, so no external process is spawned.
      return isMulticaDispatchConfigured(this.config) ? "started" : "not_configured";
    }
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnProcess(
        this.config.omacBin,
        ["dispatch", "--contract", contract.contractPath],
        {
          cwd: this.config.workspaceDir,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch (error) {
      this.report(() => this.hooks.onLog?.(contract.id, "error", String(error)));
      this.report(() => this.hooks.onStatus?.(contract.id, "failed"));
      return "failed";
    }

    let stdout = "";
    let stderr = "";
    const consume = (
      chunk: Buffer,
      pending: string,
      level: "info" | "error",
    ): string => {
      const lines = (pending + chunk.toString("utf8")).split(/\r?\n/);
      const rest = lines.pop() ?? "";
      for (const line of lines) {
        if (line) this.report(() => this.hooks.onLog?.(contract.id, level, line.slice(0, 20_000)));
      }
      return rest;
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = consume(chunk, stdout, "info");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = consume(chunk, stderr, "error");
    });
    child.once("error", (error) => {
      this.report(() => this.hooks.onLog?.(contract.id, "error", error.message));
      this.report(() => this.hooks.onStatus?.(contract.id, "failed"));
    });
    child.once("close", (code) => {
      if (stdout) this.report(() => this.hooks.onLog?.(contract.id, "info", stdout.slice(0, 20_000)));
      if (stderr) this.report(() => this.hooks.onLog?.(contract.id, "error", stderr.slice(0, 20_000)));
      this.report(() => this.hooks.onStatus?.(contract.id, code === 0 ? "exited" : "failed"));
    });
    return "started";
  }
}
