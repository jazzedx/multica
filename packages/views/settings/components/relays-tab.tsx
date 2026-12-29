"use client";

import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, api, errorCode } from "@multica/core/api";
import { RelayInUseSchema, type RelayRegistration, type RelayRoute, type WorkspaceRelay } from "@multica/core/workspace";
import { memberListOptions } from "@multica/core/workspace/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import {
  workspaceMcpServersOptions,
  workspaceRelayRoutingOptions,
  workspaceRelaysOptions,
} from "@multica/core/workspace/queries";
import {
  useDeleteWorkspaceRelay,
  useRegisterWorkspaceRelay,
  useRevokeWorkspaceRelay,
  useSetWorkspaceRelayPaused,
  useUpgradeWorkspaceRelay,
} from "@multica/core/workspace/mutations";
import { useServers } from "@multica/core/resources";
import { vcsConnectionsOptions } from "@multica/core/vcs";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { Label } from "@multica/ui/components/ui/label";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@multica/ui/components/ui/dialog";
import { ArrowLeftRight } from "@multica/ui/icons";
import { useT } from "../../i18n";
import { CollectionPageState } from "../../layout/collection-page";
import { AppLink, useAppOrigin, useNavigation } from "../../navigation";
import {
  SettingsTab,
  SettingsSection,
  SettingsCard,
  SettingsRow,
  SettingsReadOnlyNotice,
} from "./settings-layout";
import { SettingsCopyButton } from "./settings-copy-button";
import { RelayRoutingSection } from "./relay-routing";
import { settingsHref } from "./settings-navigation";
import {
  relayForegroundCommand,
  relayHostCommands,
  relayHttpsOrigin,
  relayInstallCommand,
  type RelayPlatform,
} from "./relay-setup-commands";

// Destructive actions stay red but share the outlined shape of the rest of
// the relay controls.
const destructiveOutline = "border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive";

export function RelaysTab() {
  const wsId = useWorkspaceId();
  const { role, isLoading } = useCurrentMember(wsId);
  // The relay list is an owner/admin endpoint, so other viewers never ask
  // for it: they get what relays are and whom to ask, read-only.
  if (role === "owner" || role === "admin") return <WorkspaceRelays key={wsId} wsId={wsId} />;
  // No role once loading is over means the member list failed: the viewer may
  // be an admin, so offer a retry instead of telling them to ask one.
  if (!isLoading && role === null) return <UnknownRoleRelays wsId={wsId} />;
  return <MemberRelays wsId={wsId} loading={isLoading} />;
}

function UnknownRoleRelays({ wsId }: { wsId: string }) {
  const { t } = useT("settings");
  const members = useQuery(memberListOptions(wsId));
  return (
    <SettingsTab title={t(($) => $.relays.title)} description={t(($) => $.relays.description)} scope="workspace">
      <div role="alert">
        {t(($) => $.relays.load_error)}{" "}
        <Button size="sm" variant="outline" onClick={() => void members.refetch()}>
          {t(($) => $.relays.retry)}
        </Button>
      </div>
    </SettingsTab>
  );
}

/**
 * Relays for a viewer who cannot manage them. Says nothing about which relays
 * exist, or whether any do: the list is not theirs to read.
 */
function MemberRelays({ wsId, loading }: { wsId: string; loading: boolean }) {
  const { t } = useT("settings");
  return (
    <SettingsTab title={t(($) => $.relays.title)} description={t(($) => $.relays.description)} scope="workspace">
      {loading ? (
        <p role="status">{t(($) => $.relays.loading)}</p>
      ) : (
        <>
          <SettingsReadOnlyNotice wsId={wsId} />
          <p className="text-body text-muted-foreground">{t(($) => $.relays.empty_member)}</p>
        </>
      )}
    </SettingsTab>
  );
}

function WorkspaceRelays({ wsId }: { wsId: string }) {
  const { t } = useT("settings");
  const list = useQuery({
    ...workspaceRelaysOptions(wsId),
    refetchInterval: 15000,
  });
  const revocation = useRevokeWorkspaceRelay(wsId);
  const deletion = useDeleteWorkspaceRelay(wsId);
  const nav = useNavigation();
  const selected = nav.searchParams.get("relay");
  const listHref = settingsHref(nav.pathname, nav.searchParams, "relays");
  const [register, setRegister] = useState(false);
  const [commands, setCommands] = useState<{ id: string; name: string } | null>(null);
  const [registrations, setRegistrations] = useState<Record<string, RelayRegistration>>({});
  const [confirm, setConfirm] = useState<{ site: WorkspaceRelay; remove: boolean } | null>(null);
  const busy = revocation.isPending || deletion.isPending;
  const [error, setError] = useState("");
  const canManage = !list.isError && list.data?.can_manage === true;
  const relays = canManage ? list.data?.relays ?? [] : [];
  const site = relays.find((r) => r.id === selected);
  function ask(site: WorkspaceRelay) {
    setError("");
    setConfirm({ site, remove: site.status === "revoked" });
  }
  async function confirmAction() {
    if (!confirm || !canManage || busy) return;
    const { site: target, remove } = confirm;
    setError("");
    try {
      await (remove ? deletion : revocation).mutateAsync(target.id);
      toast.success(t(($) => remove ? $.relays.deleted : $.relays.revoked_notice, { name: target.name }));
      setConfirm(null);
      if (remove && selected === target.id) nav.replace(listHref);
    } catch (ex) {
      const inUse = ex instanceof ApiError && RelayInUseSchema.safeParse(ex.body);
      if (inUse && inUse.success) {
        setError(t(($) => $.relays.in_use, inUse.data.references));
      } else if (errorCode(ex) === "relay_not_revoked") {
        setError(t(($) => $.relays.revoke_first));
      } else if (ex instanceof ApiError && ex.status === 403) {
        setError(t(($) => $.relays.manage_required));
        toast.error(t(($) => $.relays.manage_required));
      } else if (ex instanceof ApiError && ex.status === 404) {
        toast.info(t(($) => $.relays.missing_record));
        setConfirm(null);
        if (selected === target.id) nav.replace(listHref);
      } else {
        setError(t(($) => $.relays.save_error));
      }
    }
  }
  const registerButton = canManage && (
    <Button size="sm" variant="outline" onClick={() => setRegister(true)}>
      {t(($) => $.relays.register)}
    </Button>
  );
  // An empty list offers the button in its empty state instead.
  const headerAction = site || relays.length === 0 ? undefined : registerButton;
  return (
    <SettingsTab
      title={site?.name ?? t(($) => $.relays.title)}
      description={site ? undefined : t(($) => $.relays.description)}
      scope="workspace"
      breadcrumb={site && <AppLink className="text-muted-foreground hover:underline" href={listHref}>{t(($) => $.relays.title)}</AppLink>}
      actions={headerAction}
    >
      {list.data && !list.data.can_manage && (
        <SettingsReadOnlyNotice wsId={wsId} />
      )}
      {list.isError && (
        <div role="alert">
          {t(($) => $.relays.load_error)}{" "}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void list.refetch()}
          >
            {t(($) => $.relays.retry)}
          </Button>
        </div>
      )}
      {list.isLoading && <p role="status">{t(($) => $.relays.loading)}</p>}
      {site ? (
        <>
          <SettingsCard>
            <SettingsRow
              label={<span className="break-words">{site.name}</span>}
              description={[
                site.platform,
                site.last_seen_at &&
                  t(($) => $.relays.seen, {
                    time: new Date(site.last_seen_at).toLocaleString(),
                  }),
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Badge variant="secondary">{t(($) => $.relays[site.status])}</Badge>
                {site.status === "pending" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setCommands({ id: site.id, name: site.name })}
                  >
                    {t(($) => $.relays.view_commands)}
                  </Button>
                )}
                <RelayPause wsId={wsId} site={site} />
              </div>
            </SettingsRow>
            {(site.status === "online" || site.status === "offline") && (
              <div className="space-y-1 px-4 py-4">
                <h3 className="text-body font-medium">{t(($) => $.relays.workspace_connections)}</h3>
                <p className="break-words text-caption leading-5 text-muted-foreground">
                  {t(($) => $.relays.workspace_connections_setup, {
                    file: "relay/resources.json",
                    setting: '"trust_workspace_connections": false',
                  })}
                </p>
              </div>
            )}
          </SettingsCard>
          <LinkedServices wsId={wsId} relayId={site.id} canManage={canManage} />
        </>
      ) : (
        canManage && (
          relays.length === 0 ? (
            <RelaysEmptyState action={registerButton} />
          ) : (
          <SettingsSection title={t(($) => $.relays.sites)}>
            <SettingsCard>
              {relays.map((r) => (
                <SettingsRow
                  key={r.id}
                  label={<span className="break-words">{r.name}</span>}
                  description={<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{[r.platform, t(($) => $.relays[r.status])].filter(Boolean).join(" · ")}</span>
                    {(r.status === "online" || r.status === "offline") && <RelayUpgrade wsId={wsId} site={r} canManage={canManage} />}
                  </div>}
                >
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <SettingsCopyButton value={r.id} label={t(($) => $.relays.copy_relay_id, { name: r.name })} />
                    <RelayPause wsId={wsId} site={r} />
                    {r.status === "pending" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setCommands({ id: r.id, name: r.name })}
                      >
                        {t(($) => $.relays.view_commands)}
                      </Button>
                    )}
                    <AppLink
                      className={buttonVariants({ size: "sm", variant: "outline" })}
                      aria-label={`${t(($) => $.relays.details)} · ${r.name}`}
                      href={settingsHref(nav.pathname, nav.searchParams, "relays", { relay: r.id })}
                    >
                      {t(($) => $.relays.details)}
                    </AppLink>
                    {canManage && r.status === "revoked" && (
                      <Button size="sm" variant="outline" className={destructiveOutline} onClick={() => ask(r)}>
                        {t(($) => $.relays.delete_record)}
                      </Button>
                    )}
                  </div>
                </SettingsRow>
              ))}
            </SettingsCard>
          </SettingsSection>
          )
        )
      )}
      {canManage && relays.length > 0 && (
        <RelayRoutingSection wsId={wsId} relays={relays} siteId={site?.id} />
      )}
      {canManage && site && (
        <Button variant="outline" className={destructiveOutline} onClick={() => ask(site)}>
          {t(($) => site.status === "revoked" ? $.relays.delete_record : $.relays.revoke)}
        </Button>
      )}
      {canManage && (
        <AlertDialog open={Boolean(confirm)} onOpenChange={(open) => { if (!open && !busy) setConfirm(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => confirm?.remove ? $.relays.delete_record : $.relays.revoke)}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(($) => confirm?.remove ? $.relays.delete_hint : $.relays.revoke_hint, { name: confirm?.site.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error && <p role="alert" className="text-destructive">{error}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>{t(($) => $.poisson.cancel)}</AlertDialogCancel>
              <Button variant="outline" className={destructiveOutline} disabled={busy} aria-busy={busy} onClick={() => void confirmAction()}>
                {busy ? t(($) => $.relays.loading) : t(($) => confirm?.remove ? $.relays.delete_record : $.poisson.confirm)}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {register && canManage && (
        <RegisterDialog
          wsId={wsId}
          onClose={() => setRegister(false)}
          onCreated={({ id, registration }) => {
            setRegistrations((prev) => ({ ...prev, [id]: registration }));
            setRegister(false);
          }}
        />
      )}
      {commands && canManage && (
        <RelayCommandsDialog
          wsId={wsId}
          relay={commands}
          initial={registrations[commands.id]}
          onClose={() => {
            setCommands(null);
            setRegistrations((prev) => {
              const next = { ...prev };
              delete next[commands.id];
              return next;
            });
          }}
        />
      )}
    </SettingsTab>
  );
}

/** First-run state of the relay list: what will appear here, then the first step. */
function RelaysEmptyState({ action }: { action?: React.ReactNode }) {
  const { t } = useT("settings");
  return (
    <CollectionPageState
      icon={ArrowLeftRight}
      title={t(($) => $.relays.empty_title)}
      description={t(($) => $.relays.empty_admin)}
      actions={action}
      className="rounded-xl border border-surface-border"
    />
  );
}

function RelayPause({ wsId, site }: { wsId: string; site: WorkspaceRelay }) {
  const { t } = useT("settings");
  const update = useSetWorkspaceRelayPaused(wsId);
  const [confirm, setConfirm] = useState(false);
  if (site.status !== "online" && site.status !== "offline") return null;
  const label = t(($) => site.paused ? $.relays.resume : $.relays.pause);
  async function setPaused(paused: boolean) {
    if (update.isPending) return;
    try {
      await update.mutateAsync({ id: site.id, paused });
      setConfirm(false);
    } catch (ex) {
      setConfirm(false);
      toast.error(t(($) => ex instanceof ApiError && ex.status === 403
        ? $.relays.manage_required : $.relays.save_error));
    }
  }
  return (
    <>
      {site.paused && <Badge variant="secondary">{t(($) => $.relays.paused)}</Badge>}
      <Button
        size="sm" variant="outline"
        aria-label={`${label} · ${site.name}`}
        disabled={update.isPending}
        onClick={() => site.paused ? void setPaused(false) : setConfirm(true)}
      >
        {label}
      </Button>
      <AlertDialog open={confirm && !site.paused} onOpenChange={(open) => {
        if (!update.isPending) setConfirm(open);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{t(($) => $.relays.pause_title, { name: site.name })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.relays.pause_hint)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={update.isPending}>{t(($) => $.poisson.cancel)}</AlertDialogCancel>
            <Button variant="outline" disabled={update.isPending} aria-busy={update.isPending} onClick={() => void setPaused(true)}>
              {t(($) => $.relays.pause)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function RelayUpgrade({ wsId, site, canManage }: { wsId: string; site: WorkspaceRelay; canManage: boolean }) {
  const { t } = useT("settings");
  const upgrade = site.upgrade;
  const remote = useUpgradeWorkspaceRelay(wsId);
  const [remoteError, setRemoteError] = useState("");
  const remoteAvailable = canManage && site.status === "online" && Boolean(upgrade?.goos) && Boolean(upgrade?.target_release);
  async function upgradeRemotely() {
    setRemoteError("");
    try {
      await remote.mutateAsync(site.id);
      toast.success(t(($) => $.relays.upgrade_remote_started, { name: site.name }));
    } catch (ex) {
      const detail = ex instanceof Error ? ex.message : "";
      setRemoteError(detail ? `${t(($) => $.relays.upgrade_remote_failed)}: ${detail}` : t(($) => $.relays.upgrade_remote_failed));
    }
  }
  const version = upgrade?.running_version ?? t(($) => $.relays.version_unknown);
  if (upgrade?.status === "current") return <span>{version}</span>;
  const outdated = upgrade?.status === "outdated";
  return (
    <>
      <span className="break-all">{version}</span>
      <Dialog>
        <DialogTrigger render={<Button type="button" variant="outline" size="xs" />}>
          {outdated ? t(($) => $.relays.upgrade_available) : t(($) => $.relays.upgrade_instructions)}
        </DialogTrigger>
        <DialogContent className="max-h-[90%] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t(($) => $.relays.upgrade_title, { name: site.name })}</DialogTitle>
            <DialogDescription className="break-words">
              {[t(($) => $.relays[site.status]), version, upgrade?.target_release && t(($) => $.relays.upgrade_target, { version: upgrade.target_release })].filter(Boolean).join(" · ")}
            </DialogDescription>
          </DialogHeader>
          {remoteAvailable && (
            <div className="flex flex-col gap-2 rounded-md border p-3">
              <p className="text-caption text-muted-foreground">{t(($) => $.relays.upgrade_remote_hint)}</p>
              {remoteError && <p role="alert" className="text-caption text-destructive">{remoteError}</p>}
              <div>
                <Button type="button" size="sm" variant="outline" disabled={remote.isPending} aria-busy={remote.isPending} onClick={() => void upgradeRemotely()}>
                  {remote.isPending ? t(($) => $.relays.loading) : t(($) => $.relays.upgrade_remote)}
                </Button>
              </div>
            </div>
          )}
          <UpgradeCommands platform={upgrade?.goos ?? site.platform} relayId={site.id} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function UpgradeCommands({ platform, relayId }: { platform: string | null; relayId: string }) {
  const { t } = useT("settings");
  const origin = relayHttpsOrigin(useAppOrigin());
  const [choice, setChoice] = useState<RelayPlatform | null>(null);
  const selected = choice ?? (platform?.toLowerCase().includes("windows") ? "windows" : "linux");
  return (
    <>
      {origin ? (
        <Tabs value={selected} onValueChange={(value) => setChoice(value === "windows" ? "windows" : "linux")}>
          <TabsList aria-label={t(($) => $.relays.platform)}>
            <TabsTrigger value="linux">{t(($) => $.relays.platform_linux)}</TabsTrigger>
            <TabsTrigger value="windows">{t(($) => $.relays.platform_windows)}</TabsTrigger>
          </TabsList>
          <TabsContent value={selected} className="min-w-0 space-y-3">
            <CommandStep label={t(($) => $.relays.upgrade_install)} command={relayInstallCommand(origin, selected)} />
            <RestartStep key={selected} platform={selected} background={relayHostCommands(origin, relayId, selected)?.restart} />
            <p className="text-caption text-muted-foreground">{t(($) => $.relays.upgrade_report)}</p>
          </TabsContent>
        </Tabs>
      ) : <p role="alert">{t(($) => $.relays.upgrade_https_required)}</p>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{t(($) => $.relays.close)}</DialogClose>
      </DialogFooter>
    </>
  );
}

function RestartStep({ platform, background }: { platform: RelayPlatform; background?: string }) {
  const { t } = useT("settings");
  const [method, setMethod] = useState(background ? "background" : "foreground");
  const command = method === "tmux" ? "respawn-pane -k" : method === "background" && background ? background : relayForegroundCommand(platform);
  return (
    <CommandStep label={t(($) => $.relays.upgrade_restart)} command={command}>
      <label className="flex flex-wrap items-center gap-2 text-caption">
        {t(($) => $.relays.restart_method)}
        <select className="rounded-md border bg-background px-2 py-1 text-body" value={method} onChange={(event) => setMethod(event.target.value)}>
          {background && <option value="background">{t(($) => $.relays.restart_background)}</option>}
          <option value="foreground">{t(($) => $.relays.restart_foreground)}</option>
          {platform === "linux" && <option value="tmux">{t(($) => $.relays.restart_tmux)}</option>}
        </select>
      </label>
      <p className="text-caption text-muted-foreground">
        {t(($) => method === "tmux" ? $.relays.restart_tmux_hint : method === "background" ? $.relays.restart_background_hint : $.relays.restart_foreground_hint)}
      </p>
    </CommandStep>
  );
}

function RegisterDialog({
  wsId,
  onClose,
  onCreated,
}: {
  wsId: string;
  onClose: () => void;
  onCreated: (site: { id: string; name: string; registration: RelayRegistration }) => void;
}) {
  const { t } = useT("settings");
  const register = useRegisterWorkspaceRelay(wsId);
  const origin = relayHttpsOrigin(useAppOrigin());
  const id = useId();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    if (!origin || busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const registration = await register(name.trim());
      onCreated({ id: registration.id, name: name.trim(), registration });
    } catch (ex) {
      setError(
        ex instanceof Error ? ex.message : t(($) => $.relays.save_error),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(($) => $.relays.register)}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {!origin && <p role="alert">{t(($) => $.relays.https_required)}</p>}
          <Label htmlFor={id}>{t(($) => $.relays.name)}</Label>
          <Input
            autoFocus
            id={id}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {t(($) => $.poisson.cancel)}
            </Button>
            <Button
              type="submit"
              variant="outline"
              disabled={busy || !origin || !name.trim()}
              aria-busy={busy}
            >
              {t(($) => $.relays.register)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RelayCommandsDialog({
  wsId,
  relay,
  initial,
  onClose,
}: {
  wsId: string;
  relay: { id: string; name: string };
  initial?: RelayRegistration;
  onClose: () => void;
}) {
  const { t } = useT("settings");
  const origin = relayHttpsOrigin(useAppOrigin());
  const id = useId();
  const [platform, setPlatform] = useState<RelayPlatform>("linux");
  const [registration, setRegistration] = useState<RelayRegistration | null>(initial ?? null);
  const [loading, setLoading] = useState(!initial && Boolean(origin));
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (initial || !origin) return;
    let active = true;
    setLoading(true);
    setError("");
    api.createWorkspaceRelayEnrollment(wsId, relay.id).then(
      (result) => {
        if (!active) return;
        setRegistration(result);
        setLoading(false);
      },
      (ex) => {
        if (!active) return;
        setError(ex instanceof Error ? ex.message : t(($) => $.relays.save_error));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, initial, origin, relay.id, wsId, t]);
  const commands = registration && origin ? relayHostCommands(origin, relay.id, platform) : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90%] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.relays.commands_title, { name: relay.name })}</DialogTitle>
        </DialogHeader>
        {origin ? (
          <Tabs value={platform} onValueChange={(v) => setPlatform(v === "windows" ? "windows" : "linux")}>
            <TabsList aria-label={t(($) => $.relays.platform)}>
              <TabsTrigger value="linux">{t(($) => $.relays.platform_linux)}</TabsTrigger>
              <TabsTrigger value="windows">{t(($) => $.relays.platform_windows)}</TabsTrigger>
            </TabsList>
            <TabsContent value={platform} className="min-w-0 space-y-3">
              <CommandStep label={t(($) => $.relays.install_step)} command={relayInstallCommand(origin, platform)} />
              {loading && <p role="status">{t(($) => $.relays.loading)}</p>}
              {error && (
                <div role="alert" className="flex flex-wrap items-center gap-2">
                  <span className="text-destructive">{error}</span>
                  <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
                    {t(($) => $.relays.retry)}
                  </Button>
                </div>
              )}
              {registration && (
                <div className="min-w-0 space-y-3">
                  {commands && <CommandStep label={t(($) => $.relays.register_step)} command={commands.register} />}
                  <Label htmlFor={id}>{t(($) => $.relays.code)}</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      readOnly
                      autoComplete="off"
                      id={id}
                      value={registration.enrollment_token}
                      onFocus={(e) => e.target.select()}
                    />
                    <SettingsCopyButton value={registration.enrollment_token} label={t(($) => $.relays.copy_code)} />
                  </div>
                  <p className="text-caption text-muted-foreground">
                    {t(($) => $.relays.expires, {
                      time: new Date(registration.expires_at).toLocaleString(),
                    })}
                  </p>
                  {commands && <CommandStep label={t(($) => $.relays.background_step)} command={commands.run} />}
                  <p className="text-caption text-muted-foreground">{t(($) => $.relays.background_hint)}</p>
                </div>
              )}
            </TabsContent>
          </Tabs>
        ) : (
          <p role="alert">{t(($) => $.relays.https_required)}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t(($) => $.relays.close)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CommandStep({ label, command, children }: { label: string; command: string; children?: React.ReactNode }) {
  const { t } = useT("settings");
  return (
    <div className="min-w-0 space-y-1.5">
      <h3 className="text-body font-medium">{label}</h3>
      {children}
      <div className="flex min-w-0 items-start gap-2 rounded-md bg-muted p-2">
        <pre className={`min-w-0 flex-1 whitespace-pre-wrap break-all text-caption${children ? " max-h-28 overflow-y-auto" : ""}`}><code>{command}</code></pre>
        <SettingsCopyButton value={command} label={t(($) => $.relays.copy_step, { step: label })} />
      </div>
    </div>
  );
}

function LinkedServices({ wsId, relayId, canManage }: { wsId: string; relayId: string; canManage: boolean }) {
  const { t } = useT("settings");
  const nav = useNavigation();
  const git = useQuery(vcsConnectionsOptions(wsId));
  const mcp = useQuery(workspaceMcpServersOptions(wsId));
  const servers = useServers(wsId);
  // Credential bindings stay on the original station after a promotion.
  const routing = useQuery(workspaceRelayRoutingOptions(wsId));
  const linked = (kind: RelayRoute["kind"], id: string) => routing.data?.resources.some(
    (r) => r.kind === kind && r.resourceId === id && (r.relayId === relayId || r.fallbackIds.includes(relayId)),
  );
  const rows = [
    ...(git.data?.connections ?? [])
      .filter((c) => c.relay_id === relayId || linked("vcs", c.id))
      .map((c) => ({
        tab: "code",
        id: c.id,
        label: `${{ gitlab: "GitLab", gitea: "Gitea", forgejo: "Forgejo" }[c.provider] ?? c.provider} · ${c.instance_url}`,
        identity:
          c.auth_mode === "personal"
            ? t(($) => $.relays.personal_token)
            : c.auth_mode && c.auth_mode !== "fixed"
              ? t(($) => $.relays.unknown)
              : t(($) => $.relays.fixed),
      })),
    ...(mcp.data ?? [])
      .filter((s) => s.relay_id === relayId || linked("mcp", s.id))
      .map((s) => ({
        tab: "mcp",
        id: s.id,
        label: `MCP · ${s.name}`,
        identity: s.personal_auth
          ? t(($) => $.relays.personal)
          : t(($) => $.relays.service_identity),
      })),
    ...(servers.data ?? [])
      .filter((server) => server.relay_id === relayId || linked("server", server.id))
      .map((server) => ({
        tab: "servers",
        id: server.id,
        label: `${server.protocol.toUpperCase()} · ${server.name}`,
        identity: `${server.host}:${server.port}`,
      })),
  ];
  return (
    <SettingsSection title={t(($) => $.relays.services)}>
      <SettingsCard>
        {(git.isLoading || mcp.isLoading || servers.isLoading) && (
          <p role="status" className="p-4">
            {t(($) => $.relays.loading)}
          </p>
        )}
        {(git.isError || mcp.isError || servers.isError) && (
          <div role="alert" className="p-4">
            {t(($) => $.relays.load_error)}{" "}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void git.refetch();
                void mcp.refetch();
                void servers.refetch();
              }}
            >
              {t(($) => $.relays.retry)}
            </Button>
          </div>
        )}
        {!rows.length &&
          git.isSuccess &&
          mcp.isSuccess &&
          servers.isSuccess && routing.isSuccess && (
            <p className="p-4 text-body text-muted-foreground">
              {t(($) => $.relays.none)}
            </p>
          )}
        {rows.map((row) => (
          <SettingsRow
            key={`${row.tab}-${row.id}`}
            label={<span className="break-all">{row.label}</span>}
            description={row.identity}
          >
            {(row.tab !== "servers" || canManage) && (
              <AppLink
                className="text-body underline"
                href={settingsHref(nav.pathname, nav.searchParams, row.tab)}
              >
                {t(($) => $.relays.edit)}
              </AppLink>
            )}
          </SettingsRow>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
