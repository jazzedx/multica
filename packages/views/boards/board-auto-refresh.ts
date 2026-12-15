// @vitest-environment node

/** Matches TanStack Query `refetchInterval` on pipeline repository activity. */
export const BOARD_AUTO_REFRESH_MS = 60_000;

export function autoRefreshElapsedMs(updatedAt: number, now: number): number {
  if (updatedAt <= 0) return 0;
  return Math.max(0, now - updatedAt);
}

export function autoRefreshProgress(
  updatedAt: number,
  now: number,
  intervalMs = BOARD_AUTO_REFRESH_MS,
): number {
  if (updatedAt <= 0 || intervalMs <= 0) return 0;
  return Math.min(1, autoRefreshElapsedMs(updatedAt, now) / intervalMs);
}

export function autoRefreshSecondsLeft(
  updatedAt: number,
  now: number,
  intervalMs = BOARD_AUTO_REFRESH_MS,
): number {
  if (updatedAt <= 0) return Math.ceil(intervalMs / 1000);
  const left = intervalMs - autoRefreshElapsedMs(updatedAt, now);
  return Math.max(0, Math.ceil(left / 1000));
}

export function autoRefreshDue(
  updatedAt: number,
  now: number,
  intervalMs = BOARD_AUTO_REFRESH_MS,
): boolean {
  return updatedAt > 0 && autoRefreshElapsedMs(updatedAt, now) >= intervalMs;
}