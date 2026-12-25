export type BoardHeaderSyncState = {
  updatedAt: number;
  syncing: boolean;
  onRefresh: () => void;
  /** When false, the header timer does not fire automatic refresh (e.g. demo data). */
  autoRefresh?: boolean;
};