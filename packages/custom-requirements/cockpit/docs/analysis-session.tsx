"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useCreateComment } from "@multica/core/issues";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import { AlertCircle, Check, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  analysisDecisionComment,
  analysisSessionComment,
  buildG2Draft,
  buildSplitSourceOptions,
  hasAnalysisSession,
  type AnalysisAssistantSuggestion,
  type AnalysisComment,
  type AnalysisDisposition,
  type AnalysisMaterialOption,
  type AnalysisPackage,
  type AnalysisSessionTurn,
  type AnalysisSplitDraftSnapshot,
  type SplitSourceOption,
} from "./analysis-model";
import {
  availableMaterialById,
  citationExcerpt,
  materialConfirmationLabel,
  type DocumentCitation,
  type MaterialUsage,
} from "./material-model";
import { DOCS_COPY } from "./copy";
import {
  listTextValues,
  splitDraftFromSuggestions,
  splitDraftIssues,
  type SplitChildrenCreateResult,
  type SplitDraftChild,
} from "./split-model";
import { SplitSourcePicker } from "./split-source-picker";
import { DocsActionableErrorNotice } from "./actionable-error-notice";
import { inputClass } from "./stage-doc-editor";
import { buildStudioContextCapsules } from "./spec-workspace-model";

function badgeVariantForStatus(status: string): "secondary" | "outline" | "destructive" {
  if (status === "已确认") return "secondary";
  if (status === "已废弃") return "destructive";
  return "outline";
}

export interface AnalysisSessionPanelProps {
  requirement: WorkbenchRequirement;
  comments: readonly AnalysisComment[];
  timelineReady: boolean;
  timelineRefetch: () => Promise<unknown>;
  pkg: AnalysisPackage;
  turns: readonly AnalysisSessionTurn[];
  busy: boolean;
  unavailable: string | null;
  error: string | null;
  /** Human-readable degraded/queued state (timeout, 504, poll budget exhausted). */
  notice?: string | null;
  /** Whether the current notice can be retried by re-asking the same turn. */
  canRetry?: boolean;
  onRetry?: () => void;
  onRefresh?: () => void;
  resolveAgentName?: (agentId: string) => string | null;
  onSend: (message: string) => Promise<void>;
  onOpenStageDoc?: (docId: string) => void;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
  agentPrompt?: { text: string; nonce: number } | null;
  assistantPicker?: ReactNode;
  materialOptions?: readonly AnalysisMaterialOption[];
  selectedExtraMaterialIds?: readonly string[];
  onToggleMaterial?: (materialId: string) => void;
  citations?: readonly DocumentCitation[];
  materialUsage?: MaterialUsage | null;
}

function AnalysisMaterialUsageSection({
  citations,
  materialUsage,
}: {
  citations?: readonly DocumentCitation[];
  materialUsage?: MaterialUsage | null;
}) {
  const usage = materialUsage ?? null;
  const materialCitations = (citations ?? []).filter((citation) => citation.type === "material");
  if (materialCitations.length === 0 && !usage) return null;
  const unusedItems = (usage?.unused ?? []).map((id) => ({
    id,
    item: availableMaterialById(usage, id),
  }));
  const truncationNotes = usage?.truncationNotes ?? [];
  const hasPending = usage?.available.some((item) => !item.confirmed) ?? false;
  return (
    <section
      aria-label={DOCS_COPY.analysisMaterialUsageTitle}
      data-analysis-material-usage
      className="grid gap-2 rounded-lg border bg-card p-3 text-caption"
    >
      <div className="grid gap-1">
        <h5 className="text-caption font-semibold text-foreground">
          {DOCS_COPY.analysisMaterialUsageTitle}
        </h5>
        {materialCitations.length === 0 ? (
          <p data-analysis-material-used-empty className="text-muted-foreground">
            {DOCS_COPY.analysisMaterialUsageEmpty}
          </p>
        ) : (
          <ul className="grid gap-1">
            {materialCitations.map((citation) => {
              const item = availableMaterialById(usage, citation.id);
              const confirmed = item?.confirmed ?? false;
              const excerpt = citationExcerpt(citation, usage);
              return (
                <li
                  key={`${citation.type}-${citation.id}`}
                  data-analysis-material-used={citation.id}
                  className="grid gap-1 rounded-md border bg-background px-2 py-1.5"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-mono text-muted-foreground">{citation.id}</span>
                    <span className="min-w-0 flex-1 break-words text-label">
                      {citation.title || item?.title || citation.id}
                    </span>
                    <Badge variant={confirmed ? "outline" : "secondary"} className="shrink-0">
                      {materialConfirmationLabel(confirmed)}
                    </Badge>
                  </div>
                  {excerpt ? (
                    <details
                      data-analysis-material-excerpt={citation.id}
                      className="text-caption text-muted-foreground"
                    >
                      <summary className="cursor-pointer select-none text-primary">
                        {DOCS_COPY.analysisMaterialUsageExpand}
                      </summary>
                      <p
                        data-analysis-material-quote={citation.id}
                        className="mt-1 whitespace-pre-wrap break-words rounded-md border bg-muted/20 px-2 py-1.5 text-foreground"
                      >
                        {excerpt}
                      </p>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {usage ? (
        <div className="grid gap-1" data-analysis-material-unused>
          <h5 className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.analysisMaterialUsageUnusedTitle(unusedItems.length)}
          </h5>
          {unusedItems.length === 0 ? (
            <p className="text-muted-foreground">{DOCS_COPY.analysisMaterialUsageAllUsed}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {unusedItems.map(({ id, item }) => (
                <li
                  key={id}
                  data-analysis-material-unused-id={id}
                  className="flex min-w-0 items-center gap-1 rounded-md border bg-background px-2 py-1"
                >
                  <span className="font-mono text-muted-foreground">{id}</span>
                  <span className="min-w-0 break-words">{item?.title || id}</span>
                  {item && !item.confirmed ? (
                    <Badge variant="secondary" className="shrink-0">
                      {materialConfirmationLabel(false)}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {usage?.truncated || truncationNotes.length > 0 ? (
        <div
          role="status"
          data-analysis-material-truncated
          className="grid gap-0.5 rounded-md border border-primary/30 bg-primary/5 px-2 py-1.5"
        >
          <p className="font-medium text-foreground">
            {DOCS_COPY.analysisMaterialUsageTruncatedTitle}
          </p>
          <ul className="grid gap-0.5 text-muted-foreground">
            {(truncationNotes.length > 0
              ? truncationNotes
              : ["上下文超出上限，仅使用部分素材与片段。"]
            ).map((note) => (
              <li key={note} className="break-words">
                {note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {hasPending ? (
        <p data-analysis-material-pending-note className="text-muted-foreground">
          {DOCS_COPY.analysisMaterialSelectPendingNote}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Requirement analysis session: auto-creates/resumes the session marker,
 * renders the assembled analysis package (sources, knowledge, OQ, stage docs,
 * scope and gaps) and the AI/user message stream.
 */
export function AnalysisSessionPanel({
  requirement,
  comments,
  timelineReady,
  timelineRefetch,
  pkg,
  turns,
  busy,
  unavailable,
  error,
  notice,
  canRetry,
  onRetry,
  onRefresh,
  resolveAgentName,
  onSend,
  onOpenStageDoc,
  onOpenKnowledge,
  agentPrompt,
  assistantPicker,
  materialOptions,
  selectedExtraMaterialIds,
  onToggleMaterial,
  citations,
  materialUsage,
}: AnalysisSessionPanelProps) {
  const issueId = requirement.issueId ?? requirement.id;
  const createComment = useCreateComment(issueId);
  const slug = useWorkspaceSlug();
  const initializedFor = useRef<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const capsuleCounts = useMemo(() => buildStudioContextCapsules(pkg), [pkg]);

  useEffect(() => {
    setInput("");
    setInputError(null);
    initializedFor.current = null;
  }, [requirement.id]);

  useEffect(() => {
    if (!agentPrompt) return;
    setInput(agentPrompt.text);
    setInputError(null);
    inputRef.current?.focus();
  }, [agentPrompt]);

  useEffect(() => {
    if (!timelineReady) return;
    if (hasAnalysisSession(comments, requirement.id)) return;
    if (initializedFor.current === requirement.id) return;
    initializedFor.current = requirement.id;
    void createComment
      .mutateAsync({ content: analysisSessionComment(requirement.id) })
      .then(() => timelineRefetch())
      .catch(() => {
        // The session still works without the bootstrap marker; the next
        // render retries only after the requirement is selected again.
      });
  }, [comments, createComment, requirement.id, timelineReady, timelineRefetch]);

  const docHref = (docId: string | null | undefined) =>
    docId && slug ? paths.workspace(slug).docDetail(docId) : undefined;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const message = input.trim();
    if (!message) {
      setInputError(DOCS_COPY.analysisSessionInputRequired);
      return;
    }
    setInputError(null);
    setInput("");
    await onSend(message);
  };

  return (
    <section
      aria-label={DOCS_COPY.analysisSessionTitle}
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div>
        <h4 className="text-label font-semibold">{DOCS_COPY.analysisSessionTitle}</h4>
        <p className="mt-0.5 text-caption text-muted-foreground">
          {DOCS_COPY.analysisSessionHint}
        </p>
      </div>

      <section
        aria-label={DOCS_COPY.analysisPackageTitle}
        className="rounded-lg border bg-background"
      >
        <details data-analysis-package className="group">
          <summary
            className={cn(
              "flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2",
              "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            )}
          >
            <span className="text-caption font-semibold text-foreground">
              {DOCS_COPY.analysisPackageTitle}
            </span>
            {pkg.trace.present ? (
              <Badge variant="secondary" className="shrink-0">
                {DOCS_COPY.analysisTraceReady}
              </Badge>
            ) : (
              <Badge variant="destructive" className="shrink-0">
                {DOCS_COPY.analysisTraceMissingShort}
              </Badge>
            )}
            <span className="min-w-0 flex-1 text-caption text-muted-foreground">
              {DOCS_COPY.analysisPackageSummary({
                materials: capsuleCounts.materials,
                materialMissing: capsuleCounts.materialMissing,
                knowledge: capsuleCounts.knowledge,
                knowledgeConfirmed: capsuleCounts.knowledgeConfirmed,
                knowledgePending: capsuleCounts.knowledgePending,
                openQuestions: capsuleCounts.openQuestions,
                stageDocs: capsuleCounts.stageDocs,
              })}
            </span>
            <span className="shrink-0 text-caption text-primary group-open:hidden">
              {DOCS_COPY.analysisPackageExpand}
            </span>
            <span className="hidden shrink-0 text-caption text-primary group-open:inline">
              {DOCS_COPY.analysisPackageCollapse}
            </span>
          </summary>
          <div className="grid gap-3 border-t p-3">
            <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisPackageHint}</p>

        <div className="grid gap-2">
          <p className="text-caption font-medium text-foreground">{DOCS_COPY.analysisTraceTitle}</p>
          {!pkg.trace.present ? (
            <p className="flex items-start gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-caption text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {DOCS_COPY.analysisTraceMissing}
            </p>
          ) : (
            <ul className="grid gap-1 text-caption text-muted-foreground">
              {pkg.trace.source ? <li>{DOCS_COPY.analysisTraceSource(pkg.trace.source)}</li> : null}
              {pkg.trace.feedback ? (
                <li className="break-words">{DOCS_COPY.analysisTraceFeedback(pkg.trace.feedback)}</li>
              ) : null}
              {pkg.trace.directInputBy ? (
                <li className="break-words">
                  {DOCS_COPY.analysisTraceDirectInput(pkg.trace.directInputBy)}
                </li>
              ) : null}
              {pkg.trace.note ? (
                <li className="break-words">{DOCS_COPY.analysisTraceNote(pkg.trace.note)}</li>
              ) : null}
            </ul>
          )}
        </div>

        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisMaterialsTitle}
          </p>
          {pkg.materials.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisMaterialsEmpty}</p>
          ) : (
            <ul className="grid gap-1">
              {pkg.materials.map((material) => (
                <li
                  key={material.id}
                  data-analysis-material={material.id}
                  className="flex min-w-0 flex-wrap items-center gap-2 text-caption"
                >
                  <span className="font-mono text-muted-foreground">{material.id}</span>
                  {material.found ? (
                    material.docId && docHref(material.docId) ? (
                      <a
                        href={docHref(material.docId)}
                        target="_blank"
                        rel="noreferrer"
                        className="min-w-0 break-words text-primary underline-offset-2 hover:underline"
                      >
                        {material.name || material.docTitle || material.id}
                      </a>
                    ) : (
                      <span className="min-w-0 break-words">{material.name || material.docTitle}</span>
                    )
                  ) : (
                    <span className="text-destructive">{DOCS_COPY.analysisMaterialsMissing(material.id)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {materialOptions && onToggleMaterial ? (
          <div className="grid gap-1.5" data-analysis-material-selector>
            <p className="text-caption font-medium text-foreground">
              {DOCS_COPY.analysisMaterialSelectTitle}
            </p>
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.analysisMaterialSelectHint(
                pkg.materials.filter((material) => material.found).length,
                (selectedExtraMaterialIds ?? []).length,
                materialOptions.length,
              )}
            </p>
            {materialOptions.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {DOCS_COPY.analysisMaterialSelectEmpty}
              </p>
            ) : (
              <ul className="grid gap-1">
                {materialOptions.map((option) => (
                  <li
                    key={option.id}
                    data-analysis-material-option-row={option.id}
                    className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-2 py-1 text-caption"
                  >
                    <input
                      type="checkbox"
                      id={`analysis-material-${option.id}`}
                      data-analysis-material-option={option.id}
                      checked={(selectedExtraMaterialIds ?? []).includes(option.id)}
                      onChange={() => onToggleMaterial(option.id)}
                    />
                    <label
                      htmlFor={`analysis-material-${option.id}`}
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                    >
                      <span className="font-mono text-muted-foreground">{option.id}</span>
                      <span className="min-w-0 break-words text-foreground">{option.name}</span>
                    </label>
                    <Badge
                      variant={option.confirmed ? "outline" : "secondary"}
                      className="shrink-0"
                      title={DOCS_COPY.materialSelectRowHint}
                    >
                      {materialConfirmationLabel(option.confirmed)}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.analysisMaterialSelectPendingNote}
            </p>
          </div>
        ) : null}

        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisPackageKnowledgeTitle}
          </p>
          {pkg.knowledge.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.analysisPackageKnowledgeEmpty}
            </p>
          ) : (
            <ul className="grid gap-1">
              {pkg.knowledge.map((entry) => (
                <li
                  key={entry.id}
                  data-analysis-knowledge={entry.id}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-md border bg-muted/20 px-2 py-1 text-caption"
                >
                  <span className="min-w-0 break-words">
                    <span className="mr-1.5 font-mono text-muted-foreground">{entry.id}</span>
                    {entry.found ? entry.title : "（不存在）"}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {entry.found ? (
                      <Badge variant={badgeVariantForStatus(entry.status)}>
                        {DOCS_COPY.analysisKnowledgeStatus(entry.status)}
                      </Badge>
                    ) : null}
                    {entry.categoryKey && onOpenKnowledge ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onOpenKnowledge(entry.categoryKey)}
                      >
                        {DOCS_COPY.analysisGapOpen}
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisOpenQuestionsTitle}
          </p>
          {pkg.openQuestions.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.analysisOpenQuestionsEmpty}
            </p>
          ) : (
            <ul className="grid gap-1">
              {pkg.openQuestions.map((entry) => (
                <li
                  key={entry.id}
                  data-analysis-oq={entry.id}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-md border bg-muted/20 px-2 py-1 text-caption"
                >
                  <span className="min-w-0 break-words">
                    <span className="mr-1.5 font-mono text-muted-foreground">{entry.id}</span>
                    {entry.title}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <Badge variant={badgeVariantForStatus(entry.status)}>
                      {DOCS_COPY.analysisKnowledgeStatus(entry.status)}
                    </Badge>
                    {entry.categoryKey && onOpenKnowledge ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onOpenKnowledge(entry.categoryKey)}
                      >
                        {DOCS_COPY.analysisGapOpen}
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisStageDocsTitle}
          </p>
          {pkg.stageDocs.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisStageDocsEmpty}</p>
          ) : (
            <ul className="grid gap-1">
              {pkg.stageDocs.map((doc) => (
                <li
                  key={doc.docId}
                  data-analysis-stage-doc={doc.docId}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-md border bg-muted/20 px-2 py-1 text-caption"
                >
                  <span className="min-w-0 break-words">
                    <span className="mr-1.5 text-muted-foreground">{doc.category}</span>
                    {doc.title}
                    <span className="ml-1.5 text-muted-foreground">
                      {DOCS_COPY.analysisStageDocRevision(doc.revision)}
                    </span>
                  </span>
                  {onOpenStageDoc ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onOpenStageDoc(doc.docId)}
                    >
                      {DOCS_COPY.analysisGapOpen}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-foreground">{DOCS_COPY.analysisScopeTitle}</p>
          <div className="grid gap-1 text-caption">
            <span className="text-muted-foreground">{DOCS_COPY.analysisScopeInScope}</span>
            {pkg.scope.scope.length === 0 ? (
              <span className="text-destructive">{DOCS_COPY.analysisScopeEmpty}</span>
            ) : (
              <ul className="list-disc pl-4">
                {pkg.scope.scope.map((item) => (
                  <li key={item} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            )}
            <span className="text-muted-foreground">{DOCS_COPY.analysisScopeExclusions}</span>
            {!pkg.scope.exclusionsRecorded ? (
              <span className="text-destructive">{DOCS_COPY.analysisExclusionsEmpty}</span>
            ) : pkg.scope.exclusions.length === 0 ? (
              <span>{DOCS_COPY.analysisNoExclusions}</span>
            ) : (
              <ul className="list-disc pl-4">
                {pkg.scope.exclusions.map((item) => (
                  <li key={item} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="grid gap-1.5">
          <p className="text-caption font-medium text-foreground">{DOCS_COPY.analysisGapsTitle}</p>
          {pkg.gaps.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisGapsEmpty}</p>
          ) : (
            <ul className="grid gap-1">
              {pkg.gaps.map((gap, index) => (
                <li
                  key={`${gap.kind}-${gap.targetId ?? index}`}
                  data-analysis-gap={gap.kind}
                  className="flex min-w-0 items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1 text-caption text-destructive"
                >
                  <span className="min-w-0 break-words">{gap.message}</span>
                  {gap.kind === "unknown_stage_doc" && gap.docId && onOpenStageDoc ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onOpenStageDoc(gap.docId!)}
                    >
                      {DOCS_COPY.analysisGapOpen}
                    </Button>
                  ) : gap.categoryKey && onOpenKnowledge ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onOpenKnowledge(gap.categoryKey)}
                    >
                      {DOCS_COPY.analysisGapOpen}
                    </Button>
                  ) : gap.kind === "unknown_material" && gap.targetId ? (
                    <span className="shrink-0 font-mono">{gap.targetId}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
          </div>
        </details>
      </section>

      <AnalysisMaterialUsageSection citations={citations} materialUsage={materialUsage} />

      <section aria-label={DOCS_COPY.analysisSessionLogLabel} className="grid gap-2">
        <div
          role="log"
          aria-label={DOCS_COPY.analysisSessionLogLabel}
          className="grid max-h-72 gap-2 overflow-y-auto rounded-lg border bg-background p-2"
        >
          {turns.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisSessionEmpty}</p>
          ) : (
            turns.map((turn, index) => (
              <div
                key={`${turn.role}-${index}`}
                data-analysis-turn={turn.role}
                className={cn(
                  "max-w-[92%] rounded-lg border px-2.5 py-1.5 text-caption",
                  turn.role === "assistant"
                    ? "justify-self-start bg-muted/30"
                    : "justify-self-end bg-primary/5",
                )}
              >
                <p className="mb-0.5 font-medium text-foreground">
                  {turn.role === "assistant"
                    ? (turn.agentId
                        ? (resolveAgentName?.(turn.agentId) ??
                          `Agent(${turn.agentId.slice(0, 8)})`)
                        : DOCS_COPY.analysisSessionAssistantUnknown)
                    : DOCS_COPY.analysisSessionUserLabel}
                </p>
                <p className="whitespace-pre-wrap break-words text-foreground">{turn.text}</p>
              </div>
            ))
          )}
        </div>

        {busy ? (
          <p
            role="status"
            data-analysis-pending
            className="flex items-start gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground"
          >
            <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span className="min-w-0 break-words">{DOCS_COPY.analysisSessionPending}</span>
          </p>
        ) : null}
        {notice ? (
          <div
            role="status"
            data-analysis-degraded
            className="grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-caption text-foreground"
          >
            <p className="flex items-start gap-1.5">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{notice}</span>
            </p>
            <p className="text-muted-foreground">{DOCS_COPY.analysisSessionDegradedHint}</p>
            {onRetry && canRetry ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" size="xs" onClick={onRetry} disabled={busy}>
                  {DOCS_COPY.analysisSessionRetry}
                </Button>
                {onRefresh ? (
                  <Button type="button" size="xs" variant="outline" onClick={onRefresh} disabled={busy}>
                    {DOCS_COPY.analysisSessionRefresh}
                  </Button>
                ) : null}
              </div>
            ) : onRefresh ? (
              <div>
                <Button type="button" size="xs" variant="outline" onClick={onRefresh} disabled={busy}>
                  {DOCS_COPY.analysisSessionRefresh}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {unavailable ? (
          <p role="status" className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {DOCS_COPY.analysisSessionUnavailable(unavailable)}
              <span className="mt-0.5 block text-muted-foreground">
                {DOCS_COPY.analysisSessionUnavailableManual}
              </span>
            </span>
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{error}</span>
          </p>
        ) : null}

        <form onSubmit={submit} className="grid gap-2">
          {assistantPicker}
          <label htmlFor="analysis-session-input" className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisSessionInputLabel}
          </label>
          <Textarea
            ref={inputRef}
            id="analysis-session-input"
            aria-label={DOCS_COPY.analysisSessionInputLabel}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setInputError(null);
            }}
            placeholder={DOCS_COPY.analysisSessionPlaceholder}
            rows={2}
            className="text-caption"
          />
          {inputError ? (
            <p role="alert" className="text-caption text-destructive">
              {inputError}
            </p>
          ) : null}
          <div>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : null}
              {busy ? DOCS_COPY.analysisSessionSending : DOCS_COPY.analysisSessionSend}
            </Button>
          </div>
        </form>
      </section>
    </section>
  );
}

export interface G2ConfirmationCardProps {
  requirementId: string;
  pkg: AnalysisPackage;
  suggestions: AnalysisAssistantSuggestion | null;
  gateBusy: boolean;
  busy: boolean;
  splitConfirmed: boolean;
  onSaveDecision: (content: string) => Promise<void>;
  onApproveG2: (note: string) => Promise<void>;
  onRequestChanges: (feedback: string) => Promise<boolean>;
  onConfirmSplit: (input: {
    scope: string[];
    exclusions: string[];
    children: SplitDraftChild[];
  }) => Promise<void>;
  onCreateSplitChildren: (input: {
    children: SplitDraftChild[];
    enterGate2: boolean;
  }) => Promise<SplitChildrenCreateResult>;
  sourceOptions?: readonly SplitSourceOption[];
  initialSplitDraft?: AnalysisSplitDraftSnapshot | null;
  onSaveSplitDraft?: (snapshot: AnalysisSplitDraftSnapshot) => Promise<void>;
  focusRequest?: { target: string; nonce: number } | null;
  clarifyRequest?: { field: string; value: string; nonce: number } | null;
  onDraftValuesChange?: (values: { scope: string; exclusions: string }) => void;
}

/**
 * G2 range confirmation card: AI/package-drafted scope, exclusions and OQ
 * dispositions; the human edits/confirms and clicks 通过范围确认 or 需要修改.
 */
export function G2ConfirmationCard({
  requirementId,
  pkg,
  suggestions,
  gateBusy,
  busy,
  splitConfirmed,
  onSaveDecision,
  onApproveG2,
  onRequestChanges,
  onConfirmSplit,
  onCreateSplitChildren,
  sourceOptions,
  initialSplitDraft,
  onSaveSplitDraft,
  focusRequest,
  clarifyRequest,
  onDraftValuesChange,
}: G2ConfirmationCardProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const splitTouchedRef = useRef(false);
  const lastFocusNonceRef = useRef(0);
  const lastClarifyNonceRef = useRef(0);
  const [scopeText, setScopeText] = useState("");
  const [exclusionsText, setExclusionsText] = useState("");
  const [oqDrafts, setOqDrafts] = useState<
    { id: string; decision: string; owner: string; note: string }[]
  >([]);
  const [knowledgeDrafts, setKnowledgeDrafts] = useState<
    { id: string; decision: string; owner: string; note: string }[]
  >([]);
  const [dirty, setDirty] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const [approveFailure, setApproveFailure] = useState<unknown>(null);
  const [splitDrafts, setSplitDrafts] = useState<SplitDraftChild[]>([]);
  const [splitDirty, setSplitDirty] = useState(false);
  const [splitConfirmedLocal, setSplitConfirmedLocal] = useState(splitConfirmed);
  const [splitBusy, setSplitBusy] = useState(false);
  const [splitSaving, setSplitSaving] = useState(false);
  const [splitFailure, setSplitFailure] = useState<unknown>(null);
  const [splitNotice, setSplitNotice] = useState<string | null>(null);
  const [enterGate2, setEnterGate2] = useState(true);
  const [splitResult, setSplitResult] = useState<SplitChildrenCreateResult | null>(null);

  useEffect(() => {
    setDirty(false);
    setFeedback("");
    setApproveFailure(null);
  }, [requirementId]);

  useEffect(() => {
    splitTouchedRef.current = false;
    setSplitDirty(false);
    setSplitDrafts([]);
    setSplitFailure(null);
    setSplitNotice(null);
    setSplitResult(null);
  }, [requirementId]);

  useEffect(() => {
    setSplitConfirmedLocal(splitConfirmed);
  }, [requirementId, splitConfirmed]);

  useEffect(() => {
    if (splitDirty || splitTouchedRef.current) return;
    if (initialSplitDraft) {
      setSplitDrafts(initialSplitDraft.children);
      if (initialSplitDraft.state === "confirmed") setSplitConfirmedLocal(true);
      return;
    }
    setSplitDrafts(splitDraftFromSuggestions(suggestions?.splitSuggestions ?? []));
  }, [initialSplitDraft, splitDirty, suggestions]);

  useEffect(() => {
    onDraftValuesChange?.({ scope: scopeText, exclusions: exclusionsText });
  }, [exclusionsText, onDraftValuesChange, scopeText]);

  const resolvedSourceOptions = useMemo(
    () => sourceOptions ?? buildSplitSourceOptions(pkg, null),
    [pkg, sourceOptions],
  );

  useEffect(() => {
    if (dirty) return;
    const next = buildG2Draft(pkg, suggestions);
    setScopeText(next.scope.join("\n"));
    setExclusionsText(next.exclusions.length > 0 ? next.exclusions.join("\n") : "");
    setOqDrafts(next.oqDrafts);
    setKnowledgeDrafts(next.knowledgeDrafts);
  }, [dirty, pkg, suggestions]);

  const scope = useMemo(
    () =>
      scopeText
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean),
    [scopeText],
  );
  const exclusionLines = useMemo(
    () =>
      exclusionsText
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean),
    [exclusionsText],
  );
  const exclusionsExplicit = exclusionLines.length > 0;
  const exclusions = exclusionLines.filter((line) => line !== "无");

  const dispositions: AnalysisDisposition[] = useMemo(
    () =>
      [...oqDrafts, ...knowledgeDrafts]
        .filter((entry) => entry.decision.trim())
        .map((entry) => ({
          id: entry.id,
          decision: entry.decision.trim(),
          owner: entry.owner.trim(),
          note: entry.note.trim(),
        })),
    [oqDrafts, knowledgeDrafts],
  );

  const liveIssues = useMemo(() => {
    const issues: { code: string; field: string; message: string; target: string }[] = [];
    if (!pkg.trace.present) {
      issues.push({
        code: "trace_missing",
        field: "trace",
        message: "范围确认预检：需求正文缺少「## 来源追溯」",
        target: "trace",
      });
    }
    if (scope.length === 0) {
      issues.push({
        code: "scope_missing",
        field: "scope",
        message: "范围确认预检：缺少范围说明",
        target: "scope",
      });
    }
    if (!exclusionsExplicit) {
      issues.push({
        code: "exclusions_missing",
        field: "exclusions",
        message: "范围确认预检：缺少排除项说明",
        target: "exclusions",
      });
    }
    for (const ref of pkg.knowledge) {
      if (!ref.found || ref.status === "已确认" || ref.status === "已废弃") continue;
      const draft = knowledgeDrafts.find((entry) => entry.id === ref.id);
      if (!draft?.decision.trim()) {
        issues.push({
          code: "knowledge_unresolved",
          field: "knowledge",
          message: `范围确认预检：待确认知识 ${ref.id} 尚未有结论或显式豁免`,
          target: `knowledge-${ref.id}`,
        });
      }
    }
    for (const ref of pkg.openQuestions) {
      const draft = oqDrafts.find((entry) => entry.id === ref.id);
      if (!draft?.decision.trim()) {
        issues.push({
          code: "oq_unresolved",
          field: "oq",
          message: `范围确认预检：${ref.id} 尚未有处理结论或显式豁免`,
          target: `oq-${ref.id}`,
        });
      }
    }
    return issues;
  }, [exclusionsExplicit, knowledgeDrafts, oqDrafts, pkg, scope.length]);

  const splitIssues = useMemo(
    () =>
      splitDrafts.length > 0
        ? splitDraftIssues(scope, exclusions, splitDrafts)
        : [],
    [exclusions, scope, splitDrafts],
  );

  const focusTarget = (target: string) => {
    const root = cardRef.current;
    if (!root) return;
    let selector = `[data-g2-control="${target}"]`;
    const sourceMatch = /^split-child-(\d+)-sources$/.exec(target);
    if (sourceMatch) selector = `[data-g2-control="split-sources-${sourceMatch[1]}"]`;
    if (target === "split-sources") selector = `[data-g2-control^="split-sources-"]`;
    if (target === "knowledge") selector = `[data-g2-control^="knowledge-"]`;
    if (target === "oq") selector = `[data-g2-control^="oq-"]`;
    if (target === "nfr") selector = `[data-g2-control$="-attributes"]`;
    if (target === "trace") selector = `[data-g2-control="scope"]`;
    const control = root.querySelector<HTMLElement>(selector);
    if (!control) return;
    control.scrollIntoView?.({ block: "center" });
    const focusable =
      control.matches("input, select, textarea, button")
        ? control
        : control.querySelector<HTMLElement>("input, select, textarea, button");
    focusable?.focus?.({ preventScroll: true });
  };

  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === lastFocusNonceRef.current) return;
    lastFocusNonceRef.current = focusRequest.nonce;
    focusTarget(focusRequest.target);
  }, [focusRequest]);

  useEffect(() => {
    if (!clarifyRequest || clarifyRequest.nonce === lastClarifyNonceRef.current) return;
    lastClarifyNonceRef.current = clarifyRequest.nonce;
    if (clarifyRequest.field === "scope") setScopeText(clarifyRequest.value);
    else if (clarifyRequest.field === "exclusions") setExclusionsText(clarifyRequest.value);
  }, [clarifyRequest]);

  const updateSplitChild = (index: number, patch: Partial<SplitDraftChild>) => {
    splitTouchedRef.current = true;
    setSplitDirty(true);
    setSplitConfirmedLocal(false);
    setSplitFailure(null);
    setSplitNotice(null);
    setSplitResult(null);
    setSplitDrafts((current) =>
      current.map((child, childIndex) =>
        childIndex === index ? { ...child, ...patch } : child,
      ),
    );
  };

  const addSplitChild = () => {
    splitTouchedRef.current = true;
    setSplitDirty(true);
    setSplitConfirmedLocal(false);
    setSplitFailure(null);
    setSplitNotice(null);
    setSplitDrafts((current) => [
      ...current,
      {
        title: "",
        scope: "",
        exclusions: [],
        affectedQualityAttributes: [],
        sources: [],
        independentAcceptance: true,
        independentDelivery: true,
      },
    ]);
  };

  const removeSplitChild = (index: number) => {
    splitTouchedRef.current = true;
    setSplitDirty(true);
    setSplitConfirmedLocal(false);
    setSplitFailure(null);
    setSplitNotice(null);
    setSplitResult(null);
    setSplitDrafts((current) => current.filter((_, childIndex) => childIndex !== index));
  };

  const saveSplitDraft = async (state: "draft" | "confirmed" = "draft") => {
    if (!onSaveSplitDraft) return;
    setSplitSaving(true);
    setSplitFailure(null);
    setSplitNotice(null);
    try {
      await onSaveSplitDraft({ state, scope, exclusions, children: splitDrafts });
      if (state === "draft") setSplitNotice(DOCS_COPY.analysisSplitDraftSaved);
    } catch (draftFailure) {
      setSplitFailure(draftFailure);
    } finally {
      setSplitSaving(false);
    }
  };

  const confirmSplit = async () => {
    if (splitBusy || splitDrafts.length === 0 || splitIssues.length > 0) return;
    splitTouchedRef.current = true;
    setSplitBusy(true);
    setSplitFailure(null);
    setSplitNotice(null);
    try {
      await onConfirmSplit({ scope, exclusions, children: splitDrafts });
      setSplitConfirmedLocal(true);
      setSplitDirty(false);
      if (onSaveSplitDraft) {
        try {
          await onSaveSplitDraft({ state: "confirmed", scope, exclusions, children: splitDrafts });
        } catch (snapshotFailure) {
          setSplitFailure(snapshotFailure);
          return;
        }
      }
      setSplitNotice(DOCS_COPY.analysisSplitConfirmedNotice);
    } catch (splitFailureValue) {
      setSplitFailure(splitFailureValue);
    } finally {
      setSplitBusy(false);
    }
  };

  const createSplitChildren = async () => {
    if (splitBusy || !splitConfirmedLocal || splitDrafts.length === 0) return;
    setSplitBusy(true);
    setSplitFailure(null);
    setSplitNotice(null);
    try {
      const result = await onCreateSplitChildren({ children: splitDrafts, enterGate2 });
      setSplitResult(result);
      setSplitNotice(DOCS_COPY.analysisSplitCreatedNotice(result.created.length, result.existing.length));
    } catch (splitFailureValue) {
      setSplitFailure(splitFailureValue);
    } finally {
      setSplitBusy(false);
    }
  };

  const updateOq = (id: string, patch: Partial<{ decision: string; owner: string }>) => {
    setDirty(true);
    setOqDrafts((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    );
  };

  const updateKnowledge = (id: string, patch: Partial<{ decision: string; owner: string }>) => {
    setDirty(true);
    setKnowledgeDrafts((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    );
  };

  const approve = async () => {
    if (gateBusy || saving) return;
    setSaving(true);
    setApproveFailure(null);
    try {
      const content = analysisDecisionComment({
        requirementId,
        scope,
        exclusions,
        exclusionsExplicit,
        dispositions,
      });
      await onSaveDecision(content);
      setDirty(false);
      const scopeSummary = scope.length > 0 ? scope.join("、") : "待补充";
      const exclusionSummary =
        exclusions.length > 0 ? exclusions.join("、") : exclusionsExplicit ? "无" : "待补充";
      const dispositionSummary = dispositions
        .map((entry) => `${entry.id} ${entry.decision}${entry.owner ? `（${entry.owner}）` : ""}`)
        .join("、");
      const note = `${DOCS_COPY.analysisG2NotePrefix}范围：${scopeSummary}；排除项：${exclusionSummary}${
        dispositionSummary ? `；处理：${dispositionSummary}` : ""
      }`;
      await onApproveG2(note);
    } catch (saveError) {
      setApproveFailure(saveError);
    } finally {
      setSaving(false);
    }
  };

  const requestChanges = async () => {
    if (busy) return;
    const text = feedback.trim();
    if (!text) {
      setApproveFailure(new Error(DOCS_COPY.analysisG2FeedbackRequired));
      return;
    }
    setApproveFailure(null);
    const ok = await onRequestChanges(text);
    if (ok) setFeedback("");
  };

  return (
    <section
      ref={cardRef}
      aria-label={DOCS_COPY.analysisG2Title}
      data-gate-card="gate_2"
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div>
        <h4 className="text-label font-semibold">{DOCS_COPY.analysisG2Title}</h4>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.analysisG2Hint}</p>
      </div>

      <div className="grid gap-2">
        <label className="grid gap-1">
          <span className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisG2ScopeLabel}
          </span>
          <Textarea
            aria-label={DOCS_COPY.analysisG2ScopeLabel}
            data-g2-control="scope"
            value={scopeText}
            onChange={(event) => {
              setScopeText(event.target.value);
              setDirty(true);
            }}
            rows={3}
            className="text-caption"
          />
        </label>
        <label className="grid gap-1">
          <span className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisG2ExclusionsLabel}
          </span>
          <Textarea
            aria-label={DOCS_COPY.analysisG2ExclusionsLabel}
            data-g2-control="exclusions"
            value={exclusionsText}
            onChange={(event) => {
              setExclusionsText(event.target.value);
              setDirty(true);
            }}
            rows={2}
            className="text-caption"
          />
        </label>
      </div>

      <div className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">{DOCS_COPY.analysisG2OqTitle}</p>
        {oqDrafts.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisG2OqEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {oqDrafts.map((entry) => {
              const ref = pkg.openQuestions.find((item) => item.id === entry.id);
              return (
                <li
                  key={entry.id}
                  data-g2-oq={entry.id}
                  className="grid gap-1.5 rounded-lg border bg-background p-2 text-caption sm:grid-cols-[minmax(0,1fr)_120px_120px]"
                >
                  <span className="min-w-0 break-words">
                    <span className="mr-1.5 font-mono text-muted-foreground">{entry.id}</span>
                    {ref?.title}
                  </span>
                  <select
                    aria-label={`${entry.id} ${DOCS_COPY.analysisG2DecisionLabel}`}
                    data-g2-control={`oq-${entry.id}`}
                    value={entry.decision}
                    onChange={(event) => updateOq(entry.id, { decision: event.target.value })}
                    className={inputClass}
                  >
                    <option value="">{DOCS_COPY.analysisG2DecisionPlaceholder}</option>
                    {DOCS_COPY.analysisG2OqOptions.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`${entry.id} ${DOCS_COPY.analysisG2OwnerLabel}`}
                    value={entry.owner}
                    onChange={(event) => updateOq(entry.id, { owner: event.target.value })}
                    placeholder={DOCS_COPY.analysisG2OwnerLabel}
                    className={inputClass}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">
          {DOCS_COPY.analysisG2KnowledgeTitle}
        </p>
        {knowledgeDrafts.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.analysisG2KnowledgeEmpty}
          </p>
        ) : (
          <ul className="grid gap-1.5">
            {knowledgeDrafts.map((entry) => {
              const ref = pkg.knowledge.find((item) => item.id === entry.id);
              return (
                <li
                  key={entry.id}
                  data-g2-knowledge={entry.id}
                  className="grid gap-1.5 rounded-lg border bg-background p-2 text-caption sm:grid-cols-[minmax(0,1fr)_120px_120px]"
                >
                  <span className="min-w-0 break-words">
                    <span className="mr-1.5 font-mono text-muted-foreground">{entry.id}</span>
                    {ref?.title}
                  </span>
                  <select
                    aria-label={`${entry.id} ${DOCS_COPY.analysisG2DecisionLabel}`}
                    data-g2-control={`knowledge-${entry.id}`}
                    value={entry.decision}
                    onChange={(event) => updateKnowledge(entry.id, { decision: event.target.value })}
                    className={inputClass}
                  >
                    <option value="">{DOCS_COPY.analysisG2DecisionPlaceholder}</option>
                    {DOCS_COPY.analysisG2KnowledgeOptions.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`${entry.id} ${DOCS_COPY.analysisG2OwnerLabel}`}
                    value={entry.owner}
                    onChange={(event) => updateKnowledge(entry.id, { owner: event.target.value })}
                    placeholder={DOCS_COPY.analysisG2OwnerLabel}
                    className={inputClass}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="grid gap-1.5" data-g2-split-list data-g2-control="split-list">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-caption font-medium text-foreground">
            {DOCS_COPY.analysisSplitTitle}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={splitConfirmedLocal ? "secondary" : "outline"}>
              {splitConfirmedLocal
                ? DOCS_COPY.analysisSplitConfirmedBadge
                : DOCS_COPY.analysisSplitSuggestionBadge}
            </Badge>
            {onSaveSplitDraft ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={splitSaving || !splitDirty || splitDrafts.length === 0}
                onClick={() => void saveSplitDraft("draft")}
              >
                {splitSaving ? DOCS_COPY.analysisSplitSavingDraft : DOCS_COPY.analysisSplitSaveDraft}
              </Button>
            ) : null}
          </div>
        </div>
        {splitDrafts.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.analysisSplitEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {splitDrafts.map((child, index) => {
              const position = index + 1;
              return (
                <li
                  key={index}
                  data-g2-split-child={index}
                  className="grid gap-1.5 rounded-lg border bg-background p-2 text-caption"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-muted-foreground">
                      {DOCS_COPY.analysisSplitChildBadge(position)}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      aria-label={DOCS_COPY.analysisSplitRemoveLabel(position)}
                      onClick={() => removeSplitChild(index)}
                    >
                      {DOCS_COPY.analysisSplitRemoveLabel(position)}
                    </Button>
                  </div>
                  <label className="grid gap-1">
                    <span className="text-muted-foreground">
                      {DOCS_COPY.analysisSplitChildVisibleTitle}
                    </span>
                    <input
                      aria-label={DOCS_COPY.analysisSplitChildTitleLabel(position)}
                      data-g2-control={`split-child-${index}-title`}
                      value={child.title}
                      onChange={(event) =>
                        updateSplitChild(index, { title: event.target.value })
                      }
                      className={inputClass}
                    />
                  </label>
                  <label className="grid gap-1">
                    <span className="text-muted-foreground">
                      {DOCS_COPY.analysisSplitChildVisibleScope}
                    </span>
                    <input
                      aria-label={DOCS_COPY.analysisSplitChildScopeLabel(position)}
                      data-g2-control={`split-child-${index}-scope`}
                      value={child.scope}
                      onChange={(event) =>
                        updateSplitChild(index, { scope: event.target.value })
                      }
                      className={inputClass}
                    />
                  </label>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    <label className="grid gap-1">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.analysisSplitChildVisibleExclusions}
                      </span>
                      <input
                        aria-label={DOCS_COPY.analysisSplitChildExclusionsLabel(position)}
                        value={child.exclusions.join("、")}
                        onChange={(event) =>
                          updateSplitChild(index, {
                            exclusions: listTextValues(event.target.value),
                          })
                        }
                        className={inputClass}
                      />
                    </label>
                    <label className="grid gap-1">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.analysisSplitChildVisibleAttributes}
                      </span>
                      <input
                        aria-label={DOCS_COPY.analysisSplitChildAttributesLabel(position)}
                        data-g2-control={`split-child-${index}-attributes`}
                        value={child.affectedQualityAttributes.join("、")}
                        onChange={(event) =>
                          updateSplitChild(index, {
                            affectedQualityAttributes: listTextValues(event.target.value),
                          })
                        }
                        className={inputClass}
                      />
                    </label>
                  </div>
                  <SplitSourcePicker
                    index={index}
                    sources={child.sources}
                    options={resolvedSourceOptions}
                    onChange={(sources) => updateSplitChild(index, { sources })}
                  />
                  <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                    {child.investNote ? (
                      <span>{DOCS_COPY.analysisSplitInvestPrefix(child.investNote)}</span>
                    ) : null}
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        data-g2-control={`split-child-${index}-acceptance`}
                        checked={child.independentAcceptance}
                        onChange={(event) =>
                          updateSplitChild(index, {
                            independentAcceptance: event.target.checked,
                          })
                        }
                      />
                      {DOCS_COPY.analysisSplitIndependentAcceptance}
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        data-g2-control={`split-child-${index}-delivery`}
                        checked={child.independentDelivery}
                        onChange={(event) =>
                          updateSplitChild(index, {
                            independentDelivery: event.target.checked,
                          })
                        }
                      />
                      {DOCS_COPY.analysisSplitIndependentDelivery}
                    </label>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {splitIssues.length > 0 ? (
          <ul className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-caption text-destructive">
            {splitIssues.map((issue, issueIndex) => (
              <li
                key={`${issue.code}-${issueIndex}`}
                data-split-issue-code={issue.code}
                data-split-issue-target={issue.target}
                className="flex items-start gap-1.5 break-words"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{issue.message}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-label={`去补全：${issue.message}`}
                  onClick={() => focusTarget(issue.target)}
                >
                  {DOCS_COPY.analysisSplitLocate}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="xs" variant="outline" onClick={addSplitChild}>
            {DOCS_COPY.analysisSplitAdd}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={
              splitBusy ||
              splitDrafts.length === 0 ||
              splitIssues.length > 0 ||
              splitConfirmedLocal
            }
            onClick={() => void confirmSplit()}
          >
            {splitBusy && !splitConfirmedLocal
              ? DOCS_COPY.analysisSplitConfirming
              : DOCS_COPY.analysisSplitConfirm}
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={
              splitBusy || !splitConfirmedLocal || splitDrafts.length === 0
            }
            onClick={() => void createSplitChildren()}
          >
            {splitBusy && splitConfirmedLocal
              ? DOCS_COPY.analysisSplitCreating
              : DOCS_COPY.analysisSplitCreate(splitDrafts.length)}
          </Button>
          <label className="flex items-center gap-1 text-caption text-muted-foreground">
            <input
              type="checkbox"
              checked={enterGate2}
              onChange={(event) => setEnterGate2(event.target.checked)}
            />
            {DOCS_COPY.analysisSplitEnterGate2}
          </label>
        </div>
        {splitNotice ? (
          <p role="status" className="text-caption text-primary">
            {splitNotice}
          </p>
        ) : null}
        {splitResult ? (
          <p className="text-caption text-muted-foreground" data-split-result>
            {splitResult.created.map((entry) => entry.title).join("、") || "—"}
            {splitResult.existing.length > 0
              ? ` / 已存在：${splitResult.existing.map((entry) => entry.title).join("、")}`
              : ""}
          </p>
        ) : null}
        {splitFailure ? (
          <DocsActionableErrorNotice
            error={splitFailure}
            disabled={splitBusy}
            onRefresh={() => void onConfirmSplit({ scope, exclusions, children: splitDrafts })}
            onRelocate={(issue) => focusTarget(issue.target ?? "split-list")}
            onRetry={() => {
              if (splitConfirmedLocal) void createSplitChildren();
              else void confirmSplit();
            }}
          />
        ) : null}
      </div>

      <div className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">
          {DOCS_COPY.analysisG2PrecheckTitle}
        </p>
        {liveIssues.length === 0 ? (
          <p role="status" className="flex items-center gap-1.5 text-caption text-primary">
            <Check className="size-3.5" aria-hidden="true" />
            {DOCS_COPY.analysisG2PrecheckOk}
          </p>
        ) : (
          <ul className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-caption text-destructive">
            {liveIssues.map((issue) => (
              <li
                key={issue.code}
                data-g2-issue-target={issue.target}
                data-g2-issue-field={issue.field}
                className="flex items-start gap-1.5 break-words"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{issue.message}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-label={`去补全：${issue.message}`}
                  onClick={() => focusTarget(issue.target)}
                >
                  {DOCS_COPY.analysisSplitLocate}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <label className="grid gap-1">
        <span className="text-caption font-medium text-foreground">
          {DOCS_COPY.analysisG2FeedbackLabel}
        </span>
        <Textarea
          aria-label={DOCS_COPY.analysisG2FeedbackLabel}
          value={feedback}
          onChange={(event) => setFeedback(event.target.value)}
          placeholder={DOCS_COPY.analysisG2FeedbackPlaceholder}
          rows={2}
          className="text-caption"
        />
      </label>

      {approveFailure ? (
        <DocsActionableErrorNotice
          error={approveFailure}
          disabled={gateBusy || saving}
          onRefresh={() => void onRequestChanges("刷新最新内容")}
          onRetry={() => void approve()}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={gateBusy || saving || busy} onClick={() => void approve()}>
          {gateBusy || saving ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {gateBusy || saving ? DOCS_COPY.analysisG2Approving : DOCS_COPY.analysisG2Approve}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || saving}
          onClick={() => void requestChanges()}
        >
          {busy ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <FileText aria-hidden="true" />
          )}
          {busy ? DOCS_COPY.analysisG2Requesting : DOCS_COPY.analysisG2RequestChanges}
        </Button>
        <span className="text-caption text-muted-foreground">
          {DOCS_COPY.analysisG2UnavailableManual}
        </span>
      </div>
    </section>
  );
}
