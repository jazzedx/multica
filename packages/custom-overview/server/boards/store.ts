import { collectBoardPayloads, type BoardPayloads } from "./collect";
import { loadBoardsConfig, type BoardsRequest, type BoardsScope } from "./config";

export { collectViewerBoard, collectViewerGraph } from "./collect";

type CacheEntry = { payloads: BoardPayloads; at: number };

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry>>();
const warned = new Set<string>();

function cacheKey(scope: BoardsScope, workspaceId: string | null): string {
  return `${scope}:${workspaceId ?? "all"}`;
}

function refresh(
  config: NonNullable<ReturnType<typeof loadBoardsConfig>>,
  scope: BoardsScope,
  key: string,
): Promise<CacheEntry> {
  const running = inflight.get(key);
  if (running) return running;
  const promise = collectBoardPayloads(config, scope)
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

export async function getBoardPayload(
  kind: keyof BoardPayloads,
  request: BoardsRequest = {},
): Promise<unknown> {
  const config = loadBoardsConfig(request);
  if (!config) {
    throw new Error(
      "boards: no API server or credentials; sign in to Multica or set MULTICA_BOARDS_TOKEN",
    );
  }
  const scope = request.scope ?? "workspace";
  // Session-cookie responses belong to one signed-in user. Never share a
  // cached snapshot between sessions; fetch them fresh on every request.
  if (config.sessionCookie) {
    return (await collectBoardPayloads(config, scope))[kind];
  }
  const key = cacheKey(scope, config.workspaceId);
  const entry = cache.get(key);
  if (!entry) return (await refresh(config, scope, key)).payloads[kind];
  if (Date.now() - entry.at > config.refreshSeconds * 1000 && !inflight.has(key)) {
    void refresh(config, scope, key).catch(() => {});
  }
  return entry.payloads[kind];
}
