import { collectBoardPayloads, type BoardPayloads } from "./collect";
import { loadBoardsConfig } from "./config";

type CacheEntry = { payloads: BoardPayloads; at: number };

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry>>();
const warned = new Set<string>();

function refresh(config: NonNullable<ReturnType<typeof loadBoardsConfig>>): Promise<CacheEntry> {
  const key = config.workspaceId;
  const running = inflight.get(key);
  if (running) return running;
  const promise = collectBoardPayloads(config)
    .then((payloads) => {
      const entry = { payloads, at: Date.now() };
      cache.set(key, entry);
      warned.delete(key);
      return entry;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!warned.has(key)) {
        console.warn(`[boards] refresh failed for ${key}:`, message);
        warned.add(key);
      }
      throw error;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

// Stale-while-revalidate: the first view waits for a snapshot, later views get
// the cached one and a background refresh keeps it within the TTL.
export async function getBoardPayload(kind: keyof BoardPayloads, workspaceId?: string | null): Promise<unknown> {
  const config = loadBoardsConfig(workspaceId);
  if (!config) {
    throw new Error(
      "boards: no local Multica credentials; sign in with the multica CLI or set MULTICA_BOARDS_TOKEN",
    );
  }
  const entry = cache.get(config.workspaceId);
  if (!entry) return (await refresh(config)).payloads[kind];
  if (Date.now() - entry.at > config.refreshSeconds * 1000 && !inflight.has(config.workspaceId)) {
    void refresh(config).catch(() => {});
  }
  return entry.payloads[kind];
}