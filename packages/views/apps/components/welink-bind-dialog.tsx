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
  welinkBindingOptions,
} from "@multica/core/welink-notify";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "../../navigation";
import { useWelinkNotifyT } from "../../welink-notify/i18n";

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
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
  const currentBinding = useQuery({ ...welinkBindingOptions(), enabled: open });
  const replacing = currentBinding.data?.status === "bound";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const [entryUrl, setEntryUrl] = useState<string | null>(null);
  const [employeeNo, setEmployeeNo] = useState("");
  const [loadingQr, setLoadingQr] = useState(false);
  const started = useRef(false);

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

  // Start fetching the QR as soon as the dialog opens; reset on close.
  useEffect(() => {
    if (!open) {
      started.current = false;
      setAuthorizeUrl(null);
      setEntryUrl(null);
      setEmployeeNo("");
      setError(null);
      setLoadingQr(false);
      return;
    }
    if (started.current) return;
    started.current = true;
    void begin();
  }, [open, begin]);

  // While the dialog is open, poll the binding status so a successful scan
  // closes the dialog and toasts instead of leaving the QR up.
  useEffect(() => {
    if (!open || !authorizeUrl) return;
    const id = setInterval(() => {
      queryClient
        .fetchQuery({ ...welinkBindingOptions(), staleTime: 0 })
        .then((d) => {
          if (d && d.status === "bound") {
            setAuthorizeUrl(null);
            setEntryUrl(null);
            toast.success(t(($) => $.bind_card.bound_toast));
            refresh();
            onBound?.();
            onOpenChange(false);
          }
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, authorizeUrl]);

  const submitEmployeeNo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !employeeNo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await bindWelinkEmployeeNo(employeeNo.trim());
      setEmployeeNo("");
      toast.success(t(($) => $.bind_card.bound_toast));
      refresh();
      onBound?.();
      onOpenChange(false);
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
