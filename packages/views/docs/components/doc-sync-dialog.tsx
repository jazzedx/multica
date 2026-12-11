"use client";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  docSyncSourcesOptions,
  docTreeOptions,
  useCreateDocSyncSource,
  useDeleteDocSyncSource,
  useRunDocSync,
} from "@multica/core/docs";
import { workspaceMcpServersOptions } from "@multica/core/workspace";
import { useWorkspaceId } from "@multica/core/hooks";
import type { DocSyncProvider, DocSyncSource } from "@multica/core/types";
import { useT } from "../../i18n";

const NO_FOLDER = "root";
const NO_SERVER = "";

/** Mirrors one remote wiki's page tree into Docs. One-way: the remote wiki is
 *  the only author. */
export function DocSyncDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT("docs");
  const wsId = useWorkspaceId();
  const sources = useQuery({ ...docSyncSourcesOptions(wsId), enabled: open });
  const tree = useQuery(docTreeOptions(wsId));
  const servers = useQuery({ ...workspaceMcpServersOptions(wsId), enabled: open });
  const createSource = useCreateDocSyncSource();
  const deleteSource = useDeleteDocSyncSource();
  const runSync = useRunDocSync();

  const [name, setName] = useState("");
  const [provider, setProvider] = useState<DocSyncProvider>("confluence");
  const [mcpServerId, setMcpServerId] = useState(NO_SERVER);
  const [space, setSpace] = useState("");
  const [rootId, setRootId] = useState("");
  const [targetFolderId, setTargetFolderId] = useState(NO_FOLDER);

  const adapter = provider === "confluence" ? "confluence" : "ones-wiki";
  const candidates = useMemo(
    () =>
      (servers.data ?? []).filter(
        (server) =>
          server.transport === "relay-adapter" &&
          server.adapter === adapter &&
          Boolean(server.relay_id) &&
          server.personal_auth === true,
      ),
    [servers.data, adapter],
  );
  const folderOptions = useMemo(() => {
    const folders = tree.data?.folders ?? [];
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const depth = (id: string | null): number => {
      let level = 0;
      let current = id;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        seen.add(current);
        const folder = byId.get(current);
        current = folder?.parentId ?? null;
        if (current) level++;
      }
      return level;
    };
    return [...folders]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((folder) => ({
        value: folder.id,
        label: `${"　".repeat(depth(folder.id))}${folder.title}`,
      }));
  }, [tree.data]);

  const reset = () => {
    setName("");
    setProvider("confluence");
    setMcpServerId(NO_SERVER);
    setSpace("");
    setRootId("");
    setTargetFolderId(NO_FOLDER);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !mcpServerId) return;
    try {
      const source = await createSource.mutateAsync({
        name: name.trim(),
        provider,
        mcpServerId,
        remoteSpace: space.trim(),
        remoteRootId: rootId.trim(),
        targetFolderId: targetFolderId === NO_FOLDER ? null : targetFolderId,
      });
      reset();
      try {
        await runSync.mutateAsync(source.id);
        toast.success(t(($) => $.sync.started));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.run));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.create));
    }
  };

  const run = async (source: DocSyncSource) => {
    try {
      await runSync.mutateAsync(source.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.run));
    }
  };

  const remove = async (source: DocSyncSource) => {
    if (!window.confirm(t(($) => $.sync.delete_confirm, { name: source.name }))) return;
    try {
      await deleteSource.mutateAsync(source.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.delete));
    }
  };

  const providerItems = [
    { value: "confluence", label: t(($) => $.sync.provider_confluence) },
    { value: "ones", label: t(($) => $.sync.provider_ones) },
  ];
  const serverItems = candidates.map((server) => ({
    value: server.id,
    label: server.name,
  }));
  const folderItems = [
    { value: NO_FOLDER, label: t(($) => $.sync.root_folder) },
    ...folderOptions,
  ];
  const busy = createSource.isPending || runSync.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.sync.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.sync.description)}</DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-3">
          <label className="block space-y-1 text-body">
            <span className="text-muted-foreground">{t(($) => $.sync.name)}</span>
            <Input
              value={name}
              maxLength={120}
              placeholder={t(($) => $.sync.name_placeholder)}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1 text-body">
              <span className="text-muted-foreground">{t(($) => $.sync.provider)}</span>
              <Select
                items={providerItems}
                value={provider}
                onValueChange={(value) => {
                  if (!value) return;
                  setProvider(value as DocSyncProvider);
                  setMcpServerId(NO_SERVER);
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue>
                    {providerItems.find((item) => item.value === provider)?.label}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {providerItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1 text-body">
              <span className="text-muted-foreground">{t(($) => $.sync.mcp_server)}</span>
              <Select
                items={serverItems}
                value={mcpServerId}
                onValueChange={(value) => setMcpServerId(value ?? NO_SERVER)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue>
                    {serverItems.find((item) => item.value === mcpServerId)?.label ??
                      t(($) => $.sync.mcp_placeholder)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {serverItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {servers.isSuccess && candidates.length === 0 && (
            <p className="text-caption text-muted-foreground">
              {t(($) => $.sync.mcp_hint)}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-body">
              <span className="text-muted-foreground">{t(($) => $.sync.space)}</span>
              <Input
                value={space}
                maxLength={200}
                placeholder={t(($) => $.sync.space_placeholder)}
                onChange={(event) => setSpace(event.target.value)}
              />
            </label>
            <label className="block space-y-1 text-body">
              <span className="text-muted-foreground">{t(($) => $.sync.root)}</span>
              <Input
                value={rootId}
                maxLength={200}
                placeholder={t(($) => $.sync.root_placeholder)}
                onChange={(event) => setRootId(event.target.value)}
              />
            </label>
          </div>
          <div className="space-y-1 text-body">
            <span className="text-muted-foreground">{t(($) => $.sync.target)}</span>
            <Select
              items={folderItems}
              value={targetFolderId}
              onValueChange={(value) => setTargetFolderId(value ?? NO_FOLDER)}
            >
              <SelectTrigger className="w-full">
                <SelectValue>
                  {folderItems.find((item) => item.value === targetFolderId)?.label}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {folderItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t(($) => $.actions.cancel)}
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || !mcpServerId}>
              {t(($) => $.sync.create)}
            </Button>
          </DialogFooter>
        </form>

        <div className="mt-2 space-y-2">
          {sources.isSuccess && !sources.data.length && (
            <p className="text-caption text-muted-foreground">{t(($) => $.sync.empty)}</p>
          )}
          {(sources.data ?? []).map((source) => (
            <div
              key={source.id}
              className="rounded-md border border-border p-3 text-body"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">{source.name}</p>
                  <p className="text-caption text-muted-foreground">
                    {source.provider === "confluence"
                      ? t(($) => $.sync.provider_confluence)
                      : t(($) => $.sync.provider_ones)}
                    {source.remoteSpace ? ` · ${source.remoteSpace}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-caption text-muted-foreground">
                    {source.lastStatus === "running"
                      ? t(($) => $.sync.status_running)
                      : source.lastStatus === "succeeded"
                        ? t(($) => $.sync.status_succeeded)
                        : source.lastStatus === "partial"
                          ? t(($) => $.sync.status_partial)
                          : source.lastStatus === "failed"
                            ? t(($) => $.sync.status_failed)
                            : t(($) => $.sync.status_never)}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={runSync.isPending || source.lastStatus === "running"}
                    onClick={() => void run(source)}
                  >
                    {t(($) => $.sync.run)}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={deleteSource.isPending}
                    onClick={() => void remove(source)}
                  >
                    {t(($) => $.sync.delete)}
                  </Button>
                </div>
              </div>
              {source.lastRun && (
                <p className="mt-1 text-caption text-muted-foreground">
                  {t(($) => $.sync.summary, {
                    created: String(source.lastRun.docsCreated),
                    updated: String(source.lastRun.docsUpdated),
                    deleted: String(source.lastRun.docsDeleted),
                  })}
                </p>
              )}
              {source.lastError && (
                <p className="mt-1 whitespace-pre-wrap text-caption text-destructive">
                  {source.lastError}
                </p>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
