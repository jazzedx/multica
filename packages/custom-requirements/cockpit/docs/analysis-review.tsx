"use client";

import { useMemo, useState } from "react";
import { AlertCircle, Check, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { ANALYSIS_GATE_TITLES, type AnalysisGateId } from "../../lifecycle";
import type { AnalysisArtifactKind } from "./model";
import {
  type AnalysisReview,
  type ReviewMode,
  type ReviewStage,
  type StaleRevisionDraft,
  planOverallApproval,
  staleReviewMessage,
} from "./review-model";
import { DOCS_COPY } from "./copy";
import { ReviewChecklist, TermHint } from "./guidance";

export interface AnalysisReviewPanelProps {
  review: AnalysisReview;
  mode: ReviewMode;
  busy: boolean;
  notice: string | null;
  error: string | null;
  problems: readonly string[];
  onApproveStage: (gate: AnalysisGateId) => Promise<void>;
  onReturnStage: (gate: AnalysisGateId, note: string) => Promise<void>;
  onOverallApprove: () => Promise<void>;
  staleDraft: StaleRevisionDraft | null;
  staleBusy: boolean;
  staleNotice: string | null;
  staleError: string | null;
  staleConflict: boolean;
  onGenerateStaleDraft: (kind: AnalysisArtifactKind) => Promise<void>;
  onApplyStaleDraft: () => Promise<void>;
  onDiscardStaleDraft: () => void;
  onOpenStageDoc?: (docId: string) => void;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
}


const COPY = {
  staleBadge: "需复核（依据已变更）",
  revision: (value: number | null) => `revision ${value ?? "未知"}`,
  pendingKnowledge: "待确认知识：",
  openQuestions: "未决 OQ：",
  returnNote: (note: string) => `退回修改意见：${note}`,
  singleApprove: (gate: string) => `单阶段通过 ${gate.replace("gate_", "G")}`,
  returnAction: "退回修改",
  returnLabel: "退回修改意见",
  confirmReturn: "确认退回",
  staleSectionTitle: "上游变更 · 需复核（依据已变更）",
  staleSectionHint:
    "上游文档或知识条目修订后，依赖它的下游产物不会静默沿用旧依据；重新生成只产生可审阅差异，由人确认后才更新文档。",
  staleButton: (kind: string) => `查看差异 / 重新生成（${kind}）`,
  staleGenerating: "正在生成修订草稿…",
  draftTitle: (draft: { title: string; baseRevision: number | null; method: string }) =>
    `${draft.title} 修订草稿（基于 revision ${draft.baseRevision ?? "未知"}${
      draft.method === "header-sync" ? "，保留人工正文并更新上游依据 revision" : "，重新生成"
    }）`,
  conflictNotice:
    "检测到文档已被人工编辑，未覆盖人工修改；已基于最新 revision 重新生成差异草稿，请确认后再应用。",
  diffSummary: (summary: string) => `差异摘要：${summary}`,
  added: "新增",
  removed: "删除",
  applyDraft: "应用修订并更新依据 revision",
  applyingDraft: "正在应用修订…",
  discardDraft: "放弃修订",
  reviewTitle: "分析评审单",
  reviewHint:
    "集中查看 G2–G5 阶段状态、文档 revision、覆盖/一致性问题与待确认 OQ/知识；整体通过按顺序调用人工门禁，任一阶段不满足时阻止并显示 problems。",
  pendingBadge: (count: number) => `待确认阶段 ${count}`,
  overallButton: "整体通过 G2–G5",
  overallDone: "G2–G5 已全部通过",
  overallBlocked: (title: string, gate: string) =>
    `整体通过将在 ${title}（${gate}）前暂停：请先解决该阶段问题。`,
} as const;

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function StageStatusBadge({ stage }: { stage: ReviewStage }) {
  const tone =
    stage.status === "approved"
      ? "secondary"
      : stage.status === "prechecking"
        ? "destructive"
        : "outline";
  return (
    <Badge variant={tone} data-analysis-stage-status={stage.status}>
      {stage.statusLabel}
    </Badge>
  );
}

function ReviewStageCard({
  stage,
  busy,
  onApproveStage,
  onReturnStage,
  onOpenStageDoc,
  onOpenKnowledge,
  returnNote,
}: {
  stage: ReviewStage;
  busy: boolean;
  onApproveStage: (gate: AnalysisGateId) => Promise<void>;
  onReturnStage: (gate: AnalysisGateId, note: string) => Promise<void>;
  onOpenStageDoc?: (docId: string) => void;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
  returnNote: string | null;
}) {
  const [returning, setReturning] = useState(false);
  const [returnDraft, setReturnDraft] = useState("");
  const [returnError, setReturnError] = useState<string | null>(null);
  const stale = stage.stale.map(staleReviewMessage);

  const submitReturn = async () => {
    if (busy) return;
    const note = returnDraft.trim();
    if (!note) {
      setReturnError("请输入退回修改意见。");
      return;
    }
    setReturnError(null);
    await onReturnStage(stage.gate, note);
    setReturnDraft("");
    setReturning(false);
  };

  return (
    <article
      aria-label={`分析评审阶段 ${ANALYSIS_GATE_TITLES[stage.gate]}`}
      data-review-gate={stage.gate}
      data-review-status={stage.status}
      className={cn(
        "grid min-w-0 gap-2 rounded-lg border bg-background p-3",
        stage.approved ? "border-primary/30 bg-primary/5" : undefined,
        stage.stale.length > 0 ? "border-destructive/40" : undefined,
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 text-label font-semibold">
            {stage.approved ? <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" /> : null}
            <span className="break-words">{stage.title}</span>
          </p>
          <p className="mt-0.5 font-mono text-caption text-muted-foreground">{stage.gate}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StageStatusBadge stage={stage} />
          {stage.stale.length > 0 ? (
            <Badge variant="destructive" data-review-stale-badge>
              {COPY.staleBadge}
            </Badge>
          ) : null}
        </div>
      </header>

      {stage.docs.length > 0 ? (
        <ul className="grid gap-1 text-caption">
          {stage.docs.map((doc) => (
            <li key={`${stage.gate}-${doc.kind}-${doc.docId}`} className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-foreground">{doc.label}</span>
              {onOpenStageDoc ? (
                <button
                  type="button"
                  onClick={() => onOpenStageDoc(doc.docId)}
                  className="min-w-0 break-words text-left text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                >
                  {doc.title}
                </button>
              ) : (
                <span className="min-w-0 break-words">{doc.title}</span>
              )}
              <span className="text-muted-foreground">{COPY.revision(doc.revision)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {stage.summary.lines.length > 0 ? (
        <ul className="grid gap-0.5 text-caption text-muted-foreground">
          {stage.summary.lines.map((line) => (
            <li key={line} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      ) : null}

      {stage.summary.pendingKnowledge.length > 0 ? (
        <p className="break-words text-caption text-muted-foreground">
          <span className="font-medium text-foreground">{COPY.pendingKnowledge}</span>
          {stage.summary.pendingKnowledge.map((id, index) => (
            <span key={id}>
              {index > 0 ? "、" : null}
              <button
                type="button"
                onClick={() => onOpenKnowledge?.()}
                className="font-mono text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
              >
                {id}
              </button>
            </span>
          ))}
        </p>
      ) : null}

      {stage.summary.openQuestions.length > 0 ? (
        <p className="break-words text-caption text-muted-foreground">
          <span className="font-medium text-foreground">{COPY.openQuestions}</span>
          {stage.summary.openQuestions.map((id, index) => (
            <span key={id}>
              {index > 0 ? "、" : null}
              <button
                type="button"
                onClick={() => onOpenKnowledge?.()}
                className="font-mono text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
              >
                {id}
              </button>
            </span>
          ))}
        </p>
      ) : null}

      {stage.blockedReasons.length > 0 && !stage.approved ? (
        <ul className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive">
          {stage.blockedReasons.map((problem) => (
            <li key={problem} className="break-words">
              {problem}
            </li>
          ))}
        </ul>
      ) : null}

      {stage.stale.length > 0 ? (
        <ul data-review-stale-list className="grid gap-1 text-caption text-destructive">
          {stale.map((message) => (
            <li key={message} className="break-words">
              {message}
            </li>
          ))}
        </ul>
      ) : null}

      {returnNote ? (
        <p className="rounded-lg border bg-muted/20 px-2.5 py-1.5 text-caption text-muted-foreground">
          {COPY.returnNote(returnNote)}
        </p>
      ) : null}

      {!stage.approved ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!stage.eligible || busy}
            onClick={() => void onApproveStage(stage.gate)}
          >
            {COPY.singleApprove(stage.gate)}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setReturning((value) => !value)}
          >
            {COPY.returnAction}
          </Button>
        </div>
      ) : null}

      {returning && !stage.approved ? (
        <div className="grid gap-2 rounded-lg border bg-muted/10 p-2.5">
          <label className="grid gap-1">
            <span className="text-caption text-muted-foreground">{COPY.returnLabel}</span>
            <Textarea
              aria-label={`${ANALYSIS_GATE_TITLES[stage.gate]} 退回修改意见`}
              value={returnDraft}
              onChange={(event) => setReturnDraft(event.target.value)}
              rows={2}
              className="text-caption"
            />
          </label>
          {returnError ? (
            <p className="text-caption text-destructive">{returnError}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void submitReturn()}
            >
              {COPY.confirmReturn}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setReturning(false);
                setReturnError(null);
              }}
            >
              {DOCS_COPY.cancel}
            </Button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function StaleReviewSection({
  review,
  draft,
  busy,
  notice,
  error,
  conflict,
  onGenerate,
  onApply,
  onDiscard,
}: {
  review: AnalysisReview;
  draft: StaleRevisionDraft | null;
  busy: boolean;
  notice: string | null;
  error: string | null;
  conflict: boolean;
  onGenerate: (kind: AnalysisArtifactKind) => Promise<void>;
  onApply: () => Promise<void>;
  onDiscard: () => void;
}) {
  if (review.stale.length === 0 && !draft) return null;
  const kinds = [...new Set(review.stale.map((entry) => entry.artifactKind))];
  return (
    <section
      aria-label="上游变更与需复核产物"
      data-review-stale-section
      className="grid gap-2 rounded-xl border border-destructive/30 bg-card p-3"
    >
      <div>
        <h5 className="text-label font-semibold">{COPY.staleSectionTitle}</h5>
        <p className="mt-0.5 text-caption text-muted-foreground">{COPY.staleSectionHint}</p>
      </div>

      {review.stale.length === 0 ? null : (
        <ul className="grid gap-1 text-caption">
          {review.stale.map((entry) => (
            <li
              key={`${entry.artifactKind}-${entry.upstreamKind}-${entry.upstreamDocId}-${entry.changedEntryId ?? ""}`}
              data-review-stale={entry.artifactKind}
              className="break-words rounded-lg border bg-muted/20 px-2.5 py-1.5"
            >
              {staleReviewMessage(entry)}
            </li>
          ))}
        </ul>
      )}

      {kinds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {kinds.map((kind) => (
            <Button
              key={kind}
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void onGenerate(kind)}
            >
              {busy ? COPY.staleGenerating : COPY.staleButton(kind)}
            </Button>
          ))}
        </div>
      ) : null}

      {draft ? (
        <section
          aria-label="需复核产物修订草稿"
          data-review-draft={draft.artifactKind}
          className="grid gap-2 rounded-lg border bg-muted/10 p-2.5 text-caption"
        >
          <p className="font-medium text-foreground">{COPY.draftTitle(draft)}</p>
          {conflict ? (
            <p className="break-words rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-destructive">
              {COPY.conflictNotice}
            </p>
          ) : null}
          <p data-review-diff-summary className="text-muted-foreground">
            {COPY.diffSummary(draft.diff.summary)}
          </p>
          {draft.diff.added.length > 0 ? (
            <div>
              <p className="font-medium text-foreground">{COPY.added}</p>
              <ul className="mt-0.5 grid gap-0.5 font-mono text-caption text-primary">
                {draft.diff.added.slice(0, 8).map((line) => (
                  <li key={`add-${line}`} className="break-words">
                    + {line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {draft.diff.removed.length > 0 ? (
            <div>
              <p className="font-medium text-foreground">{COPY.removed}</p>
              <ul className="mt-0.5 grid gap-0.5 font-mono text-caption text-destructive">
                {draft.diff.removed.slice(0, 8).map((line) => (
                  <li key={`remove-${line}`} className="break-words">
                    - {line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void onApply()}>
              {busy ? COPY.applyingDraft : COPY.applyDraft}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onDiscard}>
              {COPY.discardDraft}
            </Button>
          </div>
        </section>
      ) : null}

      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="flex items-start gap-1.5 break-words text-caption text-destructive">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
    </section>
  );
}

/**
 * Consolidated analysis review sheet: G2–G5 evidence in one place, sequential
 * whole-approval and stale upstream re-review. Knowledge/OQ governance lives
 * in the research workbench.
 */
export function AnalysisReviewPanel({
  review,
  mode,
  busy,
  notice,
  error,
  problems,
  onApproveStage,
  onReturnStage,
  onOverallApprove,
  staleDraft,
  staleBusy,
  staleNotice,
  staleError,
  staleConflict,
  onGenerateStaleDraft,
  onApplyStaleDraft,
  onDiscardStaleDraft,
  onOpenStageDoc,
  onOpenKnowledge,
}: AnalysisReviewPanelProps) {
  const plan = useMemo(() => planOverallApproval(review), [review]);
  const pendingCount = review.pendingStages.length;
  const nextStage = review.pendingStages[0] ?? null;
  const nextStageGate = nextStage?.gate ?? null;
  const reviewChecklist = nextStage
    ? [
        nextStage.docs.length > 0
          ? `已核对产物：${nextStage.docs.map((doc) => doc.label).join("、")} 共 ${nextStage.docs.length} 份`
          : "该阶段尚无已登记产物，请先与 AI 生成并审阅",
        nextStage.blockedReasons.length > 0
          ? `预检仍有 ${nextStage.blockedReasons.length} 个硬性问题需先解决`
          : "预检未发现硬性问题",
        `待确认知识 ${nextStage.summary.pendingKnowledge.length} 项 · 未决 OQ ${nextStage.summary.openQuestions.length} 项`,
      ]
    : [];

  return (
    <section
      aria-label="分析评审单"
      data-analysis-review
      data-review-mode={mode}
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-label font-semibold">{COPY.reviewTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">{COPY.reviewHint}</p>
          <div data-review-terms className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
            <TermHint term="gate" />
            <TermHint term="oq" />
            <TermHint term="fourA" />
            <TermHint term="contract" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{COPY.pendingBadge(pendingCount)}</Badge>
          <Button
            type="button"
            size="sm"
            disabled={busy || review.allApproved || plan.blockedGate !== null}
            onClick={() => void onOverallApprove()}
          >
            {busy ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : null}
            {review.allApproved ? COPY.overallDone : COPY.overallButton}
          </Button>
        </div>
      </div>

      {plan.blockedGate ? (
        <p className="rounded-lg border bg-muted/20 px-2.5 py-1.5 text-caption text-muted-foreground">
          {COPY.overallBlocked(
            ANALYSIS_GATE_TITLES[plan.blockedGate],
            plan.blockedGate,
          )}
        </p>
      ) : null}

      {nextStageGate && nextStage ? (
        <ReviewChecklist
          items={reviewChecklist}
          onConfirm={() => void onApproveStage(nextStageGate)}
          confirmLabel={`确认并推进 ${ANALYSIS_GATE_TITLES[nextStageGate]}${
            nextStageGate === "gate_3" && nextStage.stale.length > 0
              ? DOCS_COPY.guidance.review.confirmSuffix
              : ""
          }`}
        />
      ) : null}

      <div className="grid min-w-0 gap-2 md:grid-cols-2">
        {review.order.map((gate) => {
          const stage = review.stages[gate];
          return (
            <ReviewStageCard
              key={gate}
              stage={stage}
              busy={busy}
              onApproveStage={onApproveStage}
              onReturnStage={onReturnStage}
              onOpenStageDoc={onOpenStageDoc}
              onOpenKnowledge={onOpenKnowledge}
              returnNote={review.returns[gate] ?? stage.returnNote}
            />
          );
        })}
      </div>

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/20 px-2.5 py-1.5 text-caption">
          {notice}
        </p>
      ) : null}
      {error ? (
        <div className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive">
          <p className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{error}</span>
          </p>
          {problems.length > 0 ? (
            <ul className="list-disc pl-4">
              {problems.map((problem) => (
                <li key={problem} className="break-words">
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <StaleReviewSection
        review={review}
        draft={staleDraft}
        busy={staleBusy}
        notice={staleNotice}
        error={staleError}
        conflict={staleConflict}
        onGenerate={onGenerateStaleDraft}
        onApply={onApplyStaleDraft}
        onDiscard={onDiscardStaleDraft}
      />
    </section>
  );
}

export { errorText };
