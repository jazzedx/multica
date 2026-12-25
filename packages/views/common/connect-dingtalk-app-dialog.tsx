"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCode } from "react-qr-code";
import { toast } from "sonner";
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Loader2,
  Lock,
  RefreshCw,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { Input } from "@multica/ui/components/ui/input";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { cn } from "@multica/ui/lib/utils";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { appsOverviewOptions, connectedAppsKeys } from "@multica/core/connected-apps";
import { useActorName } from "@multica/core/workspace/hooks";
import type { AppAccountScope, AppActionClass, DingTalkAuthBeginResponse } from "@multica/core/types";
import { ComposioToolkitLogo } from "./composio-toolkit-logo";
import { useViewerAppsOverview } from "./use-viewer-apps-overview";
import { useT } from "../i18n";

const CLASSES: readonly AppActionClass[] = ["read", "write", "send", "delete", "share"];

type Step = "disclosure" | "auth";

/**
 * Connect dialog for the native DingTalk app (VTX-255):
 *   1. Disclosure + optional enterprise self-built app credentials
 *   2. DingTalk OAuth Device Flow QR authorization (server-managed tokens)
 */
export function ConnectDingTalkAppDialog({
  open,
  onOpenChange,
  scope,
  name,
  initialStep = "disclosure",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: AppAccountScope;
  name: string;
  initialStep?: "disclosure" | "auth";
}) {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const { getActorName } = useActorName();
  const overview = useQuery({ ...appsOverviewOptions(wsId), enabled: open });
  const viewerOverview = useViewerAppsOverview(wsId, overview.data);

  const [step, setStep] = useState<Step>(initialStep);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualClientId, setManualClientId] = useState("");
  const [manualClientSecret, setManualClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [authSession, setAuthSession] = useState<DingTalkAuthBeginResponse | null>(null);
  const closedRef = useRef(false);

  const agentNames = (viewerOverview?.agent_apps ?? [])
    .filter((a) => a.toolkit_slug === "dingtalk" && a.account_scope === scope)
    .map((a) => getActorName("agent", a.agent_id));

  useEffect(() => {
    if (!open) return;
    closedRef.current = false;
    setStep(initialStep);
    setErrorMsg(null);
    setAuthSession(null);
    setManualOpen(false);
    void (async () => {
      try {
        const info = await api.getDingTalkAppInfo();
        if (closedRef.current) return;
        if (info.existing_app?.auth_mode === "manual_app") {
          setManualClientId(info.existing_app.app_id ?? "");
        }
        if (initialStep === "auth") {
          await startAuthSession();
        }
      } catch {
        // Errors surface on submit.
      }
    })();
    return () => {
      closedRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialStep]);

  const startAuthSession = async () => {
    setBusy(true);
    setErrorMsg(null);
    setAuthSession(null);
    try {
      const res = await api.beginDingTalkAppAuth(scope);
      if (closedRef.current) return;
      setAuthSession(res);
      setStep("auth");
    } catch (e) {
      if (closedRef.current) return;
      setErrorMsg(e instanceof Error ? e.message : t(($) => $.connected_apps.toast_failed));
    } finally {
      if (!closedRef.current) setBusy(false);
    }
  };

  const handleContinueFromDisclosure = async () => {
    if (manualOpen) {
      if (!manualClientId.trim() || !manualClientSecret.trim()) {
        setErrorMsg(t(($) => $.connected_apps.dingtalk_connect.manual_required));
        return;
      }
      setBusy(true);
      setErrorMsg(null);
      try {
        await api.saveDingTalkManualApp(scope, manualClientId.trim(), manualClientSecret.trim());
        if (closedRef.current) return;
        await startAuthSession();
      } catch (e) {
        if (closedRef.current) return;
        setErrorMsg(e instanceof Error ? e.message : t(($) => $.connected_apps.toast_failed));
        setBusy(false);
      }
      return;
    }
    await startAuthSession();
  };

  useEffect(() => {
    if (!open || step !== "auth" || !authSession) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let intervalMs = Math.max(2000, (authSession.interval || 5) * 1000);

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await api.pollDingTalkAppAuth(scope, authSession.session_token);
        if (cancelled) return;
        if (res.status === "connected") {
          await qc.invalidateQueries({ queryKey: connectedAppsKeys.all(wsId) });
          toast.success(t(($) => $.connected_apps.toast_connected));
          onOpenChange(false);
          return;
        }
        if (res.status === "expired" || res.status === "denied" || res.status === "error") {
          setErrorMsg(res.message || t(($) => $.connected_apps.dingtalk_connect.qr_expired));
          return;
        }
        if (res.interval && res.interval > 0) {
          intervalMs = Math.max(2000, res.interval * 1000);
        }
        timer = setTimeout(poll, intervalMs);
      } catch (e) {
        if (cancelled) return;
        setErrorMsg(e instanceof Error ? e.message : t(($) => $.connected_apps.toast_connect_failed));
      }
    };

    timer = setTimeout(poll, intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, authSession?.session_token]);

  const verificationUrl = authSession?.verification_url;

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="grid-cols-1 wrap-anywhere sm:max-w-lg">
        {step === "disclosure" && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 pr-6 leading-snug">
                <ComposioToolkitLogo slug="dingtalk" name={name} className="size-5" />
                {t(($) => $.connected_apps.disclosure.title, { app: name })}
              </DialogTitle>
              <DialogDescription>
                {t(($) => $.connected_apps.disclosure.personal_subtitle)}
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

            <p className="text-caption text-muted-foreground">
              {t(($) => $.connected_apps.dingtalk_connect.official_client_note)}
            </p>

            <Collapsible
              open={manualOpen}
              onOpenChange={(next) => {
                setManualOpen(next);
                setErrorMsg(null);
              }}
            >
              <CollapsibleTrigger className="flex items-center gap-1 text-left text-caption text-muted-foreground hover:text-foreground">
                <ChevronRight className={cn(
                  "size-3.5 shrink-0 transition-transform duration-200 ease-ui-out motion-reduce:transition-none",
                  manualOpen && "rotate-90",
                )} />
                {t(($) => $.connected_apps.dingtalk_connect.manual_toggle)}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
                  <Input
                    value={manualClientId}
                    onChange={(e) => setManualClientId(e.target.value)}
                    placeholder={t(($) => $.connected_apps.dingtalk_connect.manual_app_id_placeholder)}
                    aria-label={t(($) => $.connected_apps.dingtalk_connect.manual_app_id_label)}
                  />
                  <Input
                    type="password"
                    value={manualClientSecret}
                    onChange={(e) => setManualClientSecret(e.target.value)}
                    placeholder={t(($) => $.connected_apps.dingtalk_connect.manual_app_secret_placeholder)}
                    aria-label={t(($) => $.connected_apps.dingtalk_connect.manual_app_secret_label)}
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>

            {errorMsg && <p role="alert" className="text-caption text-destructive">{errorMsg}</p>}

            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
                {t(($) => $.connected_apps.disclosure.cancel)}
              </Button>
              <Button disabled={busy} onClick={() => void handleContinueFromDisclosure()}>
                {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <ArrowUpRight />}
                {t(($) => $.connected_apps.disclosure.continue)}
              </Button>
            </DialogFooter>
          </>
        )}

        {step === "auth" && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 pr-6 leading-snug">
                <ComposioToolkitLogo slug="dingtalk" name={name} className="size-5" />
                {t(($) => $.connected_apps.dingtalk_connect.auth_title)}
              </DialogTitle>
              <DialogDescription>
                {t(($) => $.connected_apps.dingtalk_connect.auth_description)}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col items-center gap-4 rounded-lg border bg-card p-3 text-center min-[400px]:flex-row min-[400px]:text-left">
              <div className={cn(
                "grid size-40 shrink-0 place-items-center rounded-lg border",
                verificationUrl ? "bg-white" : "bg-muted",
              )}>
                {verificationUrl ? (
                  <QRCode value={verificationUrl} size={132} />
                ) : errorMsg ? (
                  <RefreshCw className="size-5 text-muted-foreground" />
                ) : (
                  <Spinner className="size-5 text-muted-foreground" aria-label={t(($) => $.connected_apps.loading)} />
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-label font-medium">{t(($) => $.connected_apps.dingtalk_connect.scan_auth_hint)}</p>
                {authSession?.user_code && (
                  <p className="text-caption text-muted-foreground">
                    {t(($) => $.connected_apps.dingtalk_connect.user_code_hint, { code: authSession.user_code })}
                  </p>
                )}
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.connected_apps.dingtalk_connect.token_managed_note)}
                </p>
                <a
                  href={verificationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn("text-caption text-brand underline underline-offset-2", !verificationUrl && "invisible")}
                >
                  {t(($) => $.connected_apps.lark_connect.open_in_browser)}
                </a>
              </div>
            </div>

            {errorMsg ? (
              <p role="alert" className="text-caption text-destructive">{errorMsg}</p>
            ) : (
              <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-caption text-muted-foreground">
                <Clock className="size-3.5 shrink-0 text-brand" />
                <span>{t(($) => $.connected_apps.lark_connect.waiting_scan)}</span>
              </div>
            )}

            <DialogFooter className="flex-row flex-wrap items-center gap-x-3">
              <span className="flex-1 basis-48 text-micro text-pretty text-muted-foreground">
                {t(($) => $.connected_apps.lark_connect.auto_resume_note)}
              </span>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void startAuthSession()}>
                  <RefreshCw className="size-3.5" />
                  {t(($) => $.connected_apps.lark_connect.refresh_qr)}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
                  {t(($) => $.connected_apps.disclosure.cancel)}
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
