"use client";

import { useRef, type ReactNode } from "react";
import { DocImportResultDialog } from "./doc-import-result-dialog";
import { DOC_FILE_EXTENSIONS } from "./read-doc-file";
import { useDocImport, type DocImportDestination } from "./use-doc-import";

export interface DocUpload {
  /** Opens the file picker; the chosen files become docs in `destination`. */
  pick: (destination: DocImportDestination) => void;
  upload: (files: File[], destination: DocImportDestination) => void;
  pending: boolean;
  /** An upload is running or its result is still on screen. */
  busy: boolean;
  /** The file input and the result dialog; render it once, outside any menu. */
  element: ReactNode;
}

/** One upload flow for a surface, shared by its buttons, menus and drop area. */
export function useDocUpload(): DocUpload {
  const { importFiles, pending, result, clearResult } = useDocImport();
  const inputRef = useRef<HTMLInputElement>(null);
  const destinationRef = useRef<DocImportDestination | null>(null);

  return {
    pick: (destination) => {
      destinationRef.current = destination;
      inputRef.current?.click();
    },
    upload: (files, destination) => void importFiles(files, destination),
    pending,
    busy: pending || result !== null,
    element: (
      <>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={DOC_FILE_EXTENSIONS.join(",")}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="doc-upload-input"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // Lets the same file be picked again after it was fixed.
            event.target.value = "";
            if (destinationRef.current) void importFiles(files, destinationRef.current);
          }}
        />
        <DocImportResultDialog result={result} onClose={clearResult} />
      </>
    ),
  };
}
