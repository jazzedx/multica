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
  DialogTrigger,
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
import { api } from "@multica/core/api";
import type { ConnectVCSResponse, VCSConnection, VCSProvider } from "@multica/core/types";
import { useT } from "../../i18n";
import { SettingsRow } from "./settings-layout";
import { AccessSettingsDialog, RelayAccessFields, AccessSummary, directAccess, useValidateRelay } from "./relay-access";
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
  const personal = provider === "gitlab" && access.personal;
  const [connecting, setConnecting] = useState(false);
  const [webhook, setWebhook] = useState<ConnectVCSResponse | null>(null);
  const [rotateTarget, setRotateTarget] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function handleConnect() {
    if (!canManage || connecting || !instanceUrl.trim() || (!personal && !token.trim())) return;
    setConnecting(true);
    try {
      if (provider === "gitlab") await validateRelay(access.relayId);
      const resp = await api.connectVCS(wsId, {
        provider,
        instance_url: instanceUrl.trim(),
        ...(!personal ? { access_token: token.trim() } : {}),
        ...(provider === "gitlab" && access.relayId ? { relay_id: access.relayId, auth_mode: personal ? "personal" : "fixed" } : {}),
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
      {connections.map((c) => (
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
              {c.provider === "gitlab" && <AccessSummary wsId={wsId} service="gitlab" relayId={c.relay_id} personal={c.auth_mode === "personal"} unknown={!!c.auth_mode && !["fixed", "personal"].includes(c.auth_mode)} />}
            </span>
          }
        >
          <div className="flex items-center gap-1">
            {c.provider === "gitlab" && c.relay_id && (
              <SettingsCopyButton value={c.id} label={t(($) => $.relays.copy_resource_id, { name: c.instance_url })} />
            )}
            {c.provider === "gitlab" && c.relay_id && (
              <Dialog>
                <DialogTrigger render={<Button size="sm" variant="outline" />}>
                  {t(($) => $.relays.browse_projects)}
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{t(($) => $.relays.browse_projects)}</DialogTitle>
                    <DialogDescription>{c.instance_url}</DialogDescription>
                  </DialogHeader>
                  <GitLabProjectList wsId={wsId} connection={c} />
                </DialogContent>
              </Dialog>
            )}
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
                  {c.provider === "gitlab" && (!c.auth_mode || ["fixed", "personal"].includes(c.auth_mode)) && <DropdownMenuItem onClick={() => setEditTarget(c)}>{t(($) => $.relays.edit)}</DropdownMenuItem>}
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
      ))}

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

      {editTarget && canManage && <AccessSettingsDialog wsId={wsId} service="gitlab" name={editTarget.instance_url}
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
            <DialogDescription>{t(($) => $.vcs.page_description)}</DialogDescription>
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
            {provider === "gitlab" && <RelayAccessFields wsId={wsId} service="gitlab" draft={access} onChange={setAccess} disabled={connecting} />}
            {!personal && <div className="space-y-1.5">
              <Label htmlFor="vcs-token">{t(($) => $.vcs.form_token_label)}</Label>
              <Input
                id="vcs-token"
                type="password"
                autoComplete="off"
                placeholder={t(($) => $.vcs.form_token_placeholder)}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                disabled={connecting}
              />
              <p className="text-caption text-muted-foreground">{t(($) => $.vcs.form_token_hint)}</p>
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

function GitLabProjectList({ wsId, connection }: { wsId: string; connection: VCSConnection }) {
  const { t } = useT("settings");
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const projects = useQuery({
    queryKey: ["vcs", wsId, "projects", connection.id, connection.auth_mode, connection.relay_id, query],
    queryFn: () => api.listGitLabProjects(wsId, connection.id, query),
    gcTime: 0,
    retry: false,
  });
  return (
    <>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(draft.trim());
        }}
      >
        <Input
          aria-label={t(($) => $.relays.search_projects)}
          placeholder={t(($) => $.relays.search_projects)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="outline">{t(($) => $.relays.search_projects)}</Button>
      </form>
      {projects.isPending ? <p role="status">{t(($) => $.repositories.github_loading)}</p> : projects.isError ? (
        <div role="alert" className="flex items-center justify-between gap-2">
          {t(($) => $.relays.projects_failed)}
          <Button variant="outline" onClick={() => void projects.refetch()}>{t(($) => $.relays.retry)}</Button>
        </div>
      ) : projects.data.length ? (
        <ul className="max-h-72 divide-y overflow-y-auto text-body">
          {projects.data.map((project) => <li className="break-all py-2" key={project.id}>{project.path_with_namespace}</li>)}
        </ul>
      ) : <p role="status">{t(($) => $.relays.no_projects)}</p>}
    </>
  );
}
