"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Bot, Check, ChevronDown, ChevronRight, FileText, Info, Loader2, Send, ShieldCheck, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { isImeComposing } from "@multica/core/utils";
import { docDetailOptions } from "@multica/core/docs";
import { stationCards } from "./projection";
import { SidePanel } from "./side-panel";
import { ResearchWorkspace } from "./research";
import { AnalysisWorkspace, type AnalysisWriteBackRequest, type AnalysisWriteBackResult } from "./analysis";
import type { ResearchBrief } from "./research-brief";
import type { AnalysisBrief } from "./analysis-brief";
import { COLLAB_COPY } from "./copy";
import { handoffBlockerReason, type FixedHandler } from "./handoff";
import type { AnalysisFinding, AnalysisPackage } from "./mika-analysis";
import type { MikaAutoPrompt, MikaChatItem } from "./mika-chat";
import { buildNextStepGuide, type NextStepActionKind, type NextStepGuide } from "./next-step";
import type { CollabGraph } from "./contract";
import type { WorkbenchDirectory, WorkbenchSnapshot, StepMaterial } from "./workbench-types";
import type { ChatMessage as IssueChatMessage } from "./panels";
import type { Gatekeeper } from "./materials";
import { primaryActionFor } from "./workbench-actions";
import { PrimaryActionBar } from "./workbench";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import { isResearchStep } from "./research-brief";
import { isAnalysisStep } from "./analysis-brief";
import {
  returnTargetStages,
  STAGE_VIEW_DEFS,
  stageViewStates,
  viewOfStep,
  viewStepIds,
  type StageBadgeStatus,
  type StageViewId,
  type StageViewState,
} from "./stage-view";
import {
  chatProductFeed,
  groupProductsByTask,
  productAuthorLabel,
  productCardHasFullText,
  productCardSummary,
  productsOfStage,
  type ProductKind,
  type StageProduct,
  type StageTask,
} from "./stage-products";

function latestUpstreamSubmitter(products: readonly StageProduct[]): string | null {
  const withAuthor = products
    .filter((product) => stageOrder(product.stageId) < REVIEW_ORDER && productAuthorLabel(product.author))
    .sort((left, right) => stageOrder(left.stageId) - stageOrder(right.stageId));
  const latest = withAuthor.at(-1);
  return latest ? productAuthorLabel(latest.author) : null;
}

const NOTICE_ICON = { error: AlertCircle, success: Check, info: Info } as const;
const NOTICE_CLASS = {
  error: "border-destructive/30 bg-destructive/5 text-destructive",
  success: "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300",
  info: "border-border bg-muted/40 text-foreground",
} as const;

const BADGE_CLASS: Record<StageBadgeStatus, string> = {
  not_started: "border-border bg-muted/40 text-muted-foreground",
  in_progress: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  pending_review: "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  returned: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  done: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};

const NEXT_STEP_TONE: Record<StageBadgeStatus, string> = {
  not_started: "border-border bg-muted/30",
  in_progress: "border-primary/30 bg-primary/5",
  pending_review: "border-amber-500/40 bg-amber-500/5",
  returned: "border-red-500/30 bg-red-500/5",
  done: "border-emerald-500/30 bg-emerald-500/5",
};

const REVIEW_ACTIONS_ID = "collab-review-actions";

function stageOrder(id: StageViewId): number {
  return STAGE_VIEW_DEFS.find((def) => def.id === id)?.order ?? 0;
}

const REVIEW_ORDER = stageOrder("review");

export interface MikaHandoffModel {
  /** The fixed squad handler of stage 2; null when it cannot be resolved. */
  target: FixedHandler | null;
  problem: string | null;
  handedOff: boolean;
  busy: boolean;
  error: string | null;
  warning?: string | null;
  onHandoff: () => void;
}

/** The chat slice the workbench renders; built by `useMikaChat` or a test. */
export interface MikaChatModelView {
  availability: "loading" | "ready" | "unavailable";
  unavailableReason: string | null;
  items: readonly MikaChatItem[];
  analysis: AnalysisFinding | null;
  historyLoading: boolean;
  historyError: string | null;
  pending: boolean;
  sending: boolean;
  sendError: string | null;
  onSend: (text: string) => void;
  onAnalyze: () => void;
}

/** Real products and split tasks for the seven visible stage areas. */
export interface MikaStageProductModel {
  tasks: readonly StageTask[];
  products: readonly StageProduct[];
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/** Human review / release actions wired to real workflow writes. */
export interface MikaReviewModel {
  busy: boolean;
  error: string | null;
  notice: string | null;
  onApprove: () => void;
  onReturn: (input: { targetViewId: StageViewId; reason: string }) => void;
  onCompleteRelease: () => void;
}

export interface MikaWorkbenchProps {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  comments?: readonly IssueChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  gatekeeper?: Gatekeeper | null;
  requirement?: { title: string; identifier: string } | null;
  source?: string;
  canStart?: boolean;
  brief?: { title: string; href: string } | null;
  materials?: readonly StepMaterial[];
  onUploadMaterials?: (files: File[]) => void;
  setupIssues?: readonly string[];
  research?: ResearchBrief;
  analysisBrief?: AnalysisBrief;
  prd?: { id: string; title: string; href: string } | null;
  ued?: { id: string; title: string; href: string } | null;
  onAdoptComment?: (request: AnalysisWriteBackRequest) => Promise<AnalysisWriteBackResult>;
  chat: MikaChatModelView;
  analysisConfirmed: boolean;
  onConfirmAnalysis: () => void;
  handoff: MikaHandoffModel;
  products: MikaStageProductModel;
  review: MikaReviewModel;
  mikaName?: string | null;
  wsId?: string;
  /** Optional assistant agent picker for the research station's questioning composer. */
  assistantPicker?: ReactNode;
}

/**
 * Fixed seven-stage product navigation on top. The stage is real: every
 * card's order/title/handler/status comes from the fixed seven-stage map over
 * the real Workflow, facts and chat analysis, and clicking one switches the
 * product area below — status is only a small badge.
 */
export function StageStrip({
  stages,
  currentId,
  selectedId,
  onSelect,
}: {
  stages: readonly StageViewState[];
  currentId: StageViewId | null;
  selectedId: StageViewId;
  onSelect: (stageId: StageViewId) => void;
}) {
  return (
    <section aria-label={COLLAB_COPY.stage.region} className="min-w-0 shrink-0">
      <ol className="flex items-stretch gap-2 overflow-x-auto px-0.5 pb-1">
        {stages.map((stage) => {
          const current = stage.id === currentId;
          const selected = stage.id === selectedId;
          return (
            <li key={stage.id} className="flex min-w-[148px] flex-1 shrink-0">
              <button
                type="button"
                aria-current={current ? "step" : undefined}
                aria-pressed={selected}
                aria-label={COLLAB_COPY.stage.detailLabel(stage.order, stage.title)}
                onClick={() => onSelect(stage.id)}
                className={cn(
                  "flex w-full flex-col gap-0.5 rounded-xl border px-2.5 py-1.5 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                  "hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  "border-border bg-card",
                  selected && "border-primary ring-2 ring-primary/25",
                  current && !selected && "ring-1 ring-primary/30",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border text-caption font-semibold",
                      selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground",
                    )}
                  >
                    {stage.order}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-label font-semibold text-foreground">{stage.title}</span>
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1">
                  <span className={cn("rounded-md border px-1.5 py-0.5 text-caption font-medium", BADGE_CLASS[stage.status])}>
                    {stage.statusLabel}
                  </span>
                  {current ? (
                    <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">
                      {COLLAB_COPY.stage.current}
                    </span>
                  ) : null}
                  {stage.gateIds.length > 0 ? (
                    <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-caption font-medium text-amber-700 dark:text-amber-300">
                      <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                      {COLLAB_COPY.stage.gateBadge}
                    </span>
                  ) : null}
                </span>
                <span className="truncate text-caption text-muted-foreground">
                  {`${COLLAB_COPY.stage.handler}${COLLAB_COPY.separator}${stage.handler.label}`}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function FieldList({ label, items, empty }: { label: string; items: readonly string[]; empty: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0">
        {items.length === 0 ? (
          <p className="text-label text-muted-foreground">{empty}</p>
        ) : (
          <ul className="flex list-disc flex-col gap-0.5 pl-4 text-label">
            {items.map((item, index) => (
              <li key={`${index}-${item}`} className="break-words">
                {item}
              </li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  );
}

function AnalysisFields({ pkg }: { pkg: AnalysisPackage }) {
  const fields = COLLAB_COPY.mika.fields;
  return (
    <dl className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <dt className="text-caption font-medium text-muted-foreground">{fields.goal}</dt>
        <dd className="break-words text-label">{pkg.goal}</dd>
      </div>
      <FieldList label={fields.scope} items={pkg.scope} empty={COLLAB_COPY.mika.analysisEmptyList} />
      <FieldList label={fields.exclusions} items={pkg.exclusions} empty={COLLAB_COPY.mika.analysisEmptyList} />
      <FieldList label={fields.deliverables} items={pkg.deliverables} empty={COLLAB_COPY.mika.analysisEmptyList} />
      <FieldList label={fields.acceptance} items={pkg.acceptance} empty={COLLAB_COPY.mika.analysisEmptyList} />
      <FieldList label={fields.openQuestions} items={pkg.openQuestions} empty={COLLAB_COPY.mika.analysisEmptyList} />
    </dl>
  );
}

function AnalysisCard({
  finding,
  confirmed,
  onConfirm,
  onRevise,
}: {
  finding: AnalysisFinding | null;
  confirmed: boolean;
  onConfirm: () => void;
  onRevise: () => void;
}) {
  const copy = COLLAB_COPY.mika;
  const pkg: AnalysisPackage | null = finding?.pkg ?? null;
  return (
    <section aria-label={copy.analysisTitle} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-title-sm font-semibold">{copy.analysisTitle}</h3>
        {confirmed ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-caption font-medium text-emerald-700 dark:text-emerald-300">
            <Check className="size-3" aria-hidden="true" />
            {copy.confirmed}
          </span>
        ) : null}
      </div>
      {pkg ? (
        <>
          <p className="text-caption text-muted-foreground">{copy.analysisFrom}</p>
          <AnalysisFields pkg={pkg} />
          {confirmed ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p role="status" className="min-w-0 flex-1 text-caption text-emerald-700 dark:text-emerald-300">
                {copy.confirmedHint}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={onRevise} className="shrink-0">
                {copy.revise}
              </Button>
            </div>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-caption text-muted-foreground">{copy.unconfirmedHint}</p>
              <Button type="button" size="sm" onClick={onConfirm} className="shrink-0">
                {copy.confirm}
              </Button>
            </div>
          )}
        </>
      ) : (
        <p className="text-label text-muted-foreground">{copy.analysisPending}</p>
      )}
    </section>
  );
}

function HandoffCard({
  target,
  handedOff,
  busy,
  blocker,
  problem,
  error,
  warning,
  onHandoff,
}: {
  target: FixedHandler | null;
  handedOff: boolean;
  busy: boolean;
  blocker: string | null;
  problem: string | null;
  error: string | null;
  warning?: string | null;
  onHandoff: () => void;
}) {
  const copy = COLLAB_COPY.mika;
  const shownProblem = target ? null : (problem ?? copy.handoffNoTarget);
  const blockerText = blocker && blocker !== shownProblem ? blocker : null;
  return (
    <section aria-label={copy.handoffTitle} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-title-sm font-semibold">{copy.handoffTitle}</h3>
        {handedOff ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-caption font-medium text-emerald-700 dark:text-emerald-300">
            <Check className="size-3" aria-hidden="true" />
            {copy.handedOff}
          </span>
        ) : null}
      </div>
      {target ? (
        <dl className="flex min-w-0 flex-col gap-1 text-caption">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.handoffTarget}</dt>
            <dd className="min-w-0 break-words text-label font-medium">{target.label}</dd>
          </div>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.handoffStage}</dt>
            <dd className="min-w-0 break-words text-label">{`${target.order}. ${target.stepTitle}`}</dd>
          </div>
        </dl>
      ) : (
        <p role="status" className="text-label text-amber-700 dark:text-amber-300">
          {shownProblem}
        </p>
      )}
      <p className="text-caption text-muted-foreground">{copy.handoffFixedHint}</p>
      {handedOff ? (
        <p role="status" className="text-label text-emerald-700 dark:text-emerald-300">
          {target ? copy.handedOffHint(target.label) : copy.handedOff}
        </p>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={blocker !== null || busy} aria-busy={busy} onClick={onHandoff} className="shrink-0">
            {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {busy ? copy.handingOff : copy.handoff}
          </Button>
          {blockerText ? <p className="min-w-0 flex-1 text-caption text-muted-foreground">{blockerText}</p> : null}
        </div>
      )}
      {warning ? (
        <p role="status" className="text-caption text-amber-700 dark:text-amber-300">
          {copy.handoffRecordFailed}
          {warning}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-caption text-destructive">
          {copy.handoffFailed}
          {error}
        </p>
      ) : null}
    </section>
  );
}

function FlowCards({
  viewStages,
  currentViewId,
  currentStepId,
  onOpenStageDetail,
  onOpenReview,
}: {
  viewStages: readonly StageViewState[];
  currentViewId: StageViewId | null;
  currentStepId: string | null;
  onOpenStageDetail: (stepId: string) => void;
  onOpenReview: () => void;
}) {
  const copy = COLLAB_COPY.mika;
  const current = currentViewId ? (viewStages.find((stage) => stage.id === currentViewId) ?? null) : null;
  const review = viewStages.find((stage) => stage.id === "review") ?? null;
  const first = viewStages[0] ?? null;
  const allDone = viewStages.length > 0 && viewStages.every((stage) => stage.status === "done");
  const reviewPending = review !== null && review.status === "pending_review";
  return (
    <section
      aria-label={copy.stageCardTitle}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-1.5",
        reviewPending ? "border-amber-500/40 bg-amber-500/5" : "border-border bg-muted/20",
      )}
    >
      {current ? (
        <p className="flex min-w-0 shrink-0 items-baseline gap-1.5 text-label">
          <span className="text-caption font-medium text-muted-foreground">{copy.stageCardTitle}</span>
          <span className="min-w-0 truncate font-semibold">{`${current.order}. ${current.title}`}</span>
        </p>
      ) : allDone ? (
        <p className="min-w-0 text-label">{copy.stageCardAllDone}</p>
      ) : first ? (
        <p className="min-w-0 break-words text-label text-muted-foreground">{copy.stageCardNotStarted(first.title)}</p>
      ) : null}
      {reviewPending ? (
        <>
          <p className="min-w-0 flex-1 break-words text-caption text-amber-800 dark:text-amber-200">
            {copy.gateCardWaiting(review.title)}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={onOpenReview} className="shrink-0">
            {copy.gateCardAction}
          </Button>
        </>
      ) : current ? (
        <>
          <p className="min-w-0 flex-1 break-words text-caption text-muted-foreground">{copy.stageCardHint}</p>
          {currentStepId ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenStageDetail(currentStepId)}
              className="shrink-0"
            >
              {copy.stageDetailAction}
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function AutoPromptCard({ prompt }: { prompt: MikaAutoPrompt }) {
  const copy = COLLAB_COPY.mika.autoPrompt;
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex w-full max-w-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-muted/20 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words text-label font-medium text-foreground">{prompt.title}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="shrink-0"
        >
          {expanded ? copy.collapse : copy.expand}
        </Button>
      </div>
      <p className="break-words text-caption text-muted-foreground">{prompt.summary}</p>
      {expanded ? (
        <pre className="mt-1 max-h-60 w-full max-w-full overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background px-2.5 py-2 font-sans text-caption text-foreground">
          {prompt.fullText}
        </pre>
      ) : null}
    </div>
  );
}

function NextStepBar({ guide, onAction }: { guide: NextStepGuide; onAction: (kind: NextStepActionKind) => void }) {
  const copy = COLLAB_COPY.nextStep;
  return (
    <section
      aria-label={copy.region}
      className={cn(
        "flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-1.5 shadow-sm",
        NEXT_STEP_TONE[guide.status],
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="shrink-0 text-caption font-semibold text-primary">{copy.title}</span>
        <span className="min-w-0 max-w-full truncate text-label font-semibold text-foreground">
          {`${copy.currentLabel}：${guide.order}. ${guide.stageTitle}`}
        </span>
        <p className="min-w-0 flex-1 break-words text-caption text-muted-foreground">{guide.guidance}</p>
      </div>
      <Button
        type="button"
        size="sm"
        disabled={guide.action.disabled}
        onClick={() => onAction(guide.action.kind)}
        className="shrink-0"
      >
        {guide.action.label}
      </Button>
    </section>
  );
}

function ChatProductDocText({ wsId, docId }: { wsId: string; docId: string }) {
  const copy = COLLAB_COPY.stage.productCard;
  const doc = useQuery({
    ...docDetailOptions(wsId, docId),
    enabled: Boolean(docId),
  });
  const error = doc.error ? (doc.error instanceof Error ? doc.error.message : String(doc.error)) : null;
  if (doc.isLoading) {
    return (
      <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        {copy.docLoading}
      </p>
    );
  }
  if (error) {
    return (
      <p role="alert" className="break-words text-label text-destructive">
        {copy.docFailed}
        {error}
      </p>
    );
  }
  return (
    <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background px-2.5 py-2 font-sans text-caption text-foreground">
      {doc.data?.content ?? ""}
    </pre>
  );
}

function ChatProductCard({
  product,
  wsId,
  onPreview,
}: {
  product: StageProduct;
  wsId: string;
  onPreview: (product: StageProduct) => void;
}) {
  const copy = COLLAB_COPY.stage;
  const card = copy.productCard;
  const [expanded, setExpanded] = useState(false);
  const description = (product.description ?? "").trim();
  const summary = productCardSummary(product);
  const foldable = productCardHasFullText(product);
  const isAttachment =
    product.kind === "attachment" ||
    product.kind === "image" ||
    product.kind === "code" ||
    product.kind === "test_report" ||
    product.kind === "other";
  return (
    <article
      aria-label={card.regionLabel(product.title)}
      className="flex w-full min-w-0 max-w-full flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-left shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">
          <FileText className="size-3 shrink-0" aria-hidden="true" />
          {kindLabel(product.kind)}
        </span>
        {product.meta && summary !== product.meta.trim() ? (
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">{product.meta}</span>
        ) : null}
        <span className="rounded-md border border-border px-1.5 py-0.5 text-caption text-muted-foreground">
          {copy.sourceLabels[product.source]}
        </span>
      </div>
      <h3 className="break-words font-heading text-title-sm font-semibold text-foreground">{product.title}</h3>
      <p className="line-clamp-3 break-words text-caption text-muted-foreground">{summary}</p>
      <p data-product-author className="text-caption text-muted-foreground">
        {`${card.author}：${productAuthorLabel(product.author) || card.authorUnknown}`}
      </p>
      {product.taskLabel || product.versionOrTime ? (
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
          {product.taskLabel ? (
            <span className="min-w-0 break-words">{`${copy.taskLabel}${COLLAB_COPY.separator}${product.taskLabel}`}</span>
          ) : null}
          {product.versionOrTime ? <span className="shrink-0">{product.versionOrTime}</span> : null}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {foldable ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="shrink-0"
          >
            {expanded ? card.collapse : card.expand}
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" onClick={() => onPreview(product)} className="shrink-0">
          {card.viewDetail}
        </Button>
        {product.href ? (
          <a
            href={product.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-7 items-center rounded-lg border border-border px-2.5 text-caption font-medium text-foreground hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {isAttachment ? card.openAttachment : card.openOriginal}
          </a>
        ) : null}
      </div>
      {expanded ? (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
          {description && description !== summary ? (
            <p className="whitespace-pre-wrap break-words text-label text-foreground">{description}</p>
          ) : null}
          {product.analysis ? (
            <section aria-label={COLLAB_COPY.mika.analysisTitle} className="flex min-w-0 flex-col gap-2">
              <AnalysisFields pkg={product.analysis} />
            </section>
          ) : null}
          {product.docId ? <ChatProductDocText wsId={wsId} docId={product.docId} /> : null}
        </div>
      ) : null}
    </article>
  );
}

function MikaChatPanel({
  viewStages,
  currentViewId,
  currentStepId,
  chat,
  analysisConfirmed,
  onConfirmAnalysis,
  handoff,
  onOpenStageDetail,
  onOpenReview,
  products,
  wsId,
  onPreview,
  composerRef,
}: {
  viewStages: readonly StageViewState[];
  currentViewId: StageViewId | null;
  currentStepId: string | null;
  chat: MikaChatModelView;
  analysisConfirmed: boolean;
  onConfirmAnalysis: () => void;
  handoff: MikaHandoffModel;
  onOpenStageDetail: (stepId: string) => void;
  onOpenReview: () => void;
  products: readonly StageProduct[];
  wsId: string;
  onPreview: (product: StageProduct) => void;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const copy = COLLAB_COPY.mika;
  const [text, setText] = useState("");
  const productCards = useMemo(() => chatProductFeed(products), [products]);
  const hasStream = chat.items.length > 0 || productCards.length > 0;
  const canCompose = chat.availability === "ready";
  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || chat.sending) return;
    setText("");
    chat.onSend(trimmed);
  };
  const focusComposer = () => composerRef.current?.focus();
  const blocker = handoffBlockerReason({
    analysis: chat.analysis?.pkg ?? null,
    confirmed: analysisConfirmed,
    target: handoff.target,
    problem: handoff.problem,
    busy: handoff.busy,
  });

  return (
    <section
      aria-label={copy.region}
      className="flex min-h-0 min-w-0 w-full flex-1 flex-col rounded-xl border border-border bg-card shadow-sm lg:min-w-[360px]"
    >
      <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Bot className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="font-heading text-title-sm font-semibold">{copy.title}</h2>
            <p className="truncate text-caption text-muted-foreground">{copy.subtitle}</p>
          </div>
        </div>
        {canCompose && chat.items.length > 0 ? (
          <Button type="button" size="sm" variant="outline" disabled={chat.sending || chat.pending} onClick={chat.onAnalyze} className="shrink-0">
            {chat.pending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {copy.analyzeCurrent}
          </Button>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
        {chat.availability === "loading" ? (
          <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            {copy.historyLoading}
          </p>
        ) : null}
        {chat.availability === "unavailable" ? (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-label text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{chat.unavailableReason ?? copy.unavailable}</span>
          </p>
        ) : null}

        {chat.availability === "ready" ? (
          <>
            {chat.historyError ? (
              <p role="alert" className="flex items-start gap-2 text-label text-destructive">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{chat.historyError}</span>
              </p>
            ) : null}
            {chat.historyLoading && chat.items.length === 0 ? (
              <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                {copy.historyLoading}
              </p>
            ) : null}
            {!chat.historyLoading && !hasStream ? (
              <div className="flex min-w-0 flex-col items-start gap-2 rounded-xl border border-dashed border-border px-3 py-4">
                <h3 className="font-heading text-title-sm font-semibold">{copy.emptyTitle}</h3>
                <p className="text-label text-muted-foreground">{copy.emptyHint}</p>
                <Button type="button" size="sm" disabled={chat.sending || chat.pending} onClick={chat.onAnalyze}>
                  {chat.pending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
                  {copy.analyzeCurrent}
                </Button>
              </div>
            ) : null}
            {hasStream ? (
              <ol aria-label={copy.region} className="flex min-w-0 flex-col gap-3">
                {chat.items.map((item) => (
                  <li key={item.id} className={cn("flex min-w-0 flex-col gap-1", item.role === "user" ? "items-end" : "items-start")}>
                    <p className="flex items-baseline gap-2 text-caption text-muted-foreground">
                      <span className={cn("font-medium", item.role === "assistant" ? "text-primary" : "text-foreground")}>
                        {item.role === "assistant" ? copy.assistant : copy.viewer}
                      </span>
                      {item.at ? <span>{item.at}</span> : null}
                    </p>
                    {item.autoPrompt ? (
                      <AutoPromptCard prompt={item.autoPrompt} />
                    ) : item.text ? (
                      <p
                        className={cn(
                          "max-w-full whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-label",
                          item.role === "assistant"
                            ? "border border-border/70 bg-muted/30 text-foreground"
                            : "bg-primary text-primary-foreground",
                        )}
                      >
                        {item.text}
                      </p>
                    ) : null}
                  </li>
                ))}
                {productCards.map((product) => (
                  <li key={`product:${product.id}`} className="flex min-w-0 flex-col items-start gap-1">
                    <p className="flex min-w-0 flex-wrap items-baseline gap-2 text-caption text-muted-foreground">
                      <span className="font-medium text-primary">{copy.assistant}</span>
                      <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                        {COLLAB_COPY.stage.productCard.tag}
                      </span>
                      {product.versionOrTime ? <span>{product.versionOrTime}</span> : null}
                    </p>
                    <ChatProductCard product={product} wsId={wsId} onPreview={onPreview} />
                  </li>
                ))}
              </ol>
            ) : null}
            {chat.pending ? (
              <p className="flex items-center gap-2 text-caption text-muted-foreground" role="status">
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {copy.pending}
              </p>
            ) : null}
            {chat.sendError ? (
              <p role="alert" className="break-words text-caption text-destructive">
                {chat.sendError}
              </p>
            ) : null}

            <FlowCards
              viewStages={viewStages}
              currentViewId={currentViewId}
              currentStepId={currentStepId}
              onOpenStageDetail={onOpenStageDetail}
              onOpenReview={onOpenReview}
            />
            <AnalysisCard finding={chat.analysis} confirmed={analysisConfirmed} onConfirm={onConfirmAnalysis} onRevise={focusComposer} />
            <HandoffCard
              target={handoff.target}
              handedOff={handoff.handedOff}
              busy={handoff.busy}
              blocker={blocker}
              problem={handoff.problem}
              error={handoff.error}
              warning={handoff.warning}
              onHandoff={handoff.onHandoff}
            />
          </>
        ) : null}
      </div>

      {canCompose ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-3">
          <div className="flex items-end gap-2">
            <Textarea
              ref={composerRef}
              aria-label={copy.inputLabel}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key !== "Enter" || event.shiftKey) return;
                event.preventDefault();
                submit();
              }}
              placeholder={copy.placeholder}
              rows={2}
              className="min-h-11 flex-1 resize-y text-label"
            />
            <Button type="button" size="sm" disabled={text.trim().length === 0 || chat.sending} aria-busy={chat.sending} onClick={submit} className="shrink-0">
              {chat.sending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <Send className="size-4" />}
              {chat.sending ? copy.sending : copy.send}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function kindLabel(kind: ProductKind): string {
  return COLLAB_COPY.stage.kinds[kind];
}

function ProductCard({ product, onPreview }: { product: StageProduct; onPreview: (product: StageProduct) => void }) {
  const copy = COLLAB_COPY.stage;
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={() => onPreview(product)}
        aria-label={`${copy.preview}：${product.title}`}
        className="flex h-full w-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-card px-3 py-2.5 text-left shadow-sm transition-colors duration-150 hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">
            <FileText className="size-3 shrink-0" aria-hidden="true" />
            {kindLabel(product.kind)}
          </span>
          {product.meta ? (
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">{product.meta}</span>
          ) : null}
        </span>
        <span className="min-w-0 break-words text-label font-medium text-foreground">{product.title}</span>
        <span data-product-author className="text-caption text-muted-foreground">
          {`${copy.productCard.author}：${productAuthorLabel(product.author) || copy.productCard.authorUnknown}`}
        </span>
        {product.description && product.kind !== "analysis" ? (
          <span className="line-clamp-2 break-words text-caption text-muted-foreground">{product.description}</span>
        ) : null}
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
          <span>{copy.sourceLabels[product.source]}</span>
          {product.taskLabel ? (
            <span className="min-w-0 break-words">{`${copy.taskLabel}${COLLAB_COPY.separator}${product.taskLabel}`}</span>
          ) : null}
          {product.versionOrTime ? <span className="shrink-0">{product.versionOrTime}</span> : null}
        </span>
      </button>
    </li>
  );
}

function ReviewActions({
  stageId,
  review,
  requirement,
  submitter,
  reviewedCount,
  stageCount,
}: {
  stageId: "review" | "release";
  review: MikaReviewModel;
  requirement: { title: string; identifier: string } | null;
  submitter: string | null;
  reviewedCount: number;
  stageCount: number;
}) {
  const copy = COLLAB_COPY.stage;
  const targets = returnTargetStages(stageId);
  const [target, setTarget] = useState<string>(targets[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const submitReturn = () => {
    if (!target) {
      setLocalError(copy.reviewTargetRequired);
      return;
    }
    if (!reason.trim()) {
      setLocalError(copy.reviewReasonRequired);
      return;
    }
    setLocalError(null);
    review.onReturn({ targetViewId: target as StageViewId, reason });
  };
  return (
    <section
      id={stageId === "review" ? REVIEW_ACTIONS_ID : undefined}
      aria-label={stageId === "review" ? copy.reviewActionsTitle : copy.releaseActionsTitle}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card px-3 py-3 shadow-sm"
    >
      <h3 className="font-heading text-title-sm font-semibold">{stageId === "review" ? copy.reviewActionsTitle : copy.releaseActionsTitle}</h3>
      {stageId === "review" ? (
        <>
          <dl className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-caption">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <dt className="shrink-0 text-muted-foreground">{copy.reviewTargetRequirement}</dt>
              <dd className="min-w-0 break-words text-label font-medium text-foreground">
                {requirement ? `${requirement.identifier} ${requirement.title}` : copy.reviewUnknownRequirement}
              </dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <dt className="shrink-0 text-muted-foreground">{copy.reviewSubmitter}</dt>
              <dd className="min-w-0 break-words text-label">{submitter ?? copy.reviewSubmitterFallback}</dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <dt className="shrink-0 text-muted-foreground">{copy.reviewScope}</dt>
              <dd className="min-w-0 break-words text-label">
                {reviewedCount > 0 ? copy.reviewScopeSummary(reviewedCount, stageCount) : copy.reviewScopeEmpty}
              </dd>
            </div>
          </dl>
          <p className="text-caption text-muted-foreground">{copy.reviewContextHint}</p>
        </>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {stageId === "review" ? (
          <Button type="button" size="sm" disabled={review.busy} onClick={review.onApprove} className="shrink-0">
            {review.busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {review.busy ? copy.reviewSubmitting : copy.reviewApprove}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={review.busy} onClick={review.onCompleteRelease} className="shrink-0">
            {review.busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {review.busy ? copy.reviewSubmitting : copy.releaseComplete}
          </Button>
        )}
        <p className="min-w-0 flex-1 text-caption text-muted-foreground">
          {stageId === "review" ? copy.reviewApproveHint : copy.releaseCompleteHint}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
        <p className="text-label font-medium">{copy.reviewReturn}</p>
        <p className="text-caption text-muted-foreground">
          {stageId === "review" ? copy.reviewReturnHint : copy.releaseReturnHint}
        </p>
        <label className="flex min-w-0 flex-col gap-1 text-caption text-muted-foreground">
          <span>{copy.reviewTarget}</span>
          <select
            aria-label={copy.reviewTarget}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            className="h-8 rounded-lg border border-input bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {targets.map((option) => (
              <option key={option.id} value={option.id}>
                {`${option.order}. ${option.title}`}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-caption text-muted-foreground">
          <span>{copy.reviewReason}</span>
          <Textarea
            aria-label={copy.reviewReason}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={copy.reviewReasonPlaceholder}
            rows={2}
            className="text-label"
          />
        </label>
        <Button type="button" size="sm" variant="destructive" disabled={review.busy} onClick={submitReturn} className="self-start">
          {review.busy ? copy.reviewSubmitting : copy.reviewReturn}
        </Button>
        {localError ? (
          <p role="alert" className="text-caption text-destructive">
            {localError}
          </p>
        ) : null}
      </div>
      {review.error ? (
        <p role="alert" className="break-words text-caption text-destructive">
          {copy.reviewActionFailed}
          {review.error}
        </p>
      ) : null}
      {review.notice ? (
        <p role="status" className="break-words text-caption text-emerald-700 dark:text-emerald-300">
          {review.notice}
        </p>
      ) : null}
    </section>
  );
}

function StageProductsSummary({
  stage,
  producedCount,
  loading,
  error,
  onRetry,
  onExpand,
}: {
  stage: StageViewState;
  producedCount: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onExpand: () => void;
}) {
  const copy = COLLAB_COPY.stage;
  const statusText = loading ? copy.loading : producedCount > 0 ? copy.producedCount(producedCount) : copy.producedEmpty;
  return (
    <section
      aria-label={copy.productsRegion}
      className="flex min-w-0 shrink-0 flex-col gap-2 rounded-xl border border-border bg-card p-3 shadow-sm lg:w-[232px]"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="text-caption font-medium text-muted-foreground">{copy.productsRegion}</p>
        <span className={cn("rounded-md border px-1.5 py-0.5 text-caption font-medium", BADGE_CLASS[stage.status])}>
          {stage.statusLabel}
        </span>
      </div>
      <h2 className="break-words font-heading text-title-sm font-semibold">{`${stage.order}. ${stage.title}`}</h2>
      <p className="break-words text-caption text-muted-foreground">{copy.producedBy(stage.handler.label)}</p>
      <p className="break-words text-label font-medium text-foreground" role={loading ? "status" : undefined}>
        {statusText}
      </p>
      {error ? (
        <div
          role="alert"
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-caption text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRetry} className="shrink-0">
            {copy.retry}
          </Button>
        </div>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={false}
        onClick={onExpand}
        className="self-start"
      >
        <ChevronRight className="size-3.5" aria-hidden="true" />
        {copy.expandProducts}
      </Button>
    </section>
  );
}

function StageProductsArea({
  stage,
  viewStages,
  requirement,
  tasks,
  products,
  loading,
  error,
  retry,
  taskFilter,
  onTaskFilter,
  review,
  onPreview,
  canAnalyze,
  analyzing,
  onAnalyze,
  onOpenStageDetail,
  onCollapse,
}: {
  stage: StageViewState;
  viewStages: readonly StageViewState[];
  requirement: { title: string; identifier: string } | null;
  tasks: readonly StageTask[];
  products: readonly StageProduct[];
  loading: boolean;
  error: string | null;
  retry: () => void;
  taskFilter: string;
  onTaskFilter: (taskId: string) => void;
  review: MikaReviewModel;
  onPreview: (product: StageProduct) => void;
  canAnalyze: boolean;
  analyzing: boolean;
  onAnalyze: () => void;
  onOpenStageDetail: (stepId: string) => void;
  onCollapse: () => void;
}) {
  const copy = COLLAB_COPY.stage;
  // 人工审核 is the cross-stage summary of what earlier stages produced.
  const stageProducts = useMemo(
    () =>
      stage.id === "review"
        ? products.filter(
            (product) =>
              stageOrder(product.stageId) < REVIEW_ORDER && (taskFilter === "all" || product.taskId === taskFilter),
          )
        : productsOfStage(products, stage.id, taskFilter),
    [products, stage.id, taskFilter],
  );
  const groups = useMemo(() => groupProductsByTask(stageProducts), [stageProducts]);
  const taskState = COLLAB_COPY.panel.taskState as Record<string, string>;
  const taskStatusLabel = (status: string | null) => (status ? (taskState[status] ?? status) : "");
  const visibleTasks = taskFilter === "all" ? tasks : tasks.filter((task) => task.id === taskFilter);
  const reviewedProducts = products.filter((product) => stageOrder(product.stageId) < REVIEW_ORDER);
  const reviewStageCount = viewStages.filter((candidate) => candidate.order < REVIEW_ORDER).length;
  const reviewSubmitter = latestUpstreamSubmitter(reviewedProducts);
  const actionStageId: "review" | "release" | null =
    stage.id === "review" ? "review" : stage.id === "release" ? "release" : null;
  const actions = actionStageId ? (
    <ReviewActions
      stageId={actionStageId}
      review={review}
      requirement={requirement}
      submitter={reviewSubmitter}
      reviewedCount={reviewedProducts.length}
      stageCount={reviewStageCount}
    />
  ) : null;
  const emptyActions = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {stage.id === "analysis" && canAnalyze ? (
        <Button type="button" size="sm" disabled={analyzing} aria-busy={analyzing} onClick={onAnalyze} className="shrink-0">
          {analyzing ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
          {copy.analyzeFromStage}
        </Button>
      ) : null}
      {stage.stepIds[0] ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onOpenStageDetail(stage.stepIds[0]!)}
          className="shrink-0"
        >
          {copy.viewStageDetail}
        </Button>
      ) : null}
    </div>
  );

  return (
    <section
      aria-label={copy.productsRegion}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-3 shadow-sm sm:p-4"
    >
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-caption font-medium text-muted-foreground">{copy.productsRegion}</p>
          <h2 className="break-words font-heading text-title-sm font-semibold">
            {`${stage.order}. ${stage.title}`}
          </h2>
          <p className="mt-0.5 text-caption text-muted-foreground">{copy.productsHint}</p>
          {stageProducts.length > 0 ? (
            <p className="mt-0.5 text-caption text-muted-foreground">{copy.productsSummary(stageProducts.length)}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className={cn("rounded-md border px-1.5 py-0.5 text-caption font-medium", BADGE_CLASS[stage.status])}>
            {stage.statusLabel}
          </span>
          <span className="rounded-md border border-border bg-muted/30 px-1.5 py-0.5 text-caption text-muted-foreground">
            {`${COLLAB_COPY.stage.handler}${COLLAB_COPY.separator}${stage.handler.label}`}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={true}
            onClick={onCollapse}
            className="shrink-0"
          >
            <ChevronDown className="size-3.5" aria-hidden="true" />
            {copy.collapseProducts}
          </Button>
        </div>
      </header>

      {actions}

      {tasks.length > 0 ? (
        <div role="group" aria-label={copy.taskFilterLabel} className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-caption text-muted-foreground">{copy.taskFilterLabel}</span>
          <button
            type="button"
            aria-pressed={taskFilter === "all"}
            onClick={() => onTaskFilter("all")}
            className={cn(
              "rounded-md border px-2 py-1 text-caption transition-colors",
              taskFilter === "all" ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-muted/40",
            )}
          >
            {copy.allTasks}
          </button>
          {tasks.map((task) => (
            <button
              key={task.id}
              type="button"
              aria-pressed={taskFilter === task.id}
              onClick={() => onTaskFilter(task.id)}
              className={cn(
                "max-w-full truncate rounded-md border px-2 py-1 text-caption transition-colors",
                taskFilter === task.id ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-muted/40",
              )}
            >
              {task.identifier}
            </button>
          ))}
        </div>
      ) : null}

      {stage.id === "analysis" ? (
        <section aria-label={copy.taskListTitle} className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-muted/20 px-3 py-2.5">
          <h3 className="text-label font-semibold">{copy.taskListTitle}</h3>
          {tasks.length === 0 ? (
            <p className="text-label text-muted-foreground">{copy.taskListEmpty}</p>
          ) : (
            <ul className="flex min-w-0 flex-col gap-1.5">
              {visibleTasks.map((task) => (
                <li key={task.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-border bg-card px-2.5 py-1.5">
                  <span className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">
                    {copy.kinds.task}
                  </span>
                  {task.href ? (
                    <a href={task.href} className="min-w-0 flex-1 truncate text-label font-medium hover:text-primary">
                      {`${task.identifier} ${task.title}`}
                    </a>
                  ) : (
                    <span className="min-w-0 flex-1 break-words text-label font-medium">{`${task.identifier} ${task.title}`}</span>
                  )}
                  {task.status ? <span className="shrink-0 text-caption text-muted-foreground">{taskStatusLabel(task.status)}</span> : null}
                  <span data-task-creator className="shrink-0 text-caption text-muted-foreground">
                    {`${copy.taskCreator}：${task.creatorName || copy.productCard.authorUnknown}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {error ? (
        <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-label text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={retry} className="shrink-0">
            {copy.retry}
          </Button>
        </div>
      ) : null}

      {loading && products.length === 0 ? (
        <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          {copy.loading}
        </p>
      ) : null}

      {!loading && !error ? (
        stageProducts.length === 0 ? (
          stage.status === "done" ? (
            <div role="status" className="flex min-w-0 flex-col gap-2 rounded-xl border border-dashed border-border px-3 py-3">
              <p className="text-label font-semibold">{copy.doneNoProductsTitle}</p>
              <p className="text-label text-muted-foreground">{copy.doneNoProductsHint(stage.handler.label)}</p>
              {emptyActions}
            </div>
          ) : (
            <div role="status" className="flex min-w-0 flex-col gap-2 rounded-xl border border-dashed border-border px-3 py-3">
              <p className="text-label font-semibold">{copy.producedEmpty}</p>
              <p className="text-label text-muted-foreground">{copy.producedBy(stage.handler.label)}</p>
              <ul className="flex list-disc flex-col gap-0.5 pl-4 text-caption text-muted-foreground">
                {stage.expected.map((item) => (
                  <li key={item} className="break-words">
                    {`${item}：${copy.producedEmpty}`}
                  </li>
                ))}
              </ul>
              <p className="text-caption text-muted-foreground">
                {taskFilter === "all" ? copy.noProductsForStage : copy.noProductsForTask}
              </p>
              {emptyActions}
            </div>
          )
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            {groups.map((group) => (
              <section key={group.taskId ?? "none"} aria-label={group.taskLabel ?? copy.noTaskGroup} className="flex min-w-0 flex-col gap-1.5">
                <h3 className="flex min-w-0 flex-wrap items-baseline gap-2 text-label font-semibold">
                  <span className="break-words">{group.taskLabel ?? copy.noTaskGroup}</span>
                  <span className="text-caption font-normal text-muted-foreground">{`${group.products.length}`}</span>
                </h3>
                <ul className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  {group.products.map((product) => (
                    <ProductCard key={product.id} product={product} onPreview={onPreview} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )
      ) : null}
    </section>
  );
}

function ProductPreview({ product, wsId, onClose }: { product: StageProduct; wsId: string; onClose: () => void }) {
  const copy = COLLAB_COPY.stage;
  const doc = useQuery({
    ...docDetailOptions(wsId, product.docId ?? ""),
    enabled: Boolean(product.docId),
  });
  const docError = doc.error ? (doc.error instanceof Error ? doc.error.message : String(doc.error)) : null;
  return (
    <aside role="complementary" aria-label={copy.previewTitle} className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="font-heading text-title-sm font-semibold">{copy.previewTitle}</h2>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={copy.previewClose} onClick={onClose}>
          <X className="size-4" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">{kindLabel(product.kind)}</span>
          {product.meta ? <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">{product.meta}</span> : null}
        </div>
        <h3 className="break-words font-heading text-title-sm font-semibold">{product.title}</h3>
        <dl className="flex min-w-0 flex-col gap-1 text-caption">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.productCard.author}</dt>
            <dd className="min-w-0 break-words text-label">
              {productAuthorLabel(product.author) || copy.productCard.authorUnknown}
            </dd>
          </div>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.taskLabel}</dt>
            <dd className="min-w-0 break-words text-label">{product.taskLabel ?? "—"}</dd>
          </div>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.versionOrTime}</dt>
            <dd className="min-w-0 break-words text-label">{product.versionOrTime ?? "—"}</dd>
          </div>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.source}</dt>
            <dd className="min-w-0 break-words text-label">{copy.sourceLabels[product.source]}</dd>
          </div>
        </dl>
        {product.description ? (
          <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/20 px-3 py-2 text-label">{product.description}</p>
        ) : null}
        {product.analysis ? (
          <section aria-label={COLLAB_COPY.mika.analysisTitle} className="flex min-w-0 flex-col gap-2">
            <AnalysisFields pkg={product.analysis} />
          </section>
        ) : null}
        {product.kind === "image" && product.href ? (
          <img src={product.href} alt={product.title} className="max-w-full rounded-lg border border-border" />
        ) : null}
        {product.docId ? (
          doc.isLoading ? (
            <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              {copy.previewLoading}
            </p>
          ) : docError ? (
            <p role="alert" className="break-words text-label text-destructive">
              {copy.previewFailed}
              {docError}
            </p>
          ) : (
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/20 px-3 py-2 font-sans text-label">
              {doc.data?.content ?? ""}
            </pre>
          )
        ) : null}
        {product.href ? (
          <a
            href={product.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 w-fit items-center rounded-lg border border-border px-3 text-label font-medium hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {copy.openSource}
          </a>
        ) : null}
      </div>
    </aside>
  );
}

/** Read-only view of the same fixed seven-stage / handler configuration. */
function GraphView({ viewStages, source }: { viewStages: readonly StageViewState[]; source?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-caption text-muted-foreground">{COLLAB_COPY.mika.graphHint}</p>
        {source ? <p className="break-words text-caption text-muted-foreground">{source}</p> : null}
      </div>
      <ol className="flex min-w-0 flex-col gap-2">
        {viewStages.map((stage) => (
          <li key={stage.id} className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-muted/20 px-2.5 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-background text-caption font-semibold text-muted-foreground">
                {stage.order}
              </span>
              <span className="min-w-0 flex-1 break-words text-label font-semibold">{stage.title}</span>
              <span className={cn("rounded-md border px-1.5 py-0.5 text-caption font-medium", BADGE_CLASS[stage.status])}>
                {stage.statusLabel}
              </span>
            </div>
            <p className="break-words text-caption text-muted-foreground">
              {`${COLLAB_COPY.stage.handler}${COLLAB_COPY.separator}${stage.handler.label}`}
              {stage.gateIds.length > 0 ? `${COLLAB_COPY.dot}${COLLAB_COPY.stage.gateBadge}` : ""}
            </p>
            <p className="break-words text-caption text-muted-foreground">
              {`${COLLAB_COPY.stage.productsTitle}${COLLAB_COPY.separator}${stage.stepIds.join(" / ") || "—"}`}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The reworked collaboration workbench: seven fixed product stages on top
 * (product navigation, status only as a small badge), the selected stage's
 * real product area in the main region, and Mika's real chat alongside it.
 * Previews, stage details and the read-only graph open in the right drawer.
 */
export function MikaWorkbench({
  state,
  graph,
  snapshot,
  directory,
  comments = [],
  dispatch,
  gatekeeper = null,
  requirement = null,
  source,
  canStart = true,
  brief = null,
  materials = [],
  onUploadMaterials,
  setupIssues = [],
  research,
  analysisBrief,
  prd = null,
  ued = null,
  onAdoptComment,
  chat,
  analysisConfirmed,
  onConfirmAnalysis,
  handoff,
  products,
  review,
  mikaName = null,
  wsId = "",
  assistantPicker,
}: MikaWorkbenchProps) {
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [drawerView, setDrawerView] = useState<"panel" | "graph" | null>(null);
  const [previewProduct, setPreviewProduct] = useState<StageProduct | null>(null);
  const [pickedStage, setPickedStage] = useState<StageViewId | null>(null);
  const [taskFilter, setTaskFilter] = useState<string>("all");
  // 左侧阶段产物默认收起，让 Mika 对话占据主区域；需要对照或验收时再展开。
  const [productsExpanded, setProductsExpanded] = useState(false);

  const mapping = useMemo(() => viewStepIds(state.config), [state.config]);
  const viewStages = useMemo(
    () =>
      stageViewStates({
        config: state.config,
        graph,
        facts: snapshot.facts,
        directory,
        mikaName: mikaName ?? (chat.availability === "ready" ? COLLAB_COPY.mika.assistant : null),
        hasAnalysis: chat.analysis !== null,
        handedOff: handoff.handedOff,
      }),
    [state.config, graph, snapshot.facts, directory, mikaName, chat.availability, chat.analysis, handoff.handedOff],
  );
  const currentViewId = viewOfStep(mapping, state.position.currentStep);
  const selectedStageId: StageViewId = pickedStage ?? currentViewId ?? "analysis";
  const selectedStage = viewStages.find((stage) => stage.id === selectedStageId) ?? viewStages[0]!;
  const stageProductCount = useMemo(() => {
    if (selectedStage.id === "review") {
      return products.products.filter(
        (product) =>
          stageOrder(product.stageId) < REVIEW_ORDER &&
          (taskFilter === "all" || product.taskId === taskFilter),
      ).length;
    }
    return productsOfStage(products.products, selectedStage.id, taskFilter).length;
  }, [products.products, selectedStage.id, taskFilter]);

  const stations = useMemo(() => stationCards(state.config, graph), [state.config, graph]);
  const primary = primaryActionFor({
    config: state.config,
    graph,
    snapshot,
    directory,
    currentStepId: state.position.currentStep,
    approvedGates: state.position.approvedGates,
    busyKey: state.busyKey,
    lockedSteps: state.lockedSteps,
    hasDraft: state.draft !== null,
    gatekeeper,
    canStart,
  });
  const currentStepId = state.position.currentStep;
  const focusId = currentStepId ?? primary?.focusId ?? null;
  const selectedStepId = useMemo(() => {
    if (state.selection?.kind !== "step") return null;
    const id = state.selection.id;
    if (state.config.steps.some((step) => step.id === id)) return id;
    return state.config.gates.find((gate) => gate.id === id)?.afterStep ?? null;
  }, [state.selection, state.config]);
  const focusedStation = useMemo(() => {
    const candidates = [...(selectedStepId ? [selectedStepId] : []), focusId ?? ""].filter(Boolean);
    for (const stepId of candidates) {
      const station = stations.find((candidate) => candidate.stepId === stepId);
      if (station) return station;
    }
    return stations[0] ?? null;
  }, [selectedStepId, focusId, stations]);

  const selection = state.selection;
  const selectedStep =
    selection?.kind === "step"
      ? (state.config.steps.find((step) => step.id === selection.id) ?? null)
      : null;
  const selectedViewId = selection?.kind === "step" ? viewOfStep(mapping, selection.id) : null;
  // The fixed seven-stage view owns stage 1 as 需求分析/拆分, so a legacy
  // workflow step whose old name/id says 调研 still opens the analysis
  // workspace instead of the research station.
  const analysisMode = Boolean(
    selectedStep && (selectedViewId === "analysis" || isAnalysisStep(selectedStep)),
  );
  const researchMode = Boolean(
    selectedStep && selectedViewId !== "analysis" && isResearchStep(selectedStep),
  );
  const wideDrawer = drawerView === "panel" && (researchMode || analysisMode);

  const analysisProduct = products.products.find((product) => product.id === "analysis:package") ?? null;
  const reviewedProducts = products.products.filter((product) => stageOrder(product.stageId) < REVIEW_ORDER);
  const reviewSubmitter = latestUpstreamSubmitter(reviewedProducts);
  const handoffBlocked =
    handoffBlockerReason({
      analysis: chat.analysis?.pkg ?? null,
      confirmed: analysisConfirmed,
      target: handoff.target,
      problem: handoff.problem,
      busy: handoff.busy,
    }) !== null;
  const guide = buildNextStepGuide({
    viewStages,
    currentViewId,
    hasAnalysis: chat.analysis !== null,
    analysisConfirmed,
    handedOff: handoff.handedOff,
    handoffBusy: handoff.busy,
    handoffBlocked,
    handoffTargetLabel: handoff.target?.label ?? null,
    requirement,
    reviewProductCount: reviewedProducts.length,
    reviewSubmitter,
    reviewStageCount: viewStages.filter((stage) => stage.order < REVIEW_ORDER).length,
    canAnalyze: chat.availability === "ready",
  });

  const selectStage = (stageId: StageViewId) => {
    setPickedStage(stageId);
    setTaskFilter("all");
    setPreviewProduct(null);
  };
  const openStation = (stepId: string) => {
    dispatch({ type: "select", selection: { kind: "step", id: stepId } });
    setPreviewProduct(null);
    setDrawerView("panel");
  };
  const toggleGraph = () => {
    setPreviewProduct(null);
    setDrawerView((view) => (view === "graph" ? null : "graph"));
  };
  const runGuideAction = (kind: NextStepActionKind) => {
    switch (kind) {
      case "analyze":
        chat.onAnalyze();
        return;
      case "handoff":
        if (!handoffBlocked && !handoff.busy) handoff.onHandoff();
        return;
      case "view-analysis":
        selectStage("analysis");
        if (analysisProduct) setPreviewProduct(analysisProduct);
        return;
      case "start-review": {
        selectStage("review");
        if (typeof document !== "undefined") {
          const target = document.getElementById(REVIEW_ACTIONS_ID);
          if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      case "view-products":
        selectStage(guide?.stageId ?? selectedStageId);
        return;
    }
  };
  const NoticeIcon = state.notice ? NOTICE_ICON[state.notice.tone] : null;
  const drawerOpen = previewProduct !== null || drawerView !== null;

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col gap-2 overflow-hidden p-3">
      <header className="flex min-w-0 shrink-0 items-center gap-2">
        {requirement ? (
          <>
            <h1 className="min-w-0 truncate font-heading text-title-sm font-semibold">{requirement.title}</h1>
            <span className="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
              {requirement.identifier}
            </span>
          </>
        ) : (
          <h2 className="min-w-0 truncate font-heading text-title-sm font-semibold">{COLLAB_COPY.page.title}</h2>
        )}
        <Button
          type="button"
          size="sm"
          variant={drawerView === "graph" && !previewProduct ? "default" : "outline"}
          aria-pressed={drawerView === "graph" && !previewProduct}
          onClick={toggleGraph}
          className="ml-auto shrink-0"
        >
          {drawerView === "graph" && !previewProduct ? COLLAB_COPY.mika.hideGraph : COLLAB_COPY.mika.viewGraph}
        </Button>
      </header>

      {state.notice && NoticeIcon ? (
        <div
          role={state.notice.tone === "error" ? "alert" : "status"}
          className={cn("flex shrink-0 items-start gap-2 rounded-xl border px-3 py-2 text-label", NOTICE_CLASS[state.notice.tone])}
        >
          <NoticeIcon className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0 flex-1 break-words">{state.notice.text}</p>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={COLLAB_COPY.notice.dismiss}
            className="-mr-1 -mt-0.5 shrink-0"
            onClick={() => dispatch({ type: "dismiss_notice" })}
          >
            <X className="size-4" />
          </Button>
        </div>
      ) : null}

      {guide ? <NextStepBar guide={guide} onAction={runGuideAction} /> : null}

      <StageStrip stages={viewStages} currentId={currentViewId} selectedId={selectedStageId} onSelect={selectStage} />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 lg:flex-row">
        {productsExpanded ? (
          <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col lg:h-full lg:w-[360px] lg:flex-none lg:shrink-0 xl:w-[400px]">
            <StageProductsArea
              stage={selectedStage}
              viewStages={viewStages}
              requirement={requirement}
              tasks={products.tasks}
              products={products.products}
              loading={products.loading}
              error={products.error}
              retry={products.retry}
              taskFilter={taskFilter}
              onTaskFilter={setTaskFilter}
              review={review}
              onPreview={setPreviewProduct}
              canAnalyze={chat.availability === "ready"}
              analyzing={chat.pending || chat.sending}
              onAnalyze={chat.onAnalyze}
              onOpenStageDetail={openStation}
              onCollapse={() => setProductsExpanded(false)}
            />
          </div>
        ) : (
          <StageProductsSummary
            stage={selectedStage}
            producedCount={stageProductCount}
            loading={products.loading}
            error={products.error}
            onRetry={products.retry}
            onExpand={() => setProductsExpanded(true)}
          />
        )}
        <MikaChatPanel
          viewStages={viewStages}
          currentViewId={currentViewId}
          currentStepId={currentStepId}
          chat={chat}
          analysisConfirmed={analysisConfirmed}
          onConfirmAnalysis={onConfirmAnalysis}
          handoff={handoff}
          onOpenStageDetail={openStation}
          onOpenReview={() => selectStage("review")}
          products={products.products}
          wsId={wsId}
          onPreview={setPreviewProduct}
          composerRef={composerRef}
        />
      </div>

      {drawerOpen ? (
        <div
          role={previewProduct ? undefined : "complementary"}
          aria-label={
            previewProduct
              ? undefined
              : drawerView === "graph"
                ? COLLAB_COPY.mika.graphTitle
                : COLLAB_COPY.mika.drawerTitle
          }
          className={cn(
            "absolute inset-y-3 right-3 z-20 flex w-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl",
            previewProduct
              ? "max-w-[460px]"
              : wideDrawer
                ? "max-w-[min(820px,78vw)]"
                : "max-w-[460px]",
          )}
        >
          {previewProduct ? (
            <ProductPreview product={previewProduct} wsId={wsId} onClose={() => setPreviewProduct(null)} />
          ) : (
            <>
              <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
                <h2 className="font-heading text-title-sm font-semibold">
                  {drawerView === "graph" ? COLLAB_COPY.mika.graphTitle : COLLAB_COPY.mika.drawerTitle}
                </h2>
                <Button type="button" size="icon-xs" variant="ghost" aria-label={COLLAB_COPY.mika.drawerClose} onClick={() => setDrawerView(null)}>
                  <X className="size-4" />
                </Button>
              </header>
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
                {drawerView === "graph" ? (
                  <GraphView viewStages={viewStages} source={source} />
                ) : researchMode && research ? (
                  <ResearchWorkspace
                    state={state}
                    graph={graph}
                    snapshot={snapshot}
                    directory={directory}
                    comments={comments}
                    dispatch={dispatch}
                    brief={brief}
                    materials={materials}
                    uploading={state.busyKey === "materials"}
                    onUpload={(files) => {
                      onUploadMaterials?.(files);
                    }}
                    setupIssues={setupIssues}
                    gatekeeper={gatekeeper}
                    research={research}
                    assistantPicker={assistantPicker}
                  />
                ) : analysisMode && analysisBrief && research ? (
                  <AnalysisWorkspace
                    state={state}
                    graph={graph}
                    snapshot={snapshot}
                    comments={comments}
                    dispatch={dispatch}
                    brief={brief}
                    gatekeeper={gatekeeper}
                    research={research}
                    analysis={analysisBrief}
                    prd={prd}
                    ued={ued}
                    onAdoptComment={onAdoptComment}
                  />
                ) : (
                  <SidePanel state={state} graph={graph} snapshot={snapshot} directory={directory} dispatch={dispatch} gatekeeper={gatekeeper} />
                )}
              </div>
              {drawerView === "panel" &&
              primary &&
              focusedStation &&
              primary.stepId === focusedStation.stepId &&
              viewOfStep(mapping, primary.stepId) !== "review" ? (
                <div className="shrink-0 border-t border-border p-3">
                  <PrimaryActionBar action={primary} dispatch={dispatch} />
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
