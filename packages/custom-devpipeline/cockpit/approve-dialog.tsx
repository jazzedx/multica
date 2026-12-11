"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { workflowHandoffPreviewOptions } from "@multica/core/issue-workflows";
import { useActorName } from "@multica/core/workspace/hooks";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { ArrowRight } from "@multica/ui/icons";
import { COCKPIT_COPY } from "./copy";

/**
 * Confirms a gate approval with the server's own preview: who the next
 * column's handler is, whether the previous executor is still running, and
 * the brief the handler receives. The dialog stays open until the write
 * succeeds, and keeps its data through the exit animation — `open` only
 * stops input here, it never gates the preview query.
 */
export function ApproveDialog({
  open,
  issue,
  toStatus,
  fromLabel,
  toLabel,
  pending,
  error,
  onCancel,
  onConfirm,
  onOpenChangeComplete,
}: {
  open: boolean;
  /** The task being approved; null keeps the dialog closed. */
  issue: { id: string; identifier: string } | null;
  toStatus: string;
  fromLabel: string;
  toLabel: string;
  pending: boolean;
  /** The write failed; the dialog says so instead of closing. */
  error: string | null;
  onCancel: () => void;
  onConfirm: (options: { stopPreviousRuns: boolean }) => void;
  onOpenChangeComplete?: (open: boolean) => void;
}) {
  const copy = COCKPIT_COPY.approve;
  const wsId = useWorkspaceId();
  const { getActorName } = useActorName();
  const [stop, setStop] = useState(true);
  const { data: preview, isPending, isError } = useQuery({
    ...workflowHandoffPreviewOptions(wsId, issue?.id ?? "", toStatus),
    enabled: issue !== null && toStatus !== "",
  });

  // Reset on a new target, not on `open`: resetting while the popup exits
  // would change the content mid-fade.
  useEffect(() => {
    setStop(true);
  }, [issue?.id, toStatus]);

  const runs = preview?.previous_runs.length ?? 0;
  const handlerName =
    preview?.handler_type && preview.handler_id
      ? getActorName(preview.handler_type, preview.handler_id)
      : null;

  return (
    <Dialog
      open={open && issue !== null}
      onOpenChange={(next) => !next && onCancel()}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{copy.dialogTitle}</DialogTitle>
          <DialogDescription>{copy.dialogDescription}</DialogDescription>
        </DialogHeader>

        {isPending ? (
          <div className="flex justify-center py-6">
            <Spinner className="size-4" />
          </div>
        ) : isError ? (
          <p className="text-body text-destructive">{copy.previewError}</p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 text-body">
              <span>{fromLabel}</span>
              <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
              <span>{toLabel}</span>
            </div>
            {handlerName && (
              <p className="text-body">
                {copy.handler}
                {COCKPIT_COPY.separator}
                {handlerName}
              </p>
            )}
            {runs > 0 && (
              <label className="flex cursor-pointer items-center gap-2 text-body">
                <Checkbox checked={stop} onCheckedChange={(value) => setStop(value === true)} />
                {copy.stopRuns}
              </label>
            )}
            <div>
              <p className="text-caption text-muted-foreground">{copy.brief}</p>
              <p className="mt-1 max-h-40 overflow-y-auto rounded-md border border-surface-border bg-page-canvas p-2 text-caption whitespace-pre-wrap">
                {preview?.brief ? preview.brief : copy.noBrief}
              </p>
            </div>
          </div>
        )}

        {error && <p className="text-body text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={pending}>
            {copy.cancel}
          </Button>
          <Button
            onClick={() => onConfirm({ stopPreviousRuns: stop && runs > 0 })}
            disabled={isPending || isError || pending}
            aria-busy={pending}
          >
            {pending ? copy.pending : copy.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
