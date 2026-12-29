"use client";

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowUpRight, Bot, Check, Loader2, Lock } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Switch } from "@multica/ui/components/ui/switch";
import { api, errorCode } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { appsOverviewOptions, connectedAppsKeys, siteAppInfoOptions } from "@multica/core/connected-apps";
import { workspaceRelayChoicesOptions } from "@multica/core/workspace/queries";
import { useActorName } from "@multica/core/workspace/hooks";
import type { AppActionClass, SiteAppInfoResponse } from "@multica/core/types";
import type { WorkspaceRelayChoice } from "@multica/core/workspace";
import { FORK_APPS_BUNDLES, useForkAppsT } from "../apps/i18n";
import { ComposioToolkitLogo } from "./composio-toolkit-logo";
import { useViewerAppsOverview } from "./use-viewer-apps-overview";
import { useT } from "../i18n";

const CLASSES: readonly AppActionClass[] = ["read", "write", "send", "delete", "share"];


type SiteErrorCode = keyof (typeof FORK_APPS_BUNDLES)["en"]["site"]["errors"];

/** A code this client has no copy for reads as the general failure. */
function siteErrorCode(error: unknown): SiteErrorCode {
  const code = errorCode(error);
  return code && Object.hasOwn(FORK_APPS_BUNDLES.en.site.errors, code) ? (code as SiteErrorCode) : "connect_failed";
}

/** The connection mode the form opens with. */
export function initialRelayChoice(
  existing: SiteAppInfoResponse["existing"],
  usable: readonly WorkspaceRelayChoice[],
  relaysLoaded: boolean,
): { useRelay: boolean; relayId: string; gone: boolean; mode: "relay" | "direct" } {
  const online = usable.find((relay) => relay.status === "online" && !relay.paused)?.id ?? "";
  if (!existing) return { useRelay: online !== "", relayId: online, gone: false, mode: online ? "relay" : "direct" };
  const bound = existing.metadata?.relay_id;
  const mode = existing.metadata?.connection_mode ?? (bound ? "relay" : "direct");
  if (!bound) return { useRelay: mode !== "direct", relayId: online, gone: false, mode };
  const gone = relaysLoaded && !usable.some((relay) => relay.id === bound);
  return { useRelay: mode !== "direct", relayId: gone ? "" : bound, gone, mode };
}

/**
 * Connect dialog for the native site apps (VTX-282): Ones, Confluence and
 * SonarQube, plus Nexus (VTX-295). Signs in with the member's domain account,
 * lets the server create the service tokens, and optionally forwards requests
 * through a workspace relay station.
 */
export function ConnectSiteAppDialog({
  open,
  onOpenChange,
  slug,
  name,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slug: string;
  name: string;
}) {
  const { t } = useT("settings");
  const { t: tf } = useForkAppsT();
  const [busy, setBusy] = useState(false);

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="grid-cols-1 wrap-anywhere sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6 leading-snug">
            <ComposioToolkitLogo slug={slug} name={name} className="size-5" />
            {t(($) => $.connected_apps.site_connect.title, { app: name })}
          </DialogTitle>
          <DialogDescription>
            {slug === "ones"
              ? tf(($) => $.site.ones_description)
              : slug === "confluence"
                ? tf(($) => $.site.confluence_description)
                : tf(($) => $.site.description, { app: name })}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <SiteAppFormLoader
            slug={slug}
            name={name}
            busy={busy}
            onBusyChange={setBusy}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface SiteAppFormProps {
  slug: string;
  name: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}

/** Holds the form back until this opening has the saved account and the relays. */
function SiteAppFormLoader(props: SiteAppFormProps) {
  const { t } = useForkAppsT();
  const wsId = useWorkspaceId();
  const info = useQuery(siteAppInfoOptions(wsId, props.slug));
  const relays = useQuery({ ...workspaceRelayChoicesOptions(wsId), refetchOnMount: "always" });

  let state: ReactNode;
  if (!info.data && info.isError) {
    // Without the saved account the form would silently drop its relay binding.
    state = (
      <>
        <p role="alert" className="text-destructive">{t(($) => $.site.load_failed)}</p>
        <Button size="sm" variant="outline" onClick={() => void info.refetch()}>
          {t(($) => $.site.retry)}
        </Button>
      </>
    );
  } else if (!info.data || !info.isFetchedAfterMount || !relays.isFetchedAfterMount) {
    state = (
      <p role="status" className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        {t(($) => $.site.loading)}
      </p>
    );
  } else {
    return <SiteAppForm {...props} info={info.data} relays={relays.data?.relays} />;
  }
  return <div className="flex flex-col items-center gap-3 py-8 text-body">{state}</div>;
}

function SiteAppForm({
  slug,
  name,
  busy,
  onBusyChange,
  onClose,
  info,
  relays,
}: SiteAppFormProps & { info: SiteAppInfoResponse; relays: WorkspaceRelayChoice[] | undefined }) {
  const { t } = useT("settings");
  const { t: tf } = useForkAppsT();
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const { getActorName } = useActorName();
  const overview = useQuery(appsOverviewOptions(wsId));
  const viewerOverview = useViewerAppsOverview(wsId, overview.data);

  const existing = info.existing ?? null;
  const usableRelays = (relays ?? []).filter((r) => r.status !== "revoked" && r.status !== "pending");
  // Read once per opening: later renders must not undo what the member chose.
  const [initial] = useState(() => initialRelayChoice(existing, usableRelays, relays !== undefined));
  const personalUsername = info.personal_account?.configured ? (info.personal_account.username ?? "") : "";
  const [usePersonalAccount, setUsePersonalAccount] = useState(
    personalUsername !== "" && (!existing || existing.metadata?.account_name === personalUsername),
  );
  const [siteUrl, setSiteUrl] = useState(existing?.metadata?.site_url || info.default_site);
  const [username, setUsername] = useState(existing?.metadata?.account_name || personalUsername);
  const [password, setPassword] = useState("");
  const [tokenMode, setTokenMode] = useState(
    (slug === "ones" && (existing?.metadata?.auth_mode === "ones_personal_token" || existing?.metadata?.auth_mode === "ones_mcp_token")) ||
      (slug === "confluence" && existing?.metadata?.auth_mode === "confluence_personal_token"),
  );
  const [onesMcpToken, setOnesMcpToken] = useState("");
  const [onesApiKey, setOnesApiKey] = useState("");
  const [confluencePat, setConfluencePat] = useState("");
  const [connectionMode, setConnectionMode] = useState<"relay" | "direct">(initial.mode);
  const [relayId] = useState(initial.relayId);
  const useRelay = connectionMode !== "direct";
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasRelay = usableRelays.some((relay) => relay.status === "online" && !relay.paused);
  const modeItems = [
    { value: "relay", label: t(($) => $.relays.mode_relay), disabled: !hasRelay },
    { value: "direct", label: t(($) => $.relays.mode_direct) },
  ];
  const agentNames = (viewerOverview?.agent_apps ?? [])
    .filter((a) => a.toolkit_slug === slug && a.account_scope === "personal")
    .map((a) => getActorName("agent", a.agent_id));

  const submit = async () => {
    setErrorMsg(null);
    if (tokenMode && slug === "confluence" && !confluencePat.trim()) {
      setErrorMsg(tf(($) => $.site.errors.confluence_pat_invalid));
      return;
    }
    if (tokenMode && slug === "ones" && !onesMcpToken.trim() && !onesApiKey.trim()) {
      setErrorMsg(tf(($) => $.site.errors.ones_token_invalid));
      return;
    }
    if (!tokenMode && !usePersonalAccount && (!username.trim() || !password)) {
      setErrorMsg(t(($) => $.connected_apps.site_connect.credentials_required));
      return;
    }
    if (useRelay && !relayId && !hasRelay) {
      setErrorMsg(t(($) => $.connected_apps.site_connect.relay_none));
      return;
    }
    onBusyChange(true);
    try {
      await api.connectSiteApp(slug, {
        site_url: siteUrl.trim(),
        ...(tokenMode
          ? slug === "confluence"
            ? { username: "", password: "", confluence_pat: confluencePat.trim() }
            : {
                username: "",
                password: "",
                ...(onesMcpToken.trim() ? { ones_mcp_token: onesMcpToken.trim() } : {}),
                ...(onesApiKey.trim() ? { ones_api_key: onesApiKey.trim() } : {}),
              }
          : {
              username: usePersonalAccount ? personalUsername : username.trim(),
              password: usePersonalAccount ? "" : password,
              use_personal_account: usePersonalAccount || undefined,
            }),
        connection_mode: tokenMode && slug === "ones" && connectionMode === "direct" ? "relay" : connectionMode,
        ...(relayId ? { relay_id: relayId } : {}),
      });
      await qc.invalidateQueries({ queryKey: connectedAppsKeys.all(wsId) });
      toast.success(t(($) => $.connected_apps.site_connect.toast_connected, { app: name }));
      onClose();
    } catch (e) {
      setErrorMsg(tf(($) => $.site.errors[siteErrorCode(e)], { app: name, site: info.default_site }));
    } finally {
      onBusyChange(false);
    }
  };

  return (
    <>
      <div className="space-y-2 rounded-lg bg-muted/60 p-3">
        <p className="text-body font-medium">{t(($) => $.connected_apps.disclosure.without_asking)}</p>
        <ul className="space-y-1">
          {CLASSES.map((c) => (
            <li key={c} className="flex items-start gap-2 text-body">
              <Check className="mt-0.5 size-4 shrink-0 text-success" />
              <span>
                {t(($) => $.connected_apps.classes[c].label)}
                <span className="text-muted-foreground"> · {t(($) => $.connected_apps.classes[c].description)}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="text-caption text-muted-foreground">{t(($) => $.connected_apps.disclosure.logged)}</p>
      </div>

      <ul className="space-y-1.5 text-body">
        <li className="flex items-start gap-2">
          <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            {agentNames.length > 0
              ? t(($) => $.connected_apps.disclosure.used_by, { agents: agentNames.join(", "), app: name })
              : t(($) => $.connected_apps.disclosure.used_by_none)}
          </span>
        </li>
        <li className="flex items-start gap-2">
          <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>{tf(($) => $.site.visibility)}</span>
        </li>
      </ul>

      <div className="grid grid-cols-1 gap-2">
        <label className="grid gap-1 text-caption text-muted-foreground">
          {t(($) => $.connected_apps.site_connect.site_url_label)}
          <Input
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            placeholder={info.default_site}
            aria-label={t(($) => $.connected_apps.site_connect.site_url_label)}
          />
        </label>
        {(slug === "ones" || slug === "confluence") && (
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <span className="text-body font-medium">
              {slug === "confluence" ? tf(($) => $.site.confluence_token_mode) : tf(($) => $.site.ones_token_mode)}
            </span>
            <Switch
              checked={tokenMode}
              disabled={busy}
              aria-label={slug === "confluence" ? tf(($) => $.site.confluence_token_mode) : tf(($) => $.site.ones_token_mode)}
              onCheckedChange={(checked) => {
                setTokenMode(checked);
                setPassword("");
                setOnesMcpToken("");
                setOnesApiKey("");
                setConfluencePat("");
                setErrorMsg(null);
              }}
            />
          </div>
        )}
        {tokenMode && slug === "ones" && (
          <>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {tf(($) => $.site.ones_mcp_token_label)}
              <Input
                type="password"
                autoComplete="off"
                aria-label={tf(($) => $.site.ones_mcp_token_label)}
                value={onesMcpToken}
                onChange={(e) => setOnesMcpToken(e.target.value)}
              />
              <span>{tf(($) => $.site.ones_mcp_token_hint)}</span>
            </label>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {tf(($) => $.site.ones_api_key_label)}
              <Input
                type="password"
                autoComplete="off"
                aria-label={tf(($) => $.site.ones_api_key_label)}
                value={onesApiKey}
                onChange={(e) => setOnesApiKey(e.target.value)}
              />
              <span>{tf(($) => $.site.ones_api_key_hint)}</span>
            </label>
          </>
        )}
        {tokenMode && slug === "confluence" && (
          <label className="grid gap-1 text-caption text-muted-foreground">
            {tf(($) => $.site.confluence_pat_label)}
            <Input
              type="password"
              autoComplete="off"
              aria-label={tf(($) => $.site.confluence_pat_label)}
              value={confluencePat}
              onChange={(e) => setConfluencePat(e.target.value)}
            />
            <span>{tf(($) => $.site.confluence_pat_hint)}</span>
          </label>
        )}
        {!tokenMode && personalUsername !== "" && (
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="text-body font-medium">{t(($) => $.connected_apps.site_connect.use_personal_account)}</p>
              <p className="text-caption text-pretty text-muted-foreground">
                {t(($) => $.connected_apps.site_connect.use_personal_account_hint, { username: personalUsername })}
              </p>
            </div>
            <Switch
              checked={usePersonalAccount}
              onCheckedChange={(checked) => setUsePersonalAccount(checked)}
              aria-label={t(($) => $.connected_apps.site_connect.use_personal_account)}
            />
          </div>
        )}
        {!tokenMode && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-caption text-muted-foreground">
              {t(($) => $.connected_apps.site_connect.username_label)}
              <Input
                value={usePersonalAccount ? personalUsername : username}
                onChange={(e) => setUsername(e.target.value)}
                readOnly={usePersonalAccount}
                disabled={usePersonalAccount}
                autoComplete="username"
                placeholder={t(($) => $.connected_apps.site_connect.username_placeholder)}
                aria-label={t(($) => $.connected_apps.site_connect.username_label)}
              />
            </label>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {t(($) => $.connected_apps.site_connect.password_label)}
              <Input
                type="password"
                value={usePersonalAccount ? "" : password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={usePersonalAccount}
                autoComplete="current-password"
                placeholder={usePersonalAccount
                  ? t(($) => $.connected_apps.site_connect.saved_password_placeholder)
                  : t(($) => $.connected_apps.site_connect.password_placeholder)}
                aria-label={t(($) => $.connected_apps.site_connect.password_label)}
              />
            </label>
          </div>
        )}
      </div>

      <div className="space-y-2 rounded-lg border p-3">
        <div className="grid gap-1 text-caption text-muted-foreground">
          {t(($) => $.connected_apps.site_connect.relay_toggle)}
          <Select
            items={modeItems}
            value={tokenMode && slug === "ones" && connectionMode === "direct" ? "relay" : connectionMode}
            disabled={tokenMode && slug === "ones"}
            onValueChange={(value) => value && setConnectionMode(value as "relay" | "direct")}
          >
            <SelectTrigger
              className="w-full text-foreground"
              aria-label={t(($) => $.connected_apps.site_connect.relay_toggle)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {modeItems.map((item) => (
                <SelectItem key={item.value} value={item.value} disabled={item.disabled}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-caption text-pretty">
            {connectionMode === "relay"
              ? (tokenMode && slug === "ones" ? tf(($) => $.site.ones_relay_hint) : tf(($) => $.site.relay_hint))
              : t(($) => $.relays.mode_direct_hint)}
          </p>
        </div>
        {useRelay && !hasRelay && (
          <p className="text-caption text-destructive">
            {t(($) => $.connected_apps.site_connect.relay_none)}
          </p>
        )}
        {initial.gone && useRelay && (
          <p className="text-caption text-warning">{tf(($) => $.site.relay_gone)}</p>
        )}
      </div>

      <p className="text-caption text-muted-foreground">
        {tf(($) => $.site.capabilities_note, { app: name })}
      </p>

      {errorMsg && <p role="alert" className="text-caption text-destructive">{errorMsg}</p>}

      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t(($) => $.connected_apps.disclosure.cancel)}
        </Button>
        <Button disabled={busy} onClick={() => void submit()}>
          {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <ArrowUpRight />}
          {existing
            ? t(($) => $.connected_apps.site_connect.reauthorize)
            : t(($) => $.connected_apps.site_connect.connect)}
        </Button>
      </DialogFooter>
    </>
  );
}
