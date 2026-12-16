"use client";

import { useMemo, useState, type ReactNode } from "react";
import { AlertCircle, Check, FileText, Info } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "@multica/views/navigation";
import { COLLAB_COPY } from "./copy";
import { GateFormPanel, type ChatMessage } from "./panels";
import { ChatPanel } from "./side-panel";
import {
  analysisGateChecklist,
  filterSpecItems,
  isAnalysisStep,
  specFilterCounts,
  specOutlineCounts,
  specTraceability,
  triggerPointFor,
  type AnalysisBrief,
  type SpecFilter,
  type SpecItem,
  type SpecItemStatus,
  type SpecPriority,
} from "./analysis-brief";
import { isStepUnlocked, stepsInOrder } from "./config";
import { STATUS_META } from "./network";
import { stationCards } from "./projection";
import type { CollabGraph } from "./contract";
import type { Gatekeeper } from "./materials";
import type { ResearchBrief } from "./research-brief";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import type { WorkbenchSnapshot } from "./workbench-types";

export type AnalysisWriteBackTarget = "issue" | "prd" | "ued";

export interface AnalysisWriteBackRequest {
  commentId: string;
  content: string;
  target: AnalysisWriteBackTarget;
}

export type AnalysisWriteBackResult = "updated" | "unchanged";

export interface AnalysisWorkspaceProps {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  comments: readonly ChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  brief: { title: string; href: string } | null;
  gatekeeper: Gatekeeper | null;
  research: ResearchBrief;
  analysis: AnalysisBrief;
  prd: { id: string; title: string; href: string } | null;
  ued: { id: string; title: string; href: string } | null;
  onAdoptComment?: (request: AnalysisWriteBackRequest) => Promise<AnalysisWriteBackResult>;
}

const FILTERS: readonly SpecFilter[] = ["all", "p0", "clarifying"];

function statusTone(status: SpecItemStatus): string {
  if (status === "aligned") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (status === "clarifying") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  }
  if (status === "review") {
    return "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300";
  }
  return "border-border bg-muted text-muted-foreground";
}

function PriorityBadge({ priority }: { priority: SpecPriority | null }) {
  const copy = COLLAB_COPY.analysis;
  if (!priority) {
    return <span className="text-caption text-muted-foreground">{copy.priorityUnset}</span>;
  }
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-1.5 py-0.5 text-caption font-medium",
        priority === "P0"
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : priority === "P1"
            ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            : "border-border bg-muted text-muted-foreground",
      )}
    >
      {priority}
    </span>
  );
}

function StatusChip({ status }: { status: SpecItemStatus }) {
  const copy = COLLAB_COPY.analysis;
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-md border px-1.5 py-0.5 text-caption",
        statusTone(status),
      )}
    >
      {copy.status[status]}
    </span>
  );
}

function FilterGroup({
  filter,
  counts,
  onChange,
}: {
  filter: SpecFilter;
  counts: ReturnType<typeof specFilterCounts>;
  onChange: (next: SpecFilter) => void;
}) {
  const copy = COLLAB_COPY.analysis;
  const labels: Record<SpecFilter, string> = {
    all: copy.filterAll,
    p0: copy.filterP0,
    clarifying: copy.filterClarifying,
  };
  return (
    <div
      role="group"
      aria-label={copy.filterLabel}
      className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1"
    >
      {FILTERS.map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed={filter === key}
          onClick={() => onChange(key)}
          className={cn(
            "rounded-md px-2.5 py-1 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
            "hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
            filter === key
              ? "bg-background font-medium text-foreground shadow-sm"
              : "text-muted-foreground",
          )}
        >
          {labels[key]}
          <span className="ml-1 tabular-nums text-muted-foreground">{counts[key]}</span>
        </button>
      ))}
    </div>
  );
}

function InputsOutlinePanel({
  brief,
  research,
  items,
}: {
  brief: { title: string; href: string } | null;
  research: ResearchBrief;
  items: readonly SpecItem[];
}) {
  const copy = COLLAB_COPY.analysis;
  const counts = specOutlineCounts(items);
  const outline = [
    {
      key: "scope",
      label: copy.outlineScope,
      count: copy.outlineCount(counts.items),
      pending: counts.clarifying,
    },
    {
      key: "rules",
      label: copy.outlineRules,
      count: copy.outlineCount(Math.max(counts.items - counts.missingRules, 0)),
      pending: counts.missingRules,
    },
    {
      key: "acceptance",
      label: copy.outlineAcceptance,
      count: copy.outlineCount(Math.max(counts.items - counts.missingAcceptance, 0)),
      pending: counts.missingAcceptance,
    },
  ];

  return (
    <Card className="min-w-0 gap-4 shadow-none">
      <CardHeader className="gap-1">
        <CardTitle className="font-heading text-title-sm">{copy.inputsTitle}</CardTitle>
        <p className="text-caption text-muted-foreground">{copy.inputsHint}</p>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-5">
        <section aria-label={copy.researchInputsTitle} className="flex min-w-0 flex-col gap-2">
          <p className="text-label font-medium text-foreground">{copy.researchInputsTitle}</p>
          {brief ? (
            <AppLink
              href={brief.href}
              className="flex items-center gap-2 rounded-md px-0.5 py-0.5 text-label hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-caption text-primary">
                {brief.title.slice(0, 1)}
              </span>
              <span className="truncate">{brief.title}</span>
            </AppLink>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">{copy.painTitle}</p>
            {research.painPoints.length === 0 ? (
              <p className="text-caption text-muted-foreground">{copy.painEmpty}</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {research.painPoints.map((point) => (
                  <li key={point.id} className="flex min-w-0 items-start justify-between gap-2">
                    <span className="min-w-0 break-words text-label">{point.title}</span>
                    <span className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
                      {point.priority}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">{copy.questionsTitle}</p>
            {research.questions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{copy.questionsEmpty}</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {research.questions.map((question) => (
                  <li key={question.id} className="flex min-w-0 flex-col gap-0.5">
                    <span className="min-w-0 break-words text-label">
                      <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                        {question.id}.
                      </span>
                      {question.text}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {question.blocking ? copy.blocking : copy.nonBlocking}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section aria-label={copy.outlineTitle} className="flex min-w-0 flex-col gap-2">
          <p className="text-label font-medium text-foreground">{copy.outlineTitle}</p>
          <ol className="flex flex-col gap-1.5">
            {outline.map((entry, index) => (
              <li
                key={entry.key}
                className="flex min-w-0 items-baseline justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2"
              >
                <span className="min-w-0 break-words text-label">
                  <span className="mr-1.5 tabular-nums text-muted-foreground">{index + 1}.</span>
                  {entry.label}
                </span>
                <span className="shrink-0 text-caption text-muted-foreground">
                  {entry.count}
                  {entry.pending > 0 ? ` · ${copy.outlinePending(entry.pending)}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </CardContent>
    </Card>
  );
}

function TraceabilityPanel({
  items,
  research,
}: {
  items: readonly SpecItem[];
  research: ResearchBrief;
}) {
  const copy = COLLAB_COPY.analysis;
  const report = specTraceability(items, research);
  const gaps: string[] = [];
  if (report.unsourced.length > 0) gaps.push(copy.traceUnsourced(report.unsourced.length));
  if (report.uncoveredPainPoints.length > 0) {
    gaps.push(copy.traceUncovered(report.uncoveredPainPoints.length));
  }

  return (
    <Card className="min-w-0 gap-3 shadow-none">
      <CardHeader>
        <CardTitle className="font-heading text-title-sm">{copy.traceTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        {gaps.length === 0 ? (
          <p className="flex items-start gap-2 text-caption text-muted-foreground">
            <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {copy.traceOk}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {gaps.map((gap) => (
              <li key={gap} className="flex items-start gap-2 text-caption text-amber-700 dark:text-amber-300">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{gap}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function SpecTable({
  items,
  selectedId,
  onSelect,
}: {
  items: readonly SpecItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const copy = COLLAB_COPY.analysis;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-left text-label">
        <thead>
          <tr className="border-b border-border/60 text-caption text-muted-foreground">
            <th className="px-2 py-2 font-medium">{copy.colId}</th>
            <th className="px-2 py-2 font-medium">{copy.colTitle}</th>
            <th className="px-2 py-2 font-medium">{copy.colSource}</th>
            <th className="px-2 py-2 font-medium">{copy.colPriority}</th>
            <th className="px-2 py-2 font-medium">{copy.colMapping}</th>
            <th className="px-2 py-2 font-medium">{copy.colStatus}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const selected = item.id === selectedId;
            return (
              <tr
                key={item.id}
                tabIndex={0}
                aria-current={selected ? "true" : undefined}
                onClick={() => onSelect(item.id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onSelect(item.id);
                }}
                className={cn(
                  "cursor-pointer border-b border-border/40 align-top transition-colors duration-150",
                  "hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  selected && "bg-primary/5",
                )}
              >
                <td className="whitespace-nowrap px-2 py-2 font-mono text-caption text-muted-foreground">
                  {item.id}
                </td>
                <td className="px-2 py-2 font-medium">
                  <span className="break-words">{item.title}</span>
                </td>
                <td className="px-2 py-2 text-caption text-muted-foreground">
                  {item.source ?? copy.sourceMissing}
                </td>
                <td className="whitespace-nowrap px-2 py-2">
                  <PriorityBadge priority={item.priority} />
                </td>
                <td className="whitespace-nowrap px-2 py-2 tabular-nums text-caption text-muted-foreground">
                  {item.mappingPercent === null
                    ? copy.mappingUnavailable
                    : copy.mappingValue(item.mappingPercent)}
                </td>
                <td className="whitespace-nowrap px-2 py-2">
                  <StatusChip status={item.status} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SpecDetail({
  item,
  prd,
  prdTiming,
}: {
  item: SpecItem | null;
  prd: { id: string; title: string; href: string } | null;
  prdTiming: string;
}) {
  const copy = COLLAB_COPY.analysis;
  if (!item) {
    return <p className="text-label text-muted-foreground">{copy.detailSelectHint}</p>;
  }
  return (
    <section
      aria-label={copy.detailTitle}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-muted/20 p-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="font-mono text-caption text-muted-foreground">{item.id}</span>
        <h3 className="min-w-0 break-words font-heading text-title-sm font-semibold">{item.title}</h3>
        <PriorityBadge priority={item.priority} />
        <StatusChip status={item.status} />
      </div>

      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-caption text-muted-foreground">
        <div className="flex min-w-0 gap-1.5">
          <dt className="shrink-0">{copy.detailSource}</dt>
          <dd className="min-w-0 break-words text-foreground">{item.source ?? copy.sourceMissing}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt className="shrink-0">{copy.detailMapping}</dt>
          <dd className="tabular-nums text-foreground">
            {item.mappingPercent === null
              ? copy.mappingUnavailable
              : copy.mappingValue(item.mappingPercent)}
          </dd>
        </div>
      </dl>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <section aria-label={copy.detailRules} className="flex min-w-0 flex-col gap-2">
          <p className="text-label font-medium text-foreground">{copy.detailRules}</p>
          {item.businessRules.length === 0 ? (
            <p className="text-caption text-muted-foreground">{copy.detailRulesEmpty}</p>
          ) : (
            <ul className="flex flex-col gap-1.5 text-label">
              {item.businessRules.map((rule, index) => (
                <li key={`${item.id}-rule-${index}`} className="flex items-start gap-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 break-words">{rule}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label={copy.detailAcceptance} className="flex min-w-0 flex-col gap-2">
          <p className="text-label font-medium text-foreground">{copy.detailAcceptance}</p>
          {item.acceptanceCriteria.length === 0 ? (
            <p className="text-caption text-muted-foreground">{copy.detailAcceptanceEmpty}</p>
          ) : (
            <ul className="flex flex-col gap-1.5 text-label">
              {item.acceptanceCriteria.map((criterion, index) => (
                <li key={`${item.id}-acceptance-${index}`} className="flex items-start gap-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 break-words">{criterion}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {prd ? (
        <AppLink
          href={prd.href}
          className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md text-label text-primary hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <FileText className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {copy.prdLink}
            {COLLAB_COPY.separator}
            {prd.title}
          </span>
        </AppLink>
      ) : (
        <p className="text-caption text-muted-foreground">
          {copy.prdMissing}
          {COLLAB_COPY.separator}
          {prdTiming}
        </p>
      )}
    </section>
  );
}

function UedSlot({
  ued,
  timing,
}: {
  ued: { id: string; title: string; href: string } | null;
  timing: string;
}) {
  const copy = COLLAB_COPY.analysis;
  return (
    <section
      aria-label={copy.uedTitle}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/60 bg-muted/20 p-4"
    >
      <p className="font-heading text-title-sm font-semibold">{copy.uedTitle}</p>
      {ued ? (
        <AppLink
          href={ued.href}
          className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md text-label text-primary hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <FileText className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {copy.uedLink}
            {COLLAB_COPY.separator}
            {ued.title}
          </span>
        </AppLink>
      ) : (
        <div className="flex flex-col gap-1 rounded-lg border border-dashed border-border bg-background/60 px-3 py-4">
          <p className="text-label font-medium text-foreground">{copy.uedMissing}</p>
          <p className="break-words text-caption text-muted-foreground">{timing}</p>
        </div>
      )}
    </section>
  );
}

/**
 * The sub-stations folded into the shared analysis workspace: 产品分析,
 * PRD 定稿 and UED 设计. Each keeps its own step and gate; the tabs only
 * switch which one the workspace shows.
 */
function AnalysisPhaseTabs({
  state,
  graph,
  dispatch,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  dispatch: (action: WorkbenchAction) => void;
}) {
  const copy = COLLAB_COPY.analysis;
  const chainCopy = COLLAB_COPY.chain;
  const steps = useMemo(() => stepsInOrder(state.config).filter(isAnalysisStep), [state.config]);
  const cards = useMemo(() => stationCards(state.config, graph), [state.config, graph]);
  const selectedStepId = state.selection?.kind === "step" ? state.selection.id : "";
  if (steps.length <= 1) return null;
  return (
    <nav
      aria-label={copy.phaseLabel}
      className="flex shrink-0 flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1"
    >
      {steps.map((step) => {
        const card = cards.find((candidate) => candidate.stepId === step.id);
        const status = card?.status ?? "not_started";
        const meta = STATUS_META[status];
        const locked =
          status === "not_started" &&
          !isStepUnlocked(state.config, step.id, state.position.approvedGates);
        const label = locked
          ? chainCopy.locked
          : status === "waiting_human"
            ? card?.gateReady
              ? chainCopy.gateWaiting
              : chainCopy.stepWaiting
            : meta.label;
        const selected = step.id === selectedStepId;
        const current = step.id === state.position.currentStep;
        return (
          <button
            key={step.id}
            type="button"
            aria-pressed={selected}
            aria-current={current ? "step" : undefined}
            onClick={() => dispatch({ type: "select", selection: { kind: "step", id: step.id } })}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
              "hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
              selected
                ? "bg-background font-medium text-foreground shadow-sm"
                : "text-muted-foreground",
            )}
          >
            <span>{step.title}</span>
            <span className={cn("text-caption", locked ? "text-muted-foreground" : meta.text)}>
              {label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

/**
 * The product-analysis station's workspace: research inputs and spec outline
 * on the left, the parsed REQ matrix with the selected item's rules and
 * acceptance criteria in the middle, and the review conversation with
 * adopt-to-document actions on the right. The top action bar and station
 * chain stay outside this component, so gate decisions keep one home.
 */
export function AnalysisWorkspace({
  state,
  graph,
  snapshot,
  comments,
  dispatch,
  brief,
  gatekeeper,
  research,
  analysis,
  prd,
  ued,
  onAdoptComment,
}: AnalysisWorkspaceProps) {
  const copy = COLLAB_COPY.analysis;
  const [filter, setFilter] = useState<SpecFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(analysis.items[0]?.id ?? null);
  const [adoptingKey, setAdoptingKey] = useState<string | null>(null);
  const [adoptNotice, setAdoptNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const prdTrigger = useMemo(() => triggerPointFor(state.config, /PRD/i), [state.config]);
  const uedTrigger = useMemo(() => triggerPointFor(state.config, /UED|交互/i), [state.config]);
  const prdTiming = prdTrigger
    ? copy.prdTrigger(prdTrigger.stepTitle, prdTrigger.gateTitle)
    : copy.prdTriggerUnlocated;
  const uedTiming = uedTrigger
    ? copy.uedTrigger(uedTrigger.stepTitle, uedTrigger.gateTitle)
    : copy.uedTriggerUnlocated;

  const selectedStepId = state.selection?.kind === "step" ? state.selection.id : "";
  const gate =
    state.config.gates.find((candidate) => candidate.id === selectedStepId) ??
    state.config.gates.find((candidate) => candidate.afterStep === selectedStepId) ??
    null;
  const checklist = useMemo(
    () =>
      gate
        ? analysisGateChecklist({
            config: state.config,
            gateId: gate.id,
            artifacts: snapshot.facts.artifacts,
            items: analysis.items,
          })
        : [],
    [gate, state.config, snapshot.facts.artifacts, analysis.items],
  );
  const counts = useMemo(() => specFilterCounts(analysis.items), [analysis.items]);
  const filtered = useMemo(() => filterSpecItems(analysis.items, filter), [analysis.items, filter]);
  const selected = useMemo(
    () => filtered.find((item) => item.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  const adopt = async (message: ChatMessage, target: AnalysisWriteBackTarget) => {
    if (!onAdoptComment) return;
    const key = `${target}:${message.id}`;
    setAdoptingKey(key);
    setAdoptNotice(null);
    try {
      const result = await onAdoptComment({ commentId: message.id, content: message.text, target });
      setAdoptNotice({
        tone: "success",
        text:
          result === "unchanged"
            ? copy.adoptUnchanged
            : target === "prd"
              ? copy.adoptedPrd
              : target === "ued"
                ? copy.adoptedUed
                : copy.adoptedIssue,
      });
    } catch (error) {
      setAdoptNotice({
        tone: "error",
        text: `${copy.adoptFailed}${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setAdoptingKey(null);
    }
  };

  const missingDocs = [!prd ? "PRD" : null, !ued ? "UED" : null].filter((name): name is string => Boolean(name));
  const missingDocsText =
    missingDocs.length === 0
      ? null
      : missingDocs.length === 2
        ? copy.adoptNoDocs("PRD / UED")
        : missingDocs[0] === "PRD"
          ? copy.adoptNoPrd
          : copy.adoptNoUed;

  const messageActions = onAdoptComment
    ? (message: ChatMessage): ReactNode => {
        const busy = adoptingKey !== null;
        const prdBusy = adoptingKey === `prd:${message.id}`;
        const uedBusy = adoptingKey === `ued:${message.id}`;
        const issueBusy = adoptingKey === `issue:${message.id}`;
        return (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {prd ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                aria-busy={prdBusy}
                onClick={() => void adopt(message, "prd")}
              >
                {prdBusy ? copy.adopting : copy.adoptToPrd}
              </Button>
            ) : null}
            {ued ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                aria-busy={uedBusy}
                onClick={() => void adopt(message, "ued")}
              >
                {uedBusy ? copy.adopting : copy.adoptToUed}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              aria-busy={issueBusy}
              onClick={() => void adopt(message, "issue")}
            >
              {issueBusy ? copy.adopting : copy.adoptToIssue}
            </Button>
            {missingDocsText ? (
              <span className="text-caption text-muted-foreground">{missingDocsText}</span>
            ) : null}
          </div>
        );
      }
    : undefined;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
      <AnalysisPhaseTabs state={state} graph={graph} dispatch={dispatch} />
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto lg:grid-cols-[280px_minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)] lg:content-stretch lg:overflow-hidden">
      <aside
        aria-label={copy.inputsRegion}
        className="flex min-w-0 flex-col gap-4 lg:min-h-0 lg:overflow-y-auto"
      >
        <InputsOutlinePanel brief={brief} research={research} items={analysis.items} />
        {analysis.items.length > 0 ? (
          <TraceabilityPanel items={analysis.items} research={research} />
        ) : null}
      </aside>

      <section
        aria-label={copy.specRegion}
        className="flex min-w-0 flex-col gap-4 lg:min-h-0 lg:overflow-y-auto"
      >
        <Card className="min-w-0 gap-4 shadow-none">
          <CardHeader className="gap-3">
            <div className="flex flex-col gap-1">
              <CardTitle className="font-heading text-title-sm">{copy.specTitle}</CardTitle>
              <p className="text-caption text-muted-foreground">{copy.specHint}</p>
            </div>
            {analysis.items.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <FilterGroup filter={filter} counts={counts} onChange={setFilter} />
              </div>
            ) : null}
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-4">
            {analysis.items.length === 0 ? (
              <div className="flex flex-col gap-1 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-6">
                <p className="text-label font-medium text-foreground">{copy.emptyTitle}</p>
                <p className="break-words text-caption text-muted-foreground">{copy.emptyHint}</p>
              </div>
            ) : filtered.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-4 text-caption text-muted-foreground">
                {copy.filterEmpty}
              </p>
            ) : (
              <SpecTable items={filtered} selectedId={selected?.id ?? null} onSelect={setSelectedId} />
            )}
            {analysis.items.length > 0 ? (
              <SpecDetail item={selected} prd={prd} prdTiming={prdTiming} />
            ) : null}
            <UedSlot ued={ued} timing={uedTiming} />
          </CardContent>
        </Card>

        {gate ? (
          <Card className="min-w-0 gap-4 shadow-none">
            <CardHeader>
              <CardTitle className="font-heading text-title-sm">{copy.gateTitle}</CardTitle>
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-4">
              <GateFormPanel
                state={state}
                graph={graph}
                snapshot={snapshot}
                dispatch={dispatch}
                gatekeeper={gatekeeper}
              />
              <div className="flex flex-col gap-1.5">
                <p className="text-label font-medium text-foreground">{copy.checklistTitle}</p>
                {checklist.length === 0 ? (
                  <p className="flex items-start gap-2 text-caption text-muted-foreground">
                    <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {copy.checklistReady}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {checklist.map((problem, index) => (
                      <li
                        key={`${problem}-${index}`}
                        className="flex items-start gap-1.5 text-caption text-destructive"
                      >
                        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 break-words">{problem}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardContent>
          </Card>
        ) : null}
      </section>

      <aside
        aria-label={copy.reviewRegion}
        className="flex min-w-0 flex-col gap-3 lg:min-h-0 lg:overflow-hidden"
      >
        {adoptNotice ? (
          <p
            role={adoptNotice.tone === "error" ? "alert" : "status"}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3 py-2 text-caption",
              adoptNotice.tone === "error"
                ? "border-destructive/30 bg-destructive/5 text-destructive"
                : "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300",
            )}
          >
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{adoptNotice.text}</span>
          </p>
        ) : null}
        <ChatPanel
          state={state}
          comments={comments}
          dispatch={dispatch}
          layout="column"
          heading={copy.reviewTitle}
          hint={copy.reviewHint}
          messageActions={messageActions}
        />
      </aside>
      </div>
    </div>
  );
}
