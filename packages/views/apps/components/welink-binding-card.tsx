"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCode } from "react-qr-code";
import { toast } from "sonner";
import { BellRing, RefreshCw } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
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
import { Skeleton } from "@multica/ui/components/ui/skeleton";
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
  const [employeeOpen, setEmployeeOpen] = useState(false);
  const [employeeNo, setEmployeeNo] = useState("");
  const announced = useRef(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["welink-notify", "binding"] });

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
      const { authorize_url } = await beginWelinkBinding(workspaceId);
      if (!authorize_url) throw new Error("missing authorize url");
      setAuthorizeUrl(authorize_url);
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
      setEmployeeOpen(false);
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
    return <Skeleton className="h-24 rounded-lg" data-testid="welink-bind-loading" />;
  }

  const data: WelinkBinding = binding.data ?? {
    status: "unbound",
    welink_user_id: "",
    source: "",
    bound_at: null,
    available: false,
  };
  const bound = data.status === "bound" || data.status === "needs_follow";
  const statusLabel =
    data.status === "bound"
      ? t(($) => $.binding.bound)
      : data.status === "needs_follow"
        ? t(($) => $.bind_card.status_needs_follow)
        : t(($) => $.binding.unbound);

  return (
    <section
      className="rounded-lg border border-border bg-card px-4 py-3"
      data-testid="welink-bind-card"
      data-status={data.status}
    >
      <div className="flex flex-wrap items-center gap-3">
        <BellRing aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-body font-medium">{t(($) => $.bind_card.title)}</h3>
            <Badge
              variant={data.status === "bound" ? "outline" : "secondary"}
              className={data.status !== "bound" ? "text-warning" : undefined}
              data-testid="welink-bind-status"
            >
              {statusLabel}
            </Badge>
          </div>
          <p className="text-caption text-muted-foreground">
            {!data.available
              ? t(($) => $.bind_card.unavailable)
              : bound
                ? t(($) => $.bind_card.bound_description, { id: data.welink_user_id })
                : t(($) => $.bind_card.unbound_description)}
          </p>
        </div>
        {data.available ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {bound ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void begin()}
                  disabled={busy}
                  data-testid="welink-bind-reconnect"
                >
                  <RefreshCw aria-hidden="true" className="size-3.5" />
                  {t(($) => $.bind_card.reconnect)}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void unbind()}
                  disabled={busy}
                  data-testid="welink-bind-unbind"
                >
                  {t(($) => $.bind_card.unbind)}
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" onClick={() => void begin()} disabled={busy} data-testid="welink-bind-connect">
                  {t(($) => $.bind_card.connect)}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setEmployeeOpen(true)}
                  disabled={busy}
                  data-testid="welink-bind-employee"
                >
                  {t(($) => $.bind_card.employee_fallback)}
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="mt-2 text-label text-destructive" data-testid="welink-bind-error">
          {error}
        </p>
      ) : null}

      <Dialog open={!!authorizeUrl} onOpenChange={(open) => { if (!open) setAuthorizeUrl(null); }}>
        <DialogContent className="sm:max-w-sm" data-testid="welink-bind-qr-dialog">
          <DialogHeader>
            <DialogTitle>{t(($) => $.bind_card.qr_title)}</DialogTitle>
            <DialogDescription>{t(($) => $.bind_card.qr_description)}</DialogDescription>
          </DialogHeader>
          {authorizeUrl ? (
            <div className="flex flex-col items-center gap-3 py-2">
              <div className="rounded-lg bg-white p-3">
                <QRCode value={authorizeUrl} size={168} />
              </div>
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
          <DialogFooter>
            <Button variant="outline" onClick={() => setAuthorizeUrl(null)}>
              {t(($) => $.bind_card.close)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={employeeOpen} onOpenChange={(open) => { setEmployeeOpen(open); if (!open) setError(null); }}>
        <DialogContent className="sm:max-w-sm" data-testid="welink-bind-employee-dialog">
          <form onSubmit={(event) => void submitEmployeeNo(event)} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{t(($) => $.bind_card.employee_title)}</DialogTitle>
              <DialogDescription>{t(($) => $.bind_card.employee_description)}</DialogDescription>
            </DialogHeader>
            <Input
              value={employeeNo}
              onChange={(event) => setEmployeeNo(event.target.value)}
              placeholder={t(($) => $.bind_card.employee_placeholder)}
              aria-label={t(($) => $.bind_card.employee_title)}
              autoComplete="off"
              data-testid="welink-employee-input"
            />
            {error ? <p className="text-label text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEmployeeOpen(false)}>
                {t(($) => $.bind_card.close)}
              </Button>
              <Button type="submit" disabled={busy || !employeeNo.trim()} data-testid="welink-employee-submit">
                {t(($) => $.bind_card.employee_submit)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
