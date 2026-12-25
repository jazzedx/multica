"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import type { Agent, MemberWithUser } from "@multica/core/types";
import { humanMembers } from "@multica/core/workspace/members";
import { agentEditorsOptions, workspaceKeys } from "@multica/core/workspace/queries";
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
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Switch } from "@multica/ui/components/ui/switch";
import { useLocale, useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection } from "../../settings/components/settings-layout";

type EditorAction = { userId: string; enabled: boolean } | { revision: string };

export function AgentEditorSettings({
  agent,
  members,
  ownerId,
}: {
  agent: Agent;
  members: MemberWithUser[];
  ownerId: string;
}) {
  const wsId = useWorkspaceId();
  const { t } = useT("agents");
  const locale = useLocale();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [revision, setRevision] = useState<string | null>(null);
  const editors = useQuery(agentEditorsOptions(wsId, agent.id, ownerId));
  const action = useMutation({
    mutationFn: (input: EditorAction) => "revision" in input
      ? api.restoreAgentEdit(agent.id, input.revision, wsId)
      : api.setAgentEditor(agent.id, input.userId, input.enabled, wsId),
    onSuccess: (_, input) => {
      if ("revision" in input) toast.success(t(($) => $.editors.restored));
    },
    onError: (_, input) => {
      toast.error("revision" in input ? t(($) => $.editors.restore_failed) : t(($) => $.editors.failed));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) }),
  });

  const targets = agent.invocation_targets ?? [];
  const all = targets.some((target) => target.target_type === "workspace");
  const shared = new Set(targets.filter((target) => target.target_type === "member").map((target) => target.target_id));
  const eligible = humanMembers(members).filter((m) =>
    agent.permission_mode === "public_to" && m.role === "member" &&
    m.user_id !== ownerId && (all || shared.has(m.user_id)),
  );
  const term = search.trim().toLowerCase();
  const filtered = eligible.length <= 6 ? eligible : eligible.filter((m) => !term || [m.name, m.email].some((value) => value?.toLowerCase().includes(term)));
  const fields = new Map([
    ["name", t(($) => $.inspector.name_label)],
    ["description", t(($) => $.inspector.description_label)],
    ["instructions", t(($) => $.tabs.instructions)],
    ["skills", t(($) => $.tabs.skills)],
  ]);
  const title = t(($) => $.editors.title);
  if (editors.isPending) return null;
  if (editors.isError || !editors.data.can_edit) {
    return (
      <SettingsSection title={title}>
        <Button variant="outline" size="sm" onClick={() => void editors.refetch()}>
          {t(($) => $.editors.retry)}
        </Button>
      </SettingsSection>
    );
  }

  return (
    <>
      <SettingsSection title={title} description={eligible.length ? t(($) => $.editors.hint) : t(($) => $.editors.share_first)}>
        {eligible.length > 6 && (
          <Input
            type="search"
            value={search}
            aria-label={t(($) => $.editors.search)}
            placeholder={t(($) => $.editors.search)}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
        {eligible.length > 0 && (
          <SettingsCard className="max-h-64 overflow-y-auto">
            {filtered.length === 0 && (
              <p className="p-4 text-body text-muted-foreground">{t(($) => $.access.members_empty)}</p>
            )}
            {filtered.map((member) => (
              <SettingsRow key={member.user_id} label={member.name || member.email} description={member.email}>
                <Switch
                  aria-label={t(($) => $.editors.toggle, { name: member.name || member.email })}
                  checked={editors.data.editor_ids.includes(member.user_id)}
                  disabled={action.isPending}
                  onCheckedChange={(enabled) => action.mutate({ userId: member.user_id, enabled })}
                />
              </SettingsRow>
            ))}
          </SettingsCard>
        )}
      </SettingsSection>
      {editors.data.history.length > 0 && (
        <SettingsSection title={t(($) => $.editors.history)}>
          <SettingsCard className="max-h-64 overflow-y-auto">
            {editors.data.history.map((entry) => (
              <SettingsRow
                key={entry.id}
                label={members.find((m) => m.user_id === entry.actor_id)?.name || t(($) => $.editors.former)}
                description={[
                  new Date(entry.created_at).toLocaleString(locale),
                  ...entry.fields.map((field) => fields.get(field)),
                ].filter(Boolean).join(" · ")}
              >
                <Button variant="outline" size="sm" disabled={action.isPending} onClick={() => setRevision(entry.id)}>
                  {t(($) => $.editors.restore)}
                </Button>
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      <AlertDialog open={!!revision} onOpenChange={(open) => { if (!open) setRevision(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.editors.restore)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.editors.confirm)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.inspector.cancel)}</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (revision) action.mutate({ revision });
              setRevision(null);
            }}>
              {t(($) => $.editors.restore)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
