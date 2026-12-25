"use client";

import { useQuery } from "@tanstack/react-query";
import type { ServerAgentAccess, ServerConnection } from "@multica/core/resources";
import { agentListOptions } from "@multica/core/workspace/queries";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../i18n";
import { selectClass, useResourceText } from "./shared";

/** Which agents may run commands and read files on a server. */
export function ServerAgentAccessLabel({
  ws,
  server,
}: {
  ws: string;
  server: Pick<ServerConnection, "agent_access" | "allowed_agent_ids">;
}) {
  const t = useResourceText();
  const { t: settingsText } = useT("settings");
  const agents = useQuery(agentListOptions(ws));
  if (server.agent_access === "all") {
    return <span className="text-warning">{t("all_agents")}</span>;
  }
  if (server.allowed_agent_ids.length === 0) {
    return <span>{t("agent_access_none")}</span>;
  }
  const names = new Map((agents.data ?? []).map((a) => [a.id, a.name]));
  const listed = server.allowed_agent_ids.map(
    (id) => names.get(id) ?? t("agent_access_unknown_agent"),
  );
  return (
    <span>
      {settingsText(($) => $.resources.agent_access_list, {
        names: listed.join(", "),
      })}
    </span>
  );
}

/** Form control choosing all agents or an explicit list of agents. */
export function ServerAgentAccessField({
  ws,
  access,
  allowed,
  disabled,
  onAccessChange,
  onAllowedChange,
}: {
  ws: string;
  access: ServerAgentAccess;
  allowed: readonly string[];
  disabled?: boolean;
  onAccessChange: (next: ServerAgentAccess) => void;
  onAllowedChange: (next: string[]) => void;
}) {
  const t = useResourceText();
  const agents = useQuery(agentListOptions(ws));
  const chosen = new Set(allowed);
  // Archived agents cannot run tasks; keep them visible only while selected.
  const options = (agents.data ?? []).filter(
    (a) => !a.archived_at || chosen.has(a.id),
  );
  return (
    <div className="grid min-w-0 gap-1.5 text-label font-medium">
      <label className="grid gap-1.5">
        <span>{t("agent_access")}</span>
        <select
          className={selectClass}
          value={access}
          disabled={disabled}
          onChange={(e) => onAccessChange(e.target.value as ServerAgentAccess)}
        >
          <option value="selected">{t("agent_access_selected")}</option>
          <option value="all">{t("all_agents")}</option>
        </select>
      </label>
      <p className="text-caption font-normal text-muted-foreground">
        {t("agent_access_hint")}
      </p>
      {access === "selected" && (
        <div
          role="group"
          aria-label={t("agent_access")}
          className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2 font-normal"
        >
          {agents.isPending ? (
            <p className="text-caption text-muted-foreground">{t("loading")}</p>
          ) : options.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {t("agent_access_no_agents")}
            </p>
          ) : (
            options.map((a) => (
              <label key={a.id} className="flex items-center gap-2 text-body">
                <Checkbox
                  disabled={disabled}
                  checked={chosen.has(a.id)}
                  onCheckedChange={(checked) =>
                    onAllowedChange(
                      checked
                        ? [...allowed.filter((id) => id !== a.id), a.id]
                        : allowed.filter((id) => id !== a.id),
                    )
                  }
                />
                <span className="min-w-0 truncate">{a.name}</span>
              </label>
            ))
          )}
        </div>
      )}
    </div>
  );
}
