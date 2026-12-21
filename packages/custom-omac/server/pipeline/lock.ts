import { randomUUID } from "node:crypto";
import { readFile, stat, unlink, writeFile } from "node:fs/promises";

export interface LockOptions {
  pid?: number;
  isProcessAlive?: (pid: number) => boolean;
  staleAfterMs?: number;
  now?: () => Date;
}

export interface LockHandle {
  path: string;
  token: string;
  release(): Promise<void>;
}

interface LockFile {
  pid: number;
  token: string;
  at: string;
}

export function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readLock(lockPath: string): Promise<LockFile | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf8")) as Partial<LockFile>;
    if (typeof parsed.pid !== "number" || typeof parsed.token !== "string") return null;
    return { pid: parsed.pid, token: parsed.token, at: parsed.at ?? "" };
  } catch {
    return null;
  }
}

/**
 * Single-instance mutex backed by an exclusive lock file. A lock whose owner
 * PID is gone (or whose content is unreadable and older than `staleAfterMs`)
 * is reclaimed; otherwise acquisition returns null immediately.
 */
export async function acquireFileLock(
  lockPath: string,
  options: LockOptions = {},
): Promise<LockHandle | null> {
  const pid = options.pid ?? process.pid;
  const isAlive = options.isProcessAlive ?? defaultIsProcessAlive;
  const staleAfterMs = options.staleAfterMs ?? 60_000;
  const now = options.now ?? (() => new Date());
  const token = randomUUID();
  const payload = `${JSON.stringify({ pid, token, at: now().toISOString() })}\n`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lockPath, payload, { encoding: "utf8", flag: "wx" });
      return {
        path: lockPath,
        token,
        release: async () => {
          const current = await readLock(lockPath);
          if (current && current.token === token) {
            await unlink(lockPath).catch(() => undefined);
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const existing = await readLock(lockPath);
    if (existing && isAlive(existing.pid)) return null;
    if (!existing) {
      try {
        const info = await stat(lockPath);
        if (now().getTime() - info.mtimeMs < staleAfterMs) return null;
      } catch {
        continue;
      }
    }
    await unlink(lockPath).catch(() => undefined);
  }
  return null;
}
