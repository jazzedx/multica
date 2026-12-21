import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireFileLock, defaultIsProcessAlive } from "./lock.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function lockPath(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flowpilot-lock-"));
  tempDirs.push(dir);
  return path.join(dir, "driver.lock");
}

describe("acquireFileLock", () => {
  it("blocks a second holder while the first is alive and releases cleanly", async () => {
    const file = await lockPath();
    const first = await acquireFileLock(file, { pid: 100, isProcessAlive: () => true });
    expect(first).not.toBeNull();
    const second = await acquireFileLock(file, { pid: 200, isProcessAlive: () => true });
    expect(second).toBeNull();
    await first!.release();
    const third = await acquireFileLock(file, { pid: 200, isProcessAlive: () => true });
    expect(third).not.toBeNull();
    await third!.release();
  });

  it("reclaims a lock whose owner process is gone", async () => {
    const file = await lockPath();
    await writeFile(file, `${JSON.stringify({ pid: 999, token: "old", at: "2026-12-21T00:00:00Z" })}\n`);
    const handle = await acquireFileLock(file, { pid: 100, isProcessAlive: (pid) => pid === 100 });
    expect(handle).not.toBeNull();
    await handle!.release();
  });

  it("does not delete a lock taken over by another owner", async () => {
    const file = await lockPath();
    const first = await acquireFileLock(file, { pid: 100, isProcessAlive: (pid) => pid === 200 });
    expect(first).not.toBeNull();
    await writeFile(file, `${JSON.stringify({ pid: 200, token: "other", at: "2026-12-21T00:00:00Z" })}\n`);
    await first!.release();
    const second = await acquireFileLock(file, { pid: 200, isProcessAlive: () => true });
    expect(second).toBeNull();
  });

  it("treats the current process as alive", () => {
    expect(defaultIsProcessAlive(process.pid)).toBe(true);
    expect(defaultIsProcessAlive(-1)).toBe(false);
  });
});
