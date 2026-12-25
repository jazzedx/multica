"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useConfigStore } from "@multica/core/config";
import {
  serviceAccountBootstrapCommands,
  serviceAccountDaemonCredentialsOptions,
  serviceAccountOptions,
  useDisableServiceAccount,
  useEnableServiceAccount,
  useIssueServiceAccountBootstrapToken,
  useRevokeServiceAccountDaemonCredential,
  type ServiceAccountBootstrapToken,
  type ServiceAccountDaemonCredential,
} from "@multica/core/service-account";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Switch } from "@multica/ui/components/ui/switch";
import { useLocale, useT } from "../../i18n";
import { SettingsCopyButton } from "./settings-copy-button";
import { SERVICE_ACCOUNT_ANCHOR } from "./service-account-members";
import { SettingsCard, SettingsRow, SettingsSection } from "./settings-layout";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The workspace service account: the switch that creates it, a login token
 * to connect a self-hosted machine, and the daemons signed in as it. Shown to
 * owners and admins only; the server refuses everyone else.
 */
export function ServiceAccountSection({ wsId }: { wsId: string }) {
  const { t } = useT("settings");
  const { data: state, isLoading, isFetching, refetch } = useQuery(serviceAccountOptions(wsId));
  const enable = useEnableServiceAccount(wsId);
  const disable = useDisableServiceAccount(wsId);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const enabled = state?.enabled === true && state.account !== null;
  const busy = enable.isPending || disable.isPending;

  const onToggle = (next: boolean) => {
    if (busy) return;
    if (!next) {
      // Runtimes and agents may have come and gone since the page loaded;
      // the dialog waits for the current impact before it can confirm.
      setConfirmDisable(true);
      void refetch();
      return;
    }
    enable.mutateAsync().then(
      () => toast.success(t(($) => $.self_hosted.service_account.toast_enabled)),
      (error: unknown) =>
        toast.error(errorMessage(error, t(($) => $.self_hosted.service_account.toast_failed))),
    );
  };

  const onDisable = () => {
    disable.mutateAsync().then(
      () => {
        setConfirmDisable(false);
        toast.success(t(($) => $.self_hosted.service_account.toast_disabled));
      },
      (error: unknown) =>
        toast.error(errorMessage(error, t(($) => $.self_hosted.service_account.toast_failed))),
    );
  };

  const impact = state?.impact ?? {
    runtimes: 0,
    agents: 0,
    daemon_credentials: 0,
    returned_runtimes: 0,
  };
  const impactLoading = confirmDisable && isFetching;

  return (
    <>
      <SettingsSection
        title={t(($) => $.self_hosted.service_account.title)}
        description={t(($) => $.self_hosted.service_account.description)}
        anchor={SERVICE_ACCOUNT_ANCHOR}
      >
        <SettingsCard>
          {isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-5 w-1/2" />
            </div>
          ) : (
            <>
              <SettingsRow
                label={t(($) => $.self_hosted.service_account.toggle_label)}
                description={
                  enabled && state?.account
                    ? t(($) => $.self_hosted.service_account.account, {
                        name: state.account.name,
                        email: state.account.email,
                      })
                    : t(($) => $.self_hosted.service_account.toggle_description)
                }
              >
                <Switch
                  checked={enabled}
                  disabled={busy}
                  onCheckedChange={onToggle}
                  aria-label={t(($) => $.self_hosted.service_account.toggle_label)}
                />
              </SettingsRow>
              {enabled ? <BootstrapTokenRow wsId={wsId} /> : null}
            </>
          )}
        </SettingsCard>
      </SettingsSection>

      {enabled ? <ServiceAccountDaemons wsId={wsId} /> : null}

      <AlertDialog
        open={confirmDisable}
        onOpenChange={(open) => {
          if (!open && !disable.isPending) setConfirmDisable(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.self_hosted.service_account.disable_title)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.self_hosted.service_account.disable_description)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {impactLoading ? (
            <Skeleton className="h-5 w-2/3" data-testid="service-account-impact-loading" />
          ) : (
            <>
              <p className="text-body" data-testid="service-account-impact">
                {t(($) => $.self_hosted.service_account.disable_impact, {
                  runtimes: impact.runtimes,
                  agents: impact.agents,
                  daemons: impact.daemon_credentials,
                })}
              </p>
              {impact.returned_runtimes > 0 ? (
                <p
                  className="text-body text-muted-foreground"
                  data-testid="service-account-impact-returned"
                >
                  {t(($) => $.self_hosted.service_account.disable_returned, {
                    count: impact.returned_runtimes,
                  })}
                </p>
              ) : null}
            </>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disable.isPending}>
              {t(($) => $.self_hosted.service_account.cancel)}
            </AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={disable.isPending || impactLoading}
              aria-busy={disable.isPending}
              onClick={onDisable}
            >
              {t(($) => $.self_hosted.service_account.disable_confirm)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function BootstrapTokenRow({ wsId }: { wsId: string }) {
  const { t } = useT("settings");
  const locale = useLocale();
  const issue = useIssueServiceAccountBootstrapToken(wsId);
  const target = useConfigStore((s) => s.daemonSetupTarget);
  const serverUrl = useConfigStore((s) => s.daemonServerUrl);
  const [issued, setIssued] = useState<ServiceAccountBootstrapToken | null>(null);

  const onIssue = () => {
    issue.mutateAsync().then(setIssued, (error: unknown) =>
      toast.error(errorMessage(error, t(($) => $.self_hosted.service_account.toast_failed))),
    );
  };
  const commands = issued
    ? serviceAccountBootstrapCommands({ token: issued.token, target, serverUrl })
    : null;
  const expires = issued?.expires_at ? new Date(issued.expires_at) : null;

  return (
    <div>
      <SettingsRow
        label={t(($) => $.self_hosted.service_account.connect_label)}
        description={t(($) => $.self_hosted.service_account.connect_description)}
      >
        <Button variant="outline" size="sm" disabled={issue.isPending} onClick={onIssue}>
          {t(($) => $.self_hosted.service_account.create_token)}
        </Button>
      </SettingsRow>
      {commands ? (
        <div className="space-y-3 px-4 pb-4" data-testid="service-account-commands">
          <CommandStep label={t(($) => $.self_hosted.service_account.step_login)} command={commands.login} />
          <CommandStep label={t(($) => $.self_hosted.service_account.step_start)} command={commands.start} />
          {expires && !Number.isNaN(expires.getTime()) ? (
            <p className="text-caption text-muted-foreground">
              {t(($) => $.self_hosted.service_account.token_expires, {
                time: expires.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
              })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CommandStep({ label, command }: { label: string; command: string }) {
  const { t } = useT("settings");
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-caption font-medium">{label}</p>
      <div className="flex min-w-0 items-start gap-2 rounded-md bg-muted p-2">
        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all text-caption">
          <code>{command}</code>
        </pre>
        <SettingsCopyButton
          value={command}
          label={t(($) => $.self_hosted.service_account.copy_step, { step: label })}
        />
      </div>
    </div>
  );
}

function ServiceAccountDaemons({ wsId }: { wsId: string }) {
  const { t } = useT("settings");
  const locale = useLocale();
  const { data: credentials = [], isLoading } = useQuery(serviceAccountDaemonCredentialsOptions(wsId));
  const revoke = useRevokeServiceAccountDaemonCredential(wsId);
  const [target, setTarget] = useState<ServiceAccountDaemonCredential | null>(null);

  const name = (credential: ServiceAccountDaemonCredential) =>
    credential.device_name || t(($) => $.self_hosted.service_account.daemon_unknown_device);
  const formatDate = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(locale);
  };

  const onRevoke = () => {
    if (!target) return;
    revoke.mutateAsync(target.id).then(
      () => {
        setTarget(null);
        toast.success(t(($) => $.self_hosted.service_account.toast_revoked));
      },
      (error: unknown) =>
        toast.error(errorMessage(error, t(($) => $.self_hosted.service_account.toast_failed))),
    );
  };

  return (
    <SettingsSection title={t(($) => $.self_hosted.service_account.daemons_title)}>
      <SettingsCard>
        {isLoading ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-5 w-1/2" />
          </div>
        ) : credentials.length === 0 ? (
          <p className="px-4 py-6 text-center text-caption text-muted-foreground">
            {t(($) => $.self_hosted.service_account.daemons_empty)}
          </p>
        ) : (
          credentials.map((credential) => (
            <SettingsRow
              key={credential.id}
              label={name(credential)}
              description={t(($) => $.self_hosted.service_account.daemon_meta, {
                profile: credential.profile || t(($) => $.self_hosted.service_account.default_profile),
                date: formatDate(credential.created_at),
              })}
            >
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTarget(credential)}
                aria-label={t(($) => $.self_hosted.service_account.revoke_aria, { name: name(credential) })}
              >
                {t(($) => $.self_hosted.service_account.revoke)}
              </Button>
            </SettingsRow>
          ))
        )}
      </SettingsCard>

      <AlertDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !revoke.isPending) setTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(($) => $.self_hosted.service_account.revoke_title, { name: target ? name(target) : "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.self_hosted.service_account.revoke_description)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoke.isPending}>
              {t(($) => $.self_hosted.service_account.cancel)}
            </AlertDialogCancel>
            <Button variant="destructive" disabled={revoke.isPending} onClick={onRevoke}>
              {t(($) => $.self_hosted.service_account.revoke)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}
