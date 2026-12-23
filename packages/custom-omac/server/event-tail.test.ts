import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContractRecord } from "../model.ts";
import { EventTail } from "./event-tail.ts";
import type { MulticaClient } from "./multica.ts";
import { BridgeStore } from "./store.ts";

const directories: string[] = [];
const tails: EventTail[] = [];

function fixtureContract(store: BridgeStore): ContractRecord {
  return {
    id: "contract-1",
    version: 1,
    wish: "Tail events",
    attachments: [],
    createdAt: 1,
    contractPath: store.contractPath("contract-1"),
    execution: "started",
    sync: "synced",
    tasks: [{
      id: "TASK-1",
      title: "Observe",
      role: "Worker",
      deps: [],
      stage: "ready",
      issueId: "issue-1",
      acceptance: [{ text: "Events are applied", status: "pending" }],
      logs: [],
    }],
  };
}

afterEach(async () => {
  for (const tail of tails.splice(0).reverse()) await tail.close();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("EventTail", () => {
  it("applies valid events, retains incomplete lines, ignores invalid JSON, and syncs stages", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omac-events-"));
    directories.push(directory);
    const store = new BridgeStore(directory);
    await store.saveContract(fixtureContract(store));
    const updateStage = vi.fn().mockResolvedValue({ id: "issue-1", status: "in_review", revision: 2 });
    const tail = new EventTail(directory, store, {
      multica: { updateStage } as unknown as MulticaClient,
    });
    tails.push(tail);
    await tail.start();

    const stage = JSON.stringify({
      type: "stage",
      contractId: "contract-1",
      taskId: "TASK-1",
      stage: "review",
    });
    await appendFile(tail.eventsPath, [
      "not-json",
      JSON.stringify({ type: "unknown" }),
      JSON.stringify({ type: "log", contractId: "contract-1", taskId: "TASK-1", line: "real log" }),
    ].join("\n") + `\n${stage.slice(0, -1)}`, "utf8");
    await tail.drain();

    let state = await store.getState();
    expect(state.contracts[0]!.tasks[0]!.stage).toBe("ready");
    expect(state.contracts[0]!.tasks[0]!.logs).toHaveLength(1);
    expect(state.contracts[0]!.tasks[0]!.logs[0]!.line).toBe("real log");
    expect(updateStage).not.toHaveBeenCalled();

    await appendFile(tail.eventsPath, "}\n", "utf8");
    await tail.drain();
    state = await store.getState();
    expect(state.contracts[0]!.tasks[0]!.stage).toBe("review");
    expect(updateStage).toHaveBeenCalledWith(
      "issue-1",
      "review",
      "omac:contract:v1:contract-1:TASK-1:stage:review",
    );
  });

  it("persists acceptance results and forwards their evidence to Multica", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omac-evidence-"));
    directories.push(directory);
    const store = new BridgeStore(directory);
    await store.saveContract(fixtureContract(store));
    const createEvidenceComment = vi.fn().mockResolvedValue({ id: "comment-1" });
    const tail = new EventTail(directory, store, {
      multica: { createEvidenceComment } as unknown as MulticaClient,
    });
    tails.push(tail);
    await tail.start();
    const event = {
      type: "acceptance",
      contractId: "contract-1",
      taskId: "TASK-1",
      index: 0,
      status: "passed",
      evidence: "Vitest passed",
    } as const;

    await appendFile(tail.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
    await tail.drain();

    const task = (await store.getState()).contracts[0]!.tasks[0]!;
    expect(task.acceptance[0]).toEqual({
      text: "Events are applied",
      status: "passed",
      evidence: "Vitest passed",
    });
    expect(createEvidenceComment).toHaveBeenCalledWith(
      expect.objectContaining({ id: "contract-1" }),
      expect.objectContaining({ id: "TASK-1", issueId: "issue-1" }),
      event,
    );
  });

  it("starts at the current end of the event file and does not replay events on restart", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omac-events-restart-"));
    directories.push(directory);
    const store = new BridgeStore(directory);
    await store.saveContract(fixtureContract(store));
    const eventsPath = path.join(directory, "events.jsonl");
    const oldEvents = [
      { type: "log", contractId: "contract-1", taskId: "TASK-1", line: "old log" },
      { type: "stage", contractId: "contract-1", taskId: "TASK-1", stage: "review" },
    ];
    await appendFile(eventsPath, `${oldEvents.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");

    const first = new EventTail(directory, store);
    tails.push(first);
    await first.start();
    let task = (await store.getState()).contracts[0]!.tasks[0]!;
    expect(task.stage).toBe("ready");
    expect(task.logs).toHaveLength(0);

    await appendFile(eventsPath, `${JSON.stringify({
      type: "log", contractId: "contract-1", taskId: "TASK-1", line: "after start",
    })}\n`, "utf8");
    await first.drain();
    task = (await store.getState()).contracts[0]!.tasks[0]!;
    expect(task.logs.map((entry) => entry.line)).toEqual(["after start"]);
    await first.close();

    const restartedStore = new BridgeStore(directory);
    const restarted = new EventTail(directory, restartedStore);
    tails.push(restarted);
    await restarted.start();
    task = (await restartedStore.getState()).contracts[0]!.tasks[0]!;
    expect(task.stage).toBe("ready");
    expect(task.logs.map((entry) => entry.line)).toEqual(["after start"]);

    await appendFile(eventsPath, `${JSON.stringify({
      type: "log", contractId: "contract-1", taskId: "TASK-1", line: "after restart",
    })}\n`, "utf8");
    await restarted.drain();
    task = (await restartedStore.getState()).contracts[0]!.tasks[0]!;
    expect(task.logs.map((entry) => entry.line)).toEqual(["after start", "after restart"]);
  });
});
