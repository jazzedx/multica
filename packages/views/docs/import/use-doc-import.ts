"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@multica/core/api";
import { docContentTooLong, docKeys, useCreateDoc } from "@multica/core/docs";
import { useWorkspaceId } from "@multica/core/hooks";
import { getCurrentSlug } from "@multica/core/platform";
import type { DocVisibility } from "@multica/core/types";
import { DOC_BATCH_CONCURRENCY, settleWithLimit } from "../components/settle-with-limit";
import { useDocsForkT } from "../i18n";
import {
  DOC_LIVE_MAX_CHARS,
  isLongerThan,
  readDocFile,
  type DocFileProblem,
} from "./read-doc-file";

/** A folder, or the top level of a section. Docs in a folder share its visibility. */
export type DocImportDestination =
  | { folderId: string; title: string }
  | { folderId: null; visibility: DocVisibility };

export type DocImportSkipReason =
  | DocFileProblem
  | "forbidden"
  | "workspace_changed"
  | "failed";

export interface DocImportResult {
  destination: DocImportDestination;
  created: { id: string; title: string; tooLongForLive: boolean }[];
  skipped: { fileName: string; reason: DocImportSkipReason }[];
}

function skipReasonOf(error: unknown): DocImportSkipReason {
  if (docContentTooLong(error)) return "too_long";
  if (error instanceof ApiError && error.status === 403) return "forbidden";
  return "failed";
}

/** Creates one doc per file and reports what was created and what was not. */
export function useDocImport() {
  const { t } = useDocsForkT();
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  const { mutateAsync: createDoc } = useCreateDoc({ invalidate: false });
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<DocImportResult | null>(null);
  const runningRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const importFiles = async (files: readonly File[], destination: DocImportDestination) => {
    if (runningRef.current || files.length === 0) return;
    runningRef.current = true;
    setPending(true);
    // Requests go to whichever workspace is open when they are sent, so the
    // rest of a batch must not follow the user into another one.
    const slug = getCurrentSlug();
    const created: DocImportResult["created"] = [];
    const skipped: DocImportResult["skipped"] = [];
    const settled = await settleWithLimit(files, DOC_BATCH_CONCURRENCY, async (file) => {
      const read = await readDocFile(file);
      if (!read.ok) return { reason: read.problem };
      if (getCurrentSlug() !== slug) return { reason: "workspace_changed" as const };
      const doc = await createDoc({
        title: read.title,
        content: read.content,
        folderId: destination.folderId,
        ...(destination.folderId === null ? { visibility: destination.visibility } : {}),
      });
      return {
        doc: {
          id: doc.id,
          title: doc.title,
          tooLongForLive: isLongerThan(read.content, DOC_LIVE_MAX_CHARS),
        },
      };
    });
    settled.forEach((outcome, index) => {
      const fileName = files[index]!.name;
      if (outcome.status === "rejected") {
        skipped.push({ fileName, reason: skipReasonOf(outcome.reason) });
      } else if (outcome.value.doc) {
        created.push(outcome.value.doc);
      } else {
        skipped.push({ fileName, reason: outcome.value.reason });
      }
    });
    void qc.invalidateQueries({ queryKey: docKeys.all(wsId) });
    runningRef.current = false;
    if (mountedRef.current) {
      setPending(false);
      setResult({ destination, created, skipped });
      return;
    }
    // The page that would show the result is gone; still say how it went.
    if (skipped.length > 0) {
      toast.error(t(($) => $.import.left_page, { created: created.length, skipped: skipped.length }));
    } else {
      toast.success(t(($) => $.import.created, { count: created.length }));
    }
  };

  const clearResult = useCallback(() => setResult(null), []);
  return { importFiles, pending, result, clearResult };
}
