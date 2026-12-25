"use client";

import { Button } from "@multica/ui/components/ui/button";
import { useForkAppsT } from "../i18n";

/** Shown over a catalog whose remaining apps could not be read. */
export function PartialCatalogNotice({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  const { t } = useForkAppsT();
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-caption"
    >
      <p className="min-w-0 flex-1">{t(($) => $.catalog.partial)}</p>
      <Button variant="outline" size="sm" disabled={retrying} aria-busy={retrying} onClick={onRetry}>
        {t(($) => $.catalog.retry)}
      </Button>
    </div>
  );
}
