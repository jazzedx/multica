"use client";

import { useEffect, useMemo, useState } from "react";
import { Bot, Check, Plus, Trash2, Users } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import type { WelinkNotifyMember, WelinkRecipientGroup } from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../i18n";
import { RecipientChip } from "./shared";

interface GroupDraft {
  id?: string;
  name: string;
  member_ids: string[];
  webhook_url: string;
}

type GroupMode = "members" | "webhook";

/** Mirrors the server's WeLink group assistant webhook validation. */
function webhookError(raw: string): "required" | "invalid" | null {
  const value = raw.trim();
  if (!value) return "required";
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    const token = parsed.searchParams.get("token")?.trim() ?? "";
    if (
      parsed.protocol !== "https:" ||
      (host !== "welink.huaweicloud.com" && !host.endsWith(".welink.huaweicloud.com")) ||
      !token
    ) {
      return "invalid";
    }
  } catch {
    return "invalid";
  }
  return null;
}

export function WelinkGroupsTab({
  groups,
  members,
  canWrite,
  saving,
  onSave,
}: {
  groups: WelinkRecipientGroup[];
  members: WelinkNotifyMember[];
  canWrite: boolean;
  saving: boolean;
  onSave: (groups: WelinkRecipientGroup[]) => void;
}) {
  const { t } = useWelinkNotifyT();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draft, setDraft] = useState<GroupDraft>({ name: "", member_ids: [], webhook_url: "" });
  const [mode, setMode] = useState<GroupMode>("members");
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (!dialogOpen) {
      setDraft({ name: "", member_ids: [], webhook_url: "" });
      setMode("members");
      setError(null);
      setEditingId(null);
    }
  }, [dialogOpen]);

  const memberName = useMemo(() => {
    const map = new Map(members.map((member) => [member.user_id, member.name || member.email]));
    return (id: string) => map.get(id) ?? id;
  }, [members]);

  const otherGroupsByMember = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const group of groups) {
      for (const memberId of group.member_ids) {
        if (group.id === editingId) continue;
        const names = map.get(memberId) ?? [];
        names.push(group.name);
        map.set(memberId, names);
      }
    }
    return map;
  }, [groups, editingId]);

  const openCreate = () => {
    setEditingId(null);
    setDraft({ name: "", member_ids: [], webhook_url: "" });
    setMode("members");
    setError(null);
    setDialogOpen(true);
  };

  const openEdit = (group: WelinkRecipientGroup) => {
    setEditingId(group.id);
    setDraft({
      name: group.name,
      member_ids: [...group.member_ids],
      webhook_url: group.webhook_url ?? "",
    });
    setMode(group.webhook_url ? "webhook" : "members");
    setError(null);
    setDialogOpen(true);
  };

  const switchMode = (next: GroupMode) => {
    setMode(next);
    setError(null);
  };

  const submit = () => {
    const name = draft.name.trim();
    if (!name) {
      setError(t(($) => $.groups.name_required));
      return;
    }
    if (groups.some((group) => group.name === name && group.id !== editingId)) {
      setError(t(($) => $.groups.name_duplicate));
      return;
    }
    let memberIds: string[] = [];
    let webhookUrl = "";
    if (mode === "webhook") {
      const invalid = webhookError(draft.webhook_url);
      if (invalid === "required") {
        setError(t(($) => $.groups.webhook_required));
        return;
      }
      if (invalid === "invalid") {
        setError(t(($) => $.groups.webhook_invalid));
        return;
      }
      webhookUrl = draft.webhook_url.trim();
    } else {
      if (draft.member_ids.length === 0) {
        setError(t(($) => $.groups.members_required));
        return;
      }
      memberIds = draft.member_ids;
    }
    const next: WelinkRecipientGroup[] = editingId
      ? groups.map((group) =>
          group.id === editingId
            ? { id: group.id, name, member_ids: memberIds, webhook_url: webhookUrl }
            : group,
        )
      : [...groups, { id: "", name, member_ids: memberIds, webhook_url: webhookUrl }];
    onSave(next);
    setDialogOpen(false);
  };

  const removeGroup = (group: WelinkRecipientGroup) => {
    onSave(groups.filter((item) => item.id !== group.id));
  };

  return (
    <div className="space-y-4" data-testid="welink-groups-tab">
      <div className="flex items-center justify-between gap-3">
        <p className="text-label text-muted-foreground">{t(($) => $.groups.description)}</p>
        {canWrite ? (
          <Button onClick={openCreate} data-testid="welink-group-new">
            <Plus aria-hidden="true" className="size-4" />
            {t(($) => $.groups.new)}
          </Button>
        ) : null}
      </div>

      {groups.length === 0 ? (
        <div
          className="flex flex-col items-center gap-2 rounded-lg border border-border bg-card px-6 py-12 text-center"
          data-testid="welink-groups-empty"
        >
          <Users aria-hidden="true" className="size-6 text-muted-foreground" />
          <p className="text-label font-medium text-foreground">{t(($) => $.groups.empty_title)}</p>
          <p className="text-caption text-muted-foreground">{t(($) => $.groups.empty_description)}</p>
          {canWrite ? (
            <Button variant="outline" className="mt-2" onClick={openCreate}>
              <Plus aria-hidden="true" className="size-4" />
              {t(($) => $.groups.new)}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="welink-groups-grid">
          {groups.map((group) => {
            const isWebhook = Boolean(group.webhook_url);
            return (
              <article
                key={group.id || group.name}
                className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4"
                data-testid={`welink-group-${group.id || group.name}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <h3 className="truncate text-body font-medium text-foreground">{group.name}</h3>
                    <p className="text-caption text-muted-foreground">
                      {isWebhook
                        ? t(($) => $.groups.webhook_description)
                        : t(($) => $.groups.member_count, { count: group.member_ids.length })}
                    </p>
                  </div>
                  {canWrite ? (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        className="text-label text-info transition-colors hover:underline"
                        onClick={() => openEdit(group)}
                        data-testid={`welink-group-edit-${group.id || group.name}`}
                      >
                        {t(($) => $.policies.edit)}
                      </button>
                      <button
                        type="button"
                        className="text-muted-foreground transition-colors hover:text-destructive"
                        onClick={() => removeGroup(group)}
                        aria-label={t(($) => $.groups.delete, { name: group.name })}
                        data-testid={`welink-group-delete-${group.id || group.name}`}
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                      </button>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-1">
                  {isWebhook ? (
                    <RecipientChip title={group.webhook_url}>
                      <Bot aria-hidden="true" className="mr-1 size-3" />
                      {t(($) => $.groups.webhook_badge)}
                    </RecipientChip>
                  ) : (
                    <>
                      {group.member_ids.slice(0, 6).map((memberId) => (
                        <RecipientChip key={memberId}>{memberName(memberId)}</RecipientChip>
                      ))}
                      {group.member_ids.length > 6 ? (
                        <span className="inline-flex items-center px-1 text-caption text-muted-foreground">
                          +{group.member_ids.length - 6}
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg" showCloseButton>
          <DialogHeader>
            <DialogTitle>
              {editingId ? t(($) => $.groups.dialog_edit_title) : t(($) => $.groups.dialog_new_title)}
            </DialogTitle>
            <DialogDescription>{t(($) => $.groups.dialog_description)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1">
              <label
                htmlFor="welink-group-name"
                className="block text-label text-muted-foreground"
              >
                {t(($) => $.groups.name_label)}
              </label>
              <Input
                id="welink-group-name"
                value={draft.name}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, name: event.target.value }));
                  setError(null);
                }}
                placeholder={t(($) => $.groups.name_placeholder)}
                data-testid="welink-group-name-input"
              />
            </div>
            <div className="space-y-2">
              <span className="block text-label text-muted-foreground">
                {t(($) => $.groups.mode_label)}
              </span>
              <div
                className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-1"
                role="radiogroup"
                aria-label={t(($) => $.groups.mode_label)}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "members"}
                  data-testid="welink-group-mode-members"
                  onClick={() => switchMode("members")}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-label transition-colors",
                    mode === "members"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Users aria-hidden="true" className="size-3.5" />
                  {t(($) => $.groups.mode_members)}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "webhook"}
                  data-testid="welink-group-mode-webhook"
                  onClick={() => switchMode("webhook")}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-label transition-colors",
                    mode === "webhook"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Bot aria-hidden="true" className="size-3.5" />
                  {t(($) => $.groups.mode_webhook)}
                </button>
              </div>
            </div>
            {mode === "webhook" ? (
              <div className="space-y-1">
                <label
                  htmlFor="welink-group-webhook"
                  className="block text-label text-muted-foreground"
                >
                  {t(($) => $.groups.webhook_label)}
                </label>
                <Input
                  id="welink-group-webhook"
                  value={draft.webhook_url}
                  onChange={(event) => {
                    setDraft((current) => ({ ...current, webhook_url: event.target.value }));
                    setError(null);
                  }}
                  placeholder={t(($) => $.groups.webhook_placeholder)}
                  data-testid="welink-group-webhook-input"
                />
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.groups.webhook_hint)}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-label text-muted-foreground">{t(($) => $.groups.members_label)}</span>
                  <span className="text-caption text-muted-foreground">
                    {t(($) => $.groups.selected_count, { count: draft.member_ids.length })}
                  </span>
                </div>
                <ul
                  className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border"
                  data-testid="welink-group-members"
                >
                  {members.map((member) => {
                    const selected = draft.member_ids.includes(member.user_id);
                    const otherGroups = otherGroupsByMember.get(member.user_id) ?? [];
                    const locked = otherGroups.length > 0;
                    const name = member.name || member.email;
                    return (
                      <li key={member.user_id}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={selected}
                          aria-disabled={locked || undefined}
                          disabled={locked}
                          data-testid={`welink-group-member-${member.user_id}`}
                          onClick={() => {
                            if (locked) return;
                            setDraft((current) => ({
                              ...current,
                              member_ids: selected
                                ? current.member_ids.filter((id) => id !== member.user_id)
                                : [...current.member_ids, member.user_id],
                            }));
                            setError(null);
                          }}
                          className={cn(
                            "flex w-full items-center gap-2 px-3 py-2 text-left transition-colors",
                            locked ? "cursor-not-allowed opacity-60" : "hover:bg-muted",
                          )}
                        >
                          <span
                            className={cn(
                              "flex size-4 shrink-0 items-center justify-center rounded-sm border border-input",
                              selected && "border-primary bg-primary text-primary-foreground",
                              locked && "border-muted-foreground/30 bg-muted",
                            )}
                          >
                            {selected ? <Check className="size-3" aria-hidden="true" /> : null}
                          </span>
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-label",
                              locked ? "text-muted-foreground" : "text-foreground",
                            )}
                          >
                            {name}
                          </span>
                          {locked ? (
                            <span className="shrink-0 text-caption text-muted-foreground">
                              {t(($) => $.groups.member_also_in, { groups: otherGroups.join("、") })}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <p className="text-caption text-muted-foreground">{t(($) => $.groups.member_exclusive_hint)}</p>
              </div>
            )}
            {error ? (
              <p className="text-label text-destructive" role="alert" data-testid="welink-group-error">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>
              {t(($) => $.policies.cancel)}
            </Button>
            <Button onClick={submit} disabled={saving} data-testid="welink-group-submit">
              {saving ? t(($) => $.saving) : t(($) => $.policies.save)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
