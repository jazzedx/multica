import { createReadStream, watch, type FSWatcher } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  daemonEventSchema,
  type ContractRecord,
  type DaemonEvent,
} from "../model.ts";
import type { MulticaClient } from "./multica.ts";
import type { BridgeStore } from "./store.ts";

export interface EventTailOptions {
  multica?: MulticaClient;
  onChange?: () => void;
  onError?: (error: unknown) => void;
}

export class EventTail {
  readonly omacDir: string;
  readonly eventsPath: string;
  private readonly store: BridgeStore;
  private readonly options: EventTailOptions;
  private watcher: FSWatcher | undefined;
  private queue: Promise<void> = Promise.resolve();
  private offset = 0;
  private pending = "";
  private decoder = new StringDecoder("utf8");
  private closed = false;

  constructor(omacDir: string, store: BridgeStore, options: EventTailOptions = {}) {
    this.omacDir = omacDir;
    this.store = store;
    this.options = options;
    this.eventsPath = path.join(omacDir, "events.jsonl");
  }

  async start(): Promise<void> {
    await mkdir(this.omacDir, { recursive: true });
    await (await open(this.eventsPath, "a")).close();
    this.offset = (await stat(this.eventsPath)).size;
    this.watcher = watch(this.omacDir, (_event, filename) => {
      if (filename?.toString() === "events.jsonl") this.requestPump();
    });
    this.watcher.on("error", (error) => this.options.onError?.(error));
    await this.drain();
  }

  private requestPump(): void {
    if (this.closed) return;
    this.queue = this.queue.then(() => this.readNewEvents()).catch((error) => {
      this.options.onError?.(error);
    });
  }

  async drain(): Promise<void> {
    this.requestPump();
    await this.queue;
  }

  private async readNewEvents(): Promise<void> {
    let size: number;
    try {
      size = (await stat(this.eventsPath)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (size < this.offset) {
      this.offset = 0;
      this.pending = "";
      this.decoder = new StringDecoder("utf8");
    }
    if (size === this.offset) return;

    const stream = createReadStream(this.eventsPath, { start: this.offset, end: size - 1 });
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      this.offset += buffer.length;
      this.pending += this.decoder.write(buffer);
      const lines = this.pending.split(/\r?\n/);
      this.pending = lines.pop() ?? "";
      for (const line of lines) await this.applyLine(line);
    }
  }

  private async applyLine(line: string): Promise<void> {
    if (!line.trim()) return;
    try {
      const parsed = daemonEventSchema.safeParse(JSON.parse(line));
      if (parsed.success) await this.applyEvent(parsed.data);
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  private async applyEvent(event: DaemonEvent): Promise<void> {
    const updated = await this.store.updateContract(event.contractId, (contract) => {
      const task = contract.tasks.find((item) => item.id === event.taskId);
      if (!task) throw new Error(`Task not found: ${event.taskId}`);
      const now = Date.now();
      if (event.type === "log") {
        task.logs.push({ ts: now, level: event.level, line: event.line });
      } else if (event.type === "stage") {
        task.stage = event.stage;
        if (event.evidence) {
          task.logs.push({ ts: now, level: "info", line: event.evidence });
        }
      } else {
        const criterion = task.acceptance[event.index];
        if (!criterion) throw new Error(`Acceptance criterion not found: ${event.index}`);
        criterion.status = event.status;
        if (event.evidence !== undefined) criterion.evidence = event.evidence;
      }
      task.logs = task.logs.slice(-1_000);
      return contract;
    });
    this.options.onChange?.();

    if (event.type === "log" || !this.options.multica) return;
    const task = updated.tasks.find((item) => item.id === event.taskId);
    if (!task?.issueId) return;
    let sync: ContractRecord["sync"] = "synced";
    let syncError: string | undefined;
    try {
      if (event.type === "acceptance" || event.evidence) {
        await this.options.multica.createEvidenceComment(updated, task, event);
      }
      if (event.type === "stage") {
        await this.options.multica.updateStage(
          task.issueId,
          event.stage,
          `omac:contract:v1:${event.contractId}:${event.taskId}:stage:${event.stage}`,
        );
      }
    } catch (error) {
      sync = "failed";
      syncError = error instanceof Error ? error.message : String(error);
      this.options.onError?.(error);
    }
    await this.store.updateContract(event.contractId, (contract) => {
      const allTasksLinked = contract.tasks.every((item) => Boolean(item.issueId));
      return {
        ...contract,
        sync: allTasksLinked ? sync : contract.sync,
        syncError: allTasksLinked ? syncError : contract.syncError,
      };
    });
    this.options.onChange?.();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.watcher?.close();
    await this.queue;
  }
}
