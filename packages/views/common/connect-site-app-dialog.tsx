"use client";

import { useEffect, useRef, useState } from "react";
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
import { Switch } from "@multica/ui/components/ui/switch";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { appsOverviewOptions, connectedAppsKeys } from "@multica/core/connected-apps";
import { workspaceRelaysOptions } from "@multica/core/workspace/queries";
import { useActorName } from "@multica/core/workspace/hooks";
import type { AppAccountScope, AppActionClass } from "@multica/core/types";
import { ComposioToolkitLogo } from "./composio-toolkit-logo";
import { useViewerAppsOverview } from "./use-viewer-apps-overview";
import { useT } from "../i18n";

const CLASSES: readonly AppActionClass[] = ["read", "write", "send", "delete", "share"];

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
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const { getActorName } = useActorName();
  const overview = useQuery({ ...appsOverviewOptions(wsId), enabled: open });
  const viewerOverview = useViewerAppsOverview(wsId, overview.data);
  const relaysQuery = useQuery({ ...workspaceRelaysOptions(wsId), enabled: open });
  const infoQuery = useQuery({
    queryKey: ["apps", "site", slug, "info", wsId],
    queryFn: () => api.getSiteAppInfo(slug),
    enabled: open && !!slug,
  });

  const [siteUrl, setSiteUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [useRelay, setUseRelay] = useState(true);
  const [relayId, setRelayId] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const closedRef = useRef(false);

  const relays = relaysQuery.data?.relays ?? [];
  const usableRelays = relays.filter((r) => r.status !== "revoked" && r.status !== "pending");
  const existing = infoQuery.data?.existing ?? null;
  const agentNames = (viewerOverview?.agent_apps ?? [])
    .filter((a) => a.toolkit_slug === slug && a.account_scope === "personal")
    .map((a) => getActorName("agent", a.agent_id));

  useEffect(() => {
    if (!open) return;
    closedRef.current = false;
    setPassword("");
    setErrorMsg(null);
    void (async () => {
      try {
        const info = await api.getSiteAppInfo(slug);
        if (closedRef.current) return;
        setSiteUrl(info.existing?.metadata?.site_url || info.default_site || "");
        setUsername(info.existing?.metadata?.account_name ?? "");
      } catch {
        // Errors surface on submit.
      }
    })();
    return () => {
      closedRef.current = true;
    };
  }, [open, slug]);

  useEffect(() => {
    if (!open) return;
    if (existing?.metadata?.relay_id) {
      setUseRelay(true);
      setRelayId(existing.metadata.relay_id);
      return;
    }
    const first = usableRelays[0];
    if (relayId || !first) return;
    setRelayId(first.id);
  }, [open, existing?.metadata?.relay_id, usableRelays, relayId]);

  const submit = async () => {
    setErrorMsg(null);
    if (!username.trim() || !password) {
      setErrorMsg(t(($) => $.connected_apps.site_connect.credentials_required));
      return;
    }
    if (useRelay && !relayId) {
      setErrorMsg(t(($) => $.connected_apps.site_connect.relay_required));
      return;
    }
    setBusy(true);
    try {
      await api.connectSiteApp(slug, {
        site_url: siteUrl.trim(),
        username: username.trim(),
        password,
        use_relay: useRelay,
        relay_id: useRelay ? relayId : undefined,
      });
      if (closedRef.current) return;
      await qc.invalidateQueries({ queryKey: connectedAppsKeys.all(wsId) });
      toast.success(t(($) => $.connected_apps.site_connect.toast_connected, { app: name }));
      onOpenChange(false);
    } catch (e) {
      if (closedRef.current) return;
      setErrorMsg(e instanceof Error && e.message ? e.message : t(($) => $.connected_apps.site_connect.toast_failed));
    } finally {
      if (!closedRef.current) setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="grid-cols-1 wrap-anywhere sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6 leading-snug">
            <ComposioToolkitLogo slug={slug} name={name} className="size-5" />
            {t(($) => $.connected_apps.site_connect.title, { app: name })}
          </DialogTitle>
          <DialogDescription>
            {t(($) => $.connected_apps.site_connect.description)}
          </DialogDescription>
        </DialogHeader>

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
            <span>{t(($) => $.connected_apps.disclosure.visibility_personal)}</span>
          </li>
        </ul>

        <div className="grid grid-cols-1 gap-2">
          <label className="grid gap-1 text-caption text-muted-foreground">
            {t(($) => $.connected_apps.site_connect.site_url_label)}
            <Input
              value={siteUrl}
              onChange={(e) => setSiteUrl(e.target.value)}
              placeholder={infoQuery.data?.default_site ?? ""}
              aria-label={t(($) => $.connected_apps.site_connect.site_url_label)}
            />
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-caption text-muted-foreground">
              {t(($) => $.connected_apps.site_connect.username_label)}
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                placeholder={t(($) => $.connected_apps.site_connect.username_placeholder)}
                aria-label={t(($) => $.connected_apps.site_connect.username_label)}
              />
            </label>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {t(($) => $.connected_apps.site_connect.password_label)}
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder={t(($) => $.connected_apps.site_connect.password_placeholder)}
                aria-label={t(($) => $.connected_apps.site_connect.password_label)}
              />
            </label>
          </div>
        </div>

        <div className="space-y-2 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-body font-medium">{t(($) => $.connected_apps.site_connect.relay_toggle)}</p>
              <p className="text-caption text-pretty text-muted-foreground">
                {t(($) => $.connected_apps.site_connect.relay_hint)}
              </p>
            </div>
            <Switch
              checked={useRelay}
              onCheckedChange={(checked) => setUseRelay(checked)}
              aria-label={t(($) => $.connected_apps.site_connect.relay_toggle)}
            />
          </div>
          {useRelay && (
            <label className="grid gap-1 text-caption text-muted-foreground">
              {t(($) => $.connected_apps.site_connect.relay_select_label)}
              {usableRelays.length > 0 ? (
                <select
                  className="h-9 rounded-md border bg-background px-3 text-body"
                  value={relayId}
                  onChange={(e) => setRelayId(e.target.value)}
                  aria-label={t(($) => $.connected_apps.site_connect.relay_select_label)}
                >
                  {usableRelays.map((relay) => (
                    <option key={relay.id} value={relay.id}>
                      {relay.name} ({relay.status})
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-caption text-destructive">
                  {t(($) => $.connected_apps.site_connect.relay_none)}
                </p>
              )}
            </label>
          )}
        </div>

        <p className="text-caption text-muted-foreground">
          {t(($) => $.connected_apps.site_connect.capabilities_note, { app: name })}
        </p>

        {errorMsg && <p role="alert" className="text-caption text-destructive">{errorMsg}</p>}

        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t(($) => $.connected_apps.disclosure.cancel)}
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <ArrowUpRight />}
            {existing
              ? t(($) => $.connected_apps.site_connect.reauthorize)
              : t(($) => $.connected_apps.site_connect.connect)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type { AppAccountScope };
