"use client";
import { useEffect, useMemo, useState } from "react";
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
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { OctagonXIcon } from "@multica/ui/icons";
import {
  docSyncSourcesOptions,
  docSyncSourceTreeOptions,
  docTreeOptions,
  useDeleteDocSyncSource,
  useRunDocSync,
  useUpdateDocSyncSource,
} from "@multica/core/docs";
import { useWorkspaceId } from "@multica/core/hooks";
import type { DocSyncProvider, DocSyncSource } from "@multica/core/types";
import { useT } from "../../i18n";
import { buildRemoteTree, visibleRemoteRows } from "./doc-sync-tree";

const NO_FOLDER = "root";

/**
 * The installed sources, kept out of the "sync from an external knowledge
 * base" dialog: adding a source and looking after the ones already there are
 * different jobs. A source can be renamed, pointed at another folder, have its
 * page range changed — re-read with the connection it already stores — be
 * paused, or be removed.
 */
export function DocSyncSourcesPanel({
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
  const runSync = useRunDocSync();
  const deleteSource = useDeleteDocSyncSource();
  const updateSource = useUpdateDocSyncSource();
  const [editing, setEditing] = useState<DocSyncSource | null>(null);

  const busy = runSync.isPending || deleteSource.isPending || updateSource.isPending;

  const folderItems = useMemo(() => {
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

  const run = async (source: DocSyncSource) => {
    try {
      await runSync.mutateAsync(source.id);
      toast.success(t(($) => $.sync.started));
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

  const toggle = async (source: DocSyncSource) => {
    try {
      await updateSource.mutateAsync({ id: source.id, enabled: !source.enabled });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.update));
    }
  };

  useEffect(() => {
    if (!open) setEditing(null);
  }, [open]);

  const providerLabel = (provider: DocSyncProvider) =>
    provider === "ones"
      ? t(($) => $.sync.provider_ones)
      : provider === "confluence"
        ? t(($) => $.sync.provider_confluence)
        : provider === "feishu"
          ? t(($) => $.sync.provider_feishu)
          : t(($) => $.sync.provider_dingtalk);

  const statusLabel = (source: DocSyncSource) =>
    source.lastStatus === "running"
      ? t(($) => $.sync.status_running)
      : source.lastStatus === "succeeded"
        ? t(($) => $.sync.status_succeeded)
        : source.lastStatus === "partial"
          ? t(($) => $.sync.status_partial)
          : source.lastStatus === "failed"
            ? t(($) => $.sync.status_failed)
            : t(($) => $.sync.status_never);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[86vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]">
        <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-12">
          <DialogTitle className="text-body">{t(($) => $.sync.manage_title)}</DialogTitle>
          <DialogDescription className="text-caption">
            {t(($) => $.sync.manage_description)}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-[320px] flex-1 overflow-y-auto px-5 py-4">
          {editing ? (
            <EditSource
              source={editing}
              folderItems={folderItems}
              busy={busy}
              onCancel={() => setEditing(null)}
              onSave={async (input) => {
                try {
                  await updateSource.mutateAsync({ id: editing.id, ...input });
                  toast.success(t(($) => $.sync.saved));
                  setEditing(null);
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.update));
                }
              }}
            />
          ) : (
            <div className="space-y-3">
              {sources.isPending && (
                <p className="flex items-center justify-center gap-2 py-10 text-caption text-muted-foreground">
                  <Spinner className="size-3.5" />
                </p>
              )}
              {sources.isSuccess && !(sources.data ?? []).length && (
                <p className="py-10 text-center text-caption text-muted-foreground">
                  {t(($) => $.sync.empty)}
                </p>
              )}
              {(sources.data ?? []).map((source) => (
                <div key={source.id} className="rounded-lg border border-border px-3 py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-body font-medium">{source.name}</span>
                        <Badge>{providerLabel(source.provider)}</Badge>
                        <Badge>
                          {source.connection === "relay"
                            ? t(($) => $.sync.connection_relay)
                            : t(($) => $.sync.connection_direct)}
                        </Badge>
                        {!source.enabled && <Badge>{t(($) => $.sync.disabled)}</Badge>}
                      </div>
                      {(source.remoteSpaceName || source.remoteSpace) && (
                        <p className="mt-0.5 truncate text-caption text-muted-foreground">
                          {source.remoteSpaceName || source.remoteSpace}
                        </p>
                      )}
                      <p className="mt-0.5 text-caption text-muted-foreground">
                        {statusLabel(source)}
                      </p>
                      {source.lastError && (
                        <p className="mt-1 line-clamp-2 text-caption text-destructive">{source.lastError}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-caption"
                        disabled={busy || !source.enabled || source.lastStatus === "running"}
                        onClick={() => void run(source)}
                      >
                        {t(($) => $.sync.run)}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-caption"
                        disabled={busy}
                        onClick={() => setEditing(source)}
                      >
                        {t(($) => $.sync.edit)}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-caption"
                        disabled={busy}
                        onClick={() => void toggle(source)}
                      >
                        {source.enabled ? t(($) => $.sync.disable) : t(($) => $.sync.enable)}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-caption text-destructive"
                        disabled={busy}
                        onClick={() => void remove(source)}
                      >
                        {t(($) => $.sync.delete)}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row justify-between gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t(($) => $.actions.cancel)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
      {children}
    </span>
  );
}

/** One source's editable fields. The page range is re-read from the source's
 *  own stored connection, so changing it never asks for the token again. */
function EditSource({
  source,
  folderItems,
  busy,
  onCancel,
  onSave,
}: {
  source: DocSyncSource;
  folderItems: { value: string; label: string }[];
  busy: boolean;
  onCancel: () => void;
  onSave: (input: {
    name: string;
    targetFolderId: string | null;
    remoteSelection: string[];
  }) => Promise<void>;
}) {
  const { t } = useT("docs");
  const wsId = useWorkspaceId();
  const [name, setName] = useState(source.name);
  const [target, setTarget] = useState(source.targetFolderId ?? NO_FOLDER);
  const [selection, setSelection] = useState<Set<string>>(() => new Set(source.remoteSelection));
  const treeQuery = useQuery(docSyncSourceTreeOptions(wsId, source.id));
  const nodes = useMemo(() => treeQuery.data ?? [], [treeQuery.data]);
  const { childMap, roots } = useMemo(() => buildRemoteTree(nodes), [nodes]);
  const rows = useMemo(() => visibleRemoteRows(roots, childMap, new Set(nodes.map((node) => node.id))), [roots, childMap, nodes]);

  const toggleNode = (id: string, checked: boolean) => {
    setSelection((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-[300px] flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <label className="block space-y-1.5">
          <span className="block text-caption text-muted-foreground">{t(($) => $.sync.name)}</span>
          <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="space-y-1.5">
          <span className="block text-caption text-muted-foreground">{t(($) => $.sync.target)}</span>
          <Select
            items={[{ value: NO_FOLDER, label: t(($) => $.sync.root_folder) }, ...folderItems]}
            value={target}
            onValueChange={(value) => setTarget(value ?? NO_FOLDER)}
          >
            <SelectTrigger className="w-full" aria-label={t(($) => $.sync.target)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} sideOffset={6}>
              {[{ value: NO_FOLDER, label: t(($) => $.sync.root_folder) }, ...folderItems].map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-caption text-muted-foreground">
          {t(($) => $.sync.page_range)} · {t(($) => $.sync.selected_count, { count: selection.size })}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-caption"
            disabled={!nodes.length}
            onClick={() => setSelection(new Set(nodes.map((node) => node.id)))}
          >
            {t(($) => $.sync.select_all)}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-caption"
            disabled={!selection.size}
            onClick={() => setSelection(new Set())}
          >
            {t(($) => $.sync.clear)}
          </Button>
        </div>
      </div>

      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
        {treeQuery.isPending && (
          <p className="flex items-center justify-center gap-2 px-2 py-8 text-caption text-muted-foreground">
            <Spinner className="size-3.5" />
            {t(($) => $.sync.pages_loading)}
          </p>
        )}
        {treeQuery.isError && (
          <div className="flex items-start gap-2 px-3 py-4 text-caption">
            <OctagonXIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            <p className="min-w-0 flex-1 break-words text-destructive">
              {treeQuery.error instanceof Error
                ? treeQuery.error.message
                : t(($) => $.sync.connect_failed)}
            </p>
          </div>
        )}
        {rows.map(({ node, depth }) => (
          <div
            key={node.id}
            className="flex items-center gap-1.5 rounded-sm py-1 pr-2 hover:bg-accent/60"
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <Checkbox
              checked={selection.has(node.id)}
              onCheckedChange={(value) => toggleNode(node.id, value === true)}
            />
            <span className="truncate text-body">{node.title || node.id}</span>
          </div>
        ))}
      </div>
      <p className="text-caption leading-relaxed text-muted-foreground">
        {t(($) => $.sync.pages_hint)}
      </p>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t(($) => $.sync.back)}
        </Button>
        <Button
          type="button"
          disabled={busy || !name.trim() || selection.size === 0}
          onClick={() =>
            void onSave({
              name: name.trim(),
              targetFolderId: target === NO_FOLDER ? null : target,
              remoteSelection: [...selection],
            })
          }
        >
          {t(($) => $.sync.save)}
        </Button>
      </div>
    </div>
  );
}
