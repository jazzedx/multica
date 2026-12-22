"use client";

import { AlertCircle, FileText } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { useWorkspacePaths } from "@multica/core/paths";
import { useT } from "../../i18n";
import { AppLink } from "../../navigation";
import { useDocsForkT } from "../i18n";
import { DOC_CONTENT_MAX_CHARS } from "./read-doc-file";
import type { DocImportResult } from "./use-doc-import";
import { useDocDestinationLabel } from "./use-doc-destination-label";

export function DocImportResultDialog({
  result,
  onClose,
}: {
  result: DocImportResult | null;
  onClose: () => void;
}) {
  const { t } = useDocsForkT();
  const { t: docsT } = useT("docs");
  const p = useWorkspacePaths();
  const labelOf = useDocDestinationLabel();
  if (!result) return null;
  const { created, skipped, destination } = result;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle>
            {created.length > 0 ? t(($) => $.import.done_title) : t(($) => $.import.none_title)}
          </DialogTitle>
          <DialogDescription className="break-words">
            {t(($) => $.import.destination, { destination: labelOf(destination) })}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-80 min-w-0 space-y-4 overflow-y-auto">
          {created.length > 0 && (
            <section>
              <h3 className="mb-1 text-caption font-medium text-muted-foreground">
                {t(($) => $.import.created, { count: created.length })}
              </h3>
              <ul>
                {created.map((doc) => (
                  <li key={doc.id}>
                    <AppLink
                      href={p.docDetail(doc.id)}
                      onNavigateInPlace={onClose}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-surface-hover"
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate">
                        {doc.title || docsT(($) => $.untitled)}
                      </span>
                      {doc.tooLongForLive && (
                        <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                          {t(($) => $.import.no_live)}
                        </span>
                      )}
                    </AppLink>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {skipped.length > 0 && (
            <section>
              <h3 className="mb-1 text-caption font-medium text-muted-foreground">
                {t(($) => $.import.skipped, { count: skipped.length })}
              </h3>
              <ul>
                {skipped.map(({ fileName, reason }, index) => (
                  <li key={index} className="flex gap-2 px-2 py-1.5">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <div className="min-w-0">
                      <p className="text-body break-words">{fileName}</p>
                      <p className="text-caption text-muted-foreground">
                        {t(($) => $.import.reason[reason], {
                          max: DOC_CONTENT_MAX_CHARS.toLocaleString("en-US"),
                        })}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>{t(($) => $.import.close)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
