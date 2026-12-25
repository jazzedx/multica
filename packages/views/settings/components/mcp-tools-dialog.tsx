"use client";

import { useMemo, useState } from "react";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import type { WorkspaceMcpServer } from "@multica/core/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "@multica/ui/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { workspaceMcpToolsOptions } from "@multica/core/workspace/queries";
import { useT } from "../../i18n";

/**
 * The tool list behind one workspace MCP server's count badge. The list comes
 * from the server's live tools/list, so an unreachable server shows an error
 * with a retry rather than an empty list.
 */
export function McpToolsDialog({
  wsId,
  server,
  onClose,
}: {
  wsId: string;
  server: Pick<WorkspaceMcpServer, "id" | "name" | "adapter" | "personal_auth" | "relay_id"> | null;
  onClose: () => void;
}) {
  const { t } = useT("settings");
  return (
    <Dialog open={server !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92%] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t(($) => $.mcp_tools.dialog_title, { name: server?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>{t(($) => $.mcp_tools.dialog_description)}</DialogDescription>
        </DialogHeader>
        {server ? <McpToolsBody key={server.id} wsId={wsId} server={server} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function McpToolsBody({
  wsId,
  server,
}: {
  wsId: string;
  server: Pick<WorkspaceMcpServer, "id" | "name" | "adapter" | "personal_auth" | "relay_id">;
}) {
  const { t } = useT("settings");
  const [search, setSearch] = useState("");
  const toolsQuery = useQuery(workspaceMcpToolsOptions(wsId, server.id));
  const tools = useMemo(() => toolsQuery.data ?? [], [toolsQuery.data]);
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (needle === "") return tools;
    return tools.filter(
      (tool) =>
        tool.name.toLowerCase().includes(needle) ||
        tool.description.toLowerCase().includes(needle),
    );
  }, [tools, search]);

  return (
    <div className="space-y-3">
      {server.adapter === "ones" && server.personal_auth && server.relay_id ? (
        <PersonalOnesAccess key={server.relay_id} wsId={wsId} serverId={server.id} relayId={server.relay_id} />
      ) : null}
      {toolsQuery.isLoading ? (
        <div className="flex items-center justify-center py-10 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        </div>
      ) : toolsQuery.isError ? (
        <div className="space-y-3 rounded-lg border border-surface-border px-4 py-6 text-center">
          <p className="text-body text-muted-foreground">{t(($) => $.mcp_tools.load_failed)}</p>
          <Button size="sm" variant="secondary" onClick={() => void toolsQuery.refetch()}>
            {t(($) => $.mcp_tools.retry)}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                className="pl-8"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t(($) => $.mcp_tools.search_placeholder)}
                aria-label={t(($) => $.mcp_tools.search_placeholder)}
              />
            </div>
            <span className="shrink-0 text-caption text-muted-foreground">
              {t(($) => $.mcp_tools.count, { count: tools.length })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={toolsQuery.isFetching}
              onClick={() => void toolsQuery.refetch()}
            >
              {toolsQuery.isFetching ? (
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
              ) : null}
              {t(($) => $.mcp_tools.refresh)}
            </Button>
          </div>
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-body text-muted-foreground">
              {tools.length === 0
                ? t(($) => $.mcp_tools.empty)
                : t(($) => $.mcp_tools.no_match)}
            </p>
          ) : (
            <ul className="max-h-[50vh] divide-y divide-surface-border overflow-y-auto rounded-lg border border-surface-border">
              {filtered.map((tool) => (
                <li key={tool.name} className="px-4 py-3">
                  <p className="break-all font-mono text-body font-medium">{tool.name}</p>
                  {tool.description ? (
                    <p className="mt-1 whitespace-pre-line text-caption text-muted-foreground">
                      {tool.description}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The tool-count badge on one MCP server row. Clicking opens the tool list.
 * A failed probe renders as "unknown" instead of 0 tools.
 */
export function McpToolCountButton({
  wsId,
  serverId,
  serverName,
  onOpen,
}: {
  wsId: string;
  serverId: string;
  serverName: string;
  onOpen: () => void;
}) {
  const { t } = useT("settings");
  const toolsQuery = useQuery(workspaceMcpToolsOptions(wsId, serverId));
  const label = toolsQuery.isLoading
    ? t(($) => $.mcp_tools.loading)
    : toolsQuery.isError
      ? t(($) => $.mcp_tools.unknown)
      : t(($) => $.mcp_tools.count, { count: toolsQuery.data?.length ?? 0 });
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="h-7 px-2 text-caption"
      aria-label={t(($) => $.mcp_tools.view_aria, { name: serverName, count: toolsQuery.data?.length ?? 0 })}
      disabled={toolsQuery.isLoading}
      onClick={onOpen}
    >
      {toolsQuery.isFetching && !toolsQuery.isLoading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
      ) : null}
      {label}
    </Button>
  );
}

function PersonalOnesAccess({ wsId, serverId, relayId }: { wsId: string; serverId: string; relayId: string }) {
  const { t } = useT("settings");
  const user = useAuthStore((s) => s.user?.id);
  const client = useQueryClient();
  const key = ["workspaces", wsId, "ones-authorization", serverId, relayId, user] as const;
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.personalOnesAuthorization(wsId, serverId, relayId, "GET"),
    enabled: !!user,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<"checked" | "no_items" | "failed" | null>(null);

  async function submit(method: "PUT" | "DELETE" | "POST", token?: string) {
    if (busy) return;
    setBusy(true);
    setResult(null);
    setConfirm(false);
    try {
      const ok = await api.personalOnesAuthorization(wsId, serverId, relayId, method, token);
      if (method === "POST") {
        setResult(ok ? "checked" : "no_items");
      } else {
        await client.invalidateQueries({ queryKey: key });
        await client.invalidateQueries({ queryKey: workspaceMcpToolsOptions(wsId, serverId).queryKey });
      }
    } catch {
      setResult("failed");
    } finally {
      setBusy(false);
    }
  }

  if (status.isError) return <p role="alert" className="text-caption text-destructive">{t(($) => $.ones_access.required)}</p>;
  if (status.isPending) return null;
  return (
    <form className="space-y-2 rounded-lg border border-surface-border p-3" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const token = String(new FormData(form).get("authorization") ?? "").trim();
      form.reset();
      if (token) void submit("PUT", token);
    }}>
      <label className="block space-y-1 text-body font-medium">
        <span>{t(($) => $.ones_access.title)}{status.data ? " · " + t(($) => $.poisson.connected) : null}</span>
        <Input type="password" name="authorization" autoComplete="off" required maxLength={4096} disabled={busy} />
      </label>
      <p className="text-caption text-muted-foreground">{t(($) => $.ones_access.hint)}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy}>{t(($) => $.poisson.save)}</Button>
        {status.data ? (
          <>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void submit("POST")}>{t(($) => $.resources.test_connection)}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => confirm ? void submit("DELETE") : setConfirm(true)}>
              {confirm ? t(($) => $.poisson.confirm) : t(($) => $.poisson.remove)}
            </Button>
            {confirm ? <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t(($) => $.poisson.cancel)}</Button> : null}
          </>
        ) : null}
      </div>
      {result ? <p className="text-caption" role="status">{t(($) => $.ones_access[result])}</p> : null}
    </form>
  );
}
