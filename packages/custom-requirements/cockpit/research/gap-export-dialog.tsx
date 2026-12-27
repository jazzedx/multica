"use client";

import { useEffect, useState } from "react";
import { Copy, Download } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import {
  GAP_KIND_LABELS,
  buildFollowUpExport,
  type FollowUpDocMeta,
  type FollowUpItem,
} from "./gap-model";
import { todayISO } from "./model";

const focusRing = () =>
  "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

export function sanitizeFilenamePart(value: string): string {
  return value.trim().replace(/[/\\:*?"<>|\s]+/g, "-") || "项目";
}

export function exportFollowUpFilename(projectName: string, generatedAt: string): string {
  const date = generatedAt.replace(/-/g, "") || todayISO().replace(/-/g, "");
  return `追问清单-${sanitizeFilenamePart(projectName)}-${date}.md`;
}

export function downloadMarkdown(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : "";
  const link = document.createElement("a");
  link.href = url || `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? "");
}

export interface FollowUpExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly FollowUpItem[];
  projectName: string;
  meta: FollowUpDocMeta;
  /** True when the list has not been persisted yet. */
  unsaved?: boolean;
  onExported?: () => void;
}

export function FollowUpExportDialog({
  open,
  onOpenChange,
  items,
  projectName,
  meta,
  unsaved,
  onExported,
}: FollowUpExportDialogProps) {
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (open) setFeedback(null);
  }, [open]);

  const copyList = async () => {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(buildFollowUpExport({ projectName, meta }));
      setFeedback({ kind: "ok", text: RESEARCH_COPY.gap.copied });
    } catch (copyError) {
      setFeedback({
        kind: "error",
        text: `${RESEARCH_COPY.gap.copyFailed}${errorText(copyError) ? `（${errorText(copyError)}）` : ""}`,
      });
    }
  };

  const downloadList = () => {
    const text = buildFollowUpExport({ projectName, meta });
    downloadMarkdown(exportFollowUpFilename(projectName, meta.generatedAt), text);
    onExported?.();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-follow-up-export-dialog
        className="min-w-0 grid-cols-1 gap-3 sm:max-w-[560px]"
      >
        <DialogHeader className="min-w-0 gap-0">
          <DialogTitle className="min-w-0 break-words text-title-sm font-semibold">
            {RESEARCH_COPY.gap.exportDialogTitle(items.length)}
          </DialogTitle>
        </DialogHeader>
        <div className="grid min-w-0 gap-2">
          {items.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {RESEARCH_COPY.gap.followUpEmpty}
            </p>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                data-export-item={item.id}
                className="grid min-w-0 gap-1 rounded-lg border bg-background px-2.5 py-2"
              >
                <div className="min-w-0 break-words text-caption">
                  <span className="font-mono font-semibold">
                    {`${item.id} · ${GAP_KIND_LABELS[item.kind]}`}
                  </span>
                </div>
                <p className="min-w-0 break-words text-caption text-foreground">
                  {item.question}
                </p>
              </div>
            ))
          )}
          <p className="min-w-0 break-words rounded-lg border bg-muted/30 px-2.5 py-2 text-caption text-muted-foreground">
            {RESEARCH_COPY.gap.exportDialogHint}
          </p>
          {feedback ? (
            <p
              role={feedback.kind === "error" ? "alert" : "status"}
              data-export-feedback
              className={cn(
                "min-w-0 break-words text-caption",
                feedback.kind === "error" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {feedback.text}
            </p>
          ) : null}
        </div>
        <DialogFooter className="min-w-0 gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-export-cancel
            onClick={() => onOpenChange(false)}
            className={cn(focusRing())}
          >
            {RESEARCH_COPY.gap.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-export-copy
            onClick={() => void copyList()}
            className={cn(focusRing())}
          >
            <Copy aria-hidden="true" />
            {RESEARCH_COPY.gap.copy}
          </Button>
          <Button
            type="button"
            size="sm"
            data-export-download
            onClick={downloadList}
            className={cn(focusRing())}
          >
            <Download aria-hidden="true" />
            {RESEARCH_COPY.gap.exportDownload}
          </Button>
        </DialogFooter>
        {unsaved ? (
          <p data-export-unsaved className="text-caption text-muted-foreground">
            {RESEARCH_COPY.gap.exportUnsaved}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
