import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { CoverageRefinementCounts } from "./coverage-model";
import {
  formatOverviewActivityTime,
  formatResearchOverviewUpdatedAt,
  type OverviewActivityItem,
  type OverviewTodoItem,
  type ResearchOverviewModel,
} from "./overview-model";
import type { ResearchZoneId } from "./zones";
import { MaterialRefinementNotice } from "./material-extraction-status";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

function refinementDetail(counts: CoverageRefinementCounts): string {
  const labels = RESEARCH_COPY.overviewPage.coverageRefinementLabels;
  const entries: readonly (readonly [string, number])[] = [
    [labels.parsing, counts.parsing],
    [labels.parseFailed, counts.parseFailed],
    [labels.unextracted, counts.unextracted],
    [labels.extracting, counts.extracting],
    [labels.extractionFailed, counts.extractionFailed],
    [labels.notExtractable, counts.notExtractable],
  ];
  return entries
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} ${count}`)
    .join(" · ");
}

const statCardClass =
  "flex min-w-0 flex-col items-start gap-1 rounded-xl border border-surface-border bg-background p-3 text-left transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40";
const flowStepClass =
  "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-surface-border bg-background px-2.5 py-1.5 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40";
const linkButtonClass = cn(
  "rounded px-0.5 text-caption text-primary underline-offset-2 hover:underline",
  focusRing,
);
const actionButtonClass = cn(
  "shrink-0 rounded-md border border-surface-border bg-background px-2 py-1 text-caption text-foreground transition-colors duration-150 motion-reduce:transition-none hover:border-primary/50",
  focusRing,
);

export interface ResearchOverviewZoneOptions {
  /** Pre-set the knowledge canvas filter (pending review / conflicts). */
  filter?: "pending" | "conflict";
  /** Open a knowledge-area view (`review` = the AI review queue). */
  knowledgeView?: "review";
  /** Pre-set the materials parse-state filter (e.g. "failed"). */
  materialStatus?: "all" | "failed" | "parsing" | "importing" | "ready";
  /** Focus one material (`MAT-NNN`) in the materials list. */
  material?: string;
  /** Highlight one paragraph anchor (`p-NN`) of the focused material. */
  anchor?: string;
  /** Enter the gaps zone in the outline view. */
  gapView?: "outline";
  /** Focus one gap section after entering the gaps zone. */
  gapSection?: "missing" | "conflict" | "customer";
}

export interface ResearchOverviewProps {
  projectName: string;
  model: ResearchOverviewModel;
  onSelectZone: (zone: ResearchZoneId, options?: ResearchOverviewZoneOptions) => void;
  onAddMaterial: (trigger?: HTMLElement | null) => void;
  /** Display name of the project lead; `null` when unknown. */
  projectLeadName?: string | null;
  /** Empty-state outline hand-off (ensures the knowledge base then opens the outline view). */
  onStartWithOutline?: () => void;
  /** Empty-state docs workbench hand-off. */
  onOpenDocsWorkbench?: () => void;
  /** Inject the current time for deterministic tests. */
  now?: Date;
}

/**
 * Project overview: header actions, the three-layer flow bar, four stat cards
 * (coverage with 7 outline groups, pending, knowledge states, requirement
 * states), the pending todo list and the recent activity feed.
 */
export function ResearchOverview({
  projectName,
  model,
  onSelectZone,
  onAddMaterial,
  projectLeadName,
  onStartWithOutline,
  onOpenDocsWorkbench,
  now: nowProp,
}: ResearchOverviewProps) {
  const copy = RESEARCH_COPY.overviewPage;
  const now = nowProp ?? new Date();

  if (model.empty) {
    return (
      <section
        aria-label={copy.regionLabel}
        data-research-overview
        data-overview-empty
        className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto pr-0.5"
      >
        <div className="grid min-w-0 gap-4 rounded-xl border border-surface-border bg-background p-4">
          <div className="grid min-w-0 gap-1 text-center">
            <h2 className="font-heading text-title-sm font-semibold text-foreground">
              {copy.emptyTitle}
            </h2>
            <p className="mx-auto max-w-2xl text-caption text-muted-foreground">
              {copy.emptyHint}
            </p>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              data-empty-path="import"
              aria-label={copy.emptyPathImportTitle}
              onClick={(event) => onAddMaterial(event.currentTarget)}
              className={cn(
                "flex min-w-0 flex-col items-start gap-1.5 rounded-xl border border-surface-border bg-background p-3 text-left transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40",
                focusRing,
              )}
            >
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-caption text-primary">
                {copy.emptyPathImportChip}
              </span>
              <span className="text-label font-semibold text-foreground">
                {copy.emptyPathImportTitle}
              </span>
              <span className="text-caption text-muted-foreground">{copy.emptyPathImportHint}</span>
            </button>
            <button
              type="button"
              data-empty-path="outline"
              aria-label={copy.emptyPathOutlineTitle}
              onClick={() => {
                if (onStartWithOutline) onStartWithOutline();
                else onSelectZone("gaps", { gapView: "outline" });
              }}
              className={cn(
                "flex min-w-0 flex-col items-start gap-1.5 rounded-xl border border-surface-border bg-background p-3 text-left transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40",
                focusRing,
              )}
            >
              <span className="rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground">
                {copy.emptyPathOutlineChip}
              </span>
              <span className="text-label font-semibold text-foreground">
                {copy.emptyPathOutlineTitle}
              </span>
              <span className="text-caption text-muted-foreground">
                {copy.emptyPathOutlineHint}
              </span>
            </button>
          </div>
          <div
            data-empty-callout
            className="grid min-w-0 gap-1 rounded-lg border border-surface-border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
          >
            <p>{copy.emptyCalloutProject}</p>
            <p>
              {copy.emptyCalloutDocsPrefix}
              <button
                type="button"
                data-empty-docs-link
                onClick={() => onOpenDocsWorkbench?.()}
                className={linkButtonClass}
              >
                {copy.emptyCalloutDocsLink}
              </button>
              {copy.emptyCalloutDocsSuffix}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const coverage = model.coverage;
  const outline = model.outline ?? coverage.outline;
  const coverageDegraded = coverage.state !== "complete";
  const leadName = projectLeadName?.trim() || copy.leadFallback;
  const lastUpdated = formatResearchOverviewUpdatedAt(model.lastUpdatedAt, now) ?? copy.lastUpdatedEmpty;

  let coverageValue: string;
  let coverageReason: string;
  let coverageBarPercent = 0;
  if (coverage.state === "complete") {
    coverageValue = copy.coverageValue(outline.percent);
    coverageReason = copy.coverageReasonComplete(
      coverage.coveredCategories,
      coverage.categoryCount,
      outline.covered,
      outline.total,
    );
    coverageBarPercent = 100;
  } else if (coverage.state === "partial") {
    coverageValue = copy.coverageValue(outline.percent);
    coverageReason = copy.coverageReasonPartial({
      covered: coverage.coveredCategories,
      total: coverage.categoryCount,
      pendingReview: coverage.pendingReviewCategories,
      outlineMissing: outline.missing,
    });
    coverageBarPercent = outline.percent;
  } else if (coverage.state === "pending") {
    coverageValue = copy.coveragePending;
    coverageReason = copy.coverageReasonPending({
      blocking: coverage.refinement.blocking,
      detail: refinementDetail(coverage.refinement),
      covered: coverage.coveredCategories,
      total: coverage.categoryCount,
    });
    coverageBarPercent = 0;
  } else {
    coverageValue = copy.coverageEmptyValue;
    coverageReason = copy.coverageReasonEmpty;
    coverageBarPercent = 0;
  }

  const materialTodos = model.todos.filter(
    (todo): todo is Extract<OverviewTodoItem, { kind: "material" }> => todo.kind === "material",
  );
  const visibleMaterialTodos = materialTodos.slice(0, 3);

  const renderActivityItem = (item: OverviewActivityItem) => (
    <li
      key={item.id}
      data-activity-item
      data-activity-kind={item.kind}
      className="flex min-w-0 items-baseline gap-2 text-caption"
    >
      <time className="w-14 shrink-0 tabular-nums text-muted-foreground">
        {formatOverviewActivityTime(item.at, now) ?? ""}
      </time>
      <span className="min-w-0 break-words text-foreground">{copy.activityItem(item)}</span>
    </li>
  );

  return (
    <section
      aria-label={copy.regionLabel}
      data-research-overview
      className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto pr-0.5"
    >
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h2 className="font-heading text-title-sm font-semibold text-foreground">{copy.title}</h2>
          <p data-overview-subtitle className="min-w-0 break-words text-caption text-muted-foreground">
            <span>{copy.projectPrefix}</span>
            <span data-overview-project className="text-foreground">
              {projectName}
            </span>
            <span>{copy.metaSeparator}</span>
            <span>
              {copy.leadPrefix}
              <span data-overview-lead className="text-foreground">
                {leadName}
              </span>
            </span>
            <span>{copy.metaSeparator}</span>
            <span>
              {copy.updatedPrefix}
              <span
                data-overview-updated
                data-overview-last-updated
                className="tabular-nums text-foreground"
              >
                {lastUpdated}
              </span>
            </span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-overview-action="import"
            onClick={(event) => onAddMaterial(event.currentTarget)}
            className={actionButtonClass}
          >
            {copy.actionImport}
          </button>
          <button
            type="button"
            data-overview-action="review"
            onClick={() => onSelectZone("knowledge", { knowledgeView: "review" })}
            className={cn(actionButtonClass, "border-primary bg-primary text-primary-foreground")}
          >
            {copy.actionReview(model.pendingReviewCount)}
          </button>
        </div>
      </header>

      <div
        role="group"
        aria-label={copy.flowLabel}
        data-overview-flow
        className="flex min-w-0 flex-wrap items-center gap-1 sm:flex-nowrap sm:items-stretch"
      >
        <button
          type="button"
          data-flow-step="materials"
          onClick={() => onSelectZone("materials")}
          className={cn(flowStepClass, focusRing)}
        >
          <span className="min-w-0 truncate font-medium text-foreground">
            {copy.flowEvidenceLabel}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {copy.flowMaterialsValue(model.materialCount)}
          </span>
        </button>
        <span aria-hidden="true" className="shrink-0 text-caption text-muted-foreground">
          →
        </span>
        <button
          type="button"
          data-flow-step="knowledge"
          onClick={() => onSelectZone("knowledge")}
          className={cn(flowStepClass, focusRing)}
        >
          <span className="min-w-0 truncate font-medium text-foreground">
            {copy.flowKnowledgeLabel}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {copy.flowKnowledgeValue(model.knowledgeCount, model.confirmedKnowledgeCount)}
          </span>
        </button>
        <span aria-hidden="true" className="shrink-0 text-caption text-muted-foreground">
          →
        </span>
        <button
          type="button"
          data-flow-step="requirements"
          onClick={() => onSelectZone("requirements")}
          className={cn(flowStepClass, focusRing)}
        >
          <span className="min-w-0 truncate font-medium text-foreground">
            {copy.flowRequirementsLabel}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {copy.flowRequirementsValue(model.candidateCount, model.confirmedRequirementCount)}
          </span>
        </button>
      </div>
      <p data-overview-flow-hint className="text-caption text-muted-foreground">
        {copy.flowRelationHint}
      </p>

      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div
          data-overview-stat="coverage"
          data-coverage-state={coverage.state}
          data-coverage-degraded={coverageDegraded ? "true" : "false"}
          className={statCardClass}
        >
          <button
            type="button"
            data-overview-coverage-main
            onClick={() => onSelectZone("knowledge")}
            className={cn("flex min-w-0 flex-col items-start gap-1 text-left", focusRing)}
          >
            <span className="text-caption text-muted-foreground">{copy.coverageTitle}</span>
            <span
              data-overview-coverage-value
              className={cn(
                "text-title-sm font-semibold tabular-nums",
                coverageDegraded ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {coverageValue}
            </span>
            <span data-overview-coverage-caption className="text-caption text-muted-foreground">
              {copy.coverageCaption(outline.covered, outline.total)}
            </span>
            <span
              data-overview-coverage-reason
              data-overview-coverage-pending={coverage.state === "pending" ? "true" : undefined}
              className="text-caption text-muted-foreground"
            >
              {coverageReason}
            </span>
            <span
              role="presentation"
              className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <span
                data-overview-coverage-bar
                style={{ width: `${coverageBarPercent}%` }}
                className={cn(
                  "block h-full rounded-full",
                  coverageDegraded ? "bg-muted-foreground/40" : "bg-primary",
                )}
              />
            </span>
            <span data-overview-coverage-scope className="text-caption text-muted-foreground">
              {copy.coverageScope(coverage.categoryCoverage.map((item) => item.title))}
            </span>
            <span data-overview-coverage-category className="text-caption text-muted-foreground">
              {copy.coverageCategoryAux(coverage.coveredCategories, coverage.categoryCount)}
            </span>
            <span data-overview-coverage-full-rule className="text-caption text-muted-foreground">
              {copy.coverageFullRule}
            </span>
          </button>
          <div
            role="group"
            aria-label={copy.coverageGroupsLabel}
            className="mt-1 grid min-w-0 w-full gap-1"
          >
            {outline.groups.map((group) => (
              <button
                key={group.groupId}
                type="button"
                data-outline-group={group.groupId}
                onClick={() => onSelectZone("gaps", { gapView: "outline" })}
                className={cn(
                  "grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded px-0.5 text-left text-caption hover:bg-muted/40",
                  focusRing,
                )}
              >
                <span className="min-w-0 truncate text-foreground/80">{group.group}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {copy.coverageGroupProgress(group.covered, group.total)}
                </span>
                <span
                  role="presentation"
                  className="block h-1 w-12 overflow-hidden rounded-full bg-muted"
                >
                  <span
                    data-outline-group-bar
                    style={{ width: `${group.percent}%` }}
                    className="block h-full rounded-full bg-primary"
                  />
                </span>
              </button>
            ))}
          </div>
        </div>

        <div data-overview-stat="pending" className={statCardClass}>
          <button
            type="button"
            data-overview-pending-main
            onClick={() => onSelectZone("knowledge", { knowledgeView: "review" })}
            className={cn("flex min-w-0 flex-col items-start gap-1 text-left", focusRing)}
          >
            <span className="text-caption text-muted-foreground">{copy.pendingTitle}</span>
            <span
              data-overview-pending-total
              className="text-title-sm font-semibold tabular-nums text-foreground"
            >
              {model.pending.total}
            </span>
          </button>
          <div className="flex min-w-0 flex-wrap items-center gap-x-0.5 gap-y-0.5 text-caption text-muted-foreground">
            <button
              type="button"
              data-overview-pending-link="review"
              onClick={() => onSelectZone("knowledge", { knowledgeView: "review" })}
              className={linkButtonClass}
            >
              {copy.pendingCandidateLink(model.pending.candidateFacts)}
            </button>
            <span>{copy.pendingDot}</span>
            <button
              type="button"
              data-overview-pending-link="conflict"
              onClick={() => onSelectZone("knowledge", { filter: "conflict" })}
              className={linkButtonClass}
            >
              {copy.pendingConflictLink(model.pending.conflicts)}
            </button>
            <span>{copy.pendingDot}</span>
            <button
              type="button"
              data-overview-pending-link="customer"
              onClick={() => onSelectZone("gaps", { gapSection: "customer" })}
              className={linkButtonClass}
            >
              {copy.pendingCustomerLink(model.pending.customerConfirmations)}
            </button>
            <span>{copy.pendingDedupSuffix(model.pending.total)}</span>
          </div>
        </div>

        <button
          type="button"
          data-overview-stat="knowledge"
          onClick={() => onSelectZone("knowledge")}
          className={cn(statCardClass, focusRing)}
        >
          <span className="text-caption text-muted-foreground">{copy.knowledgeTitle}</span>
          <span
            data-overview-knowledge-total
            className="text-title-sm font-semibold tabular-nums text-foreground"
          >
            {model.knowledgeCount}
          </span>
          <span className="text-caption text-muted-foreground">
            {copy.knowledgeSummary(model.knowledgeStates)}
          </span>
        </button>

        <button
          type="button"
          data-overview-stat="requirements"
          onClick={() => onSelectZone("requirements")}
          className={cn(statCardClass, focusRing)}
        >
          <span className="text-caption text-muted-foreground">{copy.requirementsTitle}</span>
          <span
            data-overview-requirement-total
            className="text-title-sm font-semibold tabular-nums text-foreground"
          >
            {model.candidateCount}
          </span>
          <span className="text-caption text-muted-foreground">
            {copy.requirementsSummary(model.requirementStates)}
          </span>
        </button>
      </div>

      {model.refinement ? (
        <MaterialRefinementNotice
          variant="overview"
          summary={model.refinement}
          onGoMaterials={() => onSelectZone("materials")}
        />
      ) : null}

      <section
        aria-label={copy.todosTitle}
        data-overview-todos
        className="grid min-w-0 gap-2 rounded-xl border border-surface-border bg-background p-3"
      >
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-label font-semibold text-foreground">{copy.todosTitle}</h3>
          <span
            data-overview-todos-count
            className="rounded-full bg-muted px-1.5 py-0.5 text-caption tabular-nums text-muted-foreground"
          >
            {copy.todosCount(model.pending.total)}
          </span>
        </div>
        {model.todos.length === 0 ? (
          <p className="text-caption text-muted-foreground">{copy.todoEmpty}</p>
        ) : (
          <ul className="grid min-w-0 gap-1.5">
            {model.todos.map((todo) => {
              if (todo.kind === "review") {
                return (
                  <li
                    key="review"
                    data-overview-todo="review"
                    data-overview-todo-id="review"
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-border bg-background px-2.5 py-2"
                  >
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="min-w-0 break-words text-label font-medium text-foreground">
                        {copy.todoReviewTitle(todo.count)}
                      </span>
                      <span className="min-w-0 break-words text-caption text-muted-foreground">
                        {todo.materialNames.length > 0
                          ? copy.todoReviewSource(
                              todo.materialNames.map((name) => `《${name}》`).join("、"),
                            )
                          : copy.todoReviewFallbackMaterials}
                        {copy.todoReviewDot}
                        {todo.targetTitles.length > 0
                          ? copy.todoReviewTargets(
                              todo.targetTitles.map((title) => `「${title}」`).join("、"),
                            )
                          : copy.todoReviewFallbackTargets}
                      </span>
                    </div>
                    <button
                      type="button"
                      data-overview-todo-action
                      onClick={() => onSelectZone("knowledge", { knowledgeView: "review" })}
                      className={actionButtonClass}
                    >
                      {copy.todoActionReview}
                    </button>
                  </li>
                );
              }
              if (todo.kind === "conflict") {
                return (
                  <li
                    key={`conflict:${todo.id}`}
                    data-overview-todo="conflict"
                    data-overview-todo-id={todo.entryId}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-border bg-background px-2.5 py-2"
                  >
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="min-w-0 break-words text-label font-medium text-foreground">
                        {copy.todoConflictTitle(todo.entryTitle, todo.materialName)}
                      </span>
                      <span className="min-w-0 break-words text-caption text-muted-foreground">
                        {copy.todoConflictExisting(todo.existingSummary || copy.todoConflictFallback)}
                        {copy.todoConflictDot}
                        {copy.todoConflictIncoming(todo.incomingSummary || copy.todoConflictFallback)}
                      </span>
                    </div>
                    <button
                      type="button"
                      data-overview-todo-action
                      onClick={() => onSelectZone("knowledge", { filter: "conflict" })}
                      className={actionButtonClass}
                    >
                      {copy.todoActionConflict}
                    </button>
                  </li>
                );
              }
              if (todo.kind === "material") {
                if (!visibleMaterialTodos.includes(todo)) return null;
                return (
                  <li
                    key={`material:${todo.materialId}`}
                    data-overview-todo="material"
                    data-overview-todo-id={todo.materialId}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-border bg-background px-2.5 py-2"
                  >
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="min-w-0 break-words text-label font-medium text-foreground">
                        {copy.todoMaterialTitle(todo.materialName)}
                      </span>
                      <span className="min-w-0 break-words text-caption text-muted-foreground">
                        {todo.parseError || copy.todoMaterialFallbackError}
                      </span>
                    </div>
                    <button
                      type="button"
                      data-overview-todo-action
                      onClick={() =>
                        onSelectZone("materials", {
                          materialStatus: "failed",
                          material: todo.materialId,
                        })
                      }
                      className={actionButtonClass}
                    >
                      {copy.todoActionMaterial}
                    </button>
                  </li>
                );
              }
              return (
                <li
                  key="gaps"
                  data-overview-todo="gaps"
                  data-overview-todo-id="gaps"
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-border bg-background px-2.5 py-2"
                >
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <span className="min-w-0 break-words text-label font-medium text-foreground">
                      {copy.todoGapsTitle(todo.customerCount, todo.missingCount)}
                    </span>
                    <span className="min-w-0 break-words text-caption text-muted-foreground">
                      {copy.todoGapsHint}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-overview-todo-action
                    onClick={() => onSelectZone("gaps")}
                    className={actionButtonClass}
                  >
                    {copy.todoActionGaps}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {materialTodos.length > 3 ? (
          <button
            type="button"
            data-overview-todo-view-all
            onClick={() => onSelectZone("materials", { materialStatus: "failed" })}
            className={cn("self-start", linkButtonClass)}
          >
            {copy.todoViewAll}
          </button>
        ) : null}
      </section>

      <section
        aria-label={copy.activityTitle}
        data-overview-activity
        className="grid min-w-0 gap-2 rounded-xl border border-surface-border bg-background p-3"
      >
        <h3 className="text-label font-semibold text-foreground">{copy.activityTitle}</h3>
        {model.activity.length === 0 ? (
          <p className="text-caption text-muted-foreground">{copy.activityEmpty}</p>
        ) : (
          <ul className="grid min-w-0 gap-1.5">{model.activity.map(renderActivityItem)}</ul>
        )}
      </section>
    </section>
  );
}
