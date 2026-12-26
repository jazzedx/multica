import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { MaterialRefinementNotice } from "./material-extraction-status";
import { formatResearchUpdatedAt, type ResearchOverviewModel } from "./overview-model";
import { ResearchZoneEmpty } from "./research-placeholder";
import type { ResearchZoneId } from "./zones";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const statCardClass =
  "flex min-w-0 flex-col items-start gap-1 rounded-xl border border-surface-border bg-background p-3 text-left transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40";
const flowStepClass =
  "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-surface-border bg-background px-2.5 py-1.5 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40";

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
}

export interface ResearchOverviewProps {
  projectName: string;
  model: ResearchOverviewModel;
  onSelectZone: (zone: ResearchZoneId, options?: ResearchOverviewZoneOptions) => void;
  onAddMaterial: (trigger?: HTMLElement | null) => void;
}

/**
 * Project overview: the flow bar (资料 → 知识 → 需求 → 交付物), the four
 * counters and the latest update. Every item opens its zone.
 */
export function ResearchOverview({
  projectName,
  model,
  onSelectZone,
  onAddMaterial,
}: ResearchOverviewProps) {
  const copy = RESEARCH_COPY.overviewPage;
  const lastUpdated = formatResearchUpdatedAt(model.lastUpdatedAt) ?? copy.lastUpdatedEmpty;

  const header = (
    <header className="flex min-w-0 flex-wrap items-baseline justify-between gap-1.5">
      <h2 className="text-title-sm font-semibold text-foreground">{copy.title}</h2>
      <span data-overview-project className="min-w-0 truncate text-caption text-muted-foreground">
        {projectName}
      </span>
    </header>
  );

  if (model.empty) {
    return (
      <section
        aria-label={copy.regionLabel}
        data-research-overview
        data-overview-empty
        className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto pr-0.5"
      >
        {header}
        <ResearchZoneEmpty
          title={copy.emptyTitle}
          hint={copy.emptyHint}
          actionLabel={copy.emptyAddMaterial}
          onAction={() => onAddMaterial()}
          secondaryLabel={copy.emptyStartWithOutline}
          onSecondary={() => onSelectZone("gaps")}
        />
      </section>
    );
  }

  const flowSteps: {
    key: ResearchZoneId;
    label: string;
    value: string;
  }[] = [
    { key: "materials", label: copy.flowMaterials, value: String(model.readyMaterialCount ?? model.materialCount) },
    {
      key: "knowledge",
      label: copy.flowKnowledge,
      value: copy.knowledgeFlowValue(model.confirmedKnowledgeCount, model.knowledgeCount),
    },
    { key: "requirements", label: copy.flowRequirements, value: String(model.candidateCount) },
    {
      key: "deliverables",
      label: copy.flowDeliverables,
      value: String(model.deliverableCount),
    },
  ];

  return (
    <section
      aria-label={copy.regionLabel}
      data-research-overview
      className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto pr-0.5"
    >
      {header}

      <div
        role="group"
        aria-label={copy.flowLabel}
        data-overview-flow
        className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-stretch"
      >
        {flowSteps.map((step) => (
          <button
            key={step.key}
            type="button"
            data-flow-step={step.key}
            onClick={() => onSelectZone(step.key)}
            className={cn(flowStepClass, focusRing)}
          >
            <span className="min-w-0 truncate font-medium text-foreground">{step.label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{step.value}</span>
          </button>
        ))}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          data-overview-stat="coverage"
          onClick={() => onSelectZone("knowledge")}
          className={cn(statCardClass, focusRing)}
        >
          <span className="text-caption text-muted-foreground">{copy.coverageTitle}</span>
          <span className="text-title-sm font-semibold tabular-nums text-foreground">
            {copy.coverageValue(model.coveragePercent)}
          </span>
          <span className="text-caption text-muted-foreground">
            {copy.coverageHint(model.coveredCategories, model.categoryCount)}
          </span>
          <span
            role="presentation"
            className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <span
              data-overview-coverage-bar
              style={{ width: `${model.coveragePercent}%` }}
              className="block h-full rounded-full bg-primary"
            />
          </span>
        </button>

        <button
          type="button"
          data-overview-stat="pending"
          onClick={() => onSelectZone("knowledge", { knowledgeView: "review" })}
          className={cn(statCardClass, focusRing)}
        >
          <span className="text-caption text-muted-foreground">{copy.pendingTitle}</span>
          <span className="text-title-sm font-semibold tabular-nums text-foreground">
            {model.pendingReviewCount}
          </span>
          <span className="text-caption text-muted-foreground">{copy.pendingHint}</span>
        </button>

        <button
          type="button"
          data-overview-stat="conflict"
          onClick={() => onSelectZone("knowledge", { filter: "conflict" })}
          className={cn(statCardClass, focusRing)}
        >
          <span className="text-caption text-muted-foreground">{copy.conflictTitle}</span>
          <span className="text-title-sm font-semibold tabular-nums text-foreground">
            {model.conflictCount}
          </span>
          <span className="text-caption text-muted-foreground">{copy.conflictHint}</span>
        </button>

        <button
          type="button"
          data-overview-stat="requirements"
          onClick={() => onSelectZone("requirements")}
          className={cn(statCardClass, focusRing)}
        >
          <span className="text-caption text-muted-foreground">{copy.requirementsTitle}</span>
          <span className="text-title-sm font-semibold tabular-nums text-foreground">
            {model.candidateCount}
          </span>
          <span className="text-caption text-muted-foreground">{copy.requirementsHint}</span>
        </button>
      </div>

      {model.refinement ? (
        <MaterialRefinementNotice
          variant="overview"
          summary={model.refinement}
          onGoMaterials={() => onSelectZone("materials")}
        />
      ) : null}

      {model.failedMaterials && model.failedMaterials.length > 0 ? (
        <div
          data-overview-failed-materials
          role="group"
          aria-label={RESEARCH_COPY.evidence.overviewFailedMaterials(model.failedMaterials.length)}
          className="grid min-w-0 grid-cols-1 gap-1 rounded-xl border border-surface-border bg-background px-3 py-2"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
            <span className="text-label font-semibold text-foreground">
              {RESEARCH_COPY.evidence.overviewFailedMaterials(model.failedMaterials.length)}
            </span>
            <a
              href={`?zone=materials&materialStatus=failed`}
              data-overview-failed-view-all
              onClick={(event) => {
                event.preventDefault();
                onSelectZone("materials", { materialStatus: "failed" });
              }}
              className={cn("text-caption text-primary hover:underline", focusRing)}
            >
              {RESEARCH_COPY.evidence.overviewViewAll}
            </a>
          </div>
          <ul className="grid min-w-0 grid-cols-1 gap-0.5">
            {model.failedMaterials.slice(0, 3).map((material) => (
              <li key={material.id} className="flex min-w-0 items-center gap-2 text-caption">
                <button
                  type="button"
                  data-failed-material={material.id}
                  onClick={() => onSelectZone("materials", { materialStatus: "failed", material: material.id })}
                  className={cn("min-w-0 truncate text-left text-foreground hover:underline", focusRing)}
                >
                  <span className="mr-1 font-mono text-muted-foreground">{material.id}</span>
                  {material.name}
                </button>
                <span className="min-w-0 truncate text-muted-foreground">{material.parseError}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div
        data-overview-last-updated
        className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-xl border border-surface-border bg-background px-3 py-2 text-caption"
      >
        <span className="text-muted-foreground">{copy.lastUpdatedTitle}</span>
        <span className="tabular-nums text-foreground">{lastUpdated}</span>
      </div>
    </section>
  );
}
