"use client";

import { useEffect, useMemo, useState } from "react";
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
  type WritebackItemState,
  planOverallApproval,
  staleReviewMessage,
} from "./review-model";
import { DOCS_COPY } from "./copy";
import { inputClass } from "./stage-doc-editor";

export interface WritebackSelection {
  item: WritebackItemState;
  status: string;
  ack: boolean;
}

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
  writebackItems: readonly WritebackItemState[];
  writebackBusy: boolean;
  writebackNotice: string | null;
  writebackError: string | null;
  onWriteback: (selections: readonly WritebackSelection[]) => Promise<void>;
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
  writebackTitle: "知识 / OQ 回写",
  writebackHint:
    "AI 在分析会话中发现的新规则、术语、流程或矛盾会作为建议列出；由人逐条或批量确认后才写回 02 业务知识，保留原有来源。「已确认」仅由人显式选择。",
  finalSource: (item: { source: string; docTitle: string; docId: string }) =>
    `最终来源：${item.source} · 目标文档：${item.docTitle}（${item.docId}）`,
  conflictAck: (entryId: string) => `确认覆盖已确认条目 ${entryId}`,
  statusLabel: "写回状态",
  statusPending: "待确认",
  statusConfirmed: "已确认（人工确认）",
  confirmWriteOne: (entryId: string) => `确认写回 ${entryId}`,
  writebackBusy: "正在写回…",
  writebackRecords: "回写记录",
  writebackRecordText: (record: {
    title: string;
    docId: string;
    revision: number | null;
    status: string;
  }) =>
    ` ${record.title} · ${record.docId} revision ${record.revision ?? "未知"} · ${record.status}`,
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

function WritebackSection({
  review,
  items,
  busy,
  notice,
  error,
  onWriteback,
  onOpenKnowledge,
}: {
  review: AnalysisReview;
  items: readonly WritebackItemState[];
  busy: boolean;
  notice: string | null;
  error: string | null;
  onWriteback: (selections: readonly WritebackSelection[]) => Promise<void>;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
}) {
  const signature = items.map((item) => item.key).join("|");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [acked, setAcked] = useState<Set<string>>(new Set());
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setSelected(new Set(items.map((item) => item.key)));
    setAcked(new Set());
    setStatuses({});
    setLocalError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (items.length === 0 && review.writebacks.length === 0) return null;

  const statusOf = (item: WritebackItemState) => statuses[item.key] ?? "待确认";
  const toggle = (set: Set<string>, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };
  const selectionFor = (item: WritebackItemState): WritebackSelection => ({
    item,
    status: statusOf(item),
    ack: acked.has(item.key),
  });
  const writeOne = async (item: WritebackItemState) => {
    if (busy) return;
    if (item.conflict && !acked.has(item.key)) {
      setLocalError("该建议与已确认知识冲突，请先勾选「确认覆盖已确认条目」。");
      return;
    }
    setLocalError(null);
    await onWriteback([selectionFor(item)]);
  };
  const writeBatch = async () => {
    if (busy) return;
    const chosen = items.filter((item) => selected.has(item.key));
    if (chosen.length === 0) {
      setLocalError("请至少选择一条回写建议。");
      return;
    }
    const blocked = chosen.find((item) => item.conflict && !acked.has(item.key));
    if (blocked) {
      setLocalError(`建议 ${blocked.entryId} 与已确认知识冲突，请先勾选显式覆盖确认或取消选择。`);
      return;
    }
    setLocalError(null);
    await onWriteback(chosen.map(selectionFor));
  };

  return (
    <section
      aria-label="知识 / OQ 回写建议"
      data-review-writeback-section
      className="grid gap-2 rounded-xl border bg-card p-3"
    >
      <div>
        <h5 className="text-label font-semibold">{COPY.writebackTitle}</h5>
        <p className="mt-0.5 text-caption text-muted-foreground">{COPY.writebackHint}</p>
      </div>

      {items.length > 0 ? (
        <ul className="grid gap-2">
          {items.map((item) => (
            <li
              key={item.key}
              data-writeback-suggestion={item.entryId}
              className={cn(
                "grid gap-1.5 rounded-lg border bg-muted/10 p-2.5 text-caption",
                item.conflict ? "border-destructive/40" : undefined,
              )}
            >
              <div className="flex flex-wrap items-start gap-2">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    aria-label={`选择回写建议 ${item.entryId}`}
                    checked={selected.has(item.key)}
                    onChange={() => setSelected((current) => toggle(current, item.key))}
                  />
                  <span className="font-mono text-muted-foreground">{item.entryId}</span>
                </label>
                <span className="min-w-0 flex-1 break-words font-medium text-foreground">
                  {item.title}
                </span>
                <Badge variant="outline">
                  {item.kind === "oq" ? "OQ" : item.existingStatus ? `更新 · ${item.existingStatus}` : "新增"}
                </Badge>
              </div>
              {item.content ? <p className="break-words text-muted-foreground">{item.content}</p> : null}
              <p className="break-words text-muted-foreground">{COPY.finalSource(item)}</p>
              {item.conflict ? (
                <div className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-destructive">
                  <p className="break-words">{item.conflictReason}</p>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      aria-label={`确认覆盖已确认条目 ${item.entryId}`}
                      checked={acked.has(item.key)}
                      onChange={() => setAcked((current) => toggle(current, item.key))}
                    />
                    {COPY.conflictAck(item.entryId)}
                  </label>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">{COPY.statusLabel}</span>
                  <select
                    aria-label={`${item.entryId} 写回状态`}
                    value={statusOf(item)}
                    onChange={(event) =>
                      setStatuses((current) => ({ ...current, [item.key]: event.target.value }))
                    }
                    className={inputClass}
                  >
                    <option value="待确认">{COPY.statusPending}</option>
                    <option value="已确认">{COPY.statusConfirmed}</option>
                  </select>
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || (item.conflict && !acked.has(item.key))}
                  onClick={() => void writeOne(item)}
                >
                  {COPY.confirmWriteOne(item.entryId)}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {items.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void writeBatch()}>
            {busy ? COPY.writebackBusy : `批量确认写回（${selected.size} 条）`}
          </Button>
        </div>
      ) : null}

      {localError ? (
        <p className="break-words text-caption text-destructive">{localError}</p>
      ) : null}
      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="break-words text-caption text-destructive">{error}</p>
      ) : null}

      {review.writebacks.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-caption font-medium text-foreground">{COPY.writebackRecords}</p>
          <ul data-review-writeback-records className="grid gap-1 text-caption text-muted-foreground">
            {review.writebacks.map((record, index) => (
              <li key={`${record.entryId}-${index}`} className="break-words">
                <button
                  type="button"
                  onClick={() => onOpenKnowledge?.()}
                  className="font-mono text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                >
                  {record.entryId}
                </button>
                {COPY.writebackRecordText(record)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Consolidated analysis review sheet: G2–G5 evidence in one place, sequential
 * whole-approval, stale upstream re-review and human-confirmed knowledge
 * write-back.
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
  writebackItems,
  writebackBusy,
  writebackNotice,
  writebackError,
  onWriteback,
  onOpenStageDoc,
  onOpenKnowledge,
}: AnalysisReviewPanelProps) {
  const plan = useMemo(() => planOverallApproval(review), [review]);
  const pendingCount = review.pendingStages.length;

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

      <WritebackSection
        review={review}
        items={writebackItems}
        busy={writebackBusy}
        notice={writebackNotice}
        error={writebackError}
        onWriteback={onWriteback}
        onOpenKnowledge={onOpenKnowledge}
      />
    </section>
  );
}

export { errorText };
