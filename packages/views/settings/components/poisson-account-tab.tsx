"use client";

import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorCode } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection } from "./settings-layout";

/** Visual stand-in for a stored secret; never the real password. */
const CONFIGURED_PLACEHOLDER = "••••••••";

export function accountErrorKey(error: unknown, fallback: "load_failed" | "failed") {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403 || errorCode(error) === "secure_browser_required") return "session_required";
    if (error.status === 503) return "unavailable";
  }
  return fallback;
}

/** The member's Poisson domain account, one section of the identity tab. */
export function PoissonAccountSection() {
  const userID = useAuthStore((s) => s.user?.id);
  return <AccountForm key={userID} userID={userID} />;
}

function AccountForm({ userID }: { userID?: string }) {
  const { t } = useT("settings");
  const client = useQueryClient();
  const signedOut = useAuthStore((s) => s.status === "unauthenticated");
  const key = ["poisson-account", userID] as const;
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.poissonAccountConfigured(),
    enabled: !!userID,
    retry: false,
    networkMode: "always",
  });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof accountErrorKey> | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    { ok: true } | { ok: false; message: ReturnType<typeof accountErrorKey> } | null
  >(null);

  async function runTest() {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      await api.testPoissonAccount();
      setTestResult({ ok: true });
    } catch (err) {
      setTestResult({ ok: false, message: accountErrorKey(err, "failed") });
    } finally {
      setTesting(false);
    }
  }

  async function update(form?: HTMLFormElement) {
    setBusy(true);
    setFailure(null);
    try {
      if (form) {
        const data = new FormData(form);
        form.reset();
        setDirty(false);
        await api.savePoissonAccount(
          String(data.get("username")),
          String(data.get("password")),
        );
      } else {
        await api.removePoissonAccount();
        setDirty(false);
      }
      client.setQueryData(key, !!form);
      setConfirmRemove(false);
    } catch (err) {
      setFailure(accountErrorKey(err, "failed"));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || busy) return;
    void update(event.currentTarget);
  }

  if (status.isError || (!userID && signedOut)) {
    const message = !userID ? "session_required" : accountErrorKey(status.error, "load_failed");
    return (
      <SettingsSection title={t(($) => $.poisson.title)} description={t(($) => $.poisson.description)} anchor="poisson-status">
        <div className="space-y-3">
          <p role="alert" className="text-body text-destructive">{t(($) => $.poisson[message])}</p>
          {userID && (
            <Button variant="outline" size="sm" disabled={status.isFetching} onClick={() => void status.refetch()}>
              {t(($) => $.poisson.retry)}
            </Button>
          )}
        </div>
      </SettingsSection>
    );
  }

  if (!userID || status.isPending) {
    return (
      <SettingsSection title={t(($) => $.poisson.title)} description={t(($) => $.poisson.description)} anchor="poisson-status">
        <p role="status" className="text-body text-muted-foreground">
          {t(($) => $.poisson.loading)}
        </p>
      </SettingsSection>
    );
  }

  const configured = !!status.data;
  const placeholder = configured ? CONFIGURED_PLACEHOLDER : undefined;

  return (
    <>
      {/* ── Status card ── */}
      <SettingsSection title={t(($) => $.poisson.title)} description={t(($) => $.poisson.description)} anchor="poisson-status">
        <SettingsCard>
          <SettingsRow
            label={t(($) => $.poisson.title)}
            description={
              configured
                ? t(($) => $.poisson.connected)
                : t(($) => $.poisson.empty)
            }
          >
            <span className="flex flex-wrap items-center justify-end gap-2">
              {testResult?.ok ? (
                <span role="status" className="text-caption text-success">
                  {t(($) => $.resources.connected)}
                </span>
              ) : null}
              {testResult && !testResult.ok ? (
                <span role="alert" className="text-caption text-destructive">
                  {t(($) => $.resources.test_error)}
                </span>
              ) : null}
              {configured ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={testing || busy}
                  aria-busy={testing || undefined}
                  onClick={() => void runTest()}
                >
                  {t(($) => $.resources.test_connection)}
                </Button>
              ) : null}
              <span
                className={cn(
                  "inline-flex h-6 items-center rounded-full px-2.5 text-caption font-medium",
                  configured
                    ? "bg-success/12 text-success"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {configured
                  ? t(($) => $.poisson.connected)
                  : t(($) => $.poisson.empty)}
              </span>
            </span>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      {/* ── Credential form card ── */}
      <SettingsSection
        title={t(($) => $.poisson.manage)}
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
                placeholder={placeholder}
                aria-label={t(($) => $.poisson.username)}
                className={cn(configured && !dirty && "placeholder:text-foreground")}
                onChange={() => {
                  if (!dirty) setDirty(true);
                }}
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
                placeholder={placeholder}
                aria-label={t(($) => $.poisson.password)}
                className={cn(configured && !dirty && "placeholder:text-foreground")}
                onChange={() => {
                  if (!dirty) setDirty(true);
                }}
              />
            </SettingsRow>
            <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
              {failure ? (
                <p role="alert" className="text-caption text-destructive">
                  {t(($) => $.poisson[failure])}
                </p>
              ) : (
                <span />
              )}
              <Button type="submit" disabled={busy || !dirty}>
                {t(($) => $.poisson.save)}
              </Button>
            </div>
          </SettingsCard>
        </form>
      </SettingsSection>

      {/* ── Remove account card (only when connected) ── */}
      {configured && (
        <SettingsSection anchor="poisson-remove">
          <SettingsCard>
            <SettingsRow
              label={t(($) => $.poisson.remove)}
              description={t(($) => $.poisson.remove_hint)}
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
    </>
  );
}
