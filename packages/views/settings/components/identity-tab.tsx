"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import type { CodeHostIdentity } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection, SettingsTab } from "./settings-layout";
import { HostStatus } from "./code-host";
import { RelayRouteName } from "./relay-access";
import { PoissonAccountSection, accountErrorKey } from "./poisson-account-tab";

const PROVIDER_LABELS: Record<string, string> = { forgejo: "Forgejo", gitea: "Gitea", gitlab: "GitLab" };

/** Settings → Connected accounts: the member's own credentials, shared across workspaces. */
export function IdentityTab() {
  const { t } = useT("settings");
  return (
    <SettingsTab title={t(($) => $.identity.title)} description={t(($) => $.identity.description)} scope="all-workspaces">
      <PoissonAccountSection />
      <CodeHostIdentitySection />
    </SettingsTab>
  );
}

function CodeHostIdentitySection() {
  const userID = useAuthStore((s) => s.user?.id);
  const wsId = useWorkspaceId();
  const { role } = useCurrentMember(wsId);
  const canManage = role === "owner" || role === "admin";
  const { t } = useT("settings");
  const client = useQueryClient();
  const key = ["code-host-identities", wsId, userID] as const;
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.listCodeHostIdentities(wsId),
    enabled: !!userID && !!wsId,
    retry: false,
    networkMode: "always",
  });
  const [bindTarget, setBindTarget] = useState<CodeHostIdentity | null>(null);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  async function testIdentity(identity: CodeHostIdentity, id: string) {
    if (testing) return;
    setTesting(id);
    setResults((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    try {
      const login = identity.connection_id
        ? await api.testCodeHostIdentity(wsId, identity.connection_id)
        : await api.testStandaloneCodeHostIdentity(identity.instance_url);
      setResults((current) => ({
        ...current,
        [id]: {
          ok: true,
          message: login
            ? t(($) => $.identity.bound_as, { login })
            : t(($) => $.resources.connected),
        },
      }));
    } catch (error) {
      setResults((current) => ({
        ...current,
        [id]: {
          ok: false,
          message:
            error instanceof ApiError && error.status === 400 && error.message
              ? error.message
              : t(($) => $.resources.test_error),
        },
      }));
    } finally {
      setTesting(null);
    }
  }

  async function unbind(identity: CodeHostIdentity) {
    setBusy(true);
    try {
      if (identity.connection_id) await api.unbindCodeHostIdentity(wsId, identity.connection_id);
      else await api.removeCodeHostIdentity(identity.instance_url);
      setRemoveTarget(null);
      await client.invalidateQueries({ queryKey: key });
    } catch (err) {
      toast.error(t(($) => $.poisson[accountErrorKey(err, "failed")]));
    } finally {
      setBusy(false);
    }
  }

  const section = (body: ReactNode) => (
    <SettingsSection title={t(($) => $.identity.code_hosts)} description={t(($) => $.identity.code_hosts_hint)} anchor="code-host-identities">
      {body}
    </SettingsSection>
  );
  if (list.isError) {
    return section(
      <div className="space-y-3">
        <p role="alert" className="text-body text-destructive">{t(($) => $.poisson[accountErrorKey(list.error, "load_failed")])}</p>
        <Button variant="outline" size="sm" disabled={list.isFetching} onClick={() => void list.refetch()}>
          {t(($) => $.poisson.retry)}
        </Button>
      </div>,
    );
  }
  if (!list.data) {
    return section(<p role="status" className="text-body text-muted-foreground">{t(($) => $.poisson.loading)}</p>);
  }
  return section(
    <>
      <SettingsCard>
        {list.data.length === 0 ? (
          <SettingsRow label={t(($) => $.identity.empty)} description={t(($) => $.identity.empty_hint)}>
            <span />
          </SettingsRow>
        ) : (
          list.data.map((identity) => {
            const id = identity.connection_id ?? identity.instance_url;
            const removing = removeTarget === id;
            return (
              <SettingsRow
                key={id}
                label={
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <span className="break-all">{`${PROVIDER_LABELS[identity.provider] ?? identity.provider} · ${identity.instance_url}`}</span>
                    <HostStatus
                      tone={identity.bound ? "success" : "muted"}
                      label={identity.bound ? t(($) => $.identity.bound) : t(($) => $.identity.not_bound)}
                    />
                  </span>
                }
                description={
                  <span className="flex flex-wrap gap-x-2 break-all">
                    {identity.bound && identity.login && <span>{t(($) => $.identity.bound_as, { login: identity.login })}</span>}
                    {identity.connection_id ? (
                      canManage && <RelayRouteName wsId={wsId} relayId={identity.relay_id} />
                    ) : (
                      t(($) => $.identity.other_workspace)
                    )}
                  </span>
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  {identity.bound && !removing && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={testing === id || busy}
                      aria-busy={testing === id || undefined}
                      onClick={() => void testIdentity(identity, id)}
                    >
                      {t(($) => $.resources.test_connection)}
                    </Button>
                  )}
                  {results[id] && !removing && (
                    <span
                      role={results[id].ok ? "status" : "alert"}
                      className={
                        results[id].ok
                          ? "text-caption text-success"
                          : "text-caption text-destructive"
                      }
                    >
                      {results[id].message}
                    </span>
                  )}
                  {identity.connection_id && !removing && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setBindTarget(identity)}>
                      {identity.bound ? t(($) => $.identity.rebind) : t(($) => $.identity.bind)}
                    </Button>
                  )}
                  {identity.bound && (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => (removing ? void unbind(identity) : setRemoveTarget(id))}
                    >
                      {removing ? t(($) => $.identity.confirm_unbind) : t(($) => $.identity.unbind)}
                    </Button>
                  )}
                  {removing && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemoveTarget(null)}>
                      {t(($) => $.poisson.cancel)}
                    </Button>
                  )}
                </div>
              </SettingsRow>
            );
          })
        )}
      </SettingsCard>
      {bindTarget?.connection_id && (
        <BindTokenDialog
          wsId={wsId}
          identity={bindTarget}
          onClose={() => setBindTarget(null)}
          onBound={async (login) => {
            setBindTarget(null);
            toast.success(t(($) => $.identity.saved, { login }));
            await client.invalidateQueries({ queryKey: key });
          }}
        />
      )}
    </>,
  );
}

function BindTokenDialog({
  wsId,
  identity,
  onClose,
  onBound,
}: {
  wsId: string;
  identity: CodeHostIdentity;
  onClose: () => void;
  onBound: (login: string) => Promise<void>;
}) {
  const { t } = useT("settings");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !dirty || !identity.connection_id) return;
    const form = event.currentTarget;
    const token = String(new FormData(form).get("token") ?? "").trim();
    form.reset();
    setDirty(false);
    if (!token) return;
    setSaving(true);
    setError("");
    try {
      await onBound(await api.bindCodeHostIdentity(wsId, identity.connection_id, token));
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 400
          ? t(($) => $.identity.token_rejected)
          : err instanceof ApiError && (err.status === 409 || err.status === 502)
            ? err.message
            : t(($) => $.poisson[accountErrorKey(err, "failed")]),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-all">{t(($) => $.identity.bind_title, { name: identity.instance_url })}</DialogTitle>
          <DialogDescription>{t(($) => $.identity.token_hint)}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="space-y-1.5">
            <Label htmlFor="code-host-token">{t(($) => $.identity.token_label)}</Label>
            <Input
              id="code-host-token"
              name="token"
              type="password"
              autoComplete="off"
              required
              maxLength={4096}
              disabled={saving}
              onChange={() => {
                if (!dirty) setDirty(true);
              }}
            />
          </div>
          {error && (
            <p role="alert" className="text-body text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t(($) => $.poisson.cancel)}
            </Button>
            <Button type="submit" disabled={saving || !dirty} aria-busy={saving || undefined}>
              {t(($) => $.poisson.save)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
