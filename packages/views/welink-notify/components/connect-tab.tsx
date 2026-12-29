"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2 } from "@multica/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "@multica/ui/components/ui/alert";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  saveWelinkInstallation,
  testWelinkInstallation,
  type WelinkNotifyConfig,
} from "@multica/core/welink-notify";
import { AppLink } from "../../navigation";
import { useWelinkNotifyT } from "../i18n";

function installationErrorText(error: unknown, fallback: string): string {
  const body =
    typeof error === "object" && error !== null && "body" in error
      ? (error as { body?: unknown }).body
      : undefined;
  if (typeof body === "object" && body !== null && "error" in body) {
    const message = (body as { error?: unknown }).error;
    if (typeof message === "string" && message.trim()) return message;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function WelinkConnectTab({
  data,
  workspaceId,
  canWrite,
  bindHref,
}: {
  data: WelinkNotifyConfig;
  workspaceId: string;
  canWrite: boolean;
  bindHref: string;
}) {
  const { t } = useWelinkNotifyT();
  const queryClient = useQueryClient();
  const [appIdInput, setAppIdInput] = useState("");
  const [appSecretInput, setAppSecretInput] = useState("");
  const [appAccessNotice, setAppAccessNotice] = useState<"saved" | "rotated" | null>(null);
  const [testFailure, setTestFailure] = useState<string | null>(null);

  const saveApp = useMutation({
    mutationFn: () =>
      saveWelinkInstallation({ appId: appIdInput.trim(), appSecret: appSecretInput.trim() }),
    onSuccess: (result) => {
      setAppAccessNotice(result.rotated ? "rotated" : "saved");
      setAppSecretInput("");
      setTestFailure(null);
      toast.success(t(($) => $.app_access.saved));
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
    onError: (error: unknown) =>
      toast.error(installationErrorText(error, t(($) => $.app_access.save_failed))),
  });
  const testApp = useMutation({
    mutationFn: () => testWelinkInstallation(),
    onSuccess: () => {
      setTestFailure(null);
      setAppAccessNotice(null);
      toast.success(t(($) => $.app_access.test_success));
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
    onError: (error: unknown) => {
      const message = installationErrorText(error, t(($) => $.app_access.test_failed));
      setTestFailure(message);
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
  });

  const sender = data.installation.sender ?? "disabled";
  const mockSender = sender === "mock";
  const connected = data.installation.status === "active" || mockSender;

  return (
    <div className="space-y-4" data-testid="welink-connect-tab">
      <section className="space-y-4 rounded-lg border border-border bg-card p-4" data-testid="welink-app-access">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="text-body font-medium text-foreground">{t(($) => $.app_access.title)}</h3>
            <p className="text-caption text-muted-foreground">{t(($) => $.app_access.scope)}</p>
          </div>
          <Badge variant="outline" data-testid="welink-app-access-status">
            {data.installation.has_secret
              ? data.installation.status === "active"
                ? t(($) => $.connected_badge)
                : t(($) => $.app_access.status_pending_test)
              : t(($) => $.app_access.status_not_configured)}
          </Badge>
        </div>

        {canWrite ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (appIdInput.trim() && appSecretInput.trim()) saveApp.mutate();
            }}
          >
            <div className="flex flex-col gap-1">
              <label className="text-label text-muted-foreground" htmlFor="welink-app-id">
                {t(($) => $.app_access.app_id_label)}
              </label>
              <Input
                id="welink-app-id"
                className="w-56"
                value={appIdInput}
                onChange={(event) => setAppIdInput(event.target.value)}
                placeholder={data.installation.app_id || t(($) => $.app_access.app_id_placeholder)}
                autoComplete="off"
                data-testid="welink-app-id-input"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-label text-muted-foreground" htmlFor="welink-app-secret">
                {t(($) => $.app_access.app_secret_label)}
              </label>
              <Input
                id="welink-app-secret"
                type="password"
                className="w-56"
                value={appSecretInput}
                onChange={(event) => setAppSecretInput(event.target.value)}
                placeholder={
                  data.installation.has_secret
                    ? "••••••••"
                    : t(($) => $.app_access.app_secret_placeholder)
                }
                autoComplete="new-password"
                data-testid="welink-app-secret-input"
              />
            </div>
            <Button
              type="submit"
              disabled={!appIdInput.trim() || !appSecretInput.trim() || saveApp.isPending}
              data-testid="welink-app-save"
            >
              {saveApp.isPending ? t(($) => $.saving) : t(($) => $.app_access.save)}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!data.installation.has_secret || testApp.isPending}
              onClick={() => testApp.mutate()}
              data-testid="welink-app-test"
            >
              {testApp.isPending ? t(($) => $.app_access.testing) : t(($) => $.app_access.test)}
            </Button>
          </form>
        ) : (
          <p className="text-label text-muted-foreground" data-testid="welink-app-access-read-only">
            {data.installation.has_secret
              ? t(($) => $.app_access.read_only_configured)
              : t(($) => $.app_access.read_only_unconfigured)}
          </p>
        )}

        {appAccessNotice ? (
          <p
            className="flex items-center gap-1.5 text-label text-muted-foreground"
            data-testid="welink-app-access-notice"
          >
            <CheckCircle2 aria-hidden="true" className="size-4 text-success" />
            {appAccessNotice === "rotated"
              ? t(($) => $.app_access.rotated_notice)
              : t(($) => $.app_access.saved_notice)}
          </p>
        ) : null}
        {testFailure ? (
          <p
            className="flex items-center gap-1.5 text-label text-destructive"
            data-testid="welink-app-access-test-error"
          >
            <AlertCircle aria-hidden="true" className="size-4" />
            {testFailure}
          </p>
        ) : null}
        {canWrite ? (
          <p className="text-caption text-muted-foreground">{t(($) => $.app_access.rotation_hint)}</p>
        ) : null}
        <p className="text-label">
          <AppLink href={bindHref} className="text-info hover:underline" data-testid="welink-app-bind-link">
            {t(($) => $.app_access.bind_link)}
          </AppLink>
        </p>
      </section>

      {connected ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-4 py-3"
          data-testid="welink-notify-connected"
        >
          <Badge variant="outline">{t(($) => $.connected_badge)}</Badge>
          <span className="text-label text-muted-foreground">
            {mockSender ? t(($) => $.mock_sender_notice) : t(($) => $.real_sender_notice)}
          </span>
        </div>
      ) : (
        <Alert data-testid="welink-notify-not-connected">
          <AlertTitle>{t(($) => $.not_connected_title)}</AlertTitle>
          <AlertDescription>{t(($) => $.not_connected_description)}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
