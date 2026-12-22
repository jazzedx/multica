/** What the per-repository window queries have answered so far. */
type RepositoryQueries = {
  data: readonly unknown[];
  isPending: readonly boolean[];
  isError: readonly boolean[];
};

export type RepositoryLoadState = {
  /** Repositories whose activity is on the board. */
  loaded: number;
  /** Repositories in scope. */
  total: number;
  /** At least one repository has not answered yet, so totals still grow. */
  pending: boolean;
  /** Every repository answered, but at least one of them is not on the board. */
  incomplete: boolean;
};

/**
 * Tells a board that is still loading apart from one that settled without
 * every repository: the first says how far it got, only the second warns
 * about missing data.
 */
export function repositoryLoadState(queries: RepositoryQueries): RepositoryLoadState {
  const total = queries.data.length;
  const loaded = queries.data.filter(Boolean).length;
  const pending = queries.isPending.some((waiting, i) => waiting && !queries.isError[i]);
  return { loaded, total, pending, incomplete: !pending && loaded !== total };
}
