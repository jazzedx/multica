"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspaceId } from "@multica/core/hooks";
import { undoArchiveInboxBatch, useBatchInbox } from "@multica/core/inbox/mutations";
import { useInboxSelectionStore } from "@multica/core/inbox/selection-store";
import type { InboxBatchAction, InboxBatchResult } from "@multica/core/types";
import { isEditableShortcutTarget } from "@multica/core/shortcuts";
import { isImeComposing } from "@multica/core/utils";
import { AlarmClock, Archive, ArchiveRestore, CheckCheck, CircleDot, Trash2, Undo2 } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { cn } from "@multica/ui/lib/utils";
import { CollectionBatchBar } from "../../layout/collection-list";
import { useT } from "../../i18n";
import { beginInboxUndoAction, toastInboxUndo } from "./inbox-undo-toast";
import { InboxSnoozeMenu } from "./inbox-snooze-menu";
import type { InboxTab } from "./inbox-view";

/**
 * Selection state for an Inbox list: row keys in display order, Shift-range
 * selection anchored on the last clicked row, and Escape to leave the mode.
 * Keys that leave the list (filtered out, or removed by an action) are pruned.
 */
export function useInboxBatchSelection(keys: readonly string[], resetKey?: unknown) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const keySet = useMemo(() => new Set(keys), [keys]);

  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (keySet.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [keySet]);

  useEffect(() => {
    setSelected(new Set());
    anchorRef.current = null;
  }, [resetKey]);

  useEffect(() => {
    if (selected.size === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event)) return;
      if (isEditableShortcutTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      anchorRef.current = null;
      setSelected(new Set());
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [selected.size]);

  const toggle = useCallback((key: string, range = false) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const anchor = anchorRef.current;
      const currentKeys = keysRef.current;
      if (range && anchor && anchor !== key) {
        const a = currentKeys.indexOf(anchor);
        const b = currentKeys.indexOf(key);
        if (a >= 0 && b >= 0) {
          const [from, to] = a < b ? [a, b] : [b, a];
          for (let i = from; i <= to; i++) {
            const rangeKey = currentKeys[i];
            if (rangeKey) next.add(rangeKey);
          }
          return next;
        }
      }
      if (next.has(key)) next.delete(key);
      else next.add(key);
      anchorRef.current = key;
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    anchorRef.current = null;
    setSelected(new Set(keysRef.current));
  }, []);

  const clear = useCallback(() => {
    anchorRef.current = null;
    setSelected(new Set());
  }, []);

  const allSelected = keys.length > 0 && keys.every((key) => selected.has(key));
  const someSelected = selected.size > 0;

  return { selected, toggle, selectAll, clear, allSelected, someSelected };
}

/** One selected row as the batch API and the optimistic patches need it. */
export interface InboxBatchTarget {
  /** Inbox item id the batch endpoint takes; for a snoozed row, its `item_id`. */
  id: string;
  /** Row key (`issue_id ?? id`, or the snoozed issue id), for undo/return. */
  key: string;
  issueId: string | null;
  read?: boolean;
}

/**
 * Header checkbox for selecting every row in the current list (or the current
 * filter result). Rendered by the list header of each surface.
 */
export function InboxSelectAllCheckbox({
  allSelected,
  someSelected,
  count,
  onToggle,
  className,
}: {
  allSelected: boolean;
  someSelected: boolean;
  count: number;
  onToggle: () => void;
  className?: string;
}) {
  const { t } = useT("inbox");
  return (
    <button
      type="button"
      role="checkbox"
      aria-label={t(($) => $.batch.select_all)}
      aria-checked={allSelected ? true : someSelected ? "mixed" : false}
      disabled={count === 0}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
      className={cn(
        "-m-1 flex items-center p-1 disabled:cursor-not-allowed disabled:opacity-50",
        !allSelected && !someSelected && "opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100",
        className,
      )}
    >
      <Checkbox aria-hidden checked={allSelected} indeterminate={someSelected && !allSelected} tabIndex={-1} className="pointer-events-none" />
    </button>
  );
}

/**
 * Floating batch bar for the Inbox, Snoozed and Archived lists. Each tab
 * offers the actions that make sense for its rows; every action goes through
 * the server's explicit-set batch endpoint so partial failures are reported
 * per row.
 */
export function InboxBatchBar({
  tab,
  targets,
  onClear,
  onDone,
  placement = "absolute",
}: {
  tab: InboxTab;
  targets: readonly InboxBatchTarget[];
  onClear: () => void;
  /** Called after the server answers, before the selection is cleared. */
  onDone?: (action: InboxBatchAction, result: InboxBatchResult) => void;
  placement?: "absolute" | "fixed" | "inline";
}) {
  const { t } = useT("inbox");
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const batch = useBatchInbox();
  const [busy, setBusy] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const anyUnread = targets.some((target) => target.read !== true);
  const anyRead = targets.some((target) => target.read === true);

  const report = (action: InboxBatchAction, result: InboxBatchResult, turn?: number) => {
    const succeeded = result.items.length;
    const failed = result.failed.length;
    if (failed > 0) {
      toast.error(
        succeeded > 0
          ? t(($) => $.batch.toast_partial, { succeeded, failed })
          : t(($) => $.batch.toast_failed, { failed }),
      );
      return;
    }
    if (action === "archive" && turn !== undefined) {
      const restoredIds = result.items.filter((item) => item.count > 0).map((item) => item.id);
      toastInboxUndo(t(($) => $.batch.toast_archived, { count: result.count }), {
        label: t(($) => $.toasts.undo),
        turn,
        undo: () => {
          const store = useInboxSelectionStore.getState();
          for (const target of targets) store.returnRow(wsId, target.key);
          void undoArchiveInboxBatch(qc, wsId, restoredIds).catch((err: unknown) =>
            toast.error(err instanceof Error && err.message ? err.message : t(($) => $.errors.unarchive_failed)),
          );
        },
      });
      return;
    }
    const message = {
      archive: t(($) => $.batch.toast_archived, { count: result.count }),
      read: t(($) => $.batch.toast_read, { count: result.count }),
      unread: t(($) => $.batch.toast_unread, { count: result.count }),
      unarchive: t(($) => $.batch.toast_unarchived, { count: result.count }),
      snooze: t(($) => $.batch.toast_snoozed, { count: result.count }),
      unsnooze: t(($) => $.batch.toast_unsnoozed, { count: result.count }),
      delete: t(($) => $.batch.toast_deleted, { count: result.count }),
    }[action];
    toast.success(message);
  };

  const run = async (action: InboxBatchAction, until?: Date) => {
    if (targets.length === 0 || busy) return;
    setBusy(true);
    const turn = action === "archive" ? beginInboxUndoAction() : undefined;
    try {
      const result = await batch.mutateAsync({
        action,
        ids: targets.map((target) => target.id),
        until,
      });
      onDone?.(action, result);
      onClear();
      report(action, result, turn);
    } catch (err) {
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : t(($) => $.batch.toast_failed, { failed: targets.length }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <CollectionBatchBar count={targets.length} onClear={onClear} placement={placement}>
        {tab === "inbox" && (
          <>
            {anyUnread && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run("read")}>
                <CheckCheck className="mr-1 size-3.5" />
                {t(($) => $.batch.mark_read)}
              </Button>
            )}
            {anyRead && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run("unread")}>
                <CircleDot className="mr-1 size-3.5" />
                {t(($) => $.batch.mark_unread)}
              </Button>
            )}
            <InboxSnoozeMenu
              open={snoozeOpen}
              onOpenChange={setSnoozeOpen}
              onSnooze={(until) => void run("snooze", until)}
              side="top"
              align="end"
              trigger={
                <Button variant="ghost" size="sm" disabled={busy}>
                  <AlarmClock className="mr-1 size-3.5" />
                  {t(($) => $.batch.snooze)}
                </Button>
              }
            />
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run("archive")}>
              <Archive className="mr-1 size-3.5" />
              {t(($) => $.context_menu.archive)}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="mr-1 size-3.5" />
              {t(($) => $.context_menu.delete)}
            </Button>
          </>
        )}
        {tab === "snoozed" && (
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run("unsnooze")}>
              <Undo2 className="mr-1 size-3.5" />
              {t(($) => $.batch.unsnooze)}
            </Button>
            <InboxSnoozeMenu
              open={snoozeOpen}
              onOpenChange={setSnoozeOpen}
              onSnooze={(until) => void run("snooze", until)}
              side="top"
              align="end"
              trigger={
                <Button variant="ghost" size="sm" disabled={busy}>
                  <AlarmClock className="mr-1 size-3.5" />
                  {t(($) => $.snooze.change_time)}
                </Button>
              }
            />
          </>
        )}
        {tab === "archived" && (
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run("unarchive")}>
              <ArchiveRestore className="mr-1 size-3.5" />
              {t(($) => $.batch.unarchive)}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="mr-1 size-3.5" />
              {t(($) => $.context_menu.delete)}
            </Button>
          </>
        )}
      </CollectionBatchBar>

      <AlertDialog open={deleteOpen} onOpenChange={(open) => { if (!busy) setDeleteOpen(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.batch.delete_title, { count: targets.length })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.batch.delete_description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.delete_dialog.cancel)}</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={busy}
              aria-busy={busy}
              onClick={() => {
                setDeleteOpen(false);
                void run("delete");
              }}
            >
              {t(($) => $.context_menu.delete)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
