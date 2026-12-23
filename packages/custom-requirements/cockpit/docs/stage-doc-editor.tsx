"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  docCommentsOptions,
  docDetailOptions,
  docVersionsOptions,
  useUpdateDoc,
} from "@multica/core/docs";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";

export interface StageDocEditorProps {
  wsId: string;
  docId: string;
  onSaved?: () => void;
  /** Renders a preview derived from the unsaved draft (for example the REQ matrix). */
  renderPreview?: (content: string) => ReactNode;
  /** Optionally transforms the edited content before the optimistic-lock save. */
  transformContent?: (content: string, baseRevision: number) => string;
  className?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Fetches one stage doc, edits its Markdown body with optimistic-lock
 * `baseRevision`, and shows its comments and version history. Everything is
 * written through the existing doc API — no parallel storage.
 */
export function StageDocEditor({
  wsId,
  docId,
  onSaved,
  renderPreview,
  transformContent,
  className,
}: StageDocEditorProps) {
  const detail = useQuery({
    ...docDetailOptions(wsId, docId),
    enabled: Boolean(docId),
  });
  const comments = useQuery({
    ...docCommentsOptions(wsId, docId),
    enabled: Boolean(docId),
  });
  const versions = useQuery({
    ...docVersionsOptions(wsId, docId),
    enabled: Boolean(docId),
  });
  const updateDoc = useUpdateDoc();
  const initializedId = useRef<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!detail.data) return;
    if (initializedId.current === detail.data.id) return;
    initializedId.current = detail.data.id;
    setDraft(detail.data.content);
    setDirty(false);
    setNotice(null);
    setError(null);
  }, [detail.data]);

  const save = async () => {
    if (!detail.data || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const content = transformContent
        ? transformContent(draft, detail.data.revision)
        : draft;
      const updated = await updateDoc.mutateAsync({
        id: detail.data.id,
        baseRevision: detail.data.revision,
        content,
        message: "docs workbench edit",
      });
      setDraft(updated.content);
      setDirty(false);
      setNotice(DOCS_COPY.docSaved);
      onSaved?.();
    } catch (saveError) {
      setError(`${DOCS_COPY.docSaveFailed}${errorText(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  if (detail.isLoading) {
    return (
      <div role="status" className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-caption text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {DOCS_COPY.loadingKnowledgeBase}
      </div>
    );
  }
  if (detail.isError) {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">
          {`${DOCS_COPY.loadKnowledgeBaseFailed}：${errorText(detail.error)}`}
        </span>
      </p>
    );
  }
  if (!detail.data) {
    return <p className="text-caption text-muted-foreground">{DOCS_COPY.docNoContent}</p>;
  }

  const commentList = comments.data ?? [];
  const versionList = versions.data ?? [];

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-muted-foreground">
          {DOCS_COPY.docRevision(detail.data.revision)}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={saving || !dirty}
          onClick={() => void save()}
        >
          {saving ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {saving ? DOCS_COPY.docSaving : DOCS_COPY.docSave}
        </Button>
      </div>
      <label className="sr-only" htmlFor={`stage-doc-editor-${docId}`}>
        {DOCS_COPY.docEditorLabel}
      </label>
      <Textarea
        id={`stage-doc-editor-${docId}`}
        aria-label={DOCS_COPY.docEditorLabel}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setDirty(true);
          setNotice(null);
        }}
        rows={10}
        className="min-h-48 font-mono text-caption"
      />
      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
      {renderPreview ? <div className="min-w-0">{renderPreview(draft)}</div> : null}
      <div className="grid gap-2 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2">
        <section aria-label={DOCS_COPY.docCommentsTitle} className="min-w-0">
          <h4 className="text-caption font-medium text-foreground">{DOCS_COPY.docCommentsTitle}</h4>
          {commentList.length === 0 ? (
            <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.docCommentsEmpty}</p>
          ) : (
            <ul className="mt-1 grid gap-1">
              {commentList.slice(0, 5).map((comment) => (
                <li key={comment.id} className="break-words text-caption text-muted-foreground">
                  {comment.content}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label={DOCS_COPY.docVersionsTitle} className="min-w-0">
          <h4 className="text-caption font-medium text-foreground">{DOCS_COPY.docVersionsTitle}</h4>
          {versionList.length === 0 ? (
            <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.docVersionsEmpty}</p>
          ) : (
            <ul className="mt-1 grid gap-1">
              {versionList.slice(0, 5).map((version) => (
                <li key={version.number} className="break-words text-caption text-muted-foreground">
                  {DOCS_COPY.docVersionItem(version.number, version.message, version.action)}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

export { inputClass };
