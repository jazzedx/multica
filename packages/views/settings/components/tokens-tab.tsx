"use client";

import { useEffect, useState, useCallback, type ReactNode } from "react";
import { Trash2, Info } from "@multica/ui/icons";
import { CopyCheckIcon } from "@multica/ui/components/common/copy-check-icon";
import { Tooltip, TooltipTrigger, TooltipContent } from "@multica/ui/components/ui/tooltip";
import type { DaemonCredential, PersonalAccessToken } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import { Alert, AlertDescription } from "@multica/ui/components/ui/alert";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent } from "@multica/ui/components/ui/card";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@multica/ui/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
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
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { copyText } from "@multica/ui/lib/clipboard";
import { toast } from "sonner";
import { api } from "@multica/core/api";
import { useLocale, useT } from "../../i18n";
import { SettingsSection, SettingsTab } from "./settings-layout";

const EXPIRY_KEYS = ["30", "90", "365", "never"] as const;

type RevokeTarget =
  | { kind: "token"; token: PersonalAccessToken }
  | { kind: "daemon"; credential: DaemonCredential };

function isManualToken(token: PersonalAccessToken) {
  return (token.source ?? "manual") === "manual";
}

export function TokensTab() {
  const { t } = useT("settings");
  const locale = useLocale();
  const expiryItems = EXPIRY_KEYS.map((value) => ({
    value,
    label: t(($) => $.tokens.expiry[value]),
  }));
  const [tokens, setTokens] = useState<PersonalAccessToken[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [tokenExpiry, setTokenExpiry] = useState("90");
  const [tokenCreating, setTokenCreating] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [commandCopied, setCommandCopied] = useState(false);
  const [storedConfirmed, setStoredConfirmed] = useState(false);
  const [daemonCredentials, setDaemonCredentials] = useState<DaemonCredential[]>([]);
  const [tokenRevoking, setTokenRevoking] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<RevokeTarget | null>(null);
  const [tokensLoading, setTokensLoading] = useState(true);
  const [tokensLoadFailed, setTokensLoadFailed] = useState(false);

  const loadTokens = useCallback(async () => {
    try {
      const [list, credentials] = await Promise.all([
        api.listPersonalAccessTokens(),
        api.listDaemonCredentials().catch(() => [] as DaemonCredential[]),
      ]);
      setTokens(list);
      setDaemonCredentials(credentials);
      setTokensLoadFailed(false);
    } catch (e) {
      setTokensLoadFailed(true);
      toast.error(e instanceof Error ? e.message : t(($) => $.tokens.toast_load_failed));
    } finally {
      setTokensLoading(false);
    }
  }, [t]);

  useEffect(() => { loadTokens(); }, [loadTokens]);

  const handleCreateToken = async () => {
    setTokenCreating(true);
    try {
      const expiresInDays = tokenExpiry === "never" ? undefined : Number(tokenExpiry);
      const result = await api.createPersonalAccessToken({ name: tokenName, expires_in_days: expiresInDays });
      setNewToken(result.token);
      setTokenName("");
      setTokenExpiry("90");
      await loadTokens();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.tokens.toast_create_failed));
    } finally {
      setTokenCreating(false);
    }
  };

  const handleRevoke = async (target: RevokeTarget) => {
    const id = target.kind === "token" ? target.token.id : target.credential.id;
    setTokenRevoking(id);
    try {
      if (target.kind === "token") {
        await api.revokePersonalAccessToken(id);
      } else {
        await api.revokeDaemonCredential(id);
      }
      await loadTokens();
      toast.success(
        target.kind === "token"
          ? t(($) => $.tokens.toast_revoked)
          : t(($) => $.tokens.toast_daemon_revoked),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.tokens.toast_revoke_failed));
    } finally {
      setTokenRevoking(null);
    }
  };

  const manualTokens = tokens.filter(isManualToken);
  const autoTokens = tokens.filter((token) => !isManualToken(token));

  const formatDate = (value: string) => new Date(value).toLocaleDateString(locale);
  const lastUsedLabel = (value: string | null) =>
    value
      ? t(($) => $.tokens.last_used_with_date, { date: formatDate(value) })
      : t(($) => $.tokens.last_used_never);

  const daemonName = (credential: DaemonCredential) => {
    const device = credential.device_name || t(($) => $.tokens.daemon_unknown_device);
    return credential.profile
      ? t(($) => $.tokens.daemon_name_with_profile, { device, profile: credential.profile })
      : device;
  };

  const tokenMetadata = (token: PersonalAccessToken) => (
    <>
      {t(($) => $.tokens.metadata_prefix, {
        prefix: token.token_prefix,
        created: formatDate(token.created_at),
        lastUsed: lastUsedLabel(token.last_used_at),
      })}
      {token.expires_at && t(($) => $.tokens.expires_with_date, { date: formatDate(token.expires_at) })}
    </>
  );

  const renderRow = (row: {
    id: string;
    name: string;
    badge?: string;
    metadata: ReactNode;
    target: RevokeTarget;
  }) => (
    <Card key={row.id}>
      <CardContent className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-body font-medium truncate">{row.name}</span>
            {row.badge && <Badge variant="secondary" className="shrink-0">{row.badge}</Badge>}
          </div>
          <div className="text-caption text-muted-foreground">{row.metadata}</div>
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setRevokeTarget(row.target)}
                disabled={tokenRevoking === row.id}
                aria-label={t(($) => $.tokens.revoke_aria, { name: row.name })}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            }
          />
          <TooltipContent>{t(($) => $.tokens.revoke_tooltip)}</TooltipContent>
        </Tooltip>
      </CardContent>
    </Card>
  );

  const skeletonRows = (
    <div className="space-y-2">
      {Array.from({ length: 2 }).map((_, i) => (
        <Card key={i}>
          <CardContent className="flex items-center gap-3">
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-48" />
            </div>
            <Skeleton className="h-8 w-8 rounded-xs" />
          </CardContent>
        </Card>
      ))}
    </div>
  );

  const emptyCard = (text: string) => (
    <Card>
      <CardContent>
        <p className="text-caption text-muted-foreground">{text}</p>
      </CardContent>
    </Card>
  );

  const revokeDialog = (() => {
    if (!revokeTarget) return null;
    if (revokeTarget.kind === "daemon") {
      return {
        title: t(($) => $.tokens.revoke_daemon_title),
        description: t(($) => $.tokens.revoke_daemon_description, { device: daemonName(revokeTarget.credential) }),
        confirm: t(($) => $.tokens.revoke_daemon_confirm),
      };
    }
    const { token } = revokeTarget;
    return {
      title: t(($) => $.tokens.revoke_dialog.title),
      description:
        token.source === "cli"
          ? t(($) => $.tokens.revoke_cli_description, { name: token.name })
          : token.source === "desktop"
            ? t(($) => $.tokens.revoke_desktop_description)
            : t(($) => $.tokens.revoke_dialog.description),
      confirm: t(($) => $.tokens.revoke_dialog.confirm),
    };
  })();

  const handleCopyToken = async () => {
    if (!newToken) return;
    if (await copyText(newToken)) {
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 2000);
    }
  };

  const handleCopyCommand = async () => {
    if (!newToken) return;
    if (await copyText(`multica login --token ${newToken}`)) {
      setCommandCopied(true);
      setTimeout(() => setCommandCopied(false), 2000);
    }
  };

  const closeCreatedDialog = () => {
    setNewToken(null);
    setTokenCopied(false);
    setCommandCopied(false);
    setStoredConfirmed(false);
  };

  return (
    <SettingsTab title={t(($) => $.tokens.title)} description={t(($) => $.tokens.purpose)} scope="account">
      <SettingsSection
        title={t(($) => $.tokens.manual_section_title)}
        description={t(($) => $.tokens.security_note)}
      >
        <details className="text-caption text-muted-foreground">
          <summary className="cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-ring">
            {t(($) => $.tokens.usage_help)}
          </summary>
          <p className="mt-1">{t(($) => $.tokens.description)}</p>
        </details>
        <Card>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-[1fr_120px_auto]">
              <Input
                type="text"
                name="token-name"
                autoComplete="off"
                aria-label={t(($) => $.tokens.name_placeholder)}
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder={t(($) => $.tokens.name_placeholder)}
              />
              <Select
                items={expiryItems}
                value={tokenExpiry}
                onValueChange={(v) => { if (v) setTokenExpiry(v); }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t(($) => $.tokens.title)}
                ><SelectValue /></SelectTrigger>
                <SelectContent>
                  {expiryItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button onClick={handleCreateToken} disabled={tokenCreating || !tokenName.trim()}>
                {tokenCreating ? t(($) => $.tokens.creating) : t(($) => $.tokens.create)}
              </Button>
            </div>
          </CardContent>
        </Card>

        {tokensLoading ? (
          skeletonRows
        ) : manualTokens.length === 0 ? (
          emptyCard(tokensLoadFailed ? t(($) => $.tokens.load_failed) : t(($) => $.tokens.empty))
        ) : (
          <div className="space-y-2">
            {manualTokens.map((token) =>
              renderRow({
                id: token.id,
                name: token.name,
                metadata: tokenMetadata(token),
                target: { kind: "token", token },
              }),
            )}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.tokens.auto_section_title)}
        description={t(($) => $.tokens.auto_section_description)}
      >
        {tokensLoading ? (
          skeletonRows
        ) : daemonCredentials.length + autoTokens.length === 0 ? (
          emptyCard(tokensLoadFailed ? t(($) => $.tokens.load_failed) : t(($) => $.tokens.empty))
        ) : (
          <div className="space-y-2">
            {daemonCredentials.map((credential) =>
              renderRow({
                id: credential.id,
                name: daemonName(credential),
                badge: t(($) => $.tokens.source_badge.daemon),
                metadata: t(($) => $.tokens.daemon_metadata, {
                  created: formatDate(credential.created_at),
                  lastUsed: lastUsedLabel(credential.last_used_at),
                }),
                target: { kind: "daemon", credential },
              }),
            )}
            {autoTokens.map((token) =>
              renderRow({
                id: token.id,
                name: token.name,
                badge:
                  token.source === "desktop"
                    ? t(($) => $.tokens.source_badge.desktop)
                    : t(($) => $.tokens.source_badge.cli),
                metadata: tokenMetadata(token),
                target: { kind: "token", token },
              }),
            )}
          </div>
        )}
      </SettingsSection>

      <AlertDialog open={!!revokeTarget} onOpenChange={(v) => { if (!v) setRevokeTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{revokeDialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{revokeDialog?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.tokens.revoke_dialog.cancel)}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (revokeTarget) await handleRevoke(revokeTarget);
                setRevokeTarget(null);
              }}
            >
              {revokeDialog?.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!newToken} onOpenChange={(v) => { if (!v) closeCreatedDialog(); }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t(($) => $.tokens.created_dialog.title)}</DialogTitle>
          </DialogHeader>
          <Alert>
            <Info />
            <AlertDescription>
              {t(($) => $.tokens.created_dialog.warning_prefix)}
              <span className="font-medium text-foreground">{t(($) => $.tokens.created_dialog.warning_emphasis)}</span>
              {t(($) => $.tokens.created_dialog.warning_suffix)}
            </AlertDescription>
          </Alert>
          <div className="flex min-w-0 items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/50 px-3 py-2 text-body select-all">
              {newToken}
            </code>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={handleCopyToken}
                    aria-label={t(($) => $.tokens.created_dialog.copy_tooltip)}
                  >
                    <CopyCheckIcon copied={tokenCopied} className="size-4" />
                  </Button>
                }
              />
              <TooltipContent>{t(($) => $.tokens.created_dialog.copy_tooltip)}</TooltipContent>
            </Tooltip>
          </div>
          <div className="min-w-0 space-y-1.5">
            <p className="text-caption text-muted-foreground">{t(($) => $.tokens.created_dialog.cli_hint)}</p>
            <div className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/50 px-3 py-2 text-body select-all">
                {`multica login --token ${newToken}`}
              </code>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={handleCopyCommand}
                      aria-label={t(($) => $.tokens.created_dialog.copy_command_tooltip)}
                    >
                      <CopyCheckIcon copied={commandCopied} className="size-4" />
                    </Button>
                  }
                />
                <TooltipContent>{t(($) => $.tokens.created_dialog.copy_command_tooltip)}</TooltipContent>
              </Tooltip>
            </div>
          </div>
          <DialogFooter className="items-center sm:justify-between">
            <label className="flex items-center gap-2 text-body">
              <Checkbox
                checked={storedConfirmed}
                onCheckedChange={(v) => setStoredConfirmed(v === true)}
              />
              {t(($) => $.tokens.created_dialog.confirm_stored)}
            </label>
            <Button disabled={!storedConfirmed} onClick={closeCreatedDialog}>
              {t(($) => $.tokens.created_dialog.done)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsTab>
  );
}
