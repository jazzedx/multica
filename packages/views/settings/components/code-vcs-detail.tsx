"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, RefreshCw } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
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
import { useWorkspaceId } from "@multica/core/hooks";
import { useAuthStore } from "@multica/core/auth";
import { api, ApiError } from "@multica/core/api";
import type { ConnectVCSResponse, VCSConnection, VCSRepository } from "@multica/core/types";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import {
  SettingsCard,
  SettingsSection,
  SettingsRow,
  SettingsTab,
} from "./settings-layout";
import { RelayAccessFields, VcsTokenLabel } from "./relay-access";
import { settingsHref } from "./settings-navigation";
import { SettingsCopyButton } from "./settings-copy-button";

const PROVIDER_LABELS: Record<string, string> = {
  forgejo: "Forgejo",
  gitea: "Gitea",
  gitlab: "GitLab",
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/** Relay stations reach code hosts only over HTTPS. */
function relaySupported(instanceUrl: string): boolean {
  try {
    return new URL(instanceUrl).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * One code host's detail page: how it connects and acts (访问设置), the two
 * accounts it can act with (账号: the workspace team account and the viewer's
 * own code host token), its webhook, and the repositories each account can
 * reach (代码仓列表). Opened from the code hosting list by the `connection`
 * query parameter, like a relay's detail page.
 */
export function VCSConnectionDetail({
  connection,
  canManage,
  configured,
}: {
  connection: VCSConnection;
  canManage: boolean;
  configured: boolean;
}) {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const nav = useNavigation();
  const userID = useAuthStore((s) => s.user?.id);
  const listHref = settingsHref(nav.pathname, nav.searchParams, "code");
  const providerLabel = PROVIDER_LABELS[connection.provider] ?? connection.provider;
  const name = `${providerLabel} · ${connection.instance_url}`;
  const teamConfigured = connection.board_token_set === true;

  // ── 访问设置 ───────────────────────────────────────────────────────────
  const canRelay = relaySupported(connection.instance_url);
  const [relayId, setRelayId] = useState<string | null>(canRelay ? (connection.relay_id ?? null) : null);
  const [connectionMode, setConnectionMode] = useState<"relay" | "direct">(
    canRelay
      ? (connection.connection_mode === "relay" || connection.relay_id ? "relay" : "direct")
      : "direct",
  );
  const [personal, setPersonal] = useState(connection.auth_mode !== "fixed");
  const [savingAccess, setSavingAccess] = useState(false);

  async function saveAccess() {
    if (savingAccess) return;
    if (!personal && !teamConfigured) {
      toast.error(t(($) => $.vcs.team_token_required));
      return;
    }
    setSavingAccess(true);
    try {
      await api.updateVCSRouting(wsId, connection.id, {
        connection_mode: connectionMode,
        ...(connectionMode === "direct" ? {} : { relay_id: relayId }),
        auth_mode: personal ? "personal" : "fixed",
      });
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      toast.success(t(($) => $.vcs.access_saved));
    } catch (e) {
      toast.error(errorMessage(e, t(($) => $.vcs.access_save_failed)));
    } finally {
      setSavingAccess(false);
    }
  }

  // ── 团队账号 ───────────────────────────────────────────────────────────
  const [teamOpen, setTeamOpen] = useState(false);
  const [teamUnbindOpen, setTeamUnbindOpen] = useState(false);
  const [teamToken, setTeamToken] = useState("");
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState("");
  const [teamTest, setTeamTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState<"team" | "personal" | null>(null);

  async function testTeamAccount() {
    if (testing) return;
    setTesting("team");
    setTeamTest(null);
    try {
      const login = await api.testVCSConnection(wsId, connection.id, "team");
      setTeamTest({
        ok: true,
        message: login ? t(($) => $.vcs.connected_as, { login }) : t(($) => $.resources.connected),
      });
    } catch (error) {
      setTeamTest({ ok: false, message: errorMessage(error, t(($) => $.resources.test_error)) });
    } finally {
      setTesting(null);
    }
  }

  async function saveTeamToken() {
    if (teamBusy) return;
    if (!teamToken.trim()) {
      setTeamError(t(($) => $.vcs.team_token_required_input));
      return;
    }
    setTeamBusy(true);
    setTeamError("");
    try {
      await api.setVCSBoardToken(wsId, connection.id, teamToken.trim());
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["vcs", wsId] }),
        qc.invalidateQueries({ queryKey: ["vcs-repositories", wsId, connection.id] }),
      ]);
      toast.success(t(($) => $.vcs.team_account_saved));
      setTeamOpen(false);
      setTeamToken("");
    } catch (e) {
      setTeamError(errorMessage(e, t(($) => $.vcs.team_account_save_failed)));
    } finally {
      setTeamBusy(false);
    }
  }

  async function clearTeamToken() {
    if (teamBusy) return;
    setTeamBusy(true);
    setTeamError("");
    try {
      await api.clearVCSBoardToken(wsId, connection.id);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["vcs", wsId] }),
        qc.invalidateQueries({ queryKey: ["vcs-repositories", wsId, connection.id] }),
      ]);
      toast.success(t(($) => $.vcs.team_account_cleared));
      setTeamOpen(false);
      setTeamToken("");
    } catch (e) {
      setTeamError(errorMessage(e, t(($) => $.vcs.team_account_save_failed)));
    } finally {
      setTeamBusy(false);
    }
  }

  async function unbindTeamAccount() {
    if (teamBusy) return;
    setTeamBusy(true);
    try {
      await api.clearVCSBoardToken(wsId, connection.id);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["vcs", wsId] }),
        qc.invalidateQueries({ queryKey: ["vcs-repositories", wsId, connection.id] }),
      ]);
      toast.success(t(($) => $.vcs.team_account_cleared));
      setTeamUnbindOpen(false);
    } catch (e) {
      toast.error(errorMessage(e, t(($) => $.vcs.team_account_save_failed)));
    } finally {
      setTeamBusy(false);
    }
  }

  // ── 你的账号 ───────────────────────────────────────────────────────────
  const identities = useQuery({
    queryKey: ["code-host-identities", wsId, userID],
    queryFn: () => api.listCodeHostIdentities(wsId),
    enabled: !!userID && !!wsId,
    retry: false,
    networkMode: "always",
  });
  const identity = identities.data?.find((item) => item.connection_id === connection.id)
    ?? identities.data?.find((item) => item.instance_url === connection.instance_url);
  const bound = identity?.bound === true;
  const [bindOpen, setBindOpen] = useState(false);
  const [bindToken, setBindToken] = useState("");
  const [bindBusy, setBindBusy] = useState(false);
  const [bindError, setBindError] = useState("");
  const [unbindOpen, setUnbindOpen] = useState(false);
  const [personalTest, setPersonalTest] = useState<{ ok: boolean; message: string } | null>(null);

  async function refreshIdentities() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["code-host-identities", wsId, userID] }),
      qc.invalidateQueries({ queryKey: ["vcs-repositories", wsId, connection.id] }),
    ]);
  }

  async function bindAccount() {
    if (bindBusy) return;
    if (!bindToken.trim()) {
      setBindError(t(($) => $.vcs.team_token_required_input));
      return;
    }
    setBindBusy(true);
    setBindError("");
    try {
      const login = await api.bindCodeHostIdentity(wsId, connection.id, bindToken.trim());
      await refreshIdentities();
      toast.success(login ? t(($) => $.vcs.connected_as, { login }) : t(($) => $.vcs.your_account_saved));
      setBindOpen(false);
      setBindToken("");
    } catch (e) {
      setBindError(errorMessage(e, t(($) => $.vcs.your_account_save_failed)));
    } finally {
      setBindBusy(false);
    }
  }

  async function unbindAccount() {
    if (bindBusy) return;
    setBindBusy(true);
    try {
      await api.unbindCodeHostIdentity(wsId, connection.id);
      await refreshIdentities();
      toast.success(t(($) => $.vcs.your_account_unbound));
      setUnbindOpen(false);
    } catch (e) {
      toast.error(errorMessage(e, t(($) => $.vcs.your_account_save_failed)));
    } finally {
      setBindBusy(false);
    }
  }

  async function testPersonalAccount() {
    if (testing) return;
    setTesting("personal");
    setPersonalTest(null);
    try {
      const login = await api.testCodeHostIdentity(wsId, connection.id);
      setPersonalTest({
        ok: true,
        message: login ? t(($) => $.vcs.connected_as, { login }) : t(($) => $.resources.connected),
      });
    } catch (error) {
      setPersonalTest({ ok: false, message: errorMessage(error, t(($) => $.resources.test_error)) });
    } finally {
      setTesting(null);
    }
  }

  // ── Webhook ────────────────────────────────────────────────────────────
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [webhookReply, setWebhookReply] = useState<ConnectVCSResponse | null>(null);

  async function rotateWebhook() {
    if (rotating) return;
    setRotating(true);
    try {
      const response = await api.rotateVCSWebhook(wsId, connection.id);
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      setRotateOpen(false);
      setWebhookReply(response);
    } catch (e) {
      toast.error(errorMessage(e, t(($) => $.vcs.toast_rotate_failed)));
    } finally {
      setRotating(false);
    }
  }

  // ── 代码仓列表 ─────────────────────────────────────────────────────────
  const teamRepos = useQuery({
    queryKey: ["vcs-repositories", wsId, connection.id, "team"],
    queryFn: () => api.listVCSRepositories(wsId, connection.id, "team"),
    enabled: teamConfigured,
    retry: false,
  });
  const personalRepos = useQuery({
    queryKey: ["vcs-repositories", wsId, connection.id, "personal", userID],
    queryFn: () => api.listVCSRepositories(wsId, connection.id, "personal"),
    enabled: bound,
    retry: false,
  });

  // ── 断开 ───────────────────────────────────────────────────────────────
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  async function disconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      await api.deleteVCSConnection(wsId, connection.id);
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      toast.success(t(($) => $.vcs.toast_disconnected));
      setDisconnectOpen(false);
      nav.replace(listHref);
    } catch (e) {
      toast.error(errorMessage(e, t(($) => $.vcs.toast_disconnect_failed)));
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <SettingsTab
      title={name}
      scope="workspace"
      breadcrumb={
        <AppLink className="text-muted-foreground hover:underline" href={listHref}>
          {t(($) => $.page.tabs.code)}
        </AppLink>
      }
      actions={
        canManage ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            onClick={() => setDisconnectOpen(true)}
          >
            {t(($) => $.vcs.disconnect)}
          </Button>
        ) : undefined
      }
    >
      {!configured ? (
        <p className="text-caption text-muted-foreground">{t(($) => $.vcs.not_configured)}</p>
      ) : null}

      <SettingsSection
        title={t(($) => $.vcs.access_title)}
        description={t(($) => $.vcs.access_description)}
        anchor="vcs-access"
      >
        <SettingsCard>
          <div className="space-y-4 px-4 py-4">
            <RelayAccessFields
              wsId={wsId}
              service="vcs"
              draft={{ relayId, personal, connectionMode }}
              onChange={(draft) => {
                setRelayId(draft.relayId);
                setPersonal(draft.personal);
                if (draft.connectionMode) setConnectionMode(draft.connectionMode);
              }}
              disabled={!canManage || savingAccess}
              relayDisabled={!canRelay}
              labels={{
                route: t(($) => $.vcs.connection_mode_label),
                identity: t(($) => $.vcs.identity_mode_label),
                personal: t(($) => $.vcs.mode_member),
                fixed: t(($) => $.vcs.mode_fixed),
              }}
            />
            {!canRelay ? (
              <p className="text-caption text-muted-foreground">{t(($) => $.vcs.http_direct_only)}</p>
            ) : null}
            {!personal && !teamConfigured ? (
              <p className="text-caption text-muted-foreground">{t(($) => $.vcs.mode_fixed_requires_team)}</p>
            ) : null}
            {canManage ? (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  onClick={() => void saveAccess()}
                  disabled={savingAccess}
                  aria-busy={savingAccess || undefined}
                >
                  {savingAccess ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
                  {t(($) => $.vcs.access_save)}
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.vcs.accounts_title)}
        description={t(($) => $.vcs.accounts_description)}
        anchor="vcs-accounts"
      >
        <SettingsCard>
          <SettingsRow
            anchor="vcs-team-account"
            label={
              <span className="flex flex-wrap items-center gap-2">
                {t(($) => $.vcs.team_account)}
                <span className="text-caption font-normal text-muted-foreground">
                  {teamConfigured ? t(($) => $.vcs.team_account_configured_label) : t(($) => $.vcs.team_account_empty)}
                </span>
              </span>
            }
            description={
              <span className="block">
                {teamConfigured && connection.board_account_login
                  ? `${t(($) => $.vcs.connected_as, { login: connection.board_account_login })} · `
                  : ""}
                {t(($) => $.vcs.team_account_hint)}
              </span>
            }
          >
            {canManage ? (
              <span className="flex flex-wrap items-center justify-end gap-2">
                {teamConfigured ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={testing === "team"}
                    aria-busy={testing === "team" || undefined}
                    onClick={() => void testTeamAccount()}
                  >
                    {t(($) => $.resources.test_connection)}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setTeamToken("");
                    setTeamError("");
                    setTeamOpen(true);
                  }}
                >
                  {teamConfigured ? t(($) => $.vcs.team_account_replace) : t(($) => $.vcs.team_account_configure)}
                </Button>
                {teamConfigured ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    disabled={teamBusy}
                    onClick={() => setTeamUnbindOpen(true)}
                  >
                    {t(($) => $.vcs.team_account_unbind)}
                  </Button>
                ) : null}
                {teamTest ? (
                  <span
                    role={teamTest.ok ? "status" : "alert"}
                    className={teamTest.ok ? "text-caption text-success" : "text-caption text-destructive"}
                  >
                    {teamTest.message}
                  </span>
                ) : null}
              </span>
            ) : (
              <span className="text-caption text-muted-foreground">{t(($) => $.vcs.team_account_admin_only)}</span>
            )}
          </SettingsRow>

          <SettingsRow
            anchor="vcs-your-account"
            label={
              <span className="flex flex-wrap items-center gap-2">
                {t(($) => $.vcs.your_account)}
                <span className="text-caption font-normal text-muted-foreground">
                  {bound ? t(($) => $.vcs.your_account_bound_label) : t(($) => $.vcs.your_account_empty)}
                </span>
              </span>
            }
            description={
              <span className="block">
                {bound && identity?.login
                  ? `${t(($) => $.vcs.connected_as, { login: identity.login })} · `
                  : ""}
                {t(($) => $.vcs.your_account_hint)}
              </span>
            }
          >
            <span className="flex flex-wrap items-center justify-end gap-2">
              {bound ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={testing === "personal"}
                    aria-busy={testing === "personal" || undefined}
                    onClick={() => void testPersonalAccount()}
                  >
                    {t(($) => $.resources.test_connection)}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setBindToken("");
                      setBindError("");
                      setBindOpen(true);
                    }}
                  >
                    {t(($) => $.vcs.your_account_rebind)}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setUnbindOpen(true)}
                  >
                    {t(($) => $.vcs.your_account_unbind)}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={identities.isError}
                  onClick={() => {
                    setBindToken("");
                    setBindError("");
                    setBindOpen(true);
                  }}
                >
                  {t(($) => $.vcs.your_account_bind)}
                </Button>
              )}
              {personalTest ? (
                <span
                  role={personalTest.ok ? "status" : "alert"}
                  className={personalTest.ok ? "text-caption text-success" : "text-caption text-destructive"}
                >
                  {personalTest.message}
                </span>
              ) : null}
            </span>
          </SettingsRow>
        </SettingsCard>
        {identities.isError ? (
          <p role="alert" className="text-caption text-destructive">
            {t(($) => $.vcs.your_account_unavailable)}
          </p>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.vcs.webhook_title)}
        description={t(($) => $.vcs.webhook_description)}
        anchor="vcs-webhook"
      >
        <SettingsCard>
          <SettingsRow
            anchor="vcs-webhook-url"
            label={t(($) => $.vcs.webhook_url_label)}
            description={<span className="break-all">{connection.webhook_url || connection.webhook_path}</span>}
          >
            {canManage ? (
              <span className="flex items-center justify-end gap-2">
                <SettingsCopyButton
                  variant="outline"
                  value={connection.webhook_url || connection.webhook_path}
                  label={`${t(($) => $.vcs.copy)}: ${t(($) => $.vcs.webhook_url_label)}`}
                />
                <Button size="sm" variant="outline" onClick={() => setRotateOpen(true)}>
                  <RefreshCw className="size-3.5" />
                  {t(($) => $.vcs.regenerate_webhook)}
                </Button>
              </span>
            ) : null}
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.vcs.repositories_title)}
        description={t(($) => $.vcs.repositories_description)}
        anchor="vcs-repositories"
      >
        <div className="space-y-3">
          <RepositoryList
            label={t(($) => $.vcs.repositories_team)}
            configured={teamConfigured}
            missing={t(($) => $.vcs.repositories_team_missing)}
            query={teamRepos}
          />
          <RepositoryList
            label={t(($) => $.vcs.repositories_personal)}
            configured={bound}
            missing={t(($) => $.vcs.repositories_personal_missing)}
            query={personalRepos}
          />
        </div>
      </SettingsSection>

      <Dialog
        open={teamOpen && canManage}
        onOpenChange={(open) => {
          if (!open && !teamBusy) {
            setTeamOpen(false);
            setTeamToken("");
            setTeamError("");
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="break-all">
              {t(($) => $.vcs.team_account_dialog_title, { name })}
            </DialogTitle>
            <DialogDescription>{t(($) => $.vcs.team_account_dialog_description)}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void saveTeamToken();
            }}
          >
            <div className="space-y-1.5">
              <VcsTokenLabel htmlFor="vcs-team-token" />
              <Input
                id="vcs-team-token"
                type="password"
                autoComplete="off"
                placeholder={t(($) => $.vcs.form_token_placeholder)}
                value={teamToken}
                onChange={(e) => setTeamToken(e.target.value)}
                disabled={teamBusy}
              />
              {teamError ? (
                <p role="alert" className="text-body text-destructive">{teamError}</p>
              ) : null}
            </div>
            <DialogFooter>
              {teamConfigured ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={teamBusy}
                  onClick={() => void clearTeamToken()}
                >
                  {t(($) => $.vcs.team_account_clear)}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                disabled={teamBusy}
                onClick={() => setTeamOpen(false)}
              >
                {t(($) => $.vcs.disconnect_confirm_cancel)}
              </Button>
              <Button type="submit" disabled={teamBusy || !teamToken.trim()} aria-busy={teamBusy || undefined}>
                {teamBusy ? t(($) => $.vcs.connecting) : t(($) => $.vcs.access_save)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bindOpen}
        onOpenChange={(open) => {
          if (!open && !bindBusy) {
            setBindOpen(false);
            setBindToken("");
            setBindError("");
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="break-all">
              {t(($) => $.vcs.your_account_dialog_title, { name })}
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void bindAccount();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="vcs-your-token">{t(($) => $.vcs.your_token_label)}</Label>
              <Input
                id="vcs-your-token"
                type="password"
                autoComplete="off"
                value={bindToken}
                onChange={(e) => setBindToken(e.target.value)}
                disabled={bindBusy}
              />
              <p className="text-caption text-muted-foreground">{t(($) => $.vcs.your_account_token_hint)}</p>
              {bindError ? (
                <p role="alert" className="text-body text-destructive">{bindError}</p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={bindBusy}
                onClick={() => setBindOpen(false)}
              >
                {t(($) => $.vcs.disconnect_confirm_cancel)}
              </Button>
              <Button type="submit" disabled={bindBusy || !bindToken.trim()} aria-busy={bindBusy || undefined}>
                {bindBusy ? t(($) => $.vcs.connecting) : t(($) => $.vcs.access_save)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={teamUnbindOpen && canManage}
        onOpenChange={(open) => {
          if (!open && !teamBusy) setTeamUnbindOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vcs.team_account_unbind_title)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.vcs.team_account_unbind_description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={teamBusy}>{t(($) => $.vcs.disconnect_confirm_cancel)}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={teamBusy} onClick={() => void unbindTeamAccount()}>
              {t(($) => $.vcs.team_account_unbind_confirm)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={unbindOpen}
        onOpenChange={(open) => {
          if (!open && !bindBusy) setUnbindOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vcs.your_account_unbind_title)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.vcs.your_account_unbind_description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bindBusy}>{t(($) => $.vcs.disconnect_confirm_cancel)}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={bindBusy} onClick={() => void unbindAccount()}>
              {t(($) => $.vcs.your_account_unbind_confirm)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={rotateOpen}
        onOpenChange={(open) => {
          if (!open && !rotating) setRotateOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vcs.rotate_confirm_title)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.vcs.rotate_confirm_description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rotating}>{t(($) => $.vcs.rotate_confirm_cancel)}</AlertDialogCancel>
            <AlertDialogAction onClick={(event) => { event.preventDefault(); void rotateWebhook(); }} disabled={rotating}>
              {rotating ? t(($) => $.vcs.rotating) : t(($) => $.vcs.rotate_confirm_action)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={!!webhookReply}
        onOpenChange={(open) => {
          if (!open) setWebhookReply(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(($) => $.vcs.webhook_setup_title)}</DialogTitle>
            <DialogDescription>{t(($) => $.vcs.webhook_setup_description)}</DialogDescription>
          </DialogHeader>
          {webhookReply ? (
            <div className="space-y-3">
              <CopyField
                id="vcs-detail-webhook-url"
                label={t(($) => $.vcs.webhook_url_label)}
                value={webhookReply.webhook_url || webhookReply.webhook_path}
                copyLabel={t(($) => $.vcs.copy)}
              />
              <CopyField
                id="vcs-detail-webhook-secret"
                label={t(($) => $.vcs.webhook_secret_label)}
                value={webhookReply.webhook_secret}
                copyLabel={t(($) => $.vcs.copy)}
                mono
              />
              <p className="text-caption text-warning">{t(($) => $.vcs.webhook_secret_warning)}</p>
            </div>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setWebhookReply(null)}>{t(($) => $.vcs.webhook_done)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={disconnectOpen}
        onOpenChange={(open) => {
          if (!open && !disconnecting) setDisconnectOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vcs.disconnect_confirm_title)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.vcs.disconnect_confirm_description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnecting}>{t(($) => $.vcs.disconnect_confirm_cancel)}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={(event) => { event.preventDefault(); void disconnect(); }} disabled={disconnecting}>
              {disconnecting ? t(($) => $.vcs.disconnecting) : t(($) => $.vcs.disconnect_confirm_action)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </SettingsTab>
  );
}

function RepositoryList({
  label,
  configured,
  missing,
  query,
}: {
  label: string;
  configured: boolean;
  missing: string;
  query: {
    data?: VCSRepository[];
    isLoading: boolean;
    isError: boolean;
    isFetching: boolean;
    error: unknown;
    refetch: () => Promise<unknown>;
  };
}) {
  const { t } = useT("settings");
  return (
    <SettingsCard>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <div className="text-body font-medium">{label}</div>
        </div>
        {configured ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={query.isFetching}
            aria-busy={query.isFetching || undefined}
            onClick={() => void query.refetch()}
          >
            {t(($) => $.vcs.repositories_refresh)}
          </Button>
        ) : null}
      </div>
      {!configured ? (
        <p className="border-t border-surface-border px-4 py-3 text-caption text-muted-foreground">{missing}</p>
      ) : query.isLoading ? (
        <p role="status" className="flex items-center gap-2 border-t border-surface-border px-4 py-3 text-caption text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          {t(($) => $.vcs.repositories_loading)}
        </p>
      ) : query.isError ? (
        <p role="alert" className="border-t border-surface-border px-4 py-3 text-caption text-destructive">
          {t(($) => $.vcs.repositories_error)}
          {query.error instanceof Error && query.error.message ? `: ${query.error.message}` : ""}
        </p>
      ) : (query.data ?? []).length === 0 ? (
        <p className="border-t border-surface-border px-4 py-3 text-caption text-muted-foreground">
          {t(($) => $.vcs.repositories_empty)}
        </p>
      ) : (
        <ul className="divide-y divide-surface-border border-t border-surface-border">
          {(query.data ?? []).map((repo) => (
            <li key={repo.path_with_namespace} className="px-4 py-2.5 text-body break-all">
              {repo.web_url ? (
                <a
                  href={repo.web_url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {repo.path_with_namespace}
                </a>
              ) : repo.path_with_namespace}
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

function CopyField({
  id,
  label,
  value,
  copyLabel,
  mono,
}: {
  id: string;
  label: string;
  value: string;
  copyLabel: string;
  mono?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-caption">
        {label}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          readOnly
          value={value}
          className={mono ? "min-w-0 font-mono text-caption" : "min-w-0 text-caption"}
        />
        <SettingsCopyButton variant="outline" value={value} label={`${copyLabel}: ${label}`} />
      </div>
    </div>
  );
}
