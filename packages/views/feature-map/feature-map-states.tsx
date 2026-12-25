"use client";

import { AlertCircle, RefreshCw } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { useT } from "../i18n";

const SHELL = "flex min-h-[240px] flex-col items-center justify-center gap-1.5 px-6 py-10 text-center";
const TITLE = "text-body font-medium text-foreground";
const DESCRIPTION = "max-w-sm text-body text-muted-foreground";

/** The list is waiting for the feature catalog to load. */
export function FeatureMapLoading() {
  const { t } = useT("feature-map");
  return (
    <div role="status" data-testid="feature-map-loading" className={SHELL}>
      <Spinner aria-hidden="true" className="text-muted-foreground" />
      <p className="text-body text-muted-foreground">{t(($) => $.dialog.loading)}</p>
    </div>
  );
}

/** The feature catalog could not be read; retry re-runs the config load. */
export function FeatureMapLoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useT("feature-map");
  return (
    <div role="alert" data-testid="feature-map-error" className={SHELL}>
      <AlertCircle className="size-4 text-muted-foreground" aria-hidden="true" />
      <p className={TITLE}>{t(($) => $.dialog.load_error.title)}</p>
      <p className={DESCRIPTION}>{t(($) => $.dialog.load_error.description)}</p>
      <Button variant="outline" onClick={onRetry} className="mt-1.5">
        <RefreshCw className="size-4" aria-hidden="true" />
        {t(($) => $.dialog.retry)}
      </Button>
    </div>
  );
}

/** Search is active and nothing matched. */
export function FeatureMapNoResults({ query, onClear }: { query: string; onClear: () => void }) {
  const { t } = useT("feature-map");
  return (
    <div data-testid="feature-map-no-results" className={SHELL}>
      <p className={TITLE}>{t(($) => $.dialog.no_results.title)}</p>
      <p className={DESCRIPTION}>{t(($) => $.dialog.no_results.description, { query })}</p>
      <Button variant="link" onClick={onClear} className="mt-1.5">
        {t(($) => $.dialog.clear_search)}
      </Button>
    </div>
  );
}

/** The selected category has no entries the viewer may open. */
export function FeatureMapEmptyCategory({ onShowAll }: { onShowAll: () => void }) {
  const { t } = useT("feature-map");
  return (
    <div data-testid="feature-map-empty-category" className={SHELL}>
      <p className={TITLE}>{t(($) => $.dialog.empty_category.title)}</p>
      <p className={DESCRIPTION}>{t(($) => $.dialog.empty_category.description)}</p>
      <Button variant="link" onClick={onShowAll} className="mt-1.5">
        {t(($) => $.dialog.view_all)}
      </Button>
    </div>
  );
}
