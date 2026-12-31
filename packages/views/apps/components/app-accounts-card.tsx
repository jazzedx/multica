"use client";

import { useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useCurrentWorkspace } from "@multica/core/paths";
import type { AppAccountScope, AppConnection, AppsOverview } from "@multica/core/types";
import { accountFor } from "../../common/app-status";
import { ConnectAppDialog } from "../../common/connect-app-dialog";
import { nativeAppKind } from "../../common/native-app";
import { ObjectSection, ObjectSectionCard } from "../../layout/object-page";
import { useT } from "../../i18n";
import { useWelinkNotifyT } from "../../welink-notify/i18n";
import { AccountRow, type AccountRowHandlers } from "./account-row";
import { AppAccountDialog } from "./app-account-dialog";
import { DisconnectAccountDialog } from "./disconnect-account-dialog";
import { LarkAppFailureBanner } from "./lark-cli-readiness";

/** The workspace's team account and the viewer's own account for this app. */
export function AppAccountsSection({
  slug,
  name,
  logo,
  overview,
}: {
  slug: string;
  name: string;
  logo?: string;
  overview: AppsOverview;
}) {
  const { t } = useT("settings");
  const { t: tw } = useWelinkNotifyT();
  const workspace = useCurrentWorkspace()?.name ?? t(($) => $.page.workspace_fallback);
  const [connecting, setConnecting] = useState<{ scope: AppAccountScope; initialStep?: "disclosure" | "auth" } | null>(null);
  const [activity, setActivity] = useState<AppAccountScope | null>(null);
  const [disconnecting, setDisconnecting] = useState<{ scope: AppAccountScope; connection: AppConnection } | null>(null);
  const on: AccountRowHandlers = {
    connect: (scope) => setConnecting({ scope }),
    activity: setActivity,
    disconnect: (scope, connection) => setDisconnecting({ scope, connection }),
  };

  const nativeKind = nativeAppKind(slug, overview);
  const isLarkCLI = nativeKind === "lark";
  const isDingTalk = nativeKind === "dingtalk";
  const isSiteApp = nativeKind === "site";
  const isWelink = nativeKind === "welink";
  const isNativePersonal = nativeKind !== null;
  const personalAccount = isNativePersonal ? accountFor(overview, "personal", slug) : undefined;
  const larkMeta = personalAccount?.metadata;
  const grantedDomainCount = larkMeta?.granted_domains?.length ?? 0;
  const accountName = personalAccount?.status === "active" && larkMeta?.account_name;
  const personalTitle = isSiteApp ? (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal">
      <span>{t(($) => $.connected_apps.owner.personal)}</span>
      {accountName && <span className="font-normal wrap-anywhere text-muted-foreground">· {accountName}</span>}
      {personalAccount?.status === "active" && larkMeta?.relay_id && (
        <Badge variant="outline" className="text-micro font-normal">
          {t(($) => $.connected_apps.site_connect.relay_badge)}
        </Badge>
      )}
    </span>
  ) : isDingTalk ? (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal">
      <span>{t(($) => $.connected_apps.owner.personal)}</span>
      {accountName && <span className="font-normal wrap-anywhere text-muted-foreground">· {accountName}</span>}
      {larkMeta?.auth_mode === "manual_app" && (
        <Badge variant="outline" className="text-micro font-normal">
          {t(($) => $.connected_apps.dingtalk_connect.manual_badge)}
        </Badge>
      )}
    </span>
  ) : isWelink ? (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal">
      <span>{t(($) => $.connected_apps.owner.personal)}</span>
      {larkMeta?.auth_mode && (
        <Badge variant="outline" className="text-micro font-normal">
          {larkMeta.auth_mode === "employee_no"
            ? tw(($) => $.bind_card.auth_source_employee_no)
            : larkMeta.auth_mode === "lightapp"
              ? tw(($) => $.bind_card.auth_source_lightapp)
              : tw(($) => $.bind_card.auth_source_oauth)}
        </Badge>
      )}
    </span>
  ) : isLarkCLI ? (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal">
      <span>{t(($) => $.connected_apps.owner.personal)}</span>
      {accountName && <span className="font-normal wrap-anywhere text-muted-foreground">· {accountName}</span>}
      {larkMeta?.brand && (
        <Badge variant="outline" className="text-micro font-normal">
          {larkMeta.brand === "lark"
            ? t(($) => $.connected_apps.lark_connect.region_lark)
            : t(($) => $.connected_apps.lark_connect.region_feishu)}
        </Badge>
      )}
    </span>
  ) : (
    t(($) => $.connected_apps.owner.personal)
  );
  const domainSummary = personalAccount?.status === "active" && grantedDomainCount > 0
    ? t(($) => $.connected_apps.lark_connect.granted_domains_summary, { count: grantedDomainCount })
    : null;

  return (
    <ObjectSection title={t(($) => $.connected_apps.app_page.accounts_title)}>
      <p className="-mt-1 text-caption text-muted-foreground">
        {isWelink
          ? tw(($) => $.bind_card.accounts_description)
          : t(($) => $.connected_apps.app_page.accounts_description, { app: name, workspace })}
      </p>
      <ObjectSectionCard>
        {isNativePersonal ? (
          <div className="space-y-0.5 px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-body font-medium">
              {t(($) => $.connected_apps.owner.team)}
              <Badge variant="secondary" className="text-micro font-normal">
                {t(($) => $.connected_apps.lark_connect.team_coming_soon_badge)}
              </Badge>
            </div>
            <p className="text-caption text-muted-foreground">
              {isSiteApp
                ? t(($) => $.connected_apps.site_connect.team_coming_soon_hint, { app: name })
                : isDingTalk
                  ? t(($) => $.connected_apps.dingtalk_connect.team_coming_soon_hint)
                  : isWelink
                    ? tw(($) => $.bind_card.team_coming_soon_hint)
                    : t(($) => $.connected_apps.lark_connect.team_coming_soon_hint)}
            </p>
          </div>
        ) : (
          <AccountRow
            scope="team"
            slug={slug}
            name={name}
            overview={overview}
            title={t(($) => $.connected_apps.owner.team)}
            subtitle={
              <p className="truncate text-caption text-muted-foreground">
                {t(($) => $.connected_apps.app_page.team_account_hint, { workspace })}
              </p>
            }
            on={on}
          />
        )}
        <AccountRow
          scope="personal"
          slug={slug}
          name={name}
          overview={overview}
          title={personalTitle}
          subtitle={
            <p className={cn("text-caption text-muted-foreground", isNativePersonal ? "text-pretty" : "truncate")}>
              {domainSummary && <>{domainSummary} · </>}
              {isDingTalk && personalAccount?.status === "active" && larkMeta?.corp_name && <>{larkMeta.corp_name} · </>}
              {isSiteApp && personalAccount?.status === "active" && larkMeta?.site_url && <>{larkMeta.site_url} · </>}
              {isWelink ? tw(($) => $.bind_card.account_hint) : t(($) => $.connected_apps.app_page.your_account_hint)}
            </p>
          }
          connectedAction={isWelink ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setConnecting({ scope: "personal" })}
            >
              {tw(($) => $.bind_card.rebind)}
            </Button>
          ) : isSiteApp ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setConnecting({ scope: "personal" })}
            >
              {t(($) => $.connected_apps.site_connect.reauthorize)}
            </Button>
          ) : isLarkCLI ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setConnecting({ scope: "personal", initialStep: "auth" })}
            >
              {t(($) => $.connected_apps.lark_connect.manage_scopes)}
            </Button>
          ) : isDingTalk ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setConnecting({ scope: "personal", initialStep: "auth" })}
            >
              {t(($) => $.connected_apps.dingtalk_connect.reauthorize)}
            </Button>
          ) : undefined}
          on={on}
        />
        {isLarkCLI && <LarkAppFailureBanner overview={overview} />}
      </ObjectSectionCard>

      {connecting && (
        <ConnectAppDialog
          open
          onOpenChange={(open) => { if (!open) setConnecting(null); }}
          scope={connecting.scope}
          slug={slug}
          name={name}
          logo={logo}
          initialStep={connecting.initialStep}
        />
      )}
      {activity && <AppAccountDialog scope={activity} slug={slug} name={name} onClose={() => setActivity(null)} />}
      {disconnecting && (
        <DisconnectAccountDialog
          scope={disconnecting.scope}
          connectionId={disconnecting.connection.id}
          slug={slug}
          name={name}
          logo={logo}
          onClose={() => setDisconnecting(null)}
        />
      )}
    </ObjectSection>
  );
}
