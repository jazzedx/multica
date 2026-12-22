"use client";

import type { ReactNode } from "react";
import { Upload } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
// Not from the editor's index, which would pull the editor into this page.
import { FileDropOverlay } from "../../editor/file-drop-overlay";
import { useFileDropZone } from "../../editor/use-file-drop-zone";
import { useDocsForkT } from "../i18n";
import { useDocDestinationLabel } from "./use-doc-destination-label";
import type { DocImportDestination } from "./use-doc-import";
import type { DocUpload } from "./use-doc-upload";

/** Turns files dropped from the computer into docs in `destination`. */
export function DocDropArea({
  upload,
  destination,
  className,
  children,
}: {
  upload: DocUpload;
  /** Null while there is nowhere to put a doc, such as a missing folder. */
  destination: DocImportDestination | null;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useDocsForkT();
  const labelOf = useDocDestinationLabel();
  const { isDragOver, dropZoneProps } = useFileDropZone({
    onDrop: (files) => destination && upload.upload(files, destination),
    enabled: destination !== null && !upload.busy,
  });
  return (
    <div {...dropZoneProps} data-testid="doc-drop-area" className={cn("relative", className)}>
      {children}
      {isDragOver && destination && (
        <>
          <FileDropOverlay />
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6">
            <p
              role="status"
              className="flex max-w-full items-center gap-2 rounded-lg bg-surface-raised px-4 py-3 text-body font-medium shadow-floating ring-1 ring-floating-border"
            >
              <Upload aria-hidden="true" className="size-4 shrink-0 text-brand" />
              <span className="min-w-0 truncate">
                {t(($) => $.import.drop, { destination: labelOf(destination) })}
              </span>
            </p>
          </div>
        </>
      )}
    </div>
  );
}
