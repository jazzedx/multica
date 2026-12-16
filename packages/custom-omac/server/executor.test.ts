import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import type { ContractRecord } from "../model.ts";
import type { BridgeConfig } from "./config.ts";
import { ContractExecutor, type SpawnProcess } from "./executor.ts";

function config(omacBin?: string): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 4399,
    workspaceDir: "/workspace",
    omacDir: "/workspace/.omac",
    omacBin,
    multicaTimeoutMs: 5_000,
    allowedOrigins: [],
  };
}

function contract(): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "Execute",
    attachments: [],
    createdAt: 1,
    contractPath: "/workspace/.omac/contracts/contract-1.json",
    execution: "not_configured",
    sync: "disabled",
    tasks: [{
      id: "TASK-1",
      title: "Execute",
      role: "Worker",
      deps: [],
      stage: "ready",
      acceptance: [{ text: "Real process output is captured", status: "pending" }],
      logs: [],
    }],
  };
}

describe("ContractExecutor", () => {
  it("does not probe or spawn anything when OMAC_BIN is absent", () => {
    const spawnProcess = vi.fn();
    const executor = new ContractExecutor(config(), {}, spawnProcess as unknown as SpawnProcess);

    expect(executor.dispatch(contract())).toBe("not_configured");
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("starts built-in Multica agent dispatch without spawning when OMAC_BIN is absent", () => {
    const spawnProcess = vi.fn();
    const executor = new ContractExecutor(
      {
        ...config(),
        multicaApiUrl: "http://multica.test",
        multicaToken: "token",
        multicaWorkspaceSlug: "demo",
        multicaAgents: { Worker: "agent-worker" },
      },
      {},
      spawnProcess as unknown as SpawnProcess,
    );

    expect(executor.dispatch(contract())).toBe("started");
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("spawns only the configured binary with fixed arguments and captures real output", async () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const spawnProcess = vi.fn(() => child as unknown as ChildProcessWithoutNullStreams);
    const onLog = vi.fn();
    const onStatus = vi.fn();
    const executor = new ContractExecutor(
      config("/tools/omac-fake"),
      { onLog, onStatus },
      spawnProcess as SpawnProcess,
    );

    expect(executor.dispatch(contract())).toBe("started");
    expect(spawnProcess).toHaveBeenCalledWith(
      "/tools/omac-fake",
      ["dispatch", "--contract", "/workspace/.omac/contracts/contract-1.json"],
      { cwd: "/workspace", shell: false, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.write("actual stdout\n");
    child.stderr.write("actual stderr\n");
    child.emit("close", 0);

    await vi.waitFor(() => {
      expect(onLog).toHaveBeenCalledWith("contract-1", "info", "actual stdout");
      expect(onLog).toHaveBeenCalledWith("contract-1", "error", "actual stderr");
      expect(onStatus).toHaveBeenCalledWith("contract-1", "exited");
    });
  });
});
