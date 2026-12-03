"use client";

import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../../i18n";
import { SettingsTab } from "./settings-layout";

export function PoissonAccountTab() {
  const userID = useAuthStore((s) => s.user?.id);
  return <AccountForm key={userID} userID={userID} />;
}

function AccountForm({ userID }: { userID?: string }) {
  const { t } = useT("settings");
  const client = useQueryClient();
  const key = ["poisson-account", userID] as const;
  const status = useQuery({ queryKey: key, queryFn: () => api.poissonAccountConfigured(), enabled: !!userID, retry: false });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Passwords stay in the form until submission. Mutation variables and query
  // caches are observable by devtools, so only the status goes into the cache.
  async function update(form?: HTMLFormElement) {
    setBusy(true);
    setFailed(false);
    try {
      if (form) {
        const data = new FormData(form);
        form.reset();
        await api.savePoissonAccount(String(data.get("username")), String(data.get("password")));
      } else {
        await api.removePoissonAccount();
      }
      client.setQueryData(key, !!form);
      setConfirmRemove(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void update(event.currentTarget);
  }

  return (
    <SettingsTab title={t(($) => $.poisson.title)} scope="all-workspaces">
      {status.isError || !userID ? <p role="alert">{t(($) => $.poisson.unavailable)}</p>
        : status.isPending ? <p role="status">{t(($) => $.poisson.loading)}</p> : (
          <div className="space-y-4">
            <p role="status">{status.data ? t(($) => $.poisson.connected) : t(($) => $.poisson.empty)}</p>
            <form onSubmit={submit} className="space-y-4">
              <fieldset disabled={busy} className="space-y-3">
                <label className="grid gap-1">{t(($) => $.poisson.username)}<Input name="username" autoComplete="off" required maxLength={512} /></label>
                <label className="grid gap-1">{t(($) => $.poisson.password)}<Input name="password" type="password" autoComplete="new-password" required maxLength={4096} /></label>
                <Button type="submit">{status.data ? t(($) => $.poisson.replace) : t(($) => $.poisson.save)}</Button>
              </fieldset>
            </form>
            {status.data && <div className="flex flex-wrap gap-2">
              <Button type="button" variant="destructive" disabled={busy} onClick={() => confirmRemove ? void update() : setConfirmRemove(true)}>
                {confirmRemove ? t(($) => $.poisson.confirm) : t(($) => $.poisson.remove)}
              </Button>
              {confirmRemove && <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmRemove(false)}>{t(($) => $.poisson.cancel)}</Button>}
            </div>}
            {failed && <p role="alert">{t(($) => $.poisson.failed)}</p>}
          </div>
        )}
    </SettingsTab>
  );
}
