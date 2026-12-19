"use client";

import { ArrowUpRight, KeyRound } from "@multica/ui/icons";
import { useWorkspacePaths } from "@multica/core/paths";
import { buttonVariants } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../../navigation";
import { useT } from "../../i18n";
import { useWorkspaceAdmin } from "../../explain";
import { SERVICE_ACCOUNT_ANCHOR } from "../../settings/components/service-account-members";

/**
 * The service-account section of Settings > Self-hosted cloud, where the
 * service account and its daemon login live, for owners and admins; `null` for everyone else (members can
 * only read that tab, so they get no link to it).
 */
export function useSelfHostedSettingsHref(): string | null {
  const paths = useWorkspacePaths();
  return useWorkspaceAdmin() ? `${paths.settings()}?tab=self-hosted&section=${SERVICE_ACCOUNT_ANCHOR}` : null;
}

/** The self-hosted cloud group header's link to that settings tab. */
export function SelfHostedSettingsLink() {
  const { t } = useT("runtimes");
  const href = useSelfHostedSettingsHref();
  if (!href) return null;
  return (
    <AppLink
      href={href}
      data-slot="self-hosted-settings-link"
      className={cn(
        buttonVariants({ variant: "ghost", size: "xs" }),
        "gap-1 text-muted-foreground",
      )}
    >
      <KeyRound aria-hidden="true" className="size-3.5" />
      {t(($) => $.machine_kind.settings_link)}
      <ArrowUpRight aria-hidden="true" className="size-3" />
    </AppLink>
  );
}
