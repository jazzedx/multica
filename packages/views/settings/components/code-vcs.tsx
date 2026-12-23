"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronRight, FolderGit2, GitBranch } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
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
import { useWorkspaceId } from "@multica/core/hooks";
import { vcsConnectionsOptions } from "@multica/core/vcs";
import { api } from "@multica/core/api";
import type { ConnectVCSResponse, VCSProvider } from "@multica/core/types";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { SettingsRow } from "./settings-layout";
import { SettingsCopyButton } from "./settings-copy-button";
import { HostMark, HostStatus } from "./code-host";
import { settingsHref } from "./settings-navigation";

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
 * Code page's "Code hosting" card. Each connected instance opens its own
 * detail page (access settings, accounts, webhook, repository list); the last
 * row connects another.
 */
export function VCSConnectionRows() {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const nav = useNavigation();

  const { data } = useQuery(vcsConnectionsOptions(wsId));
  const connections = data?.connections ?? [];
  const configured = data?.configured === true;
  const canManage = data?.can_manage === true;

  const [connectOpen, setConnectOpen] = useState(false);
  const [provider, setProvider] = useState<VCSProvider>("forgejo");
  const [instanceUrl, setInstanceUrl] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [webhook, setWebhook] = useState<ConnectVCSResponse | null>(null);

  async function handleConnect() {
    if (!canManage || connecting || !instanceUrl.trim()) return;
    setConnecting(true);
    try {
      const resp = await api.connectVCS(wsId, {
        provider,
        instance_url: instanceUrl.trim(),
        auth_mode: "personal",
        connection_mode: "adaptive",
      });
      await qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      setInstanceUrl("");
      setConnectOpen(false);
      setWebhook(resp);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.vcs.toast_connect_failed));
    } finally {
      setConnecting(false);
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
        <AppLink
          key={c.id}
          href={settingsHref(nav.pathname, nav.searchParams, "code", { connection: c.id })}
          className="flex min-h-16 items-center gap-3 px-4 py-3.5 transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
        >
          <HostMark>
            <GitBranch className="size-4" />
          </HostMark>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-body font-medium">
              <span className="break-all">
                {`${PROVIDER_LABELS[c.provider] ?? c.provider} · ${c.instance_url}`}
              </span>
              <HostStatus tone="success" label={t(($) => $.integrations.status_connected)} />
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption text-muted-foreground">
              <span>{c.auth_mode === "fixed" ? t(($) => $.vcs.mode_fixed) : t(($) => $.vcs.mode_member)}</span>
              <span aria-hidden="true">·</span>
              <span>{c.board_token_set ? t(($) => $.vcs.team_account_configured_label) : t(($) => $.vcs.team_account_empty)}</span>
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </AppLink>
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
                  <HostStatus tone="muted" label={t(($) => $.integrations.status_not_connected)} />
                ) : null}
              </span>
            </span>
          }
          description={connectDetail ? <span className="block pl-12">{connectDetail}</span> : undefined}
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

      <Dialog
        open={connectOpen && canManage}
        onOpenChange={(open) => {
          if (!open && !connecting) setConnectOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(($) => $.vcs.connect_title)}</DialogTitle>
            <DialogDescription>{t(($) => $.vcs.connect_mode_hint)}</DialogDescription>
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
                onValueChange={(v) => setProvider(v as VCSProvider)}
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
                disabled={connecting || !instanceUrl.trim()}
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
