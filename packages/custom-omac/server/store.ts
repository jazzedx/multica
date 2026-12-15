import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import {
  bridgeStateSchema,
  contractRecordSchema,
  type BridgeState,
  type ContractRecord,
} from "../model.ts";

const EMPTY_STATE: BridgeState = { contracts: [] };

function clone<T>(value: T): T {
  return structuredClone(value);
}

async function atomicJsonWrite(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporaryPath, filePath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export class BridgeStore {
  readonly omacDir: string;
  readonly statePath: string;
  readonly contractsDir: string;
  readonly hitlPath: string;
  private cachedState: BridgeState | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(omacDir: string) {
    this.omacDir = omacDir;
    this.statePath = path.join(omacDir, "state.json");
    this.contractsDir = path.join(omacDir, "contracts");
    this.hitlPath = path.join(omacDir, "hitl-queue.jsonl");
  }

  contractPath(contractId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(contractId)) throw new Error("Invalid contract ID");
    return path.join(this.contractsDir, `${contractId}.json`);
  }

  private async readState(): Promise<BridgeState> {
    if (this.cachedState) return this.cachedState;
    try {
      const raw: unknown = JSON.parse(await readFile(this.statePath, "utf8"));
      this.cachedState = bridgeStateSchema.parse(raw);
    } catch (error) {
      if (!isMissing(error)) throw error;
      this.cachedState = clone(EMPTY_STATE);
    }
    return this.cachedState;
  }

  private enqueue<T>(operation: (state: BridgeState) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => operation(await this.readState()));
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  getState(): Promise<BridgeState> {
    return this.enqueue(async (state) => clone(state));
  }

  saveContract(input: ContractRecord): Promise<ContractRecord> {
    const contract = contractRecordSchema.parse(input);
    return this.enqueue(async (state) => {
      await atomicJsonWrite(this.contractPath(contract.id), contract);
      const contracts = state.contracts.filter((item) => item.id !== contract.id);
      contracts.push(clone(contract));
      const nextState = { contracts };
      await atomicJsonWrite(this.statePath, nextState);
      this.cachedState = nextState;
      return clone(contract);
    });
  }

  updateContract(
    contractId: string,
    update: (contract: ContractRecord) => ContractRecord,
  ): Promise<ContractRecord> {
    return this.enqueue(async (state) => {
      const current = state.contracts.find((contract) => contract.id === contractId);
      if (!current) throw new Error(`Contract not found: ${contractId}`);
      const next = contractRecordSchema.parse(update(clone(current)));
      if (next.id !== current.id) throw new Error("Contract ID cannot change");
      await atomicJsonWrite(this.contractPath(contractId), next);
      const nextState = {
        contracts: state.contracts.map((contract) =>
          contract.id === contractId ? clone(next) : contract,
        ),
      };
      await atomicJsonWrite(this.statePath, nextState);
      this.cachedState = nextState;
      return clone(next);
    });
  }

  appendHitl(entry: unknown): Promise<void> {
    return this.enqueue(async () => {
      await mkdir(this.omacDir, { recursive: true });
      await appendFile(this.hitlPath, `${JSON.stringify(entry)}\n`, "utf8");
    });
  }
}
