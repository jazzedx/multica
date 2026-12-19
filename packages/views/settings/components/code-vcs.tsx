"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FolderGit2, GitBranch, MoreHorizontal, RefreshCw, Unplug } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { SettingsCopyButton } from "./settings-copy-button";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useWorkspaceId } from "@multica/core/hooks";
import { vcsConnectionsOptions } from "@multica/core/vcs";
import { api, ApiError } from "@multica/core/api";
import type { ConnectVCSResponse, VCSConnection, VCSProvider } from "@multica/core/types";
import { useT } from "../../i18n";
import { SettingsRow } from "./settings-layout";
import { AccessSettingsDialog, RelayAccessFields, AccessSummary, directAccess, useValidateRelay, VcsTokenLabel } from "./relay-access";
import { HostMark, HostStatus } from "./code-host";

const PROVIDERS: VCSProvider[] = ["forgejo", "gitea", "gitlab"];
const PROVIDER_LABELS: Record<VCSProvider, string> = {
  forgejo: "Forgejo",
  gitea: "Gitea",
  gitlab: "GitLab",
};
const PROVIDER_OPTIONS = PROVIDERS.map((p) => ({
  value: p,
  label: PROVIDER_LABELS[p],
}));

/**
 * Self-hosted Forgejo / Gitea / GitLab connections, rendered as rows of the
 * Code page's "Code hosting" card: one row per connected instance, then a row
 * to connect another. Connecting and rotating both end on the one-time webhook
 * secret, shown in a dialog the user has to dismiss.
 */
export function VCSConnectionRows() {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const qc = useQueryClient();

  const { data } = useQuery(vcsConnectionsOptions(wsId));
  const connections = data?.connections ?? [];
  const configured = data?.configured === true;
  const canManage = data?.can_manage === true;

  const [connectOpen, setConnectOpen] = useState(false);
  const [provider, setProvider] = useState<VCSProvider>("forgejo");
  const [instanceUrl, setInstanceUrl] = useState("");
  const [token, setToken] = useState("");
  const [access, setAccess] = useState(directAccess);
  const [editTarget, setEditTarget] = useState<VCSConnection | null>(null);
  const validateRelay = useValidateRelay(wsId);
  const personal = access.personal;
  const [connecting, setConnecting] = useState(false);
  const [webhook, setWebhook] = useState<ConnectVCSResponse | null>(null);
  const [rotateTarget, setRotateTarget] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // The board service token: one fixed credential the repository and board
  // reads act as, so empty boards stop depending on every member binding one.
  const [boardTarget, setBoardTarget] = useState<VCSConnection | null>(null);
  const [boardToken, setBoardToken] = useState("");
  const [boardSaving, setBoardSaving] = useState(false);
  const [boardError, setBoardError] = useState("");
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  // Re-checks a stored connection with the credential it actually uses, so a
  // rotated token reads differently from an unreachable instance.
  async function testConnection(conn: VCSConnection) {
    if (testing) return;
    setTesting(conn.id);
    setTestResults((current) => {
      const next = { ...current };
      delete next[conn.id];
      return next;
    });
    try {
      const login = await api.testVCSConnection(wsId, conn.id);
      setTestResults((current) => ({
        ...current,
        [conn.id]: {
          ok: true,
          message: login
            ? t(($) => $.vcs.connected_as, { login })
            : t(($) => $.resources.connected),
        },
      }));
    } catch (error) {
      setTestResults((current) => ({
        ...current,
        [conn.id]: {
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

  async function handleConnect() {
    if (!canManage || connecting || !instanceUrl.trim() || (!personal && !token.trim())) return;
    setConnecting(true);
    try {
      await validateRelay(access.relayId);
      const resp = await api.connectVCS(wsId, {
        provider,
        instance_url: instanceUrl.trim(),
        auth_mode: personal ? "personal" : "fixed",
        ...(!personal ? { access_token: token.trim() } : {}),
        ...(access.relayId ? { relay_id: access.relayId } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      setInstanceUrl("");
      setToken("");
      setAccess(directAccess);
      setConnectOpen(false);
      setWebhook(resp);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.vcs.toast_connect_failed));
    } finally {
      setConnecting(false);
    }
  }

  async function handleRotateWebhook() {
    if (!rotateTarget || rotating) return;
    setRotating(true);
    try {
      const resp = await api.rotateVCSWebhook(wsId, rotateTarget);
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      setRotateTarget(null);
      setWebhook(resp);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.vcs.toast_rotate_failed));
    } finally {
      setRotating(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.deleteVCSConnection(wsId, deleteTarget);
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      toast.success(t(($) => $.vcs.toast_disconnected));
      setDeleteTarget(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.vcs.toast_disconnect_failed));
    } finally {
      setDeleting(false);
    }
  }

  async function handleSaveBoardToken() {
    if (!boardTarget || boardSaving) return;
    if (!boardToken.trim()) {
      setBoardError(t(($) => $.vcs.board_token_required));
      return;
    }
    setBoardSaving(true);
    setBoardError("");
    try {
      await api.setVCSBoardToken(wsId, boardTarget.id, boardToken.trim());
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      toast.success(t(($) => $.vcs.board_token_saved));
      setBoardTarget(null);
      setBoardToken("");
    } catch (e) {
      setBoardError(e instanceof Error ? e.message : t(($) => $.vcs.board_token_save_failed));
    } finally {
      setBoardSaving(false);
    }
  }

  async function handleClearBoardToken() {
    if (!boardTarget || boardSaving) return;
    setBoardSaving(true);
    setBoardError("");
    try {
      await api.clearVCSBoardToken(wsId, boardTarget.id);
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      toast.success(t(($) => $.vcs.board_token_cleared));
      setBoardTarget(null);
      setBoardToken("");
    } catch (e) {
      setBoardError(e instanceof Error ? e.message : t(($) => $.vcs.board_token_save_failed));
    } finally {
      setBoardSaving(false);
    }
  }

  const connectDetail = !canManage
    ? connections.length === 0
      ? t(($) => $.vcs.contact_admin)
      : undefined
    : !configured
      ? (
          <>
            {t(($) => $.vcs.not_configured)}{" "}
            <code className="rounded-xs bg-muted px-1 py-0.5 text-micro">
              MULTICA_VCS_SECRET_KEY
            </code>
          </>
        )
      : t(($) => $.vcs.hosts_hint);

  return (
    <>
      {connections.map((c) => {
        const testResult = testResults[c.id];
        return (
        <SettingsRow
          key={c.id}
          label={
            <span className="flex min-w-0 items-center gap-3">
              <HostMark>
                <GitBranch className="size-4" />
              </HostMark>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                <span className="break-all">
                  {`${PROVIDER_LABELS[c.provider] ?? c.provider} · ${c.instance_url}`}
                </span>
                <HostStatus tone="success" label={t(($) => $.integrations.status_connected)} />
              </span>
            </span>
          }
          description={
            <span className="block break-all pl-12">
              {c.account_login && t(($) => $.vcs.connected_as, { login: c.account_login })}
              <AccessSummary wsId={wsId} service="vcs" canManage={canManage} relayId={c.relay_id} personal={c.auth_mode === "personal"} unknown={!!c.auth_mode && !["fixed", "personal"].includes(c.auth_mode)} />
              <span className="block text-caption text-muted-foreground">
                {c.board_token_set
                  ? t(($) => $.vcs.board_token_state_set)
                  : t(($) => $.vcs.board_token_state_unset)}
              </span>
            </span>
          }
        >
          <div className="flex items-center gap-1">
            {canManage ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={testing === c.id}
                aria-busy={testing === c.id || undefined}
                onClick={() => void testConnection(c)}
              >
                {t(($) => $.resources.test_connection)}
              </Button>
            ) : null}
            {testResult ? (
              <span
                role={testResult.ok ? "status" : "alert"}
                className={
                  testResult.ok
                    ? "text-caption text-success"
                    : "text-caption text-destructive"
                }
              >
                {testResult.message}
              </span>
            ) : null}
            {canManage ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <IconButton
                      variant="ghost"
                      size="icon-sm"
                      label={t(($) => $.vcs.connection_actions, { url: c.instance_url })}
                    />
                  }
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto">
                  {(!c.auth_mode || ["fixed", "personal"].includes(c.auth_mode)) && <DropdownMenuItem onClick={() => setEditTarget(c)}>{t(($) => $.relays.edit)}</DropdownMenuItem>}
                  <DropdownMenuItem
                    onClick={() => {
                      setBoardTarget(c);
                      setBoardToken("");
                      setBoardError("");
                    }}
                  >
                    {t(($) => $.vcs.board_token_action)}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setRotateTarget(c.id)}>
                    <RefreshCw />
                    {t(($) => $.vcs.regenerate_webhook)}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(c.id)}>
                    <Unplug />
                    {t(($) => $.vcs.disconnect)}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </SettingsRow>
        );
      })}

      {canManage || connections.length === 0 ? (
        <SettingsRow
          anchor="vcs"
          label={
            <span className="flex min-w-0 items-center gap-3">
              <HostMark>
                <FolderGit2 className="size-4" />
              </HostMark>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                {t(($) => $.vcs.section_title)}
                {connections.length === 0 ? (
                  <HostStatus
                    tone="muted"
                    label={t(($) => $.integrations.status_not_connected)}
                  />
                ) : null}
              </span>
            </span>
          }
          description={
            connectDetail ? <span className="block pl-12">{connectDetail}</span> : undefined
          }
        >
          {canManage ? (
            <Button
              variant="outline"
              size="sm"
              disabled={!configured}
              onClick={() => setConnectOpen(true)}
            >
              {connections.length === 0
                ? t(($) => $.vcs.connect)
                : t(($) => $.vcs.connect_another)}
            </Button>
          ) : null}
        </SettingsRow>
      ) : null}

      {editTarget && canManage && <AccessSettingsDialog wsId={wsId} service="vcs" name={editTarget.instance_url}
        initial={{ relayId: editTarget.relay_id ?? null, personal: editTarget.auth_mode === "personal" }}
        onClose={() => setEditTarget(null)} onSave={async (draft, newToken) => {
          await api.updateVCSRouting(wsId, editTarget.id, { relay_id: draft.relayId, auth_mode: draft.personal ? "personal" : "fixed", ...(newToken ? { access_token: newToken } : {}) });
          await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
        }} />}
      <Dialog
        open={connectOpen && canManage}
        onOpenChange={(open) => {
          if (!open && !connecting) setConnectOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(($) => $.vcs.connect_title)}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleConnect();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="vcs-provider">{t(($) => $.vcs.form_provider_label)}</Label>
              <Select
                items={PROVIDER_OPTIONS}
                value={provider}
                onValueChange={(v) => { setProvider(v as VCSProvider); setAccess(directAccess); }}
              >
                <SelectTrigger id="vcs-provider" className="w-full" disabled={connecting}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROVIDERS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {PROVIDER_LABELS[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vcs-url">{t(($) => $.vcs.form_instance_url_label)}</Label>
              <Input
                id="vcs-url"
                placeholder="https://forgejo.example.com"
                value={instanceUrl}
                onChange={(e) => setInstanceUrl(e.target.value)}
                disabled={connecting}
              />
            </div>
            <RelayAccessFields wsId={wsId} service="vcs" draft={access} onChange={setAccess} disabled={connecting} />
            {!personal && <div className="space-y-1.5">
              <VcsTokenLabel htmlFor="vcs-token" />
              <Input
                id="vcs-token"
                type="password"
                autoComplete="off"
                placeholder={t(($) => $.vcs.form_token_placeholder)}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                disabled={connecting}
              />
            </div>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setConnectOpen(false)}
                disabled={connecting}
              >
                {t(($) => $.vcs.disconnect_confirm_cancel)}
              </Button>
              <Button
                type="submit"
                disabled={connecting || !instanceUrl.trim() || (!personal && !token.trim())}
                aria-busy={connecting || undefined}
              >
                {connecting ? t(($) => $.vcs.connecting) : t(($) => $.vcs.connect)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!boardTarget && canManage}
        onOpenChange={(open) => {
          if (!open && !boardSaving) {
            setBoardTarget(null);
            setBoardToken("");
            setBoardError("");
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="break-all">
              {t(($) => $.vcs.board_token_action)}
              {boardTarget ? ` · ${boardTarget.instance_url}` : ""}
            </DialogTitle>
            <DialogDescription>{t(($) => $.vcs.board_token_description)}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSaveBoardToken();
            }}
          >
            <div className="space-y-1.5">
              <VcsTokenLabel htmlFor="vcs-board-token" />
              <Input
                id="vcs-board-token"
                type="password"
                autoComplete="off"
                placeholder={t(($) => $.vcs.form_token_placeholder)}
                value={boardToken}
                onChange={(e) => setBoardToken(e.target.value)}
                disabled={boardSaving}
              />
              {boardTarget?.board_token_set ? (
                <p className="text-caption text-muted-foreground">
                  {boardTarget.board_account_login
                    ? t(($) => $.vcs.board_token_configured_as, { login: boardTarget.board_account_login })
                    : t(($) => $.vcs.board_token_configured)}
                </p>
              ) : null}
            </div>
            {boardError && (
              <p role="alert" className="text-body text-destructive">
                {boardError}
              </p>
            )}
            <DialogFooter>
              {boardTarget?.board_token_set ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={boardSaving}
                  onClick={() => void handleClearBoardToken()}
                >
                  {t(($) => $.vcs.board_token_clear)}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                disabled={boardSaving}
                onClick={() => setBoardTarget(null)}
              >
                {t(($) => $.vcs.disconnect_confirm_cancel)}
              </Button>
              <Button type="submit" disabled={boardSaving || !boardToken.trim()} aria-busy={boardSaving || undefined}>
                {boardSaving ? t(($) => $.vcs.connecting) : t(($) => $.vcs.board_token_save)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!webhook}
        onOpenChange={(open) => {
          if (!open) setWebhook(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(($) => $.vcs.webhook_setup_title)}</DialogTitle>
            <DialogDescription>{t(($) => $.vcs.webhook_setup_description)}</DialogDescription>
          </DialogHeader>
          {webhook ? (
            <div className="space-y-3">
              <CopyField
                id="vcs-webhook-url"
                label={t(($) => $.vcs.webhook_url_label)}
                value={webhook.webhook_url || webhook.webhook_path}
                copyLabel={t(($) => $.vcs.copy)}
              />
              <CopyField
                id="vcs-webhook-secret"
                label={t(($) => $.vcs.webhook_secret_label)}
                value={webhook.webhook_secret}
                copyLabel={t(($) => $.vcs.copy)}
                mono
              />
              <p className="text-caption text-warning">{t(($) => $.vcs.webhook_secret_warning)}</p>
            </div>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setWebhook(null)}>{t(($) => $.vcs.webhook_done)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!rotateTarget}
        onOpenChange={(v) => {
          if (!v && !rotating) setRotateTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vcs.rotate_confirm_title)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.vcs.rotate_confirm_description)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rotating}>
              {t(($) => $.vcs.rotate_confirm_cancel)}
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleRotateWebhook} disabled={rotating}>
              {rotating ? t(($) => $.vcs.rotating) : t(($) => $.vcs.rotate_confirm_action)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(v) => {
          if (!v && !deleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.vcs.disconnect_confirm_title)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.vcs.disconnect_confirm_description)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>
              {t(($) => $.vcs.disconnect_confirm_cancel)}
            </AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting ? t(($) => $.vcs.disconnecting) : t(($) => $.vcs.disconnect_confirm_action)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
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
