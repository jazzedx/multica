"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { workspaceRelaysOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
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

export type AccessDraft = { relayId: string | null; personal: boolean };
export const directAccess: AccessDraft = { relayId: null, personal: false };
type AccessProps = { wsId: string; service: "gitlab" | "mcp" };

export function useValidateRelay(wsId: string) {
  const { t } = useT("settings");
  const query = useQuery({ ...workspaceRelaysOptions(wsId), enabled: false });
  return async (relayId: string | null) => {
    if (!relayId) return;
    const { data } = await query.refetch({ throwOnError: true });
    if (
      !data?.relays.some(
        (relay) => relay.id === relayId && relay.status === "online",
      )
    ) {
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
  const options = workspaceRelaysOptions(wsId);
  const query = useQuery({ ...options, enabled: !!relayId && !!wsId });
  const relay = relayId && query.data?.relays?.find((r) => r.id === relayId);
  return relay
    ? `${relay.name} · ${t(($) => $.relays[relay.status])}`
    : relayId || t(($) => $.relays.direct);
}

export function AccessSummary({
  wsId,
  relayId,
  personal,
  service,
  unknown,
}: AccessProps & {
  relayId?: string | null;
  personal: boolean;
  unknown?: boolean;
}) {
  const { t } = useT("settings");
  const nav = useOptionalNavigation();
  const route = <RelayRouteName wsId={wsId} relayId={relayId} />;
  const fixed =
    service === "gitlab"
      ? t(($) => $.relays.fixed)
      : t(($) => $.relays.service_identity);
  return (
    <span className="block break-all text-caption text-muted-foreground">
      {nav ? (
        <AppLink
          className="underline"
          href={settingsHref(nav.pathname, nav.searchParams, "relays")}
        >
          {route}
        </AppLink>
      ) : (
        route
      )}
      {" · "}
      {unknown
        ? t(($) => $.relays.unknown)
        : personal
          ? t(($) => $.relays.personal)
          : fixed}
    </span>
  );
}

export function RelayRouteField({
  wsId,
  relayId,
  disabled,
  requireRelay,
  onChange,
}: {
  wsId: string;
  relayId: string | null;
  disabled?: boolean;
  requireRelay?: boolean;
  onChange: (relayId: string | null) => void;
}) {
  const { t } = useT("settings");
  const query = useQuery(workspaceRelaysOptions(wsId));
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
      label: `${r.name} · ${t(($) => $.relays[r.status])}`,
      disabled: query.isError || r.status !== "online",
    })),
  ];
  if (relayId && !relays.some((r) => r.id === relayId)) {
    options.push({
      value: relayId,
      label: relayId,
      disabled: true,
    });
  }
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t(($) => $.relays.route)}</Label>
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
}: AccessProps & {
  draft: AccessDraft;
  onChange: (draft: AccessDraft) => void;
  disabled?: boolean;
  requireRelay?: boolean;
}) {
  const { t } = useT("settings");
  const id = useId();
  const fixedLabel =
    service === "gitlab"
      ? t(($) => $.relays.fixed)
      : t(($) => $.relays.service_identity);
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <RelayRouteField
        wsId={wsId}
        relayId={draft.relayId}
        disabled={disabled}
        requireRelay={requireRelay}
        onChange={(relayId) =>
          onChange(relayId ? { ...draft, relayId } : directAccess)
        }
      />
      {service === "gitlab" && draft.relayId && !draft.personal && (
        <p className="text-caption text-muted-foreground">
          {t(($) => $.relays.gitlab_target_hint)}
        </p>
      )}
      {(draft.relayId || draft.personal || requireRelay) && (
        <fieldset className="space-y-1.5">
          <legend className="text-body font-medium">
            {t(($) => $.relays.identity)}
          </legend>
          {[
            { personal: false, label: fixedLabel },
            { personal: true, label: t(($) => $.relays.personal) },
          ].map((o) => (
            <label key={o.label} className="flex items-center gap-2 text-body">
              <input
                type="radio"
                name={`${id}-identity`}
                disabled={o.personal && !draft.relayId}
                checked={draft.personal === o.personal}
                onChange={() => onChange({ ...draft, personal: o.personal })}
              />
              {o.label}
            </label>
          ))}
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
  const tokenAllowed =
    service === "gitlab" && initial.personal && !draft.personal;
  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      if (requireRelay && !draft.relayId)
        throw new Error(t(($) => $.relays.choose));
      if (draft.relayId !== initial.relayId) await validateRelay(draft.relayId);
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
              <Label htmlFor={id}>{t(($) => $.vcs.form_token_label)}</Label>
              <Input
                type="password"
                autoComplete="off"
                id={id}
                disabled={saving}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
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
                  draft.relayId === initial.relayId)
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
