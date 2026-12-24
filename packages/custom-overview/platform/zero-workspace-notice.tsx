"use client";

import { useQuery } from "@tanstack/react-query";
import { globalAdminsOptions } from "@multica/core/welink-notify";
import { usePlatformT } from "./i18n";

/**
 * The landing notice for a platform administrator who belongs to no workspace
 * yet (VTX-345). A workspace page needs a visible workspace to open, so this
 * points at the way out — creating one — instead of leaving the role silent.
 * A pending or failed identity query shows nothing: it never blocks the
 * workspace flow.
 */
export function ZeroWorkspaceNotice({ hasWorkspaces }: { hasWorkspaces: boolean }) {
  const { t } = usePlatformT();
  const admins = useQuery(globalAdminsOptions());
  if (hasWorkspaces) return null;
  if (admins.data?.is_platform_admin !== true) return null;
  return (
    <div role="status" className="border-b bg-muted/40" data-testid="platform-admin-zero-workspace">
      <div className="mx-auto max-w-2xl px-6 py-3">
        <p className="text-body font-medium">{t(($) => $.zero_workspace_title)}</p>
        <p className="text-label text-muted-foreground">{t(($) => $.zero_workspace_body)}</p>
      </div>
    </div>
  );
}
