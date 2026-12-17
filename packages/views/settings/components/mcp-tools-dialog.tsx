"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
  server: { id: string; name: string } | null;
  onClose: () => void;
}) {
  const { t } = useT("settings");
  return (
    <Dialog open={server !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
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
  server: { id: string; name: string };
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
