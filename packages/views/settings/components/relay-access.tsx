"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HelpCircle } from "@multica/ui/icons";
import {
  workspaceRelayChoicesOptions,
  workspaceRelaysOptions,
} from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Label } from "@multica/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { AppLink, useOptionalNavigation } from "../../navigation";
import { settingsHref } from "./settings-navigation";
import { useT } from "../../i18n";

export type AccessConnectionMode = "relay" | "direct";
export type AccessDraft = { relayId: string | null; personal: boolean; connectionMode?: AccessConnectionMode };
export const directAccess: AccessDraft = { relayId: null, personal: false, connectionMode: "direct" };
/** "vcs" is a code host, whose members act with their own bound token. */
type AccessProps = { wsId: string; service: "vcs" | "mcp" };

/**
 * The access-token label with the one hint worth stating: which permissions the
 * token needs. It sits behind a question mark so the form stays short, and is
 * shared by the connect dialog and the access-settings dialog.
 */
export function VcsTokenLabel({ htmlFor }: { htmlFor: string }) {
  const { t } = useT("settings");
  const help = t(($) => $.vcs.form_token_help);
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor}>{t(($) => $.vcs.form_token_label)}</Label>
      <TooltipProvider delay={0}>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={help}
                className="rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <HelpCircle className="size-3.5" />
              </button>
            }
          />
          <TooltipContent side="top">{help}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}

export function useValidateRelay(wsId: string) {
  const { t } = useT("settings");
  const query = useQuery({ ...workspaceRelaysOptions(wsId), enabled: false });
  return async (relayId: string | null) => {
    if (!relayId) return;
    const { data } = await query.refetch({ throwOnError: true });
    if (
      !data?.relays.some(
        (relay) => relay.id === relayId && relay.status === "online" && !relay.paused,
      )
    ) {
      throw new Error(t(($) => $.relays.choose));
    }
  };
}

/** Checks that the workspace has at least one online relay for relay mode. */
export function useValidateRelayMode(wsId: string) {
  const { t } = useT("settings");
  const query = useQuery({ ...workspaceRelayChoicesOptions(wsId), enabled: false });
  return async () => {
    const { data } = await query.refetch({ throwOnError: true });
    if (!data?.relays.some((relay) => relay.status === "online" && !relay.paused)) {
      throw new Error(t(($) => $.relays.choose));
    }
  };
}

export function RelayRouteName({
  wsId,
  relayId,
}: {
  wsId: string;
  relayId?: string | null;
}) {
  const { t } = useT("settings");
  // Members can read the relay choices, so the route name resolves for them
  // too; the full station list stays admin-only.
  const options = workspaceRelayChoicesOptions(wsId);
  const query = useQuery({ ...options, enabled: !!relayId && !!wsId });
  const relay = relayId && query.data?.relays?.find((r) => r.id === relayId);
  return relay
    ? `${relay.name} · ${t(($) => $.relays[relay.paused ? "paused" : relay.status])}`
    : relayId || t(($) => $.relays.direct);
}

export function AccessSummary({
  wsId,
  relayId,
  canManage,
  personal,
  service,
  unknown,
}: AccessProps & {
  relayId?: string | null;
  canManage: boolean;
  personal: boolean;
  unknown?: boolean;
}) {
  const { t } = useT("settings");
  const nav = useOptionalNavigation();
  const route = <RelayRouteName wsId={wsId} relayId={relayId} />;
  const fixed =
    service === "vcs"
      ? t(($) => $.relays.fixed)
      : t(($) => $.relays.service_identity);
  const personalLabel =
    service === "vcs"
      ? t(($) => $.relays.personal_token)
      : t(($) => $.relays.personal);
  return (
    <span className="block break-all text-caption text-muted-foreground">
      {canManage && nav ? (
        <AppLink
          className="underline"
          href={settingsHref(nav.pathname, nav.searchParams, "relays")}
        >
          {route}
        </AppLink>
      ) : route}
      {" · "}
      {unknown
        ? t(($) => $.relays.unknown)
        : personal
          ? personalLabel
          : fixed}
    </span>
  );
}

/** The connection mode of a resource that routes direct or through the relay pool. */
export function ConnectionModeName({ mode }: { mode?: string | null }) {
  const { t } = useT("settings");
  return mode === "relay" ? t(($) => $.relays.mode_relay) : t(($) => $.relays.mode_direct);
}

/** Selects direct or relay access for connections without a per-resource station picker. */
export function ConnectionModeField({
  wsId,
  mode,
  disabled,
  relayDisabled,
  label,
  onChange,
}: {
  wsId: string;
  mode: AccessConnectionMode;
  disabled?: boolean;
  relayDisabled?: boolean;
  label?: string;
  onChange: (mode: AccessConnectionMode) => void;
}) {
  const { t } = useT("settings");
  const query = useQuery(workspaceRelayChoicesOptions(wsId));
  const id = useId();
  const online = (query.data?.relays ?? []).some(
    (relay) => relay.status === "online" && !relay.paused,
  );
  const modeItems = [
    { value: "relay", label: t(($) => $.relays.mode_relay), disabled: !!relayDisabled || !online },
    { value: "direct", label: t(($) => $.relays.mode_direct) },
  ];
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label ?? t(($) => $.relays.mode_label)}</Label>
      <Select
        items={modeItems}
        value={mode}
        disabled={disabled}
        onValueChange={(value) => value && onChange(value as AccessConnectionMode)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {modeItems.map((o) => (
            <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-caption text-muted-foreground">
        {mode === "relay"
          ? t(($) => $.relays.mode_relay_hint)
          : t(($) => $.relays.mode_direct_hint)}
      </p>
    </div>
  );
}

export function RelayRouteField({
  wsId,
  relayId,
  disabled,
  requireRelay,
  relayDisabled,
  onChange,
  label,
  mode,
  onModeChange,
}: {
  wsId: string;
  relayId: string | null;
  disabled?: boolean;
  requireRelay?: boolean;
  /** The target cannot be reached through a relay station (e.g. a plain HTTP code host). */
  relayDisabled?: boolean;
  onChange: (relayId: string | null) => void;
  label?: string;
  mode?: AccessConnectionMode;
  onModeChange?: (mode: AccessConnectionMode) => void;
}) {
  const { t } = useT("settings");
  // Members may not manage relays, but they can still see which one the
  // connection uses, so the options come from the member-visible choices.
  const query = useQuery(workspaceRelayChoicesOptions(wsId));
  const id = useId();
  const relays = query.data?.relays ?? [];
  const options = [
    {
      value: "direct",
      label: requireRelay
        ? t(($) => $.relays.choose)
        : t(($) => $.relays.direct),
      disabled: !!requireRelay,
    },
    ...relays.map((r) => ({
      value: r.id,
      label: `${r.name} · ${t(($) => $.relays[r.paused ? "paused" : r.status])}`,
      disabled: query.isError || r.status !== "online" || !!r.paused,
    })),
  ];
  if (relayId && !relays.some((r) => r.id === relayId)) {
    options.push({
      value: relayId,
      label: relayId,
      disabled: true,
    });
  }
  if (mode !== undefined && onModeChange) {
    const modeItems = [
      { value: "relay", label: t(($) => $.relays.mode_relay), disabled: !!relayDisabled },
      { value: "direct", label: t(($) => $.relays.mode_direct), disabled: !!requireRelay },
    ];
    return (
      <div className="space-y-1.5">
        <Label htmlFor={id}>{label ?? t(($) => $.relays.route)}</Label>
        <Select
          items={modeItems}
          value={mode}
          disabled={disabled}
          onValueChange={(value) =>
            value && onModeChange(value as AccessConnectionMode)
          }
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {modeItems.map((o) => (
              <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-caption text-muted-foreground">
          {mode === "relay"
            ? t(($) => $.relays.mode_relay_hint)
            : t(($) => $.relays.mode_direct_hint)}
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label ?? t(($) => $.relays.route)}</Label>
      <Select
        items={options}
        value={relayId ?? "direct"}
        disabled={
          disabled ||
          ((!query.data || query.isError) && (!relayId || requireRelay))
        }
        onValueChange={(value) =>
          value && onChange(value === "direct" ? null : value)
        }
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {query.isLoading && (
        <p role="status" className="text-caption text-muted-foreground">
          {t(($) => $.relays.loading)}
        </p>
      )}
      {query.isError && (
        <div role="alert" className="text-caption">
          {t(($) => $.relays.load_error)}{" "}
          <Button
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => void query.refetch()}
          >
            {t(($) => $.relays.retry)}
          </Button>
        </div>
      )}
    </div>
  );
}

export function RelayAccessFields({
  wsId,
  service,
  draft,
  onChange,
  disabled,
  requireRelay,
  relayDisabled,
  labels,
}: AccessProps & {
  draft: AccessDraft;
  onChange: (draft: AccessDraft) => void;
  disabled?: boolean;
  requireRelay?: boolean;
  /** The target cannot be reached through a relay station (e.g. a plain HTTP code host). */
  relayDisabled?: boolean;
  /** Overrides the shared access labels, e.g. 连接模式 / 访问身份模式 on code hosts. */
  labels?: { route?: string; identity?: string; personal?: string; fixed?: string };
}) {
  const { t } = useT("settings");
  const id = useId();
  const vcs = service === "vcs";
  const fixedLabel = vcs
    ? (labels?.fixed ?? t(($) => $.relays.fixed))
    : t(($) => $.relays.service_identity);
  return (
    <fieldset disabled={disabled} className="space-y-3">
      {vcs ? (
        <RelayRouteField
          wsId={wsId}
          relayId={draft.relayId}
          disabled={disabled}
          requireRelay={requireRelay}
          relayDisabled={relayDisabled}
          label={labels?.route}
          mode={draft.connectionMode ?? (draft.relayId ? "relay" : "direct")}
          onModeChange={(connectionMode) =>
            onChange({
              ...draft,
              connectionMode,
              relayId: connectionMode === "direct" ? null : draft.relayId,
              personal: connectionMode === "direct" ? false : draft.personal,
            })
          }
          onChange={(relayId) => onChange({ ...draft, relayId })}
        />
      ) : (
        <RelayRouteField
          wsId={wsId}
          relayId={draft.relayId}
          disabled={disabled}
          requireRelay={requireRelay}
          label={labels?.route}
          onChange={(relayId) =>
            onChange(
              relayId || vcs ? { ...draft, relayId } : directAccess,
            )
          }
        />
      )}
      {vcs && draft.connectionMode !== "direct" && draft.relayId && !draft.personal && (
        <p className="text-caption text-muted-foreground">
          {t(($) => $.relays.gitlab_target_hint)}
        </p>
      )}
      {(vcs || draft.relayId || draft.personal || requireRelay) && (
        <fieldset className="space-y-1.5">
          <legend className="text-body font-medium">
            {labels?.identity ?? t(($) => $.relays.identity)}
          </legend>
          {[
            { personal: false, label: fixedLabel },
            {
              personal: true,
              label: vcs
                ? (labels?.personal ?? t(($) => $.relays.personal_token))
                : t(($) => $.relays.personal),
            },
          ].map((o) => (
            <label key={o.label} className="flex items-center gap-2 text-body">
              <input
                type="radio"
                name={`${id}-identity`}
                disabled={o.personal && !vcs && !draft.relayId}
                checked={draft.personal === o.personal}
                onChange={() => onChange({ ...draft, personal: o.personal })}
              />
              {o.label}
            </label>
          ))}
          {vcs && draft.personal && (
            <p className="text-caption text-muted-foreground">
              {t(($) => $.relays.personal_token_hint)}
            </p>
          )}
        </fieldset>
      )}
    </fieldset>
  );
}

export function AccessSettingsDialog({
  wsId,
  service,
  name,
  initial,
  requireRelay,
  onClose,
  onSave,
}: AccessProps & {
  name: string;
  initial: AccessDraft;
  requireRelay?: boolean;
  onClose: () => void;
  onSave: (draft: AccessDraft, token?: string) => Promise<void>;
}) {
  const { t } = useT("settings");
  const [draft, setDraft] = useState(initial);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const validateRelay = useValidateRelay(wsId);
  const tokenAllowed = service === "vcs" && !draft.personal;
  const tokenRequired = tokenAllowed && initial.personal;
  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const usesMode = service === "vcs" && draft.connectionMode !== undefined;
      if (!usesMode && requireRelay && !draft.relayId)
        throw new Error(t(($) => $.relays.choose));
      if (tokenRequired && !token.trim())
        throw new Error(t(($) => $.relays.token_required));
      if (!usesMode && draft.relayId !== initial.relayId) await validateRelay(draft.relayId);
      await onSave(
        draft,
        tokenAllowed && token.trim() ? token.trim() : undefined,
      );
      onClose();
    } catch (ex) {
      setError(
        ex instanceof Error ? ex.message : t(($) => $.relays.save_error),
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
          <DialogTitle className="break-all">
            {t(($) => $.relays.edit)} · {name}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <RelayAccessFields
            wsId={wsId}
            service={service}
            draft={draft}
            onChange={setDraft}
            disabled={saving}
            requireRelay={requireRelay}
          />
          {tokenAllowed && (
            <div className="space-y-1.5">
              <VcsTokenLabel htmlFor={id} />
              <Input
                type="password"
                autoComplete="off"
                id={id}
                disabled={saving}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              {!tokenRequired && (
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.relays.token_keep_hint)}
                </p>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-body text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              {t(($) => $.poisson.cancel)}
            </Button>
            <Button
              type="submit"
              disabled={
                saving ||
                (draft.personal === initial.personal &&
                  draft.relayId === initial.relayId &&
                  draft.connectionMode === initial.connectionMode &&
                  !(tokenAllowed && token.trim()))
              }
              aria-busy={saving}
            >
              {t(($) => $.poisson.save)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
