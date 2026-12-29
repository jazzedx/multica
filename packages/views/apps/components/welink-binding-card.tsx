"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCode } from "react-qr-code";
import { toast } from "sonner";
import { RefreshCw } from "@multica/ui/icons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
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
import { AppCard, AppCardSkeleton } from "./app-card";
import { AppStatusLabel } from "./app-status-label";
import { WELINK_LOGO_DATA_URI } from "./welink-logo";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  beginWelinkBinding,
  bindWelinkEmployeeNo,
  unbindWelink,
  welinkBindingOptions,
  type WelinkBinding,
} from "@multica/core/welink-notify";
import { useNavigation } from "../../navigation";
import { useWelinkNotifyT } from "../../welink-notify/i18n";

/**
 * The member's own WeLink identity binding (VTX-410 B) on the Apps page.
 *
 * This card owns only layer 2 — binding the signed-in member's WeLink account
 * (OAuth/scan, with an employee-number fallback). The instance-wide app
 * credentials live on the settings page and are deliberately absent here, so
 * nobody mistakes a credential for a personal setting.
 */
export function WelinkBindingCard() {
  const { t } = useWelinkNotifyT();
  const workspaceId = useWorkspaceId() ?? "";
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const binding = useQuery(welinkBindingOptions());

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  // Login-free entry page the QR encodes when the backend provides it; the
  // authorize URL stays available as the browser-open fallback.
  const [entryUrl, setEntryUrl] = useState<string | null>(null);
  const [employeeNo, setEmployeeNo] = useState("");
  const announced = useRef(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["welink-notify", "binding"] });

  // While the dialog is open, poll the binding status so a successful scan
  // closes the dialog and toasts instead of leaving the QR up until the member
  // notices and closes it by hand.
  useEffect(() => {
    if (!authorizeUrl) return;
    const id = setInterval(() => {
      queryClient
        .fetchQuery({ ...welinkBindingOptions(), staleTime: 0 })
        .then((d) => {
          if (d && d.status === "bound") {
            setAuthorizeUrl(null);
            setEntryUrl(null);
            toast.success(t(($) => $.bind_card.bound_toast));
            void refresh();
          }
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorizeUrl]);

  // The OAuth callback redirects back to the Apps page with ?welink=bound or
  // ?welink=error; announce the result once and refresh the card.
  useEffect(() => {
    if (announced.current) return;
    const result = navigation.searchParams.get("welink");
    if (!result) return;
    announced.current = true;
    if (result === "bound") toast.success(t(($) => $.bind_card.bound_toast));
    else if (result === "error") toast.error(t(($) => $.bind_card.bind_failed));
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation.searchParams]);

  const begin = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { authorize_url, lightapp_entry_url } = await beginWelinkBinding(workspaceId);
      if (!authorize_url) throw new Error("missing authorize url");
      setAuthorizeUrl(authorize_url);
      setEntryUrl(lightapp_entry_url || null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t(($) => $.bind_card.bind_failed));
    } finally {
      setBusy(false);
    }
  };

  const unbind = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await unbindWelink();
      toast.success(t(($) => $.bind_card.unbound_toast));
      await refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t(($) => $.bind_card.unbind_failed));
    } finally {
      setBusy(false);
    }
  };

  const submitEmployeeNo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !employeeNo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await bindWelinkEmployeeNo(employeeNo.trim());
      setAuthorizeUrl(null);
      setEntryUrl(null);
      setEmployeeNo("");
      toast.success(t(($) => $.bind_card.bound_toast));
      await refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t(($) => $.bind_card.employee_failed));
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
  // Status line reuses the shared AppStatusLabel vocabulary so the card reads
  // exactly like the Composio cards next to it (dot + label · detail).
  const statusInfo = !data.available
    ? { status: "not_connected" as const, label: t(($) => $.bind_card.status_unavailable), detail: t(($) => $.bind_card.unavailable_hint) }
    : data.status === "bound"
      ? { status: "connected" as const, label: t(($) => $.bind_card.status_bound), detail: t(($) => $.bind_card.personal_account) }
      : data.status === "needs_follow"
        ? { status: "needs_reconnecting" as const, label: t(($) => $.bind_card.status_needs_follow), detail: undefined as string | undefined }
        : { status: "not_connected" as const, label: t(($) => $.bind_card.status_unbound), detail: t(($) => $.bind_card.personal_account) };

  // Rendered as a standard app card inside the in_use grid (VTX-410 UI
  // unification): same shell, status line and single action as the Composio
  // cards; the binding logic behind the action stays custom, and the dialog
  // tabs between scan and employee-number binding.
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
            <Button
              variant="outline"
              size="xs"
              className="text-destructive hover:text-destructive"
              onClick={() => void unbind()}
              disabled={busy}
              data-testid="welink-bind-unbind"
            >
              {t(($) => $.bind_card.unbind)}
            </Button>
          ) : data.status === "needs_follow" ? (
            <Button variant="outline" size="xs" onClick={() => void begin()} disabled={busy} data-testid="welink-bind-reconnect">
              <RefreshCw aria-hidden="true" className="size-3.5" />
              {t(($) => $.bind_card.reconnect)}
            </Button>
          ) : (
            <Button variant="outline" size="xs" onClick={() => void begin()} disabled={busy} data-testid="welink-bind-connect">
              {t(($) => $.bind_card.connect_card)}
            </Button>
          )
        }
        liProps={{ "data-testid": "welink-bind-card", "data-status": data.status }}
      />

      <Dialog open={!!authorizeUrl} onOpenChange={(open) => { if (!open) { setAuthorizeUrl(null); setEntryUrl(null); } }}>
        <DialogContent className="sm:max-w-md" data-testid="welink-bind-qr-dialog">
          <DialogHeader>
            <DialogTitle>{t(($) => $.bind_card.qr_title)}</DialogTitle>
            <DialogDescription>{t(($) => $.bind_card.qr_description)}</DialogDescription>
          </DialogHeader>
          <Tabs defaultValue="scan">
            <TabsList className="w-full">
              <TabsTrigger value="scan" data-testid="welink-tab-scan">
                {t(($) => $.bind_card.tab_scan)}
              </TabsTrigger>
              <TabsTrigger value="employee" data-testid="welink-tab-employee">
                {t(($) => $.bind_card.tab_employee)}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="scan" className="mt-3">
              {authorizeUrl ? (
                <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-white p-4">
                  <QRCode value={entryUrl ?? authorizeUrl} size={168} />
                  <a
                    href={authorizeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-label text-primary hover:underline"
                  >
                    {t(($) => $.bind_card.open_in_browser)}
                  </a>
                </div>
              ) : null}
            </TabsContent>
            <TabsContent value="employee" className="mt-3">
              <form onSubmit={(event) => void submitEmployeeNo(event)} className="space-y-3">
                <p className="text-caption text-muted-foreground">{t(($) => $.bind_card.employee_description)}</p>
                <Input
                  value={employeeNo}
                  onChange={(event) => setEmployeeNo(event.target.value)}
                  placeholder={t(($) => $.bind_card.employee_placeholder)}
                  aria-label={t(($) => $.bind_card.employee_title)}
                  autoComplete="off"
                  data-testid="welink-employee-input"
                />
                {error ? <p className="text-label text-destructive">{error}</p> : null}
                <div className="flex justify-end">
                  <Button type="submit" disabled={busy || !employeeNo.trim()} data-testid="welink-employee-submit">
                    {t(($) => $.bind_card.employee_submit)}
                  </Button>
                </div>
              </form>
            </TabsContent>
          </Tabs>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAuthorizeUrl(null)}>
              {t(($) => $.bind_card.close)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
