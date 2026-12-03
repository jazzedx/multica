"use client";

import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection, SettingsTab } from "./settings-layout";

export function PoissonAccountTab() {
  const userID = useAuthStore((s) => s.user?.id);
  return <AccountForm key={userID} userID={userID} />;
}

function AccountForm({ userID }: { userID?: string }) {
  const { t } = useT("settings");
  const client = useQueryClient();
  const key = ["poisson-account", userID] as const;
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.poissonAccountConfigured(),
    enabled: !!userID,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  async function update(form?: HTMLFormElement) {
    setBusy(true);
    setFailed(false);
    try {
      if (form) {
        const data = new FormData(form);
        form.reset();
        await api.savePoissonAccount(
          String(data.get("username")),
          String(data.get("password")),
        );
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

  if (status.isError || !userID) {
    return (
      <SettingsTab title={t(($) => $.poisson.title)} scope="all-workspaces">
        <p role="alert" className="text-body text-destructive">
          {t(($) => $.poisson.unavailable)}
        </p>
      </SettingsTab>
    );
  }

  if (status.isPending) {
    return (
      <SettingsTab title={t(($) => $.poisson.title)} scope="all-workspaces">
        <p role="status" className="text-body text-muted-foreground">
          {t(($) => $.poisson.loading)}
        </p>
      </SettingsTab>
    );
  }

  return (
    <SettingsTab title={t(($) => $.poisson.title)} scope="all-workspaces">
      {/* ── Status card ── */}
      <SettingsSection anchor="poisson-status">
        <SettingsCard>
          <SettingsRow
            label={t(($) => $.poisson.title)}
            description={
              status.data
                ? t(($) => $.poisson.connected)
                : t(($) => $.poisson.empty)
            }
          >
            <span
              className={cn(
                "inline-flex h-6 items-center rounded-full px-2.5 text-caption font-medium",
                status.data
                  ? "bg-success/12 text-success"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {status.data
                ? t(($) => $.poisson.connected)
                : t(($) => $.poisson.empty)}
            </span>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      {/* ── Credential form card ── */}
      <SettingsSection
        title={
          status.data
            ? t(($) => $.poisson.replace)
            : t(($) => $.poisson.save)
        }
        anchor="poisson-credentials"
      >
        <form onSubmit={submit}>
          <SettingsCard>
            <SettingsRow
              label={t(($) => $.poisson.username)}
              size="text"
              align="center"
              anchor="poisson-username"
            >
              <Input
                name="username"
                autoComplete="off"
                required
                maxLength={512}
                disabled={busy}
              />
            </SettingsRow>
            <SettingsRow
              label={t(($) => $.poisson.password)}
              size="text"
              align="center"
              anchor="poisson-password"
            >
              <Input
                name="password"
                type="password"
                autoComplete="new-password"
                required
                maxLength={4096}
                disabled={busy}
              />
            </SettingsRow>
            <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
              {failed ? (
                <p role="alert" className="text-caption text-destructive">
                  {t(($) => $.poisson.failed)}
                </p>
              ) : (
                <span />
              )}
              <Button type="submit" disabled={busy}>
                {status.data
                  ? t(($) => $.poisson.replace)
                  : t(($) => $.poisson.save)}
              </Button>
            </div>
          </SettingsCard>
        </form>
      </SettingsSection>

      {/* ── Remove account card (only when connected) ── */}
      {status.data && (
        <SettingsSection anchor="poisson-remove">
          <SettingsCard>
            <SettingsRow
              label={t(($) => $.poisson.remove)}
              description={t(($) => $.poisson.empty)}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    confirmRemove ? void update() : setConfirmRemove(true)
                  }
                >
                  {confirmRemove
                    ? t(($) => $.poisson.confirm)
                    : t(($) => $.poisson.remove)}
                </Button>
                {confirmRemove && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setConfirmRemove(false)}
                  >
                    {t(($) => $.poisson.cancel)}
                  </Button>
                )}
              </div>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
    </SettingsTab>
  );
}
