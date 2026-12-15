export const ACTIVE_RUN = new Set(["queued", "dispatched", "running", "waiting_local_directory"]);
export const MENTION_RE = /mention:\/\/(agent|member|squad)\/([0-9a-fA-F-]{36})/g;

export function ts(iso?: string | null): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

export function preview(value: string | null | undefined, limit = 90): string {
  const stripped = (value ?? "")
    .replace(/!?(?:file)?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*#>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return "";
  return stripped.length > limit ? `${stripped.slice(0, limit)}…` : stripped;
}

export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await fn(item);
    }
  });
  await Promise.all(workers);
  return results;
}