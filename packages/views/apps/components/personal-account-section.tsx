"use client";

import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { KeyRound } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useT } from "../../i18n";

const personalAccountKey = (userID: string) => ["personal-account", userID] as const;

export function personalAccountErrorKey(error: unknown, fallback: "load_failed" | "failed") {
  const status = typeof error === "object" && error !== null && "status" in error
    ? (error as { status: unknown }).status
    : undefined;
  if (typeof status === "number") {
    if (status === 401 || status === 403) return "session_required";
    if (status === 503) return "unavailable";
  }
  const body = typeof error === "object" && error !== null && "body" in error
    ? (error as { body?: unknown }).body
    : undefined;
  if (typeof body === "object" && body !== null && "code" in body && (body as { code?: unknown }).code === "secure_browser_required") {
    return "session_required";
  }
  return fallback;
}

/**
 * The member's saved domain account, shared by the site apps that sign in with
 * the same username and password. Saves the pair once so connecting ones,
 * confluence, devops, rbt or sonarqube does not ask for it again.
 */
export function PersonalAccountSection() {
  const { t } = useT("settings");
  const userID = useAuthStore((s) => s.user?.id);
  const signedOut = useAuthStore((s) => s.status === "unauthenticated");
  const client = useQueryClient();
  const key = personalAccountKey(userID ?? "");
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.personalAccountStatus(),
    enabled: !!userID,
    retry: false,
    networkMode: "always",
  });
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof personalAccountErrorKey> | null>(null);
  const [formUsername, setFormUsername] = useState("");
  const [formPassword, setFormPassword] = useState("");

  function openEditor() {
    setFormUsername(status.data?.username ?? "");
    setFormPassword("");
    setFailure(null);
    setEditing(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const username = formUsername.trim();
    if (!username || !formPassword) return;
    setBusy(true);
    setFailure(null);
    try {
      await api.savePersonalAccount(username, formPassword);
      client.setQueryData(key, { configured: true, username });
      setFormPassword("");
      setEditing(false);
      toast.success(t(($) => $.connected_apps.personal_account.saved));
    } catch (err) {
      setFailure(personalAccountErrorKey(err, "failed"));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await api.removePersonalAccount();
      client.setQueryData(key, { configured: false, username: "" });
      setRemoving(false);
      toast.success(t(($) => $.connected_apps.personal_account.removed));
    } catch (err) {
      setFailure(personalAccountErrorKey(err, "failed"));
    } finally {
      setBusy(false);
    }
  }

  const title = t(($) => $.connected_apps.personal_account.title);
  const description = t(($) => $.connected_apps.personal_account.description);

  let body;
  if (status.isError || (!userID && signedOut)) {
    const message = !userID ? "session_required" : personalAccountErrorKey(status.error, "load_failed");
    body = (
      <div className="space-y-3">
        <p role="alert" className="text-body text-destructive">
          {t(($) => $.connected_apps.personal_account[message])}
        </p>
        {userID && (
          <Button variant="outline" size="sm" disabled={status.isFetching} onClick={() => void status.refetch()}>
            {t(($) => $.connected_apps.personal_account.retry)}
          </Button>
        )}
      </div>
    );
  } else if (!userID || status.isPending) {
    body = (
      <p role="status" className="text-body text-muted-foreground">
        {t(($) => $.connected_apps.personal_account.loading)}
      </p>
    );
  } else {
    const configured = !!status.data?.configured;
    const username = status.data?.username ?? "";
    body = (
      <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <KeyRound aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-0.5">
            <p className="truncate text-body font-medium">
              {configured
                ? t(($) => $.connected_apps.personal_account.configured, { username })
                : t(($) => $.connected_apps.personal_account.empty)}
            </p>
            <p className="text-caption text-muted-foreground">
              {t(($) => $.connected_apps.personal_account.manage_hint)}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {configured ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={openEditor}>
              {t(($) => $.connected_apps.personal_account.replace)}
            </Button>
          ) : (
            <Button type="button" size="sm" disabled={busy} onClick={openEditor}>
              {t(($) => $.connected_apps.personal_account.manage)}
            </Button>
          )}
          {configured ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setFailure(null);
                setRemoving(true);
              }}
            >
              {t(($) => $.connected_apps.personal_account.remove)}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <section aria-label={title} className="space-y-3">
      <div className="space-y-0.5">
        <h3 className="text-body font-medium">{title}</h3>
        <p className="text-caption text-muted-foreground">{description}</p>
      </div>
      {body}

      <Dialog open={editing} onOpenChange={(next) => { if (!busy) setEditing(next); }}>
        <DialogContent className="grid-cols-1 wrap-anywhere sm:max-w-md">
          <form onSubmit={save}>
            <DialogHeader>
              <DialogTitle>{t(($) => $.connected_apps.personal_account.manage)}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <div className="my-4 grid gap-3">
              <label className="grid gap-1 text-caption text-muted-foreground">
                {t(($) => $.connected_apps.personal_account.username)}
                <Input
                  value={formUsername}
                  onChange={(e) => setFormUsername(e.target.value)}
                  autoComplete="username"
                  maxLength={512}
                  disabled={busy}
                  placeholder={t(($) => $.connected_apps.personal_account.username_placeholder)}
                  aria-label={t(($) => $.connected_apps.personal_account.username)}
                />
              </label>
              <label className="grid gap-1 text-caption text-muted-foreground">
                {t(($) => $.connected_apps.personal_account.password)}
                <Input
                  type="password"
                  value={formPassword}
                  onChange={(e) => setFormPassword(e.target.value)}
                  autoComplete="new-password"
                  maxLength={4096}
                  disabled={busy}
                  placeholder={t(($) => $.connected_apps.personal_account.password_placeholder)}
                  aria-label={t(($) => $.connected_apps.personal_account.password)}
                />
                <span className="text-caption text-muted-foreground">
                  {t(($) => $.connected_apps.personal_account.password_hint)}
                </span>
              </label>
              {failure && !removing ? (
                <p role="alert" className="text-caption text-destructive">
                  {t(($) => $.connected_apps.personal_account[failure])}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
                {t(($) => $.connected_apps.personal_account.cancel)}
              </Button>
              <Button type="submit" disabled={busy || !formUsername.trim() || !formPassword}>
                {t(($) => $.connected_apps.personal_account.save)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing} onOpenChange={(next) => { if (!busy) setRemoving(next); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.connected_apps.personal_account.remove_title)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.connected_apps.personal_account.remove_body)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failure ? (
            <p role="alert" className="text-caption text-destructive">
              {t(($) => $.connected_apps.personal_account[failure])}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t(($) => $.connected_apps.personal_account.cancel)}
            </AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} aria-busy={busy} onClick={() => void remove()}>
              {t(($) => $.connected_apps.personal_account.remove_confirm)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
