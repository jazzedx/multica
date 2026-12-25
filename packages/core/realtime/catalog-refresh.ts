import type { Query, QueryClient, QueryFilters } from "@tanstack/react-query";
import { markForCoalescedRefresh } from "./coalesced-refresh";

/** No data yet and a request still open: a caller may be awaiting it. */
function isFirstLoad(query: Query): boolean {
  return query.state.data === undefined && query.state.fetchStatus !== "idle";
}

/**
 * Refresh broad query prefixes after a catalog event (a label, squad or project
 * was created, changed or deleted). Such an event can touch nearly every issue
 * or project query, and every open tab receives it, so the refetch takes the
 * coalesced window and waits while the page is hidden.
 *
 * A coalesced refresh cancels a request that began before the event, which
 * would reject a caller awaiting a first load with `fetchQuery` (opening an
 * issue by its identifier). Those requests are joined instead, which is what a
 * plain invalidate did for them before.
 */
export function refreshAfterCatalogChange(qc: QueryClient, wsId: string, filters: readonly QueryFilters[]) {
  markForCoalescedRefresh(
    qc,
    wsId,
    filters.map((filter) => ({
      ...filter,
      predicate: (query: Query) => !isFirstLoad(query) && (filter.predicate?.(query) ?? true),
    })),
  );
}
