"use client";

import { useState, type FormEvent } from "react";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection, SettingsTab } from "./settings-layout";

export function ChangePasswordTab() {
  const { t } = useT("auth");
  const userId = useAuthStore((state) => state.user?.id);

  if (!api.passwordTransportAvailable() || api.getToken()) {
    return (
      <SettingsTab title={t(($) => $.member.change)} scope="account">
        <p role="alert" className="text-body text-muted-foreground">
          {t(($) => $.member.connection)}
        </p>
      </SettingsTab>
    );
  }

  return <ChangePasswordForm key={userId} />;
}

function ChangePasswordForm() {
  const { t } = useT("auth");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const current = String(data.get("current") ?? "");
    const passphrase = String(data.get("passphrase") ?? "");
    if (!current || !passphrase) return;

    setError("");
    setBusy(true);
    try {
      await api.changePassword(current, passphrase);
      form.reset();
      useAuthStore.getState().logout();
    } catch {
      setError(t(($) => $.member.failed));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsTab
      title={t(($) => $.member.change)}
      scope="account"
      description={t(($) => $.member.signout)}
    >
      <form onSubmit={submit}>
        <SettingsSection anchor="change-password">
          <SettingsCard>
            {/* Current password */}
            <SettingsRow
              label={<label htmlFor="member-current">{t(($) => $.member.current)}</label>}
              size="text"
              align="center"
              anchor="current-password"
            >
              <Input
                id="member-current"
                name="current"
                type="password"
                autoComplete="current-password"
                required
                disabled={busy}
              />
            </SettingsRow>

            {/* New password */}
            <SettingsRow
              label={<label htmlFor="member-new">{t(($) => $.member.new)}</label>}
              size="text"
              align="center"
              anchor="new-password"
            >
              <Input
                id="member-new"
                name="passphrase"
                type="password"
                autoComplete="new-password"
                required
                disabled={busy}
              />
            </SettingsRow>

            {/* Footer row: error + submit */}
            <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
              {error ? (
                <p role="alert" className="text-caption text-destructive">
                  {error}
                </p>
              ) : (
                <span />
              )}
              <Button type="submit" disabled={busy}>
                {t(($) => $.member.change)}
              </Button>
            </div>
          </SettingsCard>
        </SettingsSection>
      </form>
    </SettingsTab>
  );
}
