"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "@multica/ui/icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { useWorkspaceId } from "@multica/core/hooks";
import { useActorName } from "@multica/core/workspace/hooks";
import {
  appsOverviewOptions,
  connectedAppsKeys,
  personalAppImpactOptions,
  teamAppImpactOptions,
  useDisconnectPersonalApp,
  useDisconnectTeamApp,
} from "@multica/core/connected-apps";
import { unbindWelink } from "@multica/core/welink-notify";
import type { AppAccountScope } from "@multica/core/types";
import { ComposioToolkitLogo } from "../../common/composio-toolkit-logo";
import { useT } from "../../i18n";
import { useWelinkNotifyT } from "../../welink-notify/i18n";
import { AccountOwner } from "./account-row";

interface ImpactAgent {
  id: string;
  name: string;
  running?: boolean;
}

/**
 * Disconnecting an account asks the same question for both owners: these
 * agents act as it, and their next step asks again — the admins for a team
 * account, you for yours.
 */
export function DisconnectAccountDialog({
  scope,
  connectionId,
  slug,
  name,
  logo,
  onClose,
}: {
  scope: AppAccountScope;
  connectionId: string;
  slug: string;
  name: string;
  logo?: string;
  onClose: () => void;
}) {
  const { t } = useT("settings");
  const { t: tw } = useWelinkNotifyT();
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const { getActorName } = useActorName();
  const isWelink = slug === "welink";
  const team = scope === "team";
  const teamImpact = useQuery({ ...teamAppImpactOptions(wsId, slug), enabled: team });
  const personalImpact = useQuery({ ...personalAppImpactOptions(wsId, connectionId), enabled: !team && !isWelink });
  const welinkOverview = useQuery({ ...appsOverviewOptions(wsId), enabled: isWelink });
  const disconnectTeam = useDisconnectTeamApp();
  const disconnectPersonal = useDisconnectPersonalApp();
  const [unbindPending, setUnbindPending] = useState(false);
  const impact = team ? teamImpact : personalImpact;
  const pending = isWelink ? unbindPending : team ? disconnectTeam.isPending : disconnectPersonal.isPending;
  const agents: ImpactAgent[] = isWelink
    ? (welinkOverview.data?.agent_apps ?? [])
        .filter((a) => a.toolkit_slug === "welink")
        .map((a) => ({ id: a.agent_id, name: getActorName("agent", a.agent_id) }))
    : team
      ? (teamImpact.data?.agents ?? [])
      : (personalImpact.data?.agents ?? []);
  const activeRuns = team ? (teamImpact.data?.active_tasks ?? 0) : 0;

  const confirm = () => {
    if (isWelink) {
      setUnbindPending(true);
      void unbindWelink().then(
        () => {
          toast.success(tw(($) => $.bind_card.unbound_toast));
          void qc.invalidateQueries({ queryKey: ["welink-notify", "binding"] });
          void qc.invalidateQueries({ queryKey: connectedAppsKeys.all(wsId) });
          setUnbindPending(false);
          onClose();
        },
        () => {
          toast.error(tw(($) => $.bind_card.unbind_failed));
          setUnbindPending(false);
        },
      );
      return;
    }
    void (team ? disconnectTeam : disconnectPersonal).mutateAsync(connectionId).then(
      () => {
        toast.success(t(($) => $.connected_apps.toast_disconnected));
        onClose();
      },
      () => toast.error(t(($) => $.connected_apps.toast_failed)),
    );
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <div className="flex items-center gap-3">
            <ComposioToolkitLogo slug={slug} name={name} fallbackLogo={logo} className="size-8 shrink-0" />
            <div className="min-w-0 space-y-0.5 text-left">
              <AlertDialogTitle>{t(($) => $.connected_apps.disconnect_dialog.title, { app: name })}</AlertDialogTitle>
              <AccountOwner scope={scope} />
            </div>
          </div>
          <AlertDialogDescription>
            {isWelink
              ? tw(($) => $.bind_card.unbind_description)
              : team
                ? t(($) => $.connected_apps.disconnect_dialog.team_body, { app: name })
                : t(($) => $.connected_apps.disconnect_dialog.personal_body, { app: name })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {isWelink && (
          <p className="text-caption font-medium text-warning">{tw(($) => $.bind_card.unbind_scope_warning)}</p>
        )}
        {(isWelink ? welinkOverview.isLoading : impact.isLoading) ? (
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none text-muted-foreground" />
        ) : (isWelink ? welinkOverview.isError : impact.isError) ? (
          <p className="text-caption text-muted-foreground">
            {isWelink ? tw(($) => $.bind_card.impact_failed) : t(($) => $.connected_apps.disconnect_dialog.impact_failed)}
          </p>
        ) : agents.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {isWelink ? tw(($) => $.bind_card.no_visible_agents) : t(($) => $.connected_apps.disconnect_dialog.no_agents)}
          </p>
        ) : (
          <>
            {isWelink && (
              <p className="text-caption text-muted-foreground">{tw(($) => $.bind_card.impact_scope_note)}</p>
            )}
            <ul className="divide-y rounded-lg border" aria-label={t(($) => $.connected_apps.disconnect_dialog.agents)}>
            {agents.map((agent) => (
              <li key={agent.id} className="flex items-center gap-2 px-3 py-2 text-body">
                <span className="min-w-0 flex-1 truncate font-medium">{agent.name}</span>
                {agent.running && (
                  <span className="shrink-0 text-caption text-warning">
                    {t(($) => $.connected_apps.disconnect_dialog.running)}
                  </span>
                )}
              </li>
            ))}
          </ul>
          </>
        )}
        {activeRuns > 0 && (
          <p className="text-caption text-warning">
            {t(($) => $.connected_apps.disconnect_dialog.active_runs, { count: activeRuns })}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t(($) => $.connected_apps.disconnect_dialog.cancel)}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={pending} aria-busy={pending} onClick={confirm}>
            {t(($) => $.connected_apps.disconnect_dialog.confirm)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
