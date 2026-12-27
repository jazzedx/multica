"use client";

import * as React from "react";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Button } from "@multica/ui/components/ui/button";
import { CircleCheck, CircleDashed, Clock, FolderGit, Plus, Search, X } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import {
  filterResearchMaterials,
  isMaterialExtracted,
  materialDisplayName,
  type DraftKnowledgeEntry,
  type DraftMaterialInput,
  type KnowledgeBaseMaterial,
  type ProjectKnowledgeBase,
} from "./model";
import {
  groupMaterialsBy,
  isMaterialParseReady,
  materialMatchesStatus,
  parseMaterialMeta,
  type MaterialAggregateMode,
  type MaterialStatusFilter,
} from "./evidence-model";
import { MaterialDetail } from "./material-detail";
import type { ExtractionBatchSummary } from "./review-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const navRowClass =
  "flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left text-caption text-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40";
const navRowActive = "bg-primary/10 font-medium text-primary";

export interface MaterialsZoneProps {
  wsId: string;
  catalog: ProjectKnowledgeBase;
  selectedMaterialId: string | null;
  onSelectMaterial: (material: KnowledgeBaseMaterial) => void;
  query: string;
  onQuery: (value: string) => void;
  statusFilter: MaterialStatusFilter;
  onStatusFilter: (filter: MaterialStatusFilter) => void;
  aggregateMode: MaterialAggregateMode;
  onAggregateMode: (mode: MaterialAggregateMode) => void;
  selectedMaterialIds: readonly string[];
  onToggleMaterialSelection: (materialId: string, selected: boolean) => void;
  onSelectMaterials: (materialIds: readonly string[], selected: boolean) => void;
  pendingDrafts: readonly DraftKnowledgeEntry[];
  extractingMaterialIds: readonly string[];
  onExtractMaterial: (material: DraftMaterialInput) => void;
  onCancelExtractMaterial: (materialId: string) => void;
  onCancelImport?: (materialId: string) => void;
  onLiveStateReset?: (materialId: string) => void;
  onFilesDropped?: (files: File[]) => void;
  refreshKnowledgeBase: () => void;
  highlightAnchor?: string | null;
  onOpenKnowledgeEntry: (entryId: string) => void;
  onOpenImport: () => void;
  onOpenDeliver: (trigger?: HTMLElement | null) => void;
  extractionBatch?: ExtractionBatchSummary | null;
  onOpenReviewQueue?: (materialId: string) => void;
  onRetryExtract?: (material: DraftMaterialInput) => void;
}

/** Evidence-layer primary view: material list (left) + material detail (right). */
export function MaterialsZone({
  wsId,
  catalog,
  selectedMaterialId,
  onSelectMaterial,
  query,
  onQuery,
  statusFilter,
  onStatusFilter,
  aggregateMode,
  onAggregateMode,
  selectedMaterialIds,
  onToggleMaterialSelection,
  onSelectMaterials,
  pendingDrafts,
  extractingMaterialIds,
  onExtractMaterial,
  onCancelExtractMaterial,
  onCancelImport,
  onLiveStateReset,
  onFilesDropped,
  refreshKnowledgeBase,
  highlightAnchor,
  onOpenKnowledgeEntry,
  onOpenImport,
  onOpenDeliver,
  extractionBatch,
  onOpenReviewQueue,
  onRetryExtract,
}: MaterialsZoneProps) {
  const pendingDraftCountByMaterial = new Map<string, number>();
  for (const draft of pendingDrafts) {
    const key = draft.source.trim().toUpperCase();
    if (!key) continue;
    pendingDraftCountByMaterial.set(key, (pendingDraftCountByMaterial.get(key) ?? 0) + 1);
  }
  const pendingDraftMaterialIds = Array.from(pendingDraftCountByMaterial.keys());
  const searchedMaterials = filterResearchMaterials(
    catalog.materials,
    "all",
    query,
    catalog,
    pendingDraftMaterialIds,
  );
  const visibleMaterials = searchedMaterials.filter((material) =>
    materialMatchesStatus(material, statusFilter),
  );
  const materialGroups = groupMaterialsBy(visibleMaterials, aggregateMode);
  const visibleMaterialIds = visibleMaterials
    .map((material) => material.materialId)
    .filter(Boolean);
  const selectedVisibleCount = visibleMaterialIds.filter((materialId) =>
    selectedMaterialIds.includes(materialId),
  ).length;
  const allVisibleSelected =
    visibleMaterialIds.length > 0 && selectedVisibleCount === visibleMaterialIds.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;
  const visibleUnextractedIds = visibleMaterials
    .filter(
      (material) =>
        isMaterialParseReady(material) &&
        !isMaterialExtracted(material, catalog) &&
        !pendingDraftCountByMaterial.has(material.materialId.trim().toUpperCase()),
    )
    .map((material) => material.materialId)
    .filter(Boolean);
  const selectedMaterial =
    catalog.materials.find((material) => material.materialId === selectedMaterialId) ?? null;
  const detailRef = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!selectedMaterialId) return;
    const node = detailRef.current;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [selectedMaterialId]);
  const trimmedQuery = query.trim();
  const filterActive = Boolean(trimmedQuery) || statusFilter !== "all";
  const hasMaterials = catalog.materials.length > 0;

  const coldStartEntries: {
    key: string;
    title: string;
    hint: string;
    mode: "text" | "file";
    importResources?: boolean;
  }[] = [
    {
      key: "upload",
      title: RESEARCH_COPY.coldStartUploadTitle,
      hint: RESEARCH_COPY.coldStartUploadHint,
      mode: "file",
    },
    {
      key: "paste",
      title: RESEARCH_COPY.coldStartPasteTitle,
      hint: RESEARCH_COPY.coldStartPasteHint,
      mode: "text",
    },
    {
      key: "import",
      title: RESEARCH_COPY.coldStartImportTitle,
      hint: RESEARCH_COPY.coldStartImportHint,
      mode: "file",
    },
    {
      key: "resource-import",
      title: RESEARCH_COPY.coldStartResourceImportTitle,
      hint: RESEARCH_COPY.coldStartResourceImportHint,
      mode: "file",
      importResources: true,
    },
  ];

  const materialRow = (material: KnowledgeBaseMaterial, keyPrefix = "") => {
    const active = selectedMaterialId === material.materialId;
    const draftPendingCount =
      pendingDraftCountByMaterial.get(material.materialId.trim().toUpperCase()) ?? 0;
    const draftPending = draftPendingCount > 0;
    const extracted = isMaterialExtracted(material, catalog);
    const extractionState = draftPending
      ? "draft-pending"
      : extracted
        ? "extracted"
        : "unextracted";
    const extractionLabel = draftPending
      ? RESEARCH_COPY.materialDraftPendingBadge
      : extracted
        ? RESEARCH_COPY.materialExtractedBadge
        : RESEARCH_COPY.materialUnextractedBadge;
    const selected = Boolean(
      material.materialId && selectedMaterialIds.includes(material.materialId),
    );
    const meta = parseMaterialMeta(material);
    return (
      <li key={`${keyPrefix}${material.docId ?? material.materialId}`} className="min-w-0">
        <div className="flex min-w-0 items-start gap-1">
          <Checkbox
            className="ml-1 mt-1.5"
            checked={selected}
            disabled={!material.materialId}
            onCheckedChange={(checked) =>
              onToggleMaterialSelection(material.materialId, checked === true)
            }
            aria-label={RESEARCH_COPY.materialSelectLabel(
              material.materialId || materialDisplayName(material),
            )}
          />
          <button
            type="button"
            data-material={material.materialId}
            data-selected={active ? "true" : undefined}
            aria-pressed={active}
            title={`${material.materialId} ${materialDisplayName(material)}`.trim()}
            onClick={() => onSelectMaterial(material)}
            className={cn(navRowClass, focusRing, "min-w-0 flex-1 items-start", active && navRowActive)}
          >
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-start gap-1">
                <span
                  data-extraction-state={extractionState}
                  data-draft-pending-count={draftPending ? draftPendingCount : undefined}
                  title={extractionLabel}
                  className={cn(
                    "mt-0.5 inline-flex shrink-0 items-center",
                    draftPending
                      ? "text-warning"
                      : extracted
                        ? "text-success"
                        : "text-info",
                  )}
                >
                  {draftPending ? (
                    <Clock className="size-3.5" aria-hidden="true" />
                  ) : extracted ? (
                    <CircleCheck className="size-3.5" aria-hidden="true" />
                  ) : (
                    <CircleDashed className="size-3.5" aria-hidden="true" />
                  )}
                  <span className="sr-only">{extractionLabel}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 min-w-0 break-words">
                    <span className="mr-1 font-mono text-muted-foreground">{material.materialId}</span>
                    {materialDisplayName(material)}
                  </span>
                  <span
                    data-parse-status={meta.status}
                    className="mt-0.5 block text-caption text-muted-foreground"
                  >
                    {meta.status}
                    {(meta.status === "导入中" || meta.status === "解析中") ? ` · ${meta.progress}%` : ""}
                  </span>
                </span>
              </span>
            </span>
          </button>
        </div>
      </li>
    );
  };

  return (
    <section
      data-materials-zone
      aria-label={RESEARCH_COPY.zoneLabels.materials}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden"
      onDragOver={(event) => {
        if (!onFilesDropped || !event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
      }}
      onDrop={(event) => {
        if (!onFilesDropped) return;
        const dropped = Array.from(event.dataTransfer?.files ?? []);
        if (dropped.length === 0) return;
        event.preventDefault();
        onFilesDropped(dropped);
      }}
    >
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-xl border border-surface-border bg-background p-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-baseline gap-2 font-heading text-title-sm font-semibold">
            <span>{RESEARCH_COPY.zoneLabels.materials}</span>
            <span data-material-count className="text-caption font-normal text-muted-foreground">
              {RESEARCH_COPY.evidence.materialsCount(catalog.materials.length)}
            </span>
          </h2>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {RESEARCH_COPY.navEvidenceHint}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {hasMaterials ? (
            <>
              <div
                role="group"
                aria-label={RESEARCH_COPY.evidence.aggregateLabel}
                className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-0.5"
              >
                {(["material", "topic", "speaker"] as MaterialAggregateMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    data-aggregate={mode}
                    aria-pressed={aggregateMode === mode}
                    onClick={() => onAggregateMode(mode)}
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                      aggregateMode === mode
                        ? "bg-background font-medium text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                      focusRing,
                    )}
                  >
                    {RESEARCH_COPY.evidence.aggregateModes[mode]}
                  </button>
                ))}
              </div>
              <select
                data-material-status-filter
                aria-label={RESEARCH_COPY.evidence.statusFilterLabel}
                value={statusFilter}
                onChange={(event) => onStatusFilter(event.target.value as MaterialStatusFilter)}
                className="shrink-0 rounded-md border bg-background px-1 py-1 text-caption"
              >
                <option value="all">{RESEARCH_COPY.evidence.statusFilterAll}</option>
                <option value="ready">{RESEARCH_COPY.evidence.parseStatuses.ready}</option>
                <option value="parsing">{RESEARCH_COPY.evidence.parseStatuses.parsing}</option>
                <option value="importing">{RESEARCH_COPY.evidence.parseStatuses.importing}</option>
                <option value="failed">{RESEARCH_COPY.evidence.parseStatuses.failed}</option>
              </select>
            </>
          ) : null}
          <Button type="button" size="xs" variant="outline" data-import-open onClick={onOpenImport}>
            <FolderGit className="size-3.5" aria-hidden="true" />
            {RESEARCH_COPY.importResourceOpen}
          </Button>
          {hasMaterials ? (
            <Button
              type="button"
              size="xs"
              data-deliver-open
              aria-haspopup="dialog"
              onClick={(event) => onOpenDeliver(event.currentTarget)}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              {RESEARCH_COPY.deliverOpen}
            </Button>
          ) : null}
        </div>
      </header>

      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-3 overflow-y-auto lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)] lg:overflow-hidden">
        <nav
          data-material-list
          aria-label={RESEARCH_COPY.evidence.materialListTitle}
          className="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden rounded-xl border border-surface-border bg-background p-2.5 lg:overflow-y-auto"
        >
          <div data-material-toolbar className="flex shrink-0 flex-col gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5 rounded-md border bg-background px-2 py-1.5">
              <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => onQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-caption outline-none placeholder:text-muted-foreground"
                placeholder={RESEARCH_COPY.navSearch}
                aria-label={RESEARCH_COPY.navSearch}
              />
              {query ? (
                <button
                  type="button"
                  aria-label={RESEARCH_COPY.navSearchClear}
                  onClick={() => onQuery("")}
                  className={cn("shrink-0 rounded-sm text-muted-foreground hover:text-foreground", focusRing)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {hasMaterials ? (
              <div data-material-select-toolbar className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <div className="flex min-w-0 items-center gap-1">
                  <Checkbox
                    id="research-material-select-all"
                    checked={allVisibleSelected}
                    indeterminate={someVisibleSelected}
                    disabled={visibleMaterialIds.length === 0}
                    onCheckedChange={(checked) =>
                      onSelectMaterials(visibleMaterialIds, checked === true)
                    }
                    aria-label={RESEARCH_COPY.materialSelectAll}
                  />
                  <span className="whitespace-nowrap text-caption text-muted-foreground">
                    {RESEARCH_COPY.materialSelectAll}
                  </span>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-select-unextracted
                  className="shrink-0"
                  disabled={visibleUnextractedIds.length === 0}
                  title={RESEARCH_COPY.materialSelectScopeHint}
                  onClick={() => onSelectMaterials(visibleUnextractedIds, true)}
                >
                  {RESEARCH_COPY.materialSelectAllUnextracted}
                </Button>
                {selectedMaterialIds.length > 0 ? (
                  <span
                    data-selection-count
                    className="ml-auto shrink-0 text-caption tabular-nums text-muted-foreground"
                  >
                    {RESEARCH_COPY.materialSelectionCount(selectedMaterialIds.length)}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          {!hasMaterials ? (
            <div
              data-coldstart
              className="grid w-full min-w-0 gap-4 rounded-xl border border-dashed border-surface-border bg-background p-4 text-left"
            >
              <div className="grid justify-items-center gap-2 text-center">
                <p className="font-medium text-foreground">{RESEARCH_COPY.emptyDropTitle}</p>
                <p className="text-caption text-muted-foreground">{RESEARCH_COPY.emptyDropHint}</p>
              </div>
              <div
                role="group"
                aria-label={RESEARCH_COPY.coldStartEntriesLabel}
                className="grid gap-2 sm:grid-cols-2"
              >
                {coldStartEntries.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    data-coldstart-entry={entry.key}
                    aria-label={entry.title}
                    onClick={(event) => {
                      if (entry.importResources) onOpenImport();
                      else onOpenDeliver(event.currentTarget);
                    }}
                    className={cn(
                      "grid min-w-0 gap-1.5 rounded-lg border border-surface-border bg-surface p-3 text-left shadow-[var(--surface-shadow)] transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40",
                      focusRing,
                    )}
                  >
                    <span className="min-w-0 text-label font-medium text-foreground">
                      {entry.title}
                    </span>
                    <span className="text-caption text-muted-foreground">{entry.hint}</span>
                  </button>
                ))}
              </div>
              <div className="flex justify-center">
                <Button
                  type="button"
                  size="sm"
                  data-primary-deliver
                  onClick={(event) => onOpenDeliver(event.currentTarget)}
                >
                  {RESEARCH_COPY.emptyDropCta}
                </Button>
              </div>
            </div>
          ) : visibleMaterials.length === 0 ? (
            <div
              data-materials-empty
              className="grid justify-items-center gap-2 rounded-xl border border-dashed p-4 text-center text-caption text-muted-foreground"
            >
              {trimmedQuery ? (
                <p>{RESEARCH_COPY.searchEmpty(trimmedQuery)}</p>
              ) : (
                <p>{RESEARCH_COPY.materialEmpty}</p>
              )}
              {filterActive ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-clear-material-filters
                  onClick={() => {
                    onQuery("");
                    onStatusFilter("all");
                  }}
                >
                  {RESEARCH_COPY.evidence.clearFilters}
                </Button>
              ) : null}
            </div>
          ) : aggregateMode !== "material" ? (
            <div data-material-grouped className="grid min-w-0 grid-cols-1 gap-1.5">
              {materialGroups.map((group) => (
                <section
                  key={group.key}
                  data-material-group={group.key}
                  className="grid min-w-0 grid-cols-1 gap-0.5"
                >
                  <h4 className="flex min-w-0 items-center justify-between gap-1 px-0.5 text-caption font-medium text-muted-foreground">
                    <span className="min-w-0 truncate">{group.title}</span>
                    <span className="shrink-0 tabular-nums">{group.count}</span>
                  </h4>
                  <ul className="grid min-w-0 grid-cols-1 gap-0.5">
                    {group.materials.map((material) => materialRow(material, `${group.key}:`))}
                  </ul>
                </section>
              ))}
            </div>
          ) : (
            <ul aria-label={RESEARCH_COPY.evidence.materialListTitle} className="grid min-w-0 grid-cols-1 gap-0.5">
              {visibleMaterials.map((material) => materialRow(material))}
            </ul>
          )}

          <p
            data-material-drop-hint
            className="mt-auto shrink-0 break-words rounded-md border border-dashed px-2 py-1.5 text-caption text-muted-foreground"
          >
            {RESEARCH_COPY.dropHint}
          </p>
        </nav>

        <section
          ref={detailRef}
          data-material-detail-pane
          data-material-detail={selectedMaterial?.materialId}
          className="min-h-0 min-w-0 overflow-y-auto"
        >
          {selectedMaterial ? (
            <MaterialDetail
              wsId={wsId}
              catalog={catalog}
              material={selectedMaterial}
              extracting={extractingMaterialIds.includes(
                selectedMaterial.materialId.trim().toUpperCase(),
              )}
              refreshKnowledgeBase={refreshKnowledgeBase}
              onExtractMaterial={onExtractMaterial}
              onCancelExtract={() => onCancelExtractMaterial(selectedMaterial.materialId)}
              onCancelImport={() => onCancelImport?.(selectedMaterial.materialId)}
              onLiveStateReset={() => onLiveStateReset?.(selectedMaterial.materialId)}
              onOpenKnowledgeEntry={onOpenKnowledgeEntry}
              highlightAnchor={highlightAnchor}
              extractionBatch={extractionBatch}
              onOpenReviewQueue={onOpenReviewQueue}
              onRetryExtract={onRetryExtract ? () => onRetryExtract(selectedMaterial) : undefined}
            />
          ) : (
            <p className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center text-caption text-muted-foreground">
              {RESEARCH_COPY.evidence.materialDetailEmpty}
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
