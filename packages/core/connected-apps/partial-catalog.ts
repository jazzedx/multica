import { replaceEqualDeep } from "@tanstack/react-query";
import type { AppCatalogResponse } from "../types";

const CATALOG_STALE_MS = 5 * 60 * 1000;
const PARTIAL_CATALOG_STALE_MS = 30 * 1000;

/** A catalog with apps missing is asked for again sooner than a complete one. */
export function catalogStaleTime(catalog: AppCatalogResponse | undefined): number {
  return catalog?.partial ? PARTIAL_CATALOG_STALE_MS : CATALOG_STALE_MS;
}

/**
 * A partial answer means some apps could not be read, not that they are gone,
 * so the entries already loaded stay beside the ones that did arrive.
 */
export function mergePartialCatalog(
  previous: AppCatalogResponse | undefined,
  next: AppCatalogResponse,
): AppCatalogResponse {
  if (!previous || !next.partial) return replaceEqualDeep(previous, next);
  const returned = new Set(next.apps.map((app) => app.slug));
  const kept = previous.apps.filter((app) => !returned.has(app.slug));
  return replaceEqualDeep(previous, { ...next, apps: [...next.apps, ...kept] });
}
