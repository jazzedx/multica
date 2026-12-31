"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@multica/core/api";
import type { WorkspaceRelay } from "@multica/core/workspace";
import { useUpdateRelayPool } from "@multica/core/workspace/mutations";
import { workspaceRelayPoolOptions } from "@multica/core/workspace/queries";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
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
import { useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection } from "./settings-layout";

type RelayProps = { wsId: string; relays: WorkspaceRelay[]; siteId?: string };
const maxBackups = 8;
const available = (station?: WorkspaceRelay) => station?.status === "online" && !station.paused;

/** The workspace relay pool: one primary station and optional backups shared
 * by every relay-mode service. */
export function RelayRoutingSection({ wsId, relays }: RelayProps) {
  const { t } = useT("settings");
  const pool = useQuery(workspaceRelayPoolOptions(wsId));
  const update = useUpdateRelayPool(wsId);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const byId = new Map(relays.map((station) => [station.id, station]));
  const primaryId = pool.data?.primary_relay_id || "";
  const backups = (pool.data?.backup_relay_ids ?? []).filter((id) => byId.has(id));
  const stationName = (id: string) => byId.get(id)?.name ?? id;
  const stations = pool.data?.stations ?? [];
  const choices = [...new Set([
    ...backups,
    ...relays.filter((station) => available(station) && station.id !== primaryId).map((station) => station.id),
  ])];
  const [selected, setSelected] = useState<string[]>(backups);
  const canSave = !saving && Boolean(primaryId) && selected.length <= maxBackups && selected.every((id) => available(byId.get(id)));

  function openDialog() {
    setSelected(backups);
    setError("");
    setOpen(true);
  }

  function status(id: string) {
    const station = byId.get(id);
    if (!station) return t(($) => $.relays.unknown);
    return `${t(($) => $.relays[station.paused ? "paused" : station.status])}`;
  }

  function stationStatus(station: (typeof stations)[number]) {
    return t(($) => $.relays[station.paused ? "paused" : station.status]);
  }

  function stationHealth(station: (typeof stations)[number]) {
    const latency = station.latencyMs > 0
      ? `${Math.round(station.latencyMs)} ms`
      : t(($) => $.relays.unchecked);
    const reported = station.checkedAt ?? station.lastSeenAt;
    const report = reported
      ? new Date(reported).toLocaleString()
      : t(($) => $.relays.pool_no_report);
    return `${t(($) => $.relays.pool_latency)} ${latency} · ${t(($) => $.relays.pool_last_report)} ${report}`;
  }

  async function promote(id: string) {
    if (saving || !available(byId.get(id)) || !primaryId || id === primaryId) return;
    setSaving(true);
    try {
      // Offline or paused pool members stay as backups after the switch; only
      // revoked and pending stations cannot be kept in the pool.
      const keep = (other: string) => {
        const station = byId.get(other);
        return station !== undefined && station.status !== "revoked" && station.status !== "pending";
      };
      const next = [primaryId, ...backups.filter((other) => other !== id)].filter(keep).slice(0, maxBackups);
      await update(id, next);
      toast.success(t(($) => $.relays.routing_saved, { name: stationName(id) }));
    } catch (err) {
      toast.error(errorMessage(err, t));
    } finally {
      setSaving(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      await update(primaryId, selected);
      toast.success(t(($) => $.relays.routing_saved, { name: stationName(primaryId) }));
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setSaving(false);
    }
  }

  function errorMessage(err: unknown, tr: typeof t) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 403) return tr(($) => $.relays.manage_required);
    if (status === 400) return tr(($) => $.relays.backup_unavailable);
    return tr(($) => $.relays.save_error);
  }

  if (pool.isLoading) return null;
  return (
    <SettingsSection title={t(($) => $.relays.routing)}>
      {pool.isError ? (
        <div role="alert" className="text-body">
          {t(($) => $.relays.load_error)}{" "}
          <Button size="sm" variant="outline" onClick={() => void pool.refetch()}>
            {t(($) => $.relays.retry)}
          </Button>
        </div>
      ) : (
        <SettingsCard>
          {!primaryId ? (
            <p className="p-4 text-body text-muted-foreground">{t(($) => $.relays.pool_empty)}</p>
          ) : (
            <SettingsRow
              label={<span className="flex flex-wrap items-center gap-2">
                <span className="break-all">{t(($) => $.relays.pool_title)}</span>
                <Badge variant="secondary">{t(($) => $.relays.pool_primary)}</Badge>
              </span>}
              description={
                <span className="block break-words text-caption text-muted-foreground">
                  {t(($) => $.relays.pool_hint)}
                </span>
              }
            >
              <Dialog open={open} onOpenChange={(next) => { if (!saving) setOpen(next); }}>
                <DialogTrigger disabled={saving} render={<Button size="sm" variant="outline" onClick={openDialog} />}>
                  {t(($) => $.relays.configure)}
                </DialogTrigger>
                <DialogContent className="sm:max-w-md">
                  <DialogHeader>
                    <DialogTitle>{t(($) => $.relays.pool_title)}</DialogTitle>
                    <DialogDescription>{t(($) => $.relays.trust_notice)}</DialogDescription>
                  </DialogHeader>
                  <form className="space-y-4" onSubmit={save} noValidate>
                    <p className="break-words">{t(($) => $.relays.primary)} · {stationName(primaryId)}</p>
                    <fieldset className="space-y-2" disabled={saving}>
                      <legend className="mb-1 font-medium">{t(($) => $.relays.backups, { max: maxBackups })}</legend>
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
                              disabled={saving || (!checked && (selected.length >= maxBackups || !available(station)))}
                              onCheckedChange={(on) => {
                                setError("");
                                setSelected(on ? [...selected, id] : selected.filter((other) => other !== id));
                              }}
                            />
                            <span className="break-all">{stationName(id)}</span>
                            <span className="text-caption text-muted-foreground">{status(id)}</span>
                          </label>
                        );
                      })}
                    </fieldset>
                    {error && <p role="alert" className="text-destructive">{error}</p>}
                    <DialogFooter>
                      <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
                        {t(($) => $.poisson.cancel)}
                      </DialogClose>
                      <Button type="submit" variant="outline" disabled={!canSave} aria-busy={saving}>
                        {t(($) => $.poisson.save)}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </SettingsRow>
          )}
          {stations.map((station) => (
            <SettingsRow
              key={station.id}
              label={<span className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">
                  {t(($) => station.role === "primary" ? $.relays.pool_primary : $.relays.backup)}
                </Badge>
                <span className="break-all">{station.name}</span>
              </span>}
              description={
                <span className="block break-words">
                  <span className="font-medium text-foreground">{stationStatus(station)}</span>
                  {" · "}
                  {stationHealth(station)}
                </span>
              }
            >
              {station.role === "backup" && available(byId.get(station.id)) && (
                <Button
                  size="xs" variant="outline" disabled={saving}
                  aria-label={`${t(($) => $.relays.promote)} · ${station.name}`}
                  onClick={() => void promote(station.id)}
                >
                  {t(($) => $.relays.promote)}
                </Button>
              )}
            </SettingsRow>
          ))}
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
