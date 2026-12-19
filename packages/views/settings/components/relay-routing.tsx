"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@multica/core/api";
import type { RelayRoute, WorkspaceRelay } from "@multica/core/workspace";
import { useUpdateRelayRouting } from "@multica/core/workspace/mutations";
import { workspaceRelayRoutingOptions } from "@multica/core/workspace/queries";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@multica/ui/components/ui/dialog";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../../i18n";
import { PanelDisclosure } from "../../layout/panel-nav";
import { SettingsCard, SettingsRow, SettingsSection } from "./settings-layout";

type RelayProps = { wsId: string; relays: WorkspaceRelay[] };
const maxBackups = 8;
const available = (station?: WorkspaceRelay) => station?.status === "online" && !station.paused;

export function RelayRoutingSection({ wsId, relays, siteId }: RelayProps & { siteId?: string }) {
  const { t } = useT("settings");
  const routing = useQuery(workspaceRelayRoutingOptions(wsId));
  const routes = routing.data?.resources.filter(
    (route) => !siteId || route.relayId === siteId || route.fallbackIds.includes(siteId),
  );
  if (routing.isLoading || (!routing.isError && !routes?.length)) return null;
  return (
    <SettingsSection title={t(($) => $.relays.routing)}>
      {routing.isError ? (
        <div role="alert" className="text-body">
          {t(($) => $.relays.load_error)}{" "}
          <Button size="sm" variant="outline" onClick={() => void routing.refetch()}>
            {t(($) => $.relays.retry)}
          </Button>
        </div>
      ) : (
        <SettingsCard>
          {routes?.map((route) => (
            <RelayRouteRow
              key={`${route.kind}-${route.resourceId}`}
              wsId={wsId}
              route={route}
              relays={relays}
            />
          ))}
        </SettingsCard>
      )}
    </SettingsSection>
  );
}

function RelayRouteRow({ route, relays, wsId }: RelayProps & { route: RelayRoute }) {
  const { t } = useT("settings");
  const updateRouting = useUpdateRelayRouting(wsId);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Keep the exact resource binding the admin reviewed, even while health polls.
  const [initial, setInitial] = useState(route);
  const [selected, setSelected] = useState(route.fallbackIds);
  const byId = new Map(relays.map((station) => [station.id, station]));
  const stationName = (id: string) => byId.get(id)?.name ?? id;
  const kind = route.kind === "server" ? t(($) => $.resources.servers) : route.kind === "mcp" ? "MCP" : "Git";
  const label = `${kind} · ${route.name}`;
  const stale = initial.revision !== route.revision || initial.relayId !== route.relayId;
  const choices = [...new Set([
    ...initial.fallbackIds,
    ...relays.filter((station) => available(station) && station.id !== initial.relayId)
      .map((station) => station.id),
    ...selected,
  ])];
  const additions = selected.filter((id) => !initial.fallbackIds.includes(id));
  const needsCredential = route.kind === "server" && additions.length > 0;
  const canSave = !saving && !stale && selected.length <= maxBackups &&
    (additions.length > 0 || selected.length !== initial.fallbackIds.length) &&
    additions.every((id) => available(byId.get(id)));
  const switched = route.lastSwitch;
  const lastUsed = route.lastUsed;
  const eligible = (id: string) => route.fallbackIds.includes(id) && available(byId.get(id)) &&
    !route.health.some((health) => health.relayId === id && health.status === "paused");

  function stationStatus(id: string) {
    const station = byId.get(id);
    const health = route.health.find((status) => status.relayId === id);
    const active = health && health.inFlight > 0 && t(($) => $.relays.active_requests, { value: health.inFlight });
    if (station?.paused || health?.status === "paused") {
      return [t(($) => $.relays.paused), active].filter(Boolean).join(" · ");
    }
    if (!station || station.status !== "online") return t(($) => $.relays[station?.status ?? "unknown"]);
    if (!health || health.status === "unknown") return t(($) => $.relays.unchecked);
    return [
      t(($) => $.relays[health.status]),
      health.latencyMs > 0 && `${Math.round(health.latencyMs)} ms`,
      active,
      health.checkedAt && new Date(health.checkedAt).toLocaleTimeString(),
    ].filter(Boolean).join(" · ");
  }

  function errorMessage(err: unknown) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 422) return t(($) => $.relays.verify_failed);
    if (status === 409) return t(($) => $.relays.routing_changed);
    if (status === 403) return t(($) => $.relays.manage_required);
    if (status === 400) return t(($) => $.relays.backup_unavailable);
    return t(($) => $.relays.save_error);
  }

  async function promote(id: string) {
    if (saving || open || !eligible(id)) return;
    setSaving(true);
    try {
      await updateRouting({
        kind: route.kind, resourceId: route.resourceId, revision: route.revision,
        relayId: route.relayId, fallbackIds: route.fallbackIds, promoteId: id,
      });
      toast.success(t(($) => $.relays.routing_saved, { name: label }));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    const field = event.currentTarget.elements.namedItem("serverCredential");
    const input = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field : null;
    if (needsCredential && !input?.reportValidity()) return;
    const credential = input?.value;
    if (input) input.value = "";
    setSaving(true);
    setError("");
    try {
      await updateRouting({
        kind: initial.kind, resourceId: initial.resourceId, revision: initial.revision,
        relayId: initial.relayId, fallbackIds: selected,
      }, needsCredential ? credential : undefined);
      toast.success(t(($) => $.relays.routing_saved, { name: label }));
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsRow
      label={<span className="flex flex-wrap items-center gap-2">
        <span className="break-all">{label}</span>
        <Badge variant="secondary">
          {route.fallbackIds.length ? t(($) => $.relays.automatic) : t(($) => $.relays.pinned)}
        </Badge>
      </span>}
      description={
        <div className="break-words">
          <p className="font-medium text-foreground">
            {lastUsed ? t(($) => $.relays.last_used, {
              name: stationName(lastUsed.relayId), time: new Date(lastUsed.at).toLocaleString(),
            }) : t(($) => $.relays.no_usage)}
          </p>
          {[route.relayId, ...route.fallbackIds].map((id) => (
            <p key={id} className="flex flex-wrap items-center gap-x-2">
              <span className="min-w-0">
                {id === route.relayId ? t(($) => $.relays.primary) : t(($) => $.relays.backup)}
                {" · "}{stationName(id)}{" · "}{stationStatus(id)}
              </span>
              {eligible(id) && (
                <Button
                  size="xs" variant="outline" disabled={saving}
                  aria-label={`${t(($) => $.relays.promote)} · ${stationName(id)} · ${label}`}
                  onClick={() => void promote(id)}
                >
                  {t(($) => $.relays.promote)}
                </Button>
              )}
            </p>
          ))}
          {switched && (
            <p>{t(($) => $.relays.last_switch, {
              from: stationName(switched.from), to: stationName(switched.to),
              time: new Date(switched.at).toLocaleString(),
            })}</p>
          )}
        </div>
      }
    >
      <Dialog open={open} onOpenChange={(next) => {
        if (saving) return;
        if (next) {
          setInitial(route);
          setSelected(route.fallbackIds);
          setError("");
        }
        setOpen(next);
      }}>
        <DialogTrigger disabled={saving} render={<Button size="sm" variant="outline" aria-label={`${t(($) => $.relays.configure)} · ${label}`} />}>
          {t(($) => $.relays.configure)}
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="break-all">{label}</DialogTitle>
            <DialogDescription>{t(($) => $.relays.trust_notice)}</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={save} noValidate>
            <p className="break-words">{t(($) => $.relays.primary)} · {stationName(initial.relayId)}</p>
            <fieldset className="space-y-2" disabled={saving || stale}>
              <legend className="mb-1 font-medium">{t(($) => $.relays.backups, { max: maxBackups })}</legend>
              {initial.boundRelayId && initial.boundRelayId !== initial.relayId && (
                <p className="break-words text-caption text-muted-foreground">
                  {t(($) => $.relays.bound_hint, { name: stationName(initial.boundRelayId) })}
                </p>
              )}
              {choices.length === 0 && (
                <p className="text-caption text-muted-foreground">{t(($) => $.relays.no_backup)}</p>
              )}
              {choices.map((id) => {
                const checked = selected.includes(id);
                const station = byId.get(id);
                return (
                  <label key={id} className="flex items-center gap-2 py-1">
                    <Checkbox
                      checked={checked}
                      disabled={saving || stale || id === initial.boundRelayId || (!checked && (selected.length >= maxBackups || !available(station)))}
                      onCheckedChange={(on) => {
                        setError("");
                        setSelected(on ? [...selected, id] : selected.filter((other) => other !== id));
                      }}
                    />
                    <span className="break-all">{stationName(id)}</span>
                    <span className="text-caption text-muted-foreground">
                      {t(($) => $.relays[station?.paused ? "paused" : station?.status ?? "unknown"])}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <PanelDisclosure open={needsCredential}>
              <label className="block space-y-1.5">
                <span>{t(($) => $.relays.server_credential, {
                  credential: initial.authType === "private_key" ? t(($) => $.resources.private_key) : t(($) => $.resources.password),
                })}</span>
                {initial.authType === "private_key" ? (
                  <Textarea name="serverCredential" required disabled={saving || stale}
                    className="max-h-32 [-webkit-text-security:disc]" autoComplete="off"
                    spellCheck={false} autoCorrect="off" autoCapitalize="off" />
                ) : (
                  <Input name="serverCredential" type="password" autoComplete="new-password" required disabled={saving || stale} />
                )}
              </label>
            </PanelDisclosure>
            {((stale && open && !saving) || error) && (
              <p role="alert" className="text-destructive">
                {stale ? t(($) => $.relays.routing_changed) : error}
              </p>
            )}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
                {t(($) => $.poisson.cancel)}
              </DialogClose>
              <Button type="submit" disabled={!canSave} aria-busy={saving}>
                {t(($) => $.poisson.save)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsRow>
  );
}
