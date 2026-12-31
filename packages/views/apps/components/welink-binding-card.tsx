"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RefreshCw } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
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
import { AppCard, AppCardSkeleton } from "./app-card";
import { AppStatusLabel } from "./app-status-label";
import { WELINK_LOGO_DATA_URI } from "./welink-logo";
import { WelinkBindDialog } from "./welink-bind-dialog";
import { useWorkspaceId } from "@multica/core/hooks";
import { connectedAppsKeys } from "@multica/core/connected-apps";
import {
  unbindWelink,
  welinkBindingOptions,
  type WelinkBinding,
} from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../../welink-notify/i18n";

/**
 * The member's own WeLink identity binding (VTX-410 B) on the Apps page.
 *
 * This is the fallback entry when Connected Apps is unavailable or the
 * workspace catalog leaves WeLink out: binding and unbinding must keep working
 * even when the app gateway is off. When Connected Apps is on, WeLink is a
 * normal catalog app and its single card lives in the directory.
 */
export function WelinkBindingCard() {
  const { t } = useWelinkNotifyT();
  const workspaceId = useWorkspaceId() ?? "";
  const queryClient = useQueryClient();
  const binding = useQuery(welinkBindingOptions());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["welink-notify", "binding"] });
    void queryClient.invalidateQueries({ queryKey: connectedAppsKeys.all(workspaceId) });
  };

  const unbind = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await unbindWelink();
      toast.success(t(($) => $.bind_card.unbound_toast));
      setConfirmUnbind(false);
      refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t(($) => $.bind_card.unbind_failed));
      setConfirmUnbind(false);
    } finally {
      setBusy(false);
    }
  };

  if (binding.isPending) {
    return <AppCardSkeleton />;
  }

  const data: WelinkBinding = binding.data ?? {
    status: "unbound",
    welink_user_id: "",
    source: "",
    bound_at: null,
    available: false,
  };
  const statusInfo = !data.available
    ? { status: "not_connected" as const, label: t(($) => $.bind_card.status_unavailable), detail: t(($) => $.bind_card.unavailable_hint) }
    : data.status === "bound"
      ? { status: "connected" as const, label: t(($) => $.bind_card.status_bound), detail: t(($) => $.bind_card.personal_account) }
      : data.status === "needs_follow"
        ? { status: "needs_reconnecting" as const, label: t(($) => $.bind_card.status_needs_follow), detail: undefined as string | undefined }
        : { status: "not_connected" as const, label: t(($) => $.bind_card.status_unbound), detail: t(($) => $.bind_card.personal_account) };

  return (
    <>
      <AppCard
        slug="welink"
        name={t(($) => $.bind_card.title)}
        logo={WELINK_LOGO_DATA_URI}
        meta={
          error ? (
            <span className="truncate text-destructive" data-testid="welink-bind-error">
              {error}
            </span>
          ) : (
            <span data-testid="welink-bind-status">
              <AppStatusLabel status={statusInfo.status} label={statusInfo.label} detail={statusInfo.detail} />
            </span>
          )
        }
        action={
          !data.available ? undefined : data.status === "bound" ? (
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="xs"
                onClick={() => setDialogOpen(true)}
                disabled={busy}
                data-testid="welink-bind-rebind"
              >
                {t(($) => $.bind_card.rebind)}
              </Button>
              <Button
                variant="outline"
                size="xs"
                className="text-destructive hover:text-destructive"
                onClick={() => setConfirmUnbind(true)}
                disabled={busy}
                data-testid="welink-bind-unbind"
              >
                {t(($) => $.bind_card.unbind)}
              </Button>
            </div>
          ) : data.status === "needs_follow" ? (
            <Button variant="outline" size="xs" onClick={() => setDialogOpen(true)} disabled={busy} data-testid="welink-bind-reconnect">
              <RefreshCw aria-hidden="true" className="size-3.5" />
              {t(($) => $.bind_card.reconnect)}
            </Button>
          ) : (
            <Button variant="outline" size="xs" onClick={() => setDialogOpen(true)} disabled={busy} data-testid="welink-bind-connect">
              {t(($) => $.bind_card.connect_card)}
            </Button>
          )
        }
        liProps={{ "data-testid": "welink-bind-card", "data-status": data.status }}
      />

      <WelinkBindDialog open={dialogOpen} onOpenChange={setDialogOpen} onBound={refresh} />

      <AlertDialog open={confirmUnbind} onOpenChange={(open) => !busy && setConfirmUnbind(open)}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.bind_card.unbind_title)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.bind_card.unbind_description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-caption font-medium text-warning">{t(($) => $.bind_card.unbind_scope_warning)}</p>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.bind_card.unbind_cancel)}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void unbind()} data-testid="welink-bind-unbind-confirm">
              {t(($) => $.bind_card.unbind_confirm)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
