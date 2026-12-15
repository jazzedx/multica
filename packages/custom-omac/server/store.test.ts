import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ContractRecord } from "../model.ts";
import { BridgeStore } from "./store.ts";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "omac-store-"));
  directories.push(directory);
  return directory;
}

function contract(directory: string): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "Persist this",
    attachments: [],
    createdAt: 1,
    contractPath: path.join(directory, "contracts", "contract-1.json"),
    execution: "not_configured",
    sync: "disabled",
    tasks: [{
      id: "TASK-1",
      title: "Persist",
      role: "Worker",
      deps: [],
      stage: "ready",
      acceptance: [{ text: "State survives reload", status: "pending" }],
      logs: [],
    }],
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("BridgeStore", () => {
  it("atomically persists state and the individual contract, then reloads them", async () => {
    const directory = await temporaryDirectory();
    const store = new BridgeStore(directory);
    await store.saveContract(contract(directory));

    const reloaded = await new BridgeStore(directory).getState();
    expect(reloaded.contracts[0]!).toMatchObject({ id: "contract-1", wish: "Persist this" });
    expect(JSON.parse(await readFile(path.join(directory, "contracts", "contract-1.json"), "utf8")).id)
      .toBe("contract-1");
    expect((await readdir(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("serializes updates without losing logs and appends HITL JSONL", async () => {
    const directory = await temporaryDirectory();
    const store = new BridgeStore(directory);
    await store.saveContract(contract(directory));
    await Promise.all(Array.from({ length: 12 }, (_, index) =>
      store.updateContract("contract-1", (current) => {
        current.tasks[0]!.logs.push({ ts: index, level: "info", line: `line-${index}` });
        return current;
      }),
    ));
    await store.appendHitl({ contractId: "contract-1", message: "needs review" });

    const state = await store.getState();
    expect(state.contracts[0]!.tasks[0]!.logs).toHaveLength(12);
    expect(await readFile(path.join(directory, "hitl-queue.jsonl"), "utf8")).toContain("needs review");
  });
});
