"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useUpdateDoc } from "@multica/core/docs";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { attachmentMediaKind, hasResolvableMaterialAttachment, isLockedEntry, knowledgeLinkedToMaterial, materialAttachmentHref, materialDisplayName, materialDocTitle, parseMaterialAttachments, type EntryChangeInfo, type KnowledgeBaseEntry, type KnowledgeBaseMaterial, type ProjectKnowledgeBase } from "./model";
import { isMaterialParseReady, materialSpeakerSummary, parseMaterialMeta, resolveMaterialParagraphs } from "./evidence-model";
import { retryMaterialParse, supplementMaterialBody } from "./evidence-pipeline";
import { MaterialParagraphs } from "./material-paragraphs";
import { MaterialExtractionStatus } from "./material-extraction-status";
import type { MaterialRefinementState } from "./extraction-model";
import { pageState } from "./knowledge-model";
import { createEvidenceIo } from "./evidence-io";
import { formatExtractionTime, type ExtractionBatchSummary } from "./review-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

function ErrorLine({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseStatusTone(status: string): "success" | "failed" | "pending" {
  if (status === "已解析") return "success";
  if (status === "解析失败") return "failed";
  return "pending";
}

const chipClass = "flex min-w-0 items-center gap-1 rounded-md border border-surface-border bg-background px-1.5 py-0.5 text-caption text-muted-foreground";

function EntryStatusBadge({
  entry,
  change,
}: {
  entry: KnowledgeBaseEntry;
  change?: EntryChangeInfo | null;
}) {
  if (pageState(entry, change) === "有冲突") {
    return (
      <Badge
        variant="outline"
        data-status-tone="conflict"
        className="border-warning/60 bg-warning/15 text-foreground"
      >
        {RESEARCH_COPY.knowledge.pageState.conflict}
      </Badge>
    );
  }
  const locked = isLockedEntry(entry);
  const deprecated = entry.status === "已废弃";
  const pending = !locked && !deprecated;
  return (
    <Badge
      variant={locked ? "secondary" : "outline"}
      data-status-tone={locked ? "confirmed" : deprecated ? "deprecated" : "pending"}
      className={cn(
        pending && "border-warning/50 bg-warning/10 text-foreground",
        deprecated && "text-muted-foreground",
      )}
    >
      {locked ? RESEARCH_COPY.lockedBadge : entry.status || RESEARCH_COPY.knowledgePendingBadge}
    </Badge>
  );
}

export interface MaterialDetailProps {
  wsId: string;
  catalog: ProjectKnowledgeBase;
  material: KnowledgeBaseMaterial;
  extracting: boolean;
  refinementState: MaterialRefinementState;
  refreshKnowledgeBase: () => void;
  onExtractMaterial: (material: {
    materialId: string;
    searchableText: string;
    relatedRequirements: readonly string[];
    attachments: KnowledgeBaseMaterial["attachments"];
  }) => void;
  onCancelExtract?: () => void;
  onCancelImport?: () => void;
  onLiveStateReset?: () => void;
  onOpenKnowledgeEntry: (entryId: string) => void;
  highlightAnchor?: string | null;
  /** Latest extraction batch of this material (memory batch first, else store-derived). */
  extractionBatch?: ExtractionBatchSummary | null;
  /** Jump from the extraction summary to the review queue for this material. */
  onOpenReviewQueue?: (materialId: string) => void;
  /** Retry a failed / unavailable / canceled extraction. */
  onRetryExtract?: () => void;
}

export function MaterialDetail({
  wsId,
  catalog,
  material,
  extracting,
  refinementState,
  refreshKnowledgeBase,
  onExtractMaterial,
  onCancelExtract,
  onCancelImport,
  onLiveStateReset,
  onOpenKnowledgeEntry,
  highlightAnchor,
  extractionBatch,
  onOpenReviewQueue,
  onRetryExtract,
}: MaterialDetailProps) {
  const updateDoc = useUpdateDoc();
  const docId = material.docId;
  const docQuery = useQuery({
    queryKey: ["custom-requirements", "material-doc", "detail", docId ?? "none"],
    queryFn: () => api.getDoc(docId!),
    enabled: Boolean(docId),
    staleTime: 0,
  });
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(() => materialDisplayName(material));
  const [nameOverride, setNameOverride] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [parseBusy, setParseBusy] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [supplementOpen, setSupplementOpen] = useState(false);
  const [supplementText, setSupplementText] = useState("");
  const [supplementError, setSupplementError] = useState<string | null>(null);
  const linkedKnowledge = useMemo(
    () => knowledgeLinkedToMaterial(catalog, material.materialId),
    [catalog, material.materialId],
  );
  const attachments = parseMaterialAttachments(docQuery.data?.content ?? "");
  const materialDoc = docQuery.data;
  const currentMaterialName = materialDisplayName(material);
  const displayName = nameOverride ?? currentMaterialName;
  const bodyRef = useRef<HTMLElement>(null);
  const meta = parseMaterialMeta(material);
  const paragraphs = useMemo(() => resolveMaterialParagraphs(material), [material]);
  const speakerSummary = useMemo(() => materialSpeakerSummary(material), [material]);
  const extractionAttachments = attachments.length > 0 ? attachments : material.attachments;
  const parsingKind = attachmentMediaKind(extractionAttachments[0]?.name ?? "");
  const originalAttachment = extractionAttachments[0] ?? null;
  const parseReady = isMaterialParseReady(material);
  const batchOutcomeError =
    extractionBatch?.outcome === "failed" ||
    extractionBatch?.outcome === "unavailable" ||
    extractionBatch?.outcome === "canceled";
  const canExtract =
    Boolean(docId) &&
    parseReady &&
    (material.searchableText.trim().length > 0 ||
      hasResolvableMaterialAttachment(extractionAttachments));
  const focusBody = () => {
    const node = bodyRef.current;
    if (!node) return;
    node.scrollIntoView?.({ block: "start" });
    node.focus?.();
  };

  useEffect(() => {
    setRenaming(false);
    setNameOverride(null);
    setNameDraft(currentMaterialName);
    setRenameError(null);
    setParseError(null);
    setSupplementOpen(false);
    setSupplementText("");
    setSupplementError(null);
  }, [material.materialId, material.docId, currentMaterialName]);

  const saveName = async () => {
    if (!docId || renameBusy) return;
    const nextName = nameDraft.trim();
    if (!nextName) {
      setRenameError(RESEARCH_COPY.materialRenameRequired);
      return;
    }
    if (nextName === displayName) {
      setRenaming(false);
      setRenameError(null);
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const fresh = await api.getDoc(docId);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: fresh.revision,
        title: materialDocTitle(material.materialId, nextName),
        content: fresh.content,
        message: `重命名素材 ${material.materialId}：${nextName}`,
      });
      setNameOverride(nextName);
      refreshKnowledgeBase();
      await docQuery.refetch();
      setRenaming(false);
    } catch (error) {
      setRenameError(`${RESEARCH_COPY.materialRenameFailed}${errorText(error)}`);
    } finally {
      setRenameBusy(false);
    }
  };

  const runRetry = async () => {
    if (!docId || parseBusy) return;
    onLiveStateReset?.();
    setParseBusy(true);
    setParseError(null);
    try {
      const io = createEvidenceIo({
        wsId,
        updateDoc: (input) => updateDoc.mutateAsync(input),
      });
      const result = await retryMaterialParse(io, material, wsId);
      if (result && result.status !== "已解析") {
        setParseError(`${RESEARCH_COPY.evidence.failedPrefix}${result.error}`);
      }
      refreshKnowledgeBase();
      await docQuery.refetch();
    } catch (error) {
      setParseError(`${RESEARCH_COPY.evidence.failedPrefix}${errorText(error)}`);
    } finally {
      setParseBusy(false);
      void materialDoc;
    }
  };

  const saveSupplement = async () => {
    if (!docId || parseBusy) return;
    if (!supplementText.trim()) {
      setSupplementError(RESEARCH_COPY.evidence.supplementBodyEmpty);
      return;
    }
    onLiveStateReset?.();
    setParseBusy(true);
    setSupplementError(null);
    try {
      const io = createEvidenceIo({
        wsId,
        updateDoc: (input) => updateDoc.mutateAsync(input),
      });
      const result = await supplementMaterialBody(io, material, supplementText);
      if (!result.ok) {
        setSupplementError(result.error);
        return;
      }
      setSupplementOpen(false);
      setSupplementText("");
      refreshKnowledgeBase();
      await docQuery.refetch();
    } catch (error) {
      setSupplementError(`${RESEARCH_COPY.evidence.supplementFailed}${errorText(error)}`);
    } finally {
      setParseBusy(false);
    }
  };

  return (
    <section aria-label={RESEARCH_COPY.materialDetailTitle} data-material-detail={material.materialId} data-parse-status={meta.status} data-surface="card" className="grid min-w-0 max-w-full grid-cols-1 gap-3 rounded-xl border border-surface-border bg-surface p-3 shadow-[var(--surface-shadow)]">
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <h3 className="min-w-0 break-words font-heading text-title-sm font-semibold">
            <span className="mr-2 font-mono text-label text-muted-foreground">{material.materialId}</span>
            {displayName}
          </h3>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {originalAttachment ? (
              <a
                data-material-original
                href={materialAttachmentHref(originalAttachment.url)}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  "inline-flex h-7 items-center justify-center rounded-md border border-surface-border bg-background px-2 text-caption font-medium text-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                  focusRing(),
                )}
              >
                {RESEARCH_COPY.evidence.originalAction}
              </a>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-material-original
                onClick={focusBody}
              >
                {RESEARCH_COPY.evidence.originalAction}
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-material-extract
              disabled={!canExtract || extracting}
              title={!parseReady ? RESEARCH_COPY.evidence.notReadyToExtract : undefined}
              onClick={() =>
                onExtractMaterial({
                  materialId: material.materialId,
                  searchableText: material.searchableText,
                  relatedRequirements: material.relatedRequirements,
                  attachments: extractionAttachments,
                })
              }
            >
              {extracting
                ? RESEARCH_COPY.materialGeneratingDrafts
                : refinementState.kind === "extraction_failed"
                  ? RESEARCH_COPY.materialExtractRetry
                  : RESEARCH_COPY.materialReextract}
            </Button>
            {extracting ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-material-extract-cancel
                onClick={onCancelExtract}
              >
                {RESEARCH_COPY.materialCancelExtract}
              </Button>
            ) : null}
            {docId && !renaming ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-material-rename
                onClick={() => {
                  setNameDraft(displayName);
                  setRenameError(null);
                  setRenaming(true);
                }}
              >
                {RESEARCH_COPY.materialRename}
              </Button>
            ) : null}
          </div>
        </div>
        <p className="mt-1 break-words text-caption text-muted-foreground">
          {RESEARCH_COPY.canvasVerify(displayName)}
        </p>
        <dl data-material-meta className="mt-1.5 flex min-w-0 flex-wrap gap-1.5">
          {material.materialType ? (
            <div className={chipClass}>
              <dt>{RESEARCH_COPY.materialTypeLabel}</dt>
              <dd className="text-foreground">{material.materialType}</dd>
            </div>
          ) : null}
          <div className={chipClass}>
            <dt>{RESEARCH_COPY.materialSourceLabel}</dt>
            <dd className="text-foreground">{material.source || "—"}</dd>
          </div>
          <div className={chipClass}>
            <dt>{RESEARCH_COPY.evidence.collectedAtLabel}</dt>
            <dd className="text-foreground">{material.collectedAt || "—"}</dd>
          </div>
          {speakerSummary ? (
            <div className={chipClass}>
              <dt>{RESEARCH_COPY.evidence.speakerLabel}</dt>
              <dd className="text-foreground">
                {speakerSummary.role
                  ? `${speakerSummary.speaker}（${speakerSummary.role}）`
                  : speakerSummary.speaker}
              </dd>
            </div>
          ) : null}
          <div className={chipClass}>
            <dt>{RESEARCH_COPY.evidence.parseStatusLabel}</dt>
            <dd className="text-foreground">
              <Badge
                variant="outline"
                data-material-parse-status
                data-parse-status-tone={parseStatusTone(meta.status)}
                className={cn(
                  parseStatusTone(meta.status) === "success" && "border-success/40 text-success",
                  parseStatusTone(meta.status) === "failed" && "border-destructive/40 text-destructive",
                  parseStatusTone(meta.status) === "pending" && "border-warning/40 text-warning",
                )}
              >
                {meta.status}
              </Badge>
            </dd>
          </div>
        </dl>
        {meta.method === "补录" ? (
          <p data-parse-method className="mt-1 text-caption text-muted-foreground">
            {`${RESEARCH_COPY.evidence.parseMethodLabel}：${meta.method}`}
          </p>
        ) : null}
        {parseReady ? (
          <p
            data-readonly-notice
            title={RESEARCH_COPY.evidence.readonlyBlocked}
            className="mt-1 text-caption text-muted-foreground"
          >
            {RESEARCH_COPY.evidence.readonlyNotice(paragraphs.length, linkedKnowledge.length)}
          </p>
        ) : null}
        {renaming ? (
          <div className="mt-2 grid min-w-0 gap-1.5">
            <label htmlFor="research-material-name" className="text-caption font-medium text-muted-foreground">
              {RESEARCH_COPY.materialRenameLabel}
            </label>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <input
                id="research-material-name"
                aria-label={RESEARCH_COPY.materialRenameLabel}
                value={nameDraft}
                onChange={(event) => {
                  setNameDraft(event.target.value);
                  setRenameError(null);
                }}
                disabled={renameBusy}
                placeholder={RESEARCH_COPY.materialRenamePlaceholder}
                className={cn(inputClass, "min-w-0 flex-1")}
              />
              <Button type="button" size="xs" disabled={renameBusy} onClick={() => void saveName()}>
                {renameBusy ? RESEARCH_COPY.materialRenameSaving : RESEARCH_COPY.materialRenameSave}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={renameBusy}
                onClick={() => {
                  setRenaming(false);
                  setNameDraft(displayName);
                  setRenameError(null);
                }}
              >
                {RESEARCH_COPY.materialCancelEdit}
              </Button>
            </div>
            {renameError ? <ErrorLine>{renameError}</ErrorLine> : null}
          </div>
        ) : null}
      </div>

      {meta.status === "解析失败" ? (
        <section data-parse-failed className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-2">
          <p className="min-w-0 break-words text-label text-destructive">
            {RESEARCH_COPY.evidence.failedPrefix}{meta.error || RESEARCH_COPY.evidence.failNetwork}
          </p>
          <p data-readonly-blocked className="min-w-0 break-words text-caption text-muted-foreground">
            {RESEARCH_COPY.evidence.readonlyBlocked}
          </p>
          {parseError ? <ErrorLine>{parseError}</ErrorLine> : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {meta.method !== "补录" ? (
              <Button type="button" size="xs" disabled={!docId || parseBusy} onClick={() => void runRetry()}>
                {parseBusy ? RESEARCH_COPY.evidence.retrying : RESEARCH_COPY.evidence.retryParse}
              </Button>
            ) : null}
            {meta.method !== "补录" ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-supplement-open
                disabled={!docId || parseBusy}
                onClick={() => {
                  setSupplementOpen((open) => !open);
                  setSupplementError(null);
                }}
              >
                {RESEARCH_COPY.evidence.supplementBody}
              </Button>
            ) : null}
          </div>
          {supplementOpen ? (
            <div className="grid min-w-0 gap-1.5">
              <textarea
                aria-label={RESEARCH_COPY.evidence.supplementBody}
                value={supplementText}
                onChange={(event) => setSupplementText(event.target.value)}
                placeholder={RESEARCH_COPY.evidence.supplementPlaceholder}
                rows={5}
                className={inputClass}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" size="xs" disabled={parseBusy} onClick={() => void saveSupplement()}>
                  {parseBusy ? RESEARCH_COPY.evidence.supplementSaving : RESEARCH_COPY.evidence.supplementSave}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={parseBusy}
                  onClick={() => {
                    setSupplementOpen(false);
                    setSupplementError(null);
                  }}
                >
                  {RESEARCH_COPY.evidence.supplementCancel}
                </Button>
              </div>
              {supplementError ? <ErrorLine>{supplementError}</ErrorLine> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {meta.status === "导入中" || meta.status === "解析中" ? (
        <div
          role="status"
          data-parse-progress
          data-parse-kind={parsingKind}
          className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"
        >
          <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {meta.status === "导入中" ? (
            <>
              <span className="min-w-0 flex-1 break-words">
                {RESEARCH_COPY.evidence.importingProgress(meta.progress)}
              </span>
              {parsingKind === "audio" ? (
                <span data-parse-hint className="min-w-0 break-words text-caption text-muted-foreground">
                  {RESEARCH_COPY.evidence.parsingAudioHint}
                </span>
              ) : null}
              {onCancelImport ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-material-import-cancel
                  className="shrink-0"
                  onClick={onCancelImport}
                >
                  {RESEARCH_COPY.evidence.cancelImport}
                </Button>
              ) : null}
            </>
          ) : parsingKind === "image" ? (
            <>
              <span className="min-w-0 break-words">{RESEARCH_COPY.evidence.parsingImage}</span>
              <span data-parse-hint className="shrink-0">
                {RESEARCH_COPY.evidence.parsingImageEstimate}
              </span>
            </>
          ) : parsingKind === "audio" ? (
            <span className="min-w-0 break-words">{RESEARCH_COPY.evidence.parsingAudio}</span>
          ) : (
            <span className="min-w-0 break-words">{RESEARCH_COPY.evidence.parsingDocument}</span>
          )}
        </div>
      ) : null}

      <section
        ref={bodyRef}
        tabIndex={-1}
        data-material-body
        className="grid min-w-0 grid-cols-1 gap-2 outline-none"
      >
        <h4 className="text-label font-semibold">{RESEARCH_COPY.materialBodyTitle}</h4>
        <p data-anchor-hint className="min-w-0 break-words text-caption text-muted-foreground">
          {RESEARCH_COPY.evidence.anchorHint}
        </p>
        <MaterialExtractionStatus
          materialId={material.materialId}
          state={refinementState}
          variant="detail"
          disabled={!canExtract || extracting}
          onRetry={() =>
            onExtractMaterial({
              materialId: material.materialId,
              searchableText: material.searchableText,
              relatedRequirements: material.relatedRequirements,
              attachments: extractionAttachments,
            })
          }
        />
        <MaterialParagraphs
          materialId={material.materialId}
          paragraphs={paragraphs}
          highlightAnchor={highlightAnchor}
        />
        <p className="min-w-0 break-words text-caption text-muted-foreground">{RESEARCH_COPY.materialDraftHint}</p>
      </section>

      <section aria-label={RESEARCH_COPY.materialAttachmentsTitle} className="grid min-w-0 grid-cols-1 gap-2">
        <h4 className="min-w-0 break-words text-label font-semibold">{RESEARCH_COPY.materialAttachmentsTitle}</h4>
        {!docId ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialDocMissing}</p>
        ) : docQuery.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {RESEARCH_COPY.loadingKnowledgeBase}
          </p>
        ) : docQuery.isError ? (
          <ErrorLine>{`${RESEARCH_COPY.materialLoadDocFailed}${errorText(docQuery.error)}`}</ErrorLine>
        ) : attachments.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialAttachmentsEmpty}</p>
        ) : (
          <ul className="grid min-w-0 grid-cols-1 gap-1">
            {attachments.map((attachment) => (
              <li key={`${attachment.name}:${attachment.url}`} className="min-w-0">
                <a href={materialAttachmentHref(attachment.url)} target="_blank" rel="noreferrer" className={cn("break-words text-label text-primary hover:underline", focusRing())}>{attachment.name}</a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label={RESEARCH_COPY.materialLinkedKnowledgeTitle} className="grid min-w-0 grid-cols-1 gap-2">
        <h4 className="min-w-0 break-words text-label font-semibold">{RESEARCH_COPY.materialLinkedKnowledgeTitle}</h4>
        {linkedKnowledge.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialLinkedKnowledgeEmpty}</p>
        ) : (
          <ul className="grid min-w-0 grid-cols-1 gap-1">
            {linkedKnowledge.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  data-linked-entry={entry.id}
                  onClick={() => onOpenKnowledgeEntry(entry.id)}
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-label transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                    focusRing(),
                  )}
                >
                  <span className="shrink-0 font-mono text-caption text-muted-foreground">{entry.id}</span>
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                  <EntryStatusBadge entry={entry} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {extractionBatch ? (
        <section
          aria-label={RESEARCH_COPY.materialExtractionSummaryTitle}
          data-material-extraction-summary={extractionBatch.id}
          className="grid min-w-0 grid-cols-1 gap-1.5 rounded-lg border border-surface-border bg-background p-2.5"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h4 className="min-w-0 break-words text-label font-semibold">
              {RESEARCH_COPY.materialExtractionSummaryHeading}
            </h4>
            <span data-material-extraction-time className="shrink-0 text-caption text-muted-foreground">
              {RESEARCH_COPY.materialExtractionRecorded(formatExtractionTime(extractionBatch.at))}
            </span>
          </div>
          {batchOutcomeError ? (
            <p role="alert" data-material-extraction-notice className="min-w-0 break-words text-caption text-destructive">
              {extractionBatch.notice}
            </p>
          ) : null}
          <p data-material-extraction-stats className="min-w-0 break-words text-caption text-muted-foreground">
            {RESEARCH_COPY.materialExtractionStats(
              extractionBatch.addedCandidates,
              extractionBatch.addedProposals,
              extractionBatch.skipped,
            )}
          </p>
          {extractionBatch.outcome === "empty" ? (
            <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialExtractionNoNew}</p>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {batchOutcomeError && onRetryExtract ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-material-extraction-retry
                disabled={extracting}
                onClick={onRetryExtract}
              >
                {RESEARCH_COPY.materialExtractionRetry}
              </Button>
            ) : null}
            {!batchOutcomeError && onOpenReviewQueue ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-material-open-review
                onClick={() => onOpenReviewQueue(extractionBatch.materialId)}
              >
                {extractionBatch.outcome === "applied"
                  ? RESEARCH_COPY.materialExtractionOpenReview
                  : RESEARCH_COPY.materialExtractionViewBatch}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
    </section>
  );
}
