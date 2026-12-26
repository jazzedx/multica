"use client";

/**
 * MULT-226 使用引导组件。全部文案取自 DOCS_COPY.guidance，
 * 只用主题 token，不写硬编码色值；所有数据由调用方传入的真实状态派生。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import {
  emptyStateCopy,
  termCopy,
  type GuidanceAction,
  type GuidanceEmptyKind,
  type GuidanceState,
  type TermKey,
  type TourStorage,
  readTourSeen,
  writeTourSeen,
} from "./guidance-model";

const copy = DOCS_COPY.guidance;

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export interface StarterCard {
  id: "continue" | "newRequirement" | "otherDoc";
  title: string;
  hint: string;
  enabled: boolean;
}

/** 首屏起手式：只保留 3 张真实数据卡作为次级动作；教学收纳到 CockpitHomeTeaching。 */
export function CockpitHomeGuidance({
  cards,
  onStarter,
}: {
  cards: readonly StarterCard[];
  onStarter: (id: StarterCard["id"]) => void;
}) {
  return (
    <section data-guidance-home className="grid gap-2">
      <h3 className="text-caption font-medium text-muted-foreground">{copy.starterLabel}</h3>
      <div
        role="group"
        aria-label={copy.starterLabel}
        data-guidance-starters
        className={cn(
          "grid gap-2",
          cards.length >= 3 ? "sm:grid-cols-3" : cards.length === 2 ? "sm:grid-cols-2" : "",
        )}
      >
        {cards.map((card) => (
          <button
            key={card.id}
            type="button"
            disabled={!card.enabled}
            data-starter={card.id}
            onClick={() => onStarter(card.id)}
            className={cn(
              "grid min-w-0 gap-1 rounded-lg border bg-background p-3 text-left text-label transition-colors duration-150",
              "hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50",
              focusRing(),
              "motion-reduce:transition-none",
            )}
          >
            <span className="break-words font-medium">{card.title}</span>
            <span className="break-words text-caption text-muted-foreground">{card.hint}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** 教学收纳区：运作说明 / 术语 / 新手引导，放在 data-home-more 内，可展开、可重看。 */
export function CockpitHomeTeaching({
  onStartTour,
  onBoundary,
  showTourEntry = true,
}: {
  onStartTour: () => void;
  onBoundary: () => void;
  showTourEntry?: boolean;
}) {
  return (
    <div data-guidance-teaching className="grid gap-2">
      <p className="text-caption text-muted-foreground">
        {copy.boundary}{" "}
        <button
          type="button"
          onClick={onBoundary}
          className={cn("underline underline-offset-2 text-foreground", focusRing())}
        >
          {copy.boundaryAction}
        </button>
      </p>
      <div data-guidance-how className="grid gap-1.5">
        <h3 className="text-label font-semibold">{copy.howTitle}</h3>
        <ol className="grid gap-1">
          {copy.howSteps.map((step, index) => (
            <li key={step} className="flex gap-2 text-caption text-muted-foreground">
              <span className="font-mono text-foreground">{index + 1}.</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </div>
      <div
        data-guidance-terms
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground"
      >
        <span>{copy.termsLabel}</span>
        <TermHint term="gate" />
        <TermHint term="oq" />
        <TermHint term="fourA" />
        <TermHint term="contract" />
        <TermHint term="pending" />
        <TermHint term="focusReview" />
      </div>
      {showTourEntry ? (
        <Button type="button" size="sm" variant="outline" data-guidance-tour-entry onClick={onStartTour}>
          {copy.tourEntry}
        </Button>
      ) : null}
    </div>
  );
}

/** 术语就地解释：只在用户主动展开时出现，不把内部代号抛到主界面。 */
export function TermHint({ term, children }: { term: TermKey; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const detail = termCopy(term);
  return (
    <span className="inline-flex items-center gap-1" data-term={term}>
      <span>{children ?? detail.title}</span>
      <button
        type="button"
        aria-label={`${detail.title}：${detail.body}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "inline-flex size-5 items-center justify-center rounded-md border text-caption text-muted-foreground",
          "hover:bg-muted/40",
          focusRing(),
        )}
      >
        ?
      </button>
      {open ? (
        <span
          role="note"
          className="max-w-xs whitespace-normal rounded-md border bg-card px-1.5 py-0.5 text-caption font-normal text-muted-foreground"
        >
          {detail.body}
        </span>
      ) : null}
    </span>
  );
}

/** 空态按原因区分，各给一个可点击的下一步。 */
export function SmartEmptyState({
  kind,
  onAction,
}: {
  kind: GuidanceEmptyKind;
  onAction: () => void;
}) {
  if (kind === "none") return null;
  const empty = emptyStateCopy(kind);
  return (
    <section data-guidance-empty={kind} className="grid justify-items-center gap-2 rounded-xl border bg-card p-6 text-center">
      <h3 className="text-body font-semibold">{empty.title}</h3>
      <p className="max-w-sm text-label text-muted-foreground">{empty.body}</p>
      <Button type="button" size="sm" data-guidance-empty-action onClick={onAction}>
        {empty.action}
      </Button>
    </section>
  );
}

/** 任务页常驻 5 步进度 + 单一主操作；打勾清单默认收起，避免与步骤条重复占屏。 */
export function StepProgress({
  state,
  onPrimaryAction,
}: {
  state: GuidanceState;
  onPrimaryAction: () => void;
}) {
  const current = state.steps.find((step) => step.state === "current") ?? null;
  const doneCount = state.checklist.filter((item) => item.done).length;
  const checklistSummary = `${copy.checklistTitle}（${doneCount}/${state.checklist.length}）`;
  return (
    <section data-guidance-progress className="grid gap-2 rounded-xl border bg-card p-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <ol className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {state.steps.map((step) => (
            <li
              key={step.id}
              data-step={step.id}
              data-step-state={step.state}
              className={cn(
                "inline-flex min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-caption",
                step.state === "current" && "border-primary/40 bg-primary/10 font-medium text-primary",
                step.state === "done" && "text-muted-foreground",
                step.state === "upcoming" && "border-dashed text-muted-foreground opacity-70",
              )}
            >
              <span className="font-mono text-caption" aria-hidden="true">
                {step.state === "done" ? "✓" : step.order}
              </span>
              <span className="min-w-0 break-words">{step.title}</span>
            </li>
          ))}
        </ol>
        <SinglePrimaryAction action={state.nextAction} onAction={onPrimaryAction} />
      </div>
      {current ? (
        <p data-guidance-current className="break-words text-caption text-muted-foreground">
          <span className="font-medium text-foreground">{copy.currentStep}</span>{" "}
          <span>{current.hint}</span>
        </p>
      ) : null}
      <details data-guidance-checklist className="text-caption">
        <summary className={cn("cursor-pointer text-muted-foreground", focusRing())}>
          {checklistSummary}
        </summary>
        <ul className="mt-1 grid gap-0.5">
          {state.checklist.map((item) => (
            <li
              key={item.id}
              data-guidance-checklist-item={item.id}
              data-checklist-done={item.done ? "true" : "false"}
              className={cn(
                "flex items-center gap-1.5 text-caption",
                item.done ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span aria-hidden="true">{item.done ? "✓" : "○"}</span>
              <span>{item.title}</span>
              <span className="sr-only">{item.done ? "已完成" : "未完成"}</span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** 产物卡底部只保留一个主按钮；前置条件不满足时就地说明原因。 */
export function SinglePrimaryAction({
  action,
  onAction,
  secondary,
}: {
  action: Pick<GuidanceAction, "label" | "enabled" | "prerequisite">;
  onAction: () => void;
  secondary?: { label: string; onClick: () => void };
}) {
  return (
    <div data-guidance-primary className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" disabled={!action.enabled} onClick={onAction}>
        {action.label}
      </Button>
      {secondary ? (
        <Button type="button" size="sm" variant="ghost" onClick={secondary.onClick}>
          {secondary.label}
        </Button>
      ) : null}
      {action.prerequisite ? (
        <span className="text-caption text-muted-foreground">{action.prerequisite}</span>
      ) : null}
    </div>
  );
}

/** 审阅页：确认前 3 件事 + 点了之后会发生什么。 */
export function ReviewChecklist({
  items,
  onConfirm,
  confirmLabel,
}: {
  items: readonly string[];
  onConfirm: () => void;
  confirmLabel: string;
}) {
  return (
    <section data-guidance-review className="grid gap-2 rounded-xl border bg-card p-3">
      <h3 className="text-label font-semibold">{copy.review.checklistTitle}</h3>
      <ul className="grid gap-1">
        {items.map((item) => (
          <li key={item} className="flex gap-2 text-caption text-muted-foreground">
            <span aria-hidden="true">•</span>
            <span>{item}</span>
          </li>
        ))}
      </ul>
      <p className="text-caption text-muted-foreground">
        <span className="font-medium text-foreground">{copy.review.afterTitle}</span>
        {copy.review.after}
      </p>
      <Button type="button" size="sm" data-guidance-confirm onClick={onConfirm}>
        {confirmLabel}
      </Button>
    </section>
  );
}

/** 「等我确认」四段说明卡：是什么 / 为什么要你 / AI 建议 / 点了会怎样。 */
export function PendingDecisionCard({
  sections,
  onDecide,
  decideLabel,
  markSuggestion = false,
}: {
  sections: readonly { label: string; body: string }[];
  onDecide?: () => void;
  decideLabel?: string;
  markSuggestion?: boolean;
}) {
  return (
    <section data-guidance-decision className="grid gap-2 rounded-xl border bg-card p-3">
      {sections.map((section) => (
        <div
          key={section.label}
          className="grid gap-0.5"
          {...(markSuggestion && section.label === copy.review.sections[2]
            ? { "data-pending-suggestion": true }
            : {})}
        >
          <span className="text-caption font-medium">{section.label}</span>
          <span className="break-words text-label text-muted-foreground">{section.body}</span>
        </div>
      ))}
      {onDecide ? (
        <Button type="button" size="sm" data-guidance-decide onClick={onDecide}>
          {decideLabel ??
            sections.find((section) => section.label === copy.review.sections[3])?.body ??
            "确认"}
        </Button>
      ) : null}
    </section>
  );
}

/** 输入上下文示例：点击只填入输入框，不发送、不冒充历史数据。 */
export function ContextualComposer({
  examples,
  onPick,
  disabled = false,
}: {
  examples: readonly string[];
  onPick: (text: string) => void;
  disabled?: boolean;
}) {
  return (
    <div
      data-guidance-composer
      className="grid min-w-0 max-w-full shrink-0 gap-1.5 bg-background"
    >
      <details data-guidance-composer-more className="min-w-0 max-w-full">
        <summary
          className={cn(
            "inline-flex min-h-5 cursor-pointer items-center text-caption text-muted-foreground",
            focusRing(),
          )}
        >
          <span className="font-medium text-foreground">{copy.composerMoreExamples}</span>
        </summary>
        <div className="mt-1.5 grid min-w-0 gap-1.5">
          <p className="text-caption text-muted-foreground">{copy.composerHint}</p>
          <div
            role="group"
            aria-label={copy.composerHint}
            className="flex min-w-0 max-w-full flex-wrap gap-1.5"
          >
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                disabled={disabled}
                title={example}
                data-composer-example={example}
                onClick={() => onPick(example)}
                className={cn(
                  "min-w-0 max-w-full whitespace-normal break-words rounded-md border bg-card px-2 py-1 text-caption text-foreground transition-colors duration-150",
                  "hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50",
                  focusRing(),
                  "motion-reduce:transition-none",
                )}
              >
                {example}
              </button>
            ))}
          </div>
        </div>
      </details>
    </div>
  );
}

/** 操作反馈闭环：成功→去向，失败→原因与重试。 */
export function ActionToast({
  message,
  next,
  onNext,
  tone = "success",
}: {
  message: string;
  next?: string;
  onNext?: () => void;
  tone?: "success" | "error";
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-guidance-toast={tone}
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-label",
        tone === "error" && "text-destructive",
      )}
    >
      <span>{message}</span>
      {next && onNext ? (
        <button
          type="button"
          onClick={onNext}
          className={cn("underline underline-offset-2", focusRing())}
        >
          {next}
        </button>
      ) : null}
    </div>
  );
}

/** 6 步轻量高亮新手引导：可跳过、可重看、不阻断操作、键盘可达。 */
export function GuideOverlay({
  open,
  onClose,
  storage,
}: {
  open: boolean;
  onClose: () => void;
  storage: TourStorage | null;
}) {
  const [step, setStep] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const storageRef = useRef(storage);
  storageRef.current = storage;

  const finish = useCallback(() => {
    writeTourSeen(storageRef.current);
    onCloseRef.current();
  }, []);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, finish]);

  if (!open) return null;
  const current = copy.tourSteps[step] ?? copy.tourSteps[0]!;
  const last = step === copy.tourSteps.length - 1;

  return (
    <section
      data-guidance-tour
      role="region"
      aria-label={copy.tourEntry}
      className="grid min-w-0 max-w-full gap-2 rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <span
          data-guidance-tour-step
          className="text-caption text-muted-foreground"
        >
          {step + 1} / {copy.tourSteps.length}
        </span>
        <button
          type="button"
          data-guidance-tour-close
          aria-label={copy.tourClose}
          onClick={finish}
          className={cn(
            "shrink-0 rounded-md border px-1.5 py-0.5 text-caption text-muted-foreground transition-colors duration-150 hover:bg-muted/40 motion-reduce:transition-none",
            focusRing(),
          )}
        >
          {copy.tourClose}
        </button>
      </div>
      <h3 className="break-words text-body font-semibold">{current.title}</h3>
      <p className="break-words text-label text-muted-foreground">{current.body}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          data-guidance-tour-skip
          onClick={finish}
          className={cn("text-caption text-muted-foreground underline underline-offset-2", focusRing())}
        >
          {copy.tourSkip}
        </button>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={finish}>
            {copy.tourDone}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => (last ? finish() : setStep((value) => value + 1))}
          >
            {last ? copy.tourDone : copy.tourNext}
          </Button>
        </div>
      </div>
    </section>
  );
}

/** 常驻入口：左下「第一次用？」与顶栏「?」共用，可重看。 */
export function TourReplayButton({
  onClick,
  label = copy.tourReplay,
  ariaLabel,
}: {
  onClick: () => void;
  label?: string;
  ariaLabel?: string;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      data-guidance-tour-replay
      aria-label={ariaLabel ?? label}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

export function useTourAutoStart(
  storage: TourStorage | null,
  options?: { autoStart?: boolean },
): [boolean, () => void, () => void] {
  const [open, setOpen] = useState(false);
  const autoStart = options?.autoStart ?? true;
  const storageRef = useRef(storage);
  storageRef.current = storage;
  useEffect(() => {
    if (!autoStart) return;
    if (!readTourSeen(storageRef.current)) setOpen(true);
  }, [storage, autoStart]);
  const openTour = useCallback(() => setOpen(true), []);
  const closeTour = useCallback(() => {
    setOpen(false);
    writeTourSeen(storageRef.current);
  }, []);
  return [open, openTour, closeTour];
}
