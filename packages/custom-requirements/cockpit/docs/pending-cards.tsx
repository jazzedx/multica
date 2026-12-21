"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUpdateIssue } from "@multica/core/issues";
import type { IssueStatus } from "@multica/core/types";
import { AlertCircle, Check, ChevronDown, ChevronUp, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { ArtifactIndexChip } from "./artifact-index";
import { gateProblemsFromError, submitRequirementGate } from "./api";
import { DOCS_COPY } from "./copy";
import type { DocsCatalog } from "./model";
import {
  filterPendingDecisions,
  pendingFilterCounts,
  type PendingDecision,
  type PendingDecisionJump,
  type PendingGateDecision,
  type PendingKindFilter,
  type PendingKnowledgeDecision,
  type PendingOqDecision,
  type PendingWaitFilter,
} from "./pending-model";
import { buildPendingDecisionThreads, type ArtifactIndexEntry } from "./search-model";
import { formatG3RiskNote } from "./spec-workspace-model";
import { ActionToast, PendingDecisionCard as GuidanceDecisionOverview } from "./guidance";
import { humanizeRuleLabel } from "./guidance-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(
    target.closest(
      "[contenteditable='true'], [role='textbox'], [data-global-search-dialog]",
    ),
  );
}

function waitingLabel(minutes: number): string {
  return DOCS_COPY.pending.waitLabel(minutes);
}

function ExpandToggle({
  expanded,
  onToggleExpand,
}: {
  expanded: boolean;
  onToggleExpand?: () => void;
}) {
  if (!onToggleExpand) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      data-pending-toggle
      aria-expanded={expanded}
      aria-label={
        expanded ? DOCS_COPY.pending.collapseDetails : DOCS_COPY.pending.expandDetails
      }
      onClick={(event) => {
        event.stopPropagation();
        onToggleExpand();
      }}
      className={cn("shrink-0", focusRing())}
    >
      {expanded ? (
        <ChevronUp aria-hidden="true" />
      ) : (
        <ChevronDown aria-hidden="true" />
      )}
    </Button>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof record.status === "number") return record.status;
  if (typeof record.response?.status === "number") return record.response.status;
  return null;
}

function isForbidden(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 401 || status === 403;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("button, a, input, textarea, select, label, form"));
}

type ResearchDecisionKind = "knowledge" | "oq";

interface CardContextProps {
  wsId: string;
  projectId: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  variant?: "full" | "inline";
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onHandled?: (key: string) => void;
  onJump?: (jump: PendingDecisionJump) => void;
  onOpenRequirement?: (requirementId: string) => void;
  onOpenKnowledge?: (categoryKey: string | null) => void;
  onOpenEntry?: (kind: ResearchDecisionKind, entryId: string) => void;
  onOpenResearch?: (
    kind: ResearchDecisionKind,
    entryId: string,
    categoryKey: string | null,
  ) => void;
  onPrecheckBlocked?: (key: string, problems: readonly string[]) => void;
  registerAction?: (key: string, action: () => Promise<boolean>) => void;
  unregisterAction?: (key: string) => void;
}

interface CardViewProps {
  expanded?: boolean;
  onToggleExpand?: () => void;
  selected?: boolean;
  onSelect?: () => void;
}

function usePrimaryActionRegistration(
  key: string,
  action: () => Promise<boolean>,
  ctx: Pick<CardContextProps, "registerAction" | "unregisterAction">,
) {
  const actionRef = useRef(action);
  actionRef.current = action;
  const register = ctx.registerAction;
  const unregister = ctx.unregisterAction;
  useEffect(() => {
    if (!register) return;
    register(key, () => actionRef.current());
    return () => unregister?.(key);
  }, [key, register, unregister]);
}

interface JumpButtonProps {
  jump: PendingDecisionJump | null;
  onJump?: (jump: PendingDecisionJump) => void;
}

function JumpButton({ jump, onJump }: JumpButtonProps) {
  if (!jump || !onJump) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-pending-jump
      data-pending-jump-target={jump.ref.docId ?? jump.locateId}
      onClick={(event) => {
        event.stopPropagation();
        onJump(jump);
      }}
    >
      {jump.label}
    </Button>
  );
}

function PendingGateCard({
  decision,
  ...props
}: CardContextProps & CardViewProps & { decision: PendingGateDecision }) {
  const {
    expanded = true,
    onToggleExpand,
    selected,
    onSelect,
    registerAction,
    unregisterAction,
    ...ctx
  } = props;
  const updateIssue = useUpdateIssue();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<{ message: string; problems: string[] } | null>(null);

  const requirement =
    ctx.requirements.find((row) => row.id.toUpperCase() === decision.requirementId.toUpperCase()) ??
    null;
  const issueId = requirement?.issueId ?? requirement?.id ?? null;
  const gateCode = decision.gateId.replace("gate_", "G");
  const approveLabel =
    decision.gateId === "gate_3" && decision.risks.length > 0
      ? DOCS_COPY.inlineArtifact.g3WithRisks(decision.risks.length)
      : DOCS_COPY.inlineArtifact.approveGate(gateCode);
  const relatedLabel = decision.relatedDoc?.category?.trim() || null;
  const decisionSections = [
    {
      label: DOCS_COPY.guidance.review.sections[0],
      body: `${decision.gateTitle}（${decision.gateShortLabel}，需求 ${decision.requirementId} ${decision.requirementTitle}）`,
    },
    { label: DOCS_COPY.guidance.review.sections[1], body: DOCS_COPY.pending.gateNeedsHuman },
    {
      label: DOCS_COPY.guidance.review.sections[2],
      body: humanizeRuleLabel(decision.suggestion),
    },
    {
      label: DOCS_COPY.guidance.review.sections[3],
      body: `签认后记录你的姓名与时间，生成正式门禁记录并推进到下一步；AI 不能代签。`,
    },
  ];

  const sign = async (): Promise<boolean> => {
    if (busy || done) return false;
    if (!issueId) {
      setError({ message: DOCS_COPY.pending.actionFailed, problems: ["未找到对应需求的 Issue，无法提交门禁签认"] });
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const note =
        decision.gateId === "gate_3" && decision.risks.length > 0
          ? formatG3RiskNote(decision.risks)
          : undefined;
      await submitRequirementGate({
        issueId,
        gateId: decision.gateId,
        ...(note ? { note } : {}),
      });
      try {
        await updateIssue.mutateAsync({
          id: issueId,
          status: decision.gateId as IssueStatus,
          suppress_run: true,
        });
      } catch {
        // Custom workflows may not carry seeded gate columns; the gate comment is recorded.
      }
      setDone(true);
      ctx.onHandled?.(decision.key);
      ctx.onRefreshCatalog();
      ctx.onChanged();
      return true;
    } catch (signError) {
      const forbidden = isForbidden(signError);
      const problems = forbidden ? [] : gateProblemsFromError(signError);
      if (problems.length > 0) ctx.onPrecheckBlocked?.(decision.key, problems);
      setError({
        message: forbidden
          ? DOCS_COPY.inlineArtifact.gateForbidden
          : `${DOCS_COPY.inlineArtifact.gateFailed}${errorText(signError)}`,
        problems,
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  usePrimaryActionRegistration(decision.key, sign, { registerAction, unregisterAction });

  return (
    <article
      data-pending-decision="gate"
      data-pending-kind="gate"
      data-pending-key={decision.key}
      data-gate-todo={decision.gateId}
      data-gate-todo-requirement={decision.id}
      data-pending-variant={ctx.variant ?? "full"}
      data-pending-expanded={expanded ? "true" : "false"}
      data-pending-selected={selected ? "true" : undefined}
      data-pending-high-risk={decision.highRisk ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border p-3",
        done ? "border-primary/40 bg-primary/5" : "border-border bg-card",
        selected && "border-primary/60 bg-primary/5",
        selected && focusRing(),
      )}
    >
      <div
        data-pending-summary
        onClick={(event) => {
          if (isInteractiveTarget(event.target)) return;
          onSelect?.();
          onToggleExpand?.();
        }}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindGate}
        </Badge>
        <Badge variant="outline" className="shrink-0">
          {decision.gateShortLabel}
        </Badge>
        {decision.highRisk ? (
          <Badge
            variant="outline"
            data-pending-high-risk-badge
            title={decision.highRiskReason ?? undefined}
            className="shrink-0 border-warning/40 text-warning"
          >
            {DOCS_COPY.pending.highRiskBadge}
          </Badge>
        ) : null}
        <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
          {decision.requirementId} {decision.requirementTitle}
        </span>
        {decision.wait ? (
          <span
            data-pending-wait={decision.wait.bucket}
            className="shrink-0 text-caption text-muted-foreground"
          >
            {waitingLabel(decision.wait.minutes)}
          </span>
        ) : null}
        <Button
          type="button"
          size="xs"
          data-pending-action="sign-gate"
          data-pending-id={decision.id}
          disabled={busy || done}
          onClick={(event) => {
            event.stopPropagation();
            void sign();
          }}
        >
          {busy ? (
            <LoaderCircle
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : null}
          {busy ? DOCS_COPY.inlineArtifact.approving : approveLabel}
        </Button>
        <ExpandToggle expanded={expanded} onToggleExpand={onToggleExpand} />
      </div>

      {expanded ? (
        <div data-pending-details className="grid min-w-0 gap-2.5">
          {decision.highRisk && decision.highRiskReason ? (
            <p
              data-pending-high-risk-reason
              className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-caption text-foreground"
            >
              {DOCS_COPY.pending.highRiskDisableReason(decision.highRiskReason)}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {relatedLabel ? (
              <Badge variant="outline" className="shrink-0">
                {relatedLabel}
              </Badge>
            ) : null}
            <span className="min-w-0 break-words text-caption text-muted-foreground">
              {decision.gateTitle}
            </span>
          </div>

          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
            <span>
              {DOCS_COPY.pendingGateMeta(decision.status, decision.gateTitle)}
            </span>
            {decision.relatedDoc ? (
              <span className="break-words">{`关联产物：${decision.relatedDoc.docTitle}`}</span>
            ) : null}
          </div>

          {decision.risks.length > 0 ? (
            <div
              data-pending-risks={decision.risks.length}
              className="grid gap-0.5 rounded-lg border bg-background p-2 text-caption"
            >
              <p className="font-medium text-foreground">
                {DOCS_COPY.inlineArtifact.softRiskList(decision.risks.length)}
              </p>
              <ul className="list-disc pl-4 text-muted-foreground">
                {decision.risks.map((risk) => (
                  <li key={risk} className="break-words">
                    {humanizeRuleLabel(risk)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <GuidanceDecisionOverview sections={decisionSections} markSuggestion />

          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="text-caption text-muted-foreground">{DOCS_COPY.pending.gateNeedsHuman}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              <JumpButton jump={decision.jump} onJump={ctx.onJump} />
              {ctx.onOpenRequirement ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-pending-open="gate"
                  onClick={(event) => {
                    event.stopPropagation();
                    ctx.onOpenRequirement?.(decision.requirementId);
                  }}
                >
                  {DOCS_COPY.pending.gateOpenRequirement}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {done ? (
        <p data-pending-done={decision.key} className="text-caption text-primary">
          <Check className="mr-1 inline size-3.5" aria-hidden="true" />
          {DOCS_COPY.pending.gateDone(gateCode)}
        </p>
      ) : null}

      {error ? (
        <div
          role="alert"
          data-pending-error={decision.key}
          className="grid gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
        >
          <p className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{error.message}</span>
          </p>
          {error.problems.length > 0 ? (
            <ul data-pending-problems className="list-disc pl-4">
              {error.problems.map((problem) => (
                <li key={problem} className="break-words">
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <ActionToast
          tone="error"
          message={DOCS_COPY.guidance.toast.failed}
          next={DOCS_COPY.guidance.toast.retry}
          onNext={() => void sign()}
        />
      ) : null}
    </article>
  );
}

function PendingKnowledgeCard({
  decision,
  ...props
}: CardContextProps & CardViewProps & { decision: PendingKnowledgeDecision }) {
  const {
    expanded = true,
    onToggleExpand,
    selected,
    onSelect,
    registerAction,
    unregisterAction,
    ...ctx
  } = props;
  const entry = decision.entry;
  const knowledgeSections = [
    {
      label: DOCS_COPY.guidance.review.sections[0],
      body: `${entry.id} ${entry.title}（${decision.categoryTitle || "业务知识"}）`,
    },
    {
      label: DOCS_COPY.guidance.review.sections[1],
      body: "这条知识待你确认是否采纳，AI 不会替你拍板。",
    },
    {
      label: DOCS_COPY.guidance.review.sections[2],
      body: humanizeRuleLabel(decision.suggestion),
    },
    {
      label: DOCS_COPY.guidance.review.sections[3],
      body: "打开调研工作台核对该条目，处理后回到「等我确认」核对结果。",
    },
  ];
  const openResearch = (): Promise<boolean> => {
    if (!ctx.onOpenResearch) return Promise.resolve(false);
    ctx.onOpenResearch("knowledge", entry.id, decision.categoryKey);
    return Promise.resolve(true);
  };
  usePrimaryActionRegistration(decision.key, openResearch, { registerAction, unregisterAction });

  return (
    <article
      data-pending-decision="knowledge"
      data-pending-kind="knowledge"
      data-pending-key={decision.key}
      data-pending-knowledge={entry.id}
      data-pending-variant={ctx.variant ?? "full"}
      data-pending-expanded={expanded ? "true" : "false"}
      data-pending-selected={selected ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border bg-card p-3",
        selected && "border-primary/60 bg-primary/5",
        selected && focusRing(),
      )}
    >
      <div
        data-pending-summary
        onClick={(event) => {
          if (isInteractiveTarget(event.target)) return;
          onSelect?.();
          onToggleExpand?.();
        }}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindKnowledge}
        </Badge>
        <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
          <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
          {entry.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {entry.status || "待确认"}
        </Badge>
        {decision.wait ? (
          <span
            data-pending-wait={decision.wait.bucket}
            className="shrink-0 text-caption text-muted-foreground"
          >
            {waitingLabel(decision.wait.minutes)}
          </span>
        ) : null}
        <Button
          type="button"
          size="xs"
          data-pending-action="open-research"
          data-pending-id={entry.id}
          onClick={(event) => {
            event.stopPropagation();
            void openResearch();
          }}
        >
          {DOCS_COPY.pending.openResearch}
        </Button>
        <ExpandToggle expanded={expanded} onToggleExpand={onToggleExpand} />
      </div>

      {expanded ? (
        <div data-pending-details className="grid min-w-0 gap-2.5">
          <p className="break-words text-caption text-muted-foreground">
            {DOCS_COPY.pending.sourceLabel(decision.source)}
          </p>
          {entry.content ? (
            <p className="whitespace-pre-wrap break-words rounded-lg border bg-background p-2.5 text-caption text-muted-foreground">
              {entry.content}
            </p>
          ) : null}
          {decision.relatedRequirements.length > 0 ? (
            <p className="break-words text-caption text-muted-foreground">
              {DOCS_COPY.pending.relatedLabel(decision.relatedRequirements)}
            </p>
          ) : null}

          <GuidanceDecisionOverview sections={knowledgeSections} markSuggestion />

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {ctx.onOpenEntry || ctx.onOpenKnowledge ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-pending-open="knowledge"
                onClick={(event) => {
                  event.stopPropagation();
                  if (ctx.onOpenEntry) ctx.onOpenEntry("knowledge", entry.id);
                  else ctx.onOpenKnowledge?.(decision.categoryKey);
                }}
              >
                {DOCS_COPY.pending.openKnowledgeEntry}
              </Button>
            ) : null}
            <JumpButton jump={decision.jump} onJump={ctx.onJump} />
          </div>
        </div>
      ) : null}
    </article>
  );
}

function PendingOqCard({
  decision,
  ...props
}: CardContextProps & CardViewProps & { decision: PendingOqDecision }) {
  const {
    expanded = true,
    onToggleExpand,
    selected,
    onSelect,
    registerAction,
    unregisterAction,
    ...ctx
  } = props;
  const entry = decision.entry;
  const oqSections = [
    {
      label: DOCS_COPY.guidance.review.sections[0],
      body: `${entry.id} ${entry.title}（${DOCS_COPY.pending.kindOq}）`,
    },
    {
      label: DOCS_COPY.guidance.review.sections[1],
      body: "这个问题还没有结论，需要你与业务确认后给出答案，AI 不会代你决定。",
    },
    {
      label: DOCS_COPY.guidance.review.sections[2],
      body: humanizeRuleLabel(decision.suggestion),
    },
    {
      label: DOCS_COPY.guidance.review.sections[3],
      body: "打开调研工作台补充答案或结论，处理后回到「等我确认」核对是否已消除。",
    },
  ];
  const openResearch = (): Promise<boolean> => {
    if (!ctx.onOpenResearch) return Promise.resolve(false);
    ctx.onOpenResearch("oq", entry.id, decision.categoryKey);
    return Promise.resolve(true);
  };
  usePrimaryActionRegistration(decision.key, openResearch, { registerAction, unregisterAction });

  return (
    <article
      data-pending-decision="oq"
      data-pending-kind="oq"
      data-pending-key={decision.key}
      data-unresolved-oq={entry.id}
      data-pending-variant={ctx.variant ?? "full"}
      data-pending-expanded={expanded ? "true" : "false"}
      data-pending-selected={selected ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border bg-card p-3",
        selected && "border-primary/60 bg-primary/5",
        selected && focusRing(),
      )}
    >
      <div
        data-pending-summary
        onClick={(event) => {
          if (isInteractiveTarget(event.target)) return;
          onSelect?.();
          onToggleExpand?.();
        }}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindOq}
        </Badge>
        <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
          <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
          {entry.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {entry.status || "待确认"}
        </Badge>
        {decision.wait ? (
          <span
            data-pending-wait={decision.wait.bucket}
            className="shrink-0 text-caption text-muted-foreground"
          >
            {waitingLabel(decision.wait.minutes)}
          </span>
        ) : null}
        <Button
          type="button"
          size="xs"
          data-pending-action="open-research"
          data-pending-id={entry.id}
          onClick={(event) => {
            event.stopPropagation();
            void openResearch();
          }}
        >
          {DOCS_COPY.pending.openResearch}
        </Button>
        <ExpandToggle expanded={expanded} onToggleExpand={onToggleExpand} />
      </div>

      {expanded ? (
        <div data-pending-details className="grid min-w-0 gap-2.5">
          <p className="break-words text-caption text-muted-foreground">
            {entry.status || "待确认"} · {DOCS_COPY.pending.sourceLabel(decision.source)}
          </p>
          {entry.content ? (
            <p className="whitespace-pre-wrap break-words rounded-lg border bg-background p-2.5 text-caption text-muted-foreground">
              {entry.content}
            </p>
          ) : null}
          {decision.relatedRequirements.length > 0 ? (
            <p className="break-words text-caption text-muted-foreground">
              {DOCS_COPY.pending.relatedLabel(decision.relatedRequirements)}
              {decision.relatedRequirementTitle ? `（${decision.relatedRequirementTitle}）` : ""}
            </p>
          ) : null}

          <GuidanceDecisionOverview sections={oqSections} markSuggestion />

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {ctx.onOpenEntry || ctx.onOpenKnowledge ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-pending-open="oq"
                onClick={(event) => {
                  event.stopPropagation();
                  if (ctx.onOpenEntry) ctx.onOpenEntry("oq", entry.id);
                  else ctx.onOpenKnowledge?.(decision.categoryKey);
                }}
              >
                {DOCS_COPY.pending.openOqEntry}
              </Button>
            ) : null}
            <JumpButton jump={decision.jump} onJump={ctx.onJump} />
          </div>
        </div>
      ) : null}
    </article>
  );
}

export function PendingDecisionCard({
  decision,
  ...ctx
}: CardContextProps & CardViewProps & { decision: PendingDecision }) {
  if (decision.kind === "gate") return <PendingGateCard decision={decision} {...ctx} />;
  if (decision.kind === "knowledge") return <PendingKnowledgeCard decision={decision} {...ctx} />;
  return <PendingOqCard decision={decision} {...ctx} />;
}

const PENDING_KIND_FILTERS: readonly PendingKindFilter[] = [
  "all",
  "gate",
  "knowledge",
  "oq",
];
const PENDING_WAIT_FILTERS: readonly PendingWaitFilter[] = [
  "all",
  "under1h",
  "1to24h",
  "over24h",
];

const PENDING_KIND_LABELS: Readonly<Record<PendingKindFilter, string>> = {
  all: DOCS_COPY.pending.filterAll,
  gate: DOCS_COPY.pending.kindFilters.gate,
  knowledge: DOCS_COPY.pending.kindFilters.knowledge,
  oq: DOCS_COPY.pending.kindFilters.oq,
};

const PENDING_WAIT_LABELS: Readonly<Record<PendingWaitFilter, string>> = {
  all: DOCS_COPY.pending.filterAll,
  under1h: DOCS_COPY.pending.waitFilters.under1h,
  "1to24h": DOCS_COPY.pending.waitFilters["1to24h"],
  over24h: DOCS_COPY.pending.waitFilters.over24h,
};

type PendingBoardContext = Omit<
  CardContextProps,
  "variant" | "registerAction" | "unregisterAction"
>;

export interface PendingDecisionBoardProps extends PendingBoardContext {
  decisions: readonly PendingDecision[];
  artifactIndex: readonly ArtifactIndexEntry[];
  onOpenArtifact: (entry: ArtifactIndexEntry) => void;
}

export function PendingDecisionBoard({
  decisions,
  artifactIndex,
  onOpenArtifact,
  ...ctx
}: PendingDecisionBoardProps) {
  const [kindFilter, setKindFilter] = useState<PendingKindFilter>("all");
  const [waitFilter, setWaitFilter] = useState<PendingWaitFilter>("all");
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const actionRegistry = useRef(new Map<string, () => Promise<boolean>>());

  const registerAction = useCallback((key: string, action: () => Promise<boolean>) => {
    actionRegistry.current.set(key, action);
  }, []);
  const unregisterAction = useCallback((key: string) => {
    actionRegistry.current.delete(key);
  }, []);

  const filter = useMemo(
    () => ({ kind: kindFilter, wait: waitFilter }),
    [kindFilter, waitFilter],
  );
  const counts = useMemo(() => pendingFilterCounts(decisions, filter), [decisions, filter]);
  const visible = useMemo(() => filterPendingDecisions(decisions, filter), [decisions, filter]);
  const visibleThreads = useMemo(
    () => buildPendingDecisionThreads(visible, artifactIndex),
    [visible, artifactIndex],
  );
  const orderedVisible = useMemo(
    () => visibleThreads.flatMap((thread) => thread.decisions),
    [visibleThreads],
  );

  const visibleKeySignature = orderedVisible.map((decision) => decision.key).join("|");

  useEffect(() => {
    const keys = new Set(visibleKeySignature ? visibleKeySignature.split("|") : []);
    setSelectedKey((current) => (current && keys.has(current) ? current : null));
    setExpandedKeys((current) => {
      const next = new Set([...current].filter((key) => keys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [visibleKeySignature]);

  const orderedKeys = orderedVisible.map((decision) => decision.key);
  const orderedKeysRef = useRef(orderedKeys);
  orderedKeysRef.current = orderedKeys;
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  const expandedKeysRef = useRef(expandedKeys);
  expandedKeysRef.current = expandedKeys;

  useEffect(() => {
    if (!selectedKey) return;
    const escaped = selectedKey.replace(/"/g, '\\"');
    const element = document.querySelector(
      `[data-pending-key="${escaped}"]`,
    ) as HTMLElement | null;
    if (element && typeof element.focus === "function") {
      element.focus({ preventScroll: true });
    }
  }, [selectedKey]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector("[data-global-search-dialog]")) return;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        const keys = orderedKeysRef.current;
        if (keys.length === 0) return;
        event.preventDefault();
        setSelectedKey((current) => {
          const index = current ? keys.indexOf(current) : -1;
          if (index < 0) return key === "j" ? keys[0]! : keys[keys.length - 1]!;
          const nextIndex =
            key === "j" ? (index + 1) % keys.length : (index - 1 + keys.length) % keys.length;
          return keys[nextIndex]!;
        });
        return;
      }
      if (event.key === "Enter") {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest("button, a, input, textarea, select, [role='button']")) return;
        const current = selectedKeyRef.current;
        if (!current) return;
        event.preventDefault();
        if (!expandedKeysRef.current.has(current)) {
          setExpandedKeys((previous) => new Set(previous).add(current));
        } else {
          void actionRegistry.current.get(current)?.();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const toggleExpanded = useCallback((key: string) => {
    setExpandedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const highRiskGateCount = decisions.filter(
    (decision) => decision.kind === "gate" && decision.highRisk,
  ).length;
  const gateBatchReason =
    highRiskGateCount > 0
      ? DOCS_COPY.pending.batchGateReasonHighRisk(highRiskGateCount)
      : DOCS_COPY.pending.batchGateReasonManual;

  return (
    <section data-pending-board className="grid gap-3">
      <div data-pending-toolbar className="grid gap-2 rounded-xl border bg-background p-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-caption text-muted-foreground">
            {DOCS_COPY.pending.keyboardHint}
          </span>
          <span
            data-pending-count
            className="ml-auto text-caption text-muted-foreground"
          >
            {DOCS_COPY.shell.pendingCountLabel(orderedVisible.length)}
          </span>
        </div>
        <div
          role="group"
          aria-label={DOCS_COPY.pending.filterKindLabel}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.pending.filterKindLabel}
          </span>
          {PENDING_KIND_FILTERS.map((entry) => {
            const active = kindFilter === entry;
            return (
              <button
                key={entry}
                type="button"
                data-pending-kind-filter={entry}
                aria-pressed={active}
                onClick={() => setKindFilter(entry)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                  "hover:bg-muted/40",
                  focusRing(),
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "border-transparent bg-background text-muted-foreground",
                )}
              >
                {PENDING_KIND_LABELS[entry]}
                <span data-pending-filter-count className="tabular-nums">
                  {counts.kinds[entry]}
                </span>
              </button>
            );
          })}
        </div>
        <div
          role="group"
          aria-label={DOCS_COPY.pending.filterWaitLabel}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.pending.filterWaitLabel}
          </span>
          {PENDING_WAIT_FILTERS.map((entry) => {
            const active = waitFilter === entry;
            return (
              <button
                key={entry}
                type="button"
                data-pending-wait-filter={entry}
                aria-pressed={active}
                onClick={() => setWaitFilter(entry)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                  "hover:bg-muted/40",
                  focusRing(),
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "border-transparent bg-background text-muted-foreground",
                )}
              >
                {PENDING_WAIT_LABELS[entry]}
                <span data-pending-filter-count className="tabular-nums">
                  {counts.waits[entry]}
                </span>
              </button>
            );
          })}
        </div>
        <div
          data-pending-batch
          className="grid gap-1.5 rounded-lg border border-dashed bg-background p-2"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-caption font-medium text-foreground">
              {DOCS_COPY.pending.batchLabel}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pending-batch-gate
              disabled
              aria-disabled="true"
              title={gateBatchReason}
              className={cn("shrink-0", focusRing())}
            >
              {DOCS_COPY.pending.batchGateDisabled}
            </Button>
          </div>
          <p
            data-pending-batch-gate-reason
            className="break-words text-caption text-muted-foreground"
          >
            {gateBatchReason}
          </p>
          <p data-pending-batch-hint className="break-words text-caption text-muted-foreground">
            {DOCS_COPY.pending.batchReadOnlyHint}
          </p>
        </div>
      </div>

      {orderedVisible.length === 0 ? (
        <div
          data-pending-filter-empty
          className="grid justify-items-center gap-2 rounded-xl border border-dashed p-6 text-center"
        >
          <p className="text-label font-medium text-foreground">
            {DOCS_COPY.pending.filterEmpty}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-pending-filter-reset
            onClick={() => {
              setKindFilter("all");
              setWaitFilter("all");
            }}
          >
            {DOCS_COPY.pending.filterReset}
          </Button>
        </div>
      ) : (
        <section aria-label={DOCS_COPY.shell.pendingTitle} className="grid gap-3">
          {visibleThreads.map((thread) => (
            <section
              key={thread.key}
              data-pending-thread={thread.key}
              aria-label={`${DOCS_COPY.shell.indexThreadLabel} ${thread.title}`}
              className="grid gap-2 rounded-xl border bg-background p-3"
            >
              <div className="min-w-0">
                <p className="break-words text-label font-semibold text-foreground">
                  {thread.title}
                </p>
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.shell.pendingCountLabel(thread.decisions.length)}
                </p>
              </div>
              {thread.artifacts.length > 0 ? (
                <ul
                  aria-label={DOCS_COPY.shell.indexPendingArtifactsLabel}
                  data-mixed-thread-artifacts
                  className="grid gap-1.5 sm:grid-cols-2"
                >
                  {thread.artifacts.map((entry) => (
                    <ArtifactIndexChip
                      key={entry.key}
                      entry={entry}
                      onOpen={onOpenArtifact}
                    />
                  ))}
                </ul>
              ) : null}
              <div data-pending-list data-pending-density="compact" className="grid gap-1.5">
                {thread.decisions.map((decision) => (
                  <PendingDecisionCard
                    key={decision.key}
                    decision={decision}
                    {...ctx}
                    registerAction={registerAction}
                    unregisterAction={unregisterAction}
                    expanded={expandedKeys.has(decision.key)}
                    onToggleExpand={() => toggleExpanded(decision.key)}
                    selected={selectedKey === decision.key}
                    onSelect={() => setSelectedKey(decision.key)}
                  />
                ))}
              </div>
            </section>
          ))}
        </section>
      )}
    </section>
  );
}

export interface PendingDecisionListProps extends Omit<CardContextProps, "variant"> {
  decisions: readonly PendingDecision[];
  density?: "comfortable" | "compact";
}

export function PendingDecisionList({
  decisions,
  density = "compact",
  ...ctx
}: PendingDecisionListProps) {
  return (
    <div
      data-pending-list
      data-pending-density={density}
      className={cn("grid gap-2.5", density === "compact" ? "gap-1.5" : undefined)}
    >
      {decisions.map((decision) => (
        <PendingDecisionCard key={decision.key} decision={decision} {...ctx} />
      ))}
    </div>
  );
}

/** Inline cards placed inside the conversation stream beside related artifacts. */
export function InlinePendingDecisions({
  decisions,
  ...ctx
}: Omit<CardContextProps, "variant"> & { decisions: readonly PendingDecision[] }) {
  if (decisions.length === 0) return null;
  return (
    <div
      data-inline-pending-decisions
      aria-label="待你拍板的关联事项"
      className="ml-9 grid gap-2"
    >
      {decisions.map((decision) => (
        <PendingDecisionCard
          key={decision.key}
          decision={decision}
          {...ctx}
          variant="inline"
        />
      ))}
    </div>
  );
}
