"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BookOpen, Folder, Lock } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import {
  canMoveFolder,
  docKeys,
  docTreeOptions,
  sortDocNodes,
  useMoveDoc,
  useMoveDocFolder,
} from "@multica/core/docs";
import { useWorkspaceId } from "@multica/core/hooks";
import type { DocFolder, DocVisibility } from "@multica/core/types";
import { useT } from "../../i18n";
import { useDocsForkT } from "../i18n";
import { useCanReclaimDoc } from "./use-can-delete-doc";
import { DOC_BATCH_CONCURRENCY, settleWithLimit } from "./settle-with-limit";

export type MoveTarget =
  | { kind: "doc"; id: string; title: string }
  | { kind: "folder"; id: string; title: string };

interface Destination {
  folderId: string | null;
  visibility: DocVisibility;
}

/** Folders in tree order with their depth, for a flat indented picker. */
function flattenFolders(
  folders: readonly DocFolder[],
): { folder: DocFolder; depth: number }[] {
  const ids = new Set(folders.map((f) => f.id));
  const byParent = new Map<string | null, DocFolder[]>();
  for (const f of folders) {
    const parent = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), f]);
  }
  const out: { folder: DocFolder; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    const kids = sortDocNodes(byParent.get(parent) ?? [], "manual");
    for (const f of kids) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function sameDestination(a: Destination, b: Destination): boolean {
  return a.folderId === b.folderId && a.visibility === b.visibility;
}

export function MoveDialog({
  target,
  targets,
  onOpenChange,
  onMoved,
}: {
  target?: MoveTarget | null;
  /** A bulk selection, possibly of one item. */
  targets?: MoveTarget[];
  onOpenChange: (open: boolean) => void;
  /** Bulk only: the targets that moved, once the whole batch has settled. */
  onMoved?: (moved: MoveTarget[]) => void;
}) {
  const { t } = useT("docs");
  const { t: forkT } = useDocsForkT();
  const wsId = useWorkspaceId();
  const { data: tree } = useQuery(docTreeOptions(wsId));
  // Moves patch the tree optimistically per item; this dialog invalidates the
  // docs queries itself, once per submit, instead of once per item.
  const moveDoc = useMoveDoc({ invalidate: false });
  const moveFolder = useMoveDocFolder({ invalidate: false });
  const qc = useQueryClient();
  const canReclaim = useCanReclaimDoc();
  const [selected, setSelected] = useState<Destination | undefined>(undefined);

  const allTargets = useMemo(
    () => targets ?? (target ? [target] : []),
    [targets, target],
  );

  const folders = useMemo(() => tree?.folders ?? [], [tree]);
  const workspaceRows = useMemo(
    () => flattenFolders(folders.filter((f) => f.visibility !== "private")),
    [folders],
  );
  const privateRows = useMemo(
    () => flattenFolders(folders.filter((f) => f.visibility === "private")),
    [folders],
  );

  const itemOf = (moveTarget: MoveTarget) => {
    if (!tree) return null;
    return moveTarget.kind === "doc"
      ? (tree.docs.find((d) => d.id === moveTarget.id) ?? null)
      : (tree.folders.find((f) => f.id === moveTarget.id) ?? null);
  };

  const currentOf = (moveTarget: MoveTarget): Destination => {
    const item = itemOf(moveTarget);
    if (!item) return { folderId: null, visibility: "workspace" };
    const vis: DocVisibility =
      item.visibility === "private" ? "private" : "workspace";
    const parentId =
      moveTarget.kind === "doc"
        ? (item as { folderId: string | null }).folderId
        : (item as { parentId: string | null }).parentId;
    return { folderId: parentId, visibility: vis };
  };

  const currents = allTargets.map((moveTarget) => currentOf(moveTarget));

  const canMoveToPrivate =
    allTargets.length > 0 &&
    allTargets.every((moveTarget) => {
      const item = itemOf(moveTarget);
      return !!item && (item.visibility === "private" || canReclaim(item));
    });

  const allowed = (dest: Destination) => {
    if (allTargets.length === 0) return false;
    if (dest.visibility === "private" && !canMoveToPrivate) return false;
    return allTargets.every(
      (moveTarget) =>
        moveTarget.kind === "doc" ||
        (dest.folderId !== moveTarget.id &&
          canMoveFolder(folders, moveTarget.id, dest.folderId)),
    );
  };

  const close = () => {
    setSelected(undefined);
    onOpenChange(false);
  };

  const firstCurrent = currents[0];
  const allSameCurrent =
    firstCurrent !== undefined &&
    currents.every((current) => sameDestination(current, firstCurrent));
  const choice = selected ?? (allSameCurrent ? firstCurrent : selected);
  const unchanged =
    choice === undefined ||
    currents.every((current) => sameDestination(current, choice));
  const visibilityChanges =
    choice !== undefined &&
    currents.some((current) => current.visibility !== choice.visibility);

  const submit = () => {
    if (allTargets.length === 0 || choice === undefined || unchanged) return close();
    const request = (moveTarget: MoveTarget, index: number): Promise<unknown> => {
      const visibility =
        choice.visibility !== currents[index]?.visibility ? choice.visibility : undefined;
      return moveTarget.kind === "doc"
        ? moveDoc.mutateAsync({
            id: moveTarget.id,
            folderId: choice.folderId,
            visibility,
          })
        : moveFolder.mutateAsync({
            id: moveTarget.id,
            parentId: choice.folderId,
            visibility,
          });
    };
    close();
    if (!targets) {
      const moveFailedMessage = t(($) => $.errors.move);
      const onFailure = (error: unknown) =>
        toast.error(
          error instanceof Error && error.message ? error.message : moveFailedMessage,
        );
      void request(allTargets[0]!, 0)
        .catch(onFailure)
        .finally(() => void qc.invalidateQueries({ queryKey: docKeys.all(wsId) }));
      return;
    }
    // A bulk move keeps a few requests in flight and refreshes the docs
    // queries once when the whole batch has settled.
    void settleWithLimit(allTargets, DOC_BATCH_CONCURRENCY, request).then((settled) => {
      void qc.invalidateQueries({ queryKey: docKeys.all(wsId) });
      const moved = allTargets.filter((_, index) => settled[index]?.status === "fulfilled");
      const failed = allTargets.length - moved.length;
      if (failed > 0) toast.error(forkT(($) => $.move.failed, { count: failed }));
      onMoved?.(moved);
    });
  };

  const option = (
    dest: Destination,
    label: string,
    icon: React.ReactNode,
    depth = 0,
  ) => {
    const disabled = !allowed(dest);
    const isCurrent =
      currents.length > 0 && currents.every((cur) => sameDestination(dest, cur));
    const isSelected = choice !== undefined && sameDestination(dest, choice);
    return (
      <button
        key={`${dest.visibility}:${dest.folderId ?? "root"}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        disabled={disabled}
        onClick={() => setSelected(dest)}
        style={{ paddingLeft: 8 + depth * 16 }}
        className={cn(
          "flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-body outline-none transition-colors focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40",
          isSelected
            ? "bg-surface-selected text-surface-selected-foreground"
            : "hover:bg-surface-hover",
        )}
      >
        <span className="shrink-0 text-muted-foreground [&_svg]:size-4">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {isCurrent && (
          <span className="shrink-0 text-caption text-faint-foreground">
            {t(($) => $.move.current)}
          </span>
        )}
      </button>
    );
  };

  const confirmLabel = !visibilityChanges
    ? t(($) => $.move.confirm)
    : choice?.visibility === "workspace"
      ? t(($) => $.move.confirm_publish)
      : t(($) => $.move.confirm_private);

  return (
    <Dialog
      open={allTargets.length > 0}
      onOpenChange={(open) => (open ? onOpenChange(true) : close())}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="min-w-0 truncate">
            {allTargets.length > 1
              ? t(($) => $.bulk.move_title, { count: allTargets.length })
              : t(($) => $.move.title, { title: allTargets[0]?.title || t(($) => $.untitled) })}
          </DialogTitle>
        </DialogHeader>
        <div
          role="listbox"
          aria-label={t(($) => $.move.destination)}
          className="max-h-80 min-w-0 overflow-y-auto"
        >
          <p className="px-2 pt-1 pb-1 text-caption font-medium text-muted-foreground">
            {t(($) => $.tree.section_workspace)}
          </p>
          {option(
            { folderId: null, visibility: "workspace" },
            t(($) => $.move.workspace_root),
            <BookOpen />,
          )}
          {workspaceRows.map(({ folder, depth }) =>
            option(
              { folderId: folder.id, visibility: "workspace" },
              folder.title,
              <Folder />,
              depth + 1,
            ),
          )}

          {canMoveToPrivate && (
            <>
              <p className="mt-3 flex items-center gap-1 px-2 pt-1 pb-1 text-caption font-medium text-muted-foreground">
                <Lock className="size-3 text-faint-foreground" />
                <span>{t(($) => $.tree.section_private)}</span>
              </p>
              {option(
                { folderId: null, visibility: "private" },
                t(($) => $.move.private_root),
                <Lock />,
              )}
              {privateRows.map(({ folder, depth }) =>
                option(
                  { folderId: folder.id, visibility: "private" },
                  folder.title,
                  <Folder />,
                  depth + 1,
                ),
              )}
            </>
          )}
        </div>
        {visibilityChanges && choice && (
          <p className="text-caption text-muted-foreground">
            {choice.visibility === "workspace"
              ? t(($) => $.move.hint_publish)
              : t(($) => $.move.hint_private)}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t(($) => $.actions.cancel)}
          </Button>
          <Button
            onClick={submit}
            disabled={unchanged || moveDoc.isPending || moveFolder.isPending}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
