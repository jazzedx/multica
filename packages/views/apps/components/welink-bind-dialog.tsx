"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { useWorkspaceId } from "@multica/core/hooks";
import { connectedAppsKeys } from "@multica/core/connected-apps";
import {
  beginWelinkBinding,
  bindWelinkEmployeeNo,
  getWelinkBinding,
  type WelinkBinding,
} from "@multica/core/welink-notify";
import { useNavigation } from "../../navigation";
import { useWelinkNotifyT } from "../../welink-notify/i18n";

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

type BindingSnapshot = Pick<WelinkBinding, "status" | "welink_user_id" | "bound_at" | "updated_at">;

function snapshotOf(binding: WelinkBinding): BindingSnapshot {
  return {
    status: binding.status,
    welink_user_id: binding.welink_user_id,
    bound_at: binding.bound_at,
    updated_at: binding.updated_at ?? null,
  };
}

/** A binding is only complete for this dialog when it moved from the snapshot
 * taken when the dialog opened: first bind/needs_follow -> bound, or an
 * already-bound identity got a new version/account. A poll that merely sees the
 * old bound row must not be mistaken for this scan. */
function bindingCompleted(initial: BindingSnapshot | null, current: BindingSnapshot): boolean {
  if (!initial || current.status !== "bound") return false;
  if (initial.status !== "bound") return true;
  if (current.welink_user_id !== initial.welink_user_id) return true;
  if (current.updated_at && current.updated_at !== initial.updated_at) return true;
  if (current.bound_at && current.bound_at !== initial.bound_at) return true;
  return false;
}

/** Announces the OAuth callback result (?welink=bound|error) once and refreshes
 * both the binding and the Connected Apps overview. */
export function useWelinkBindReturn() {
  const { t } = useWelinkNotifyT();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceId() ?? "";
  const announced = useRef(false);

  useEffect(() => {
    if (announced.current) return;
    const result = navigation.searchParams.get("welink");
    if (!result) return;
    announced.current = true;
    if (result === "bound") toast.success(t(($) => $.bind_card.bound_toast));
    else if (result === "error") toast.error(t(($) => $.bind_card.bind_failed));
    void queryClient.invalidateQueries({ queryKey: ["welink-notify", "binding"] });
    void queryClient.invalidateQueries({ queryKey: connectedAppsKeys.all(workspaceId) });
  }, [navigation.searchParams, queryClient, t, workspaceId]);
}

/**
 * Binds the signed-in member's WeLink identity: scan or employee number, the
 * same two flows as the original binding card. On success it closes itself and
 * refreshes the binding and Connected Apps queries.
 */
export function WelinkBindDialog({
  open,
  onOpenChange,
  onBound,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBound?: () => void;
}) {
  const { t } = useWelinkNotifyT();
  const workspaceId = useWorkspaceId() ?? "";
  const queryClient = useQueryClient();
  const [baseline, setBaseline] = useState<BindingSnapshot | null>(null);
  const baselineRef = useRef<BindingSnapshot | null>(null);
  const sessionRef = useRef(0);
  const completedRef = useRef(false);
  const replacing = baseline?.status === "bound";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const [entryUrl, setEntryUrl] = useState<string | null>(null);
  const [employeeNo, setEmployeeNo] = useState("");
  const [loadingQr, setLoadingQr] = useState(false);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["welink-notify", "binding"] });
    void queryClient.invalidateQueries({ queryKey: connectedAppsKeys.all(workspaceId) });
  }, [queryClient, workspaceId]);

  const begin = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLoadingQr(true);
    try {
      const { authorize_url, lightapp_entry_url } = await beginWelinkBinding(workspaceId);
      if (!authorize_url) throw new Error(t(($) => $.bind_card.bind_failed));
      setAuthorizeUrl(authorize_url);
      setEntryUrl(lightapp_entry_url || null);
    } catch (err) {
      setError(errorText(err, t(($) => $.bind_card.bind_failed)));
    } finally {
      setBusy(false);
      setLoadingQr(false);
    }
  }, [busy, t, workspaceId]);

  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setAuthorizeUrl(null);
    setEntryUrl(null);
    toast.success(t(($) => $.bind_card.bound_toast));
    refresh();
    onBound?.();
    onOpenChange(false);
  }, [onBound, onOpenChange, refresh, t]);

  // On open: take a fresh baseline snapshot first, then request a QR. A stale
  // cache or a poll from a previous dialog must never count as this scan.
  useEffect(() => {
    const session = ++sessionRef.current;
    completedRef.current = false;
    baselineRef.current = null;
    setBaseline(null);
    setAuthorizeUrl(null);
    setEntryUrl(null);
    setEmployeeNo("");
    setError(null);
    if (!open) {
      setLoadingQr(false);
      return;
    }
    setLoadingQr(true);
    // Read the baseline directly instead of through the shared query cache:
    // an in-flight poll from a previous dialog must not become this baseline.
    getWelinkBinding()
      .then((d) => {
        if (session !== sessionRef.current) return;
        const snap = snapshotOf(d);
        baselineRef.current = snap;
        setBaseline(snap);
        setLoadingQr(false);
        void begin();
      })
      .catch((err) => {
        if (session !== sessionRef.current) return;
        setLoadingQr(false);
        setError(errorText(err, t(($) => $.bind_card.bind_failed)));
      });
    return () => {
      sessionRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Poll only after this dialog's baseline exists; close only on a real change.
  useEffect(() => {
    if (!open || !authorizeUrl || !baselineRef.current) return;
    const session = sessionRef.current;
    const id = setInterval(() => {
      if (session !== sessionRef.current || completedRef.current) return;
      getWelinkBinding()
        .then((d) => {
          if (session !== sessionRef.current || completedRef.current) return;
          if (bindingCompleted(baselineRef.current, snapshotOf(d))) finish();
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(id);
  }, [open, authorizeUrl, finish]);

  const submitEmployeeNo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !employeeNo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await bindWelinkEmployeeNo(employeeNo.trim());
      if (!bindingCompleted(baselineRef.current, snapshotOf(result))) {
        setError(t(($) => $.bind_card.bind_failed));
        return;
      }
      setEmployeeNo("");
      finish();
    } catch (err) {
      setError(errorText(err, t(($) => $.bind_card.employee_failed)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md" data-testid="welink-bind-qr-dialog">
        <DialogHeader>
          <DialogTitle>{t(($) => $.bind_card.qr_title)}</DialogTitle>
          <DialogDescription>{t(($) => $.bind_card.qr_description)}</DialogDescription>
        </DialogHeader>
        {replacing ? (
          <p className="text-caption text-warning" data-testid="welink-rebind-warning">
            {t(($) => $.bind_card.rebind_warning)}
          </p>
        ) : null}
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
            {loadingQr ? (
              <p className="py-10 text-center text-caption text-muted-foreground">
                {t(($) => $.bind_card.connect_dialog_loading)}
              </p>
            ) : error ? (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <p className="text-caption text-destructive" data-testid="welink-bind-error">{error}</p>
                <Button variant="outline" size="xs" onClick={() => void begin()} disabled={busy}>
                  <RefreshCw aria-hidden="true" className="size-3.5" />
                  {t(($) => $.bind_card.connect_dialog_retry)}
                </Button>
              </div>
            ) : authorizeUrl ? (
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
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t(($) => $.bind_card.close)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
