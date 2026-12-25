"use client";

import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../../i18n";
import { registerForkCopy } from "../fork-copy";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

declare global {
  interface I18nResources {
    refresh_notice: typeof en;
  }
}

export const REFRESH_NOTICE_BUNDLES = { en, "zh-Hans": zhHans } as const;

/**
 * A read that failed for a reason that may pass. With `stale`, the content below
 * is still the last version that loaded.
 */
export function RefreshNotice({ stale, busy, onRetry }: { stale: boolean; busy: boolean; onRetry: () => void }) {
  const { t, i18n } = useT("refresh_notice");
  registerForkCopy(i18n, "refresh_notice", REFRESH_NOTICE_BUNDLES);
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
      <span>{stale ? t(($) => $.stale) : t(($) => $.failed)}</span>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRetry}>
        {t(($) => $.retry)}
      </Button>
    </div>
  );
}
