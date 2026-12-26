"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import type { Project } from "@multica/core/types";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  Download,
  FileText,
  List,
  Plus,
  RotateCcw,
  Save,
} from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import {
  resolveCoverageRefinement,
  type CoverageRefinementCounts,
  type CoverageRefinementInput,
} from "./coverage-model";
import { FollowUpExportDialog } from "./gap-export-dialog";
import {
  GAP_KIND_LABELS,
  applyAutoMatches,
  buildClosureSummaries,
  buildFollowUpDocContent,
  buildFollowUpItems,
  deriveGaps,
  followUpDocTitle,
  gapSourceLabel,
  markFollowUpAnswered,
  matchFollowUpMaterials,
  materialDisplayName,
  parseFollowUpDoc,
  revertFollowUpAnswer,
  type FollowUpClosureRecord,
  type FollowUpDocMeta,
  type FollowUpItem,
  type GapItem,
  type GapKind,
  type GapRelatedRef,
  type OutlineCoverage,
} from "./gap-model";
import {
  FOLLOW_UP_DOC_CATEGORY,
  isRevisionConflict,
  todayISO,
  type EntryChangeInfo,
  type ProjectKnowledgeBase,
  type ResearchStageDoc,
} from "./model";

const focusRing = () => "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? "");
}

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

/** Latest follow-up list document of the project, if the catalog carries one. */
export function latestFollowUpDoc(
  catalog: ProjectKnowledgeBase | null,
): ResearchStageDoc | null {
  if (!catalog) return null;
  const docs = catalog.stageDocs
    .filter((doc) => doc.category.trim() === FOLLOW_UP_DOC_CATEGORY && doc.docId)
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
  return docs[0] ?? null;
}

export interface GapPanelProps {
  project: Project;
  catalog: ProjectKnowledgeBase | null;
  changes?: Readonly<Record<string, EntryChangeInfo>>;
  refreshKnowledgeBase: () => void;
  /** Confirmed requirement identifiers carried in the doc header. */
  confirmedRequirements?: readonly string[];
  /** Operator name recorded in closure records. */
  actor?: string;
  /** Opens a knowledge page referenced by a gap item. */
  onOpenEntry?: (entryId: string) => void;
  /** Opens a material (and optional paragraph anchor) referenced by a gap or closure item. */
  onOpenMaterial?: (materialId: string, anchor?: string) => void;
  /** Opens a requirement referenced by a customer-confirmation gap. */
  onOpenRequirement?: (requirementId: string) => void;
  /** MULT-251 refinement summary; when omitted the counts are derived from the catalog. */
  refinement?: CoverageRefinementInput | null;
}

const SECTION_ORDER: readonly GapKind[] = ["missing", "conflict", "customer"];

function OutlineCoverageView({
  coverage,
  selected,
  onToggle,
  onOpenEntry,
}: {
  coverage: OutlineCoverage;
  selected: ReadonlySet<string>;
  onToggle: (gapId: string, checked: boolean) => void;
  onOpenEntry?: (entryId: string) => void;
}) {
  return (
    <div data-gap-outline-view className="grid min-w-0 gap-2">
      {coverage.groups.map((group) => (
        <section
          key={group.groupId}
          data-outline-group={group.groupId}
          aria-label={group.group}
          className="grid min-w-0 gap-2 rounded-xl border bg-card p-3"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-label font-semibold">{group.group}</h3>
            <Badge variant="outline" className="tabular-nums" data-outline-group-coverage>
              {RESEARCH_COPY.gap.outlineGroupHeader(group.covered, group.total, group.percent)}
            </Badge>
          </div>
          <ul className="grid min-w-0 gap-1.5">
            {group.items.map(({ item, covered, entryRefs }) => {
              const gapId = `GAP-M-${item.id}`;
              return (
                <li
                  key={item.id}
                  data-outline-item={item.id}
                  data-outline-covered={covered ? "true" : "false"}
                  className="flex min-w-0 items-start gap-2 rounded-lg border bg-background px-2.5 py-2"
                >
                  {covered ? (
                    <div className="mt-0.5 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Checkbox
                      id={`outline-check-${item.id}`}
                      data-outline-check={item.id}
                      checked={selected.has(gapId)}
                      onCheckedChange={(checked) => onToggle(gapId, checked === true)}
                      aria-label={item.title}
                      className="mt-0.5"
                    />
                  )}
                  <div className="grid min-w-0 flex-1 gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="min-w-0 break-words text-label font-medium">
                        {item.title}
                      </span>
                      <Badge variant={covered ? "secondary" : "outline"}>
                        {covered
                          ? RESEARCH_COPY.gap.outlineCovered
                          : RESEARCH_COPY.gap.outlineUncovered}
                      </Badge>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-1 text-caption text-muted-foreground">
                      <span>{RESEARCH_COPY.gap.outlineBasisLabel}</span>
                      {covered && entryRefs.length > 0 ? (
                        entryRefs.map((ref, index) => (
                          <Fragment key={ref.id}>
                            {index > 0 ? <span>{RESEARCH_COPY.gap.listSeparator}</span> : null}
                            {onOpenEntry ? (
                              <button
                                type="button"
                                data-outline-entry={ref.id}
                                onClick={() => onOpenEntry(ref.id)}
                                className={cn(
                                  "min-w-0 break-words rounded px-1 text-left text-primary underline-offset-2 hover:underline",
                                  focusRing(),
                                )}
                              >
                                {ref.title}
                              </button>
                            ) : (
                              <span data-outline-entry={ref.id} className="min-w-0 break-words">
                                {ref.title}
                              </span>
                            )}
                          </Fragment>
                        ))
                      ) : (
                        <span>{RESEARCH_COPY.gap.outlineNoMaterial}</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function RelatedLink({
  related,
  label,
  onOpenEntry,
  onOpenRequirement,
}: {
  related: GapRelatedRef;
  label: string;
  onOpenEntry?: (entryId: string) => void;
  onOpenRequirement?: (requirementId: string) => void;
}) {
  const text =
    related.kind === "outline"
      ? `提纲：${related.text}`
      : related.kind === "requirement"
        ? `需求 ${related.text}`
        : `${related.label}：${related.text}`;
  const clickable =
    (related.kind === "entry" && onOpenEntry) ||
    (related.kind === "requirement" && onOpenRequirement);
  if (!clickable) {
    return (
      <span data-gap-related={related.kind} data-gap-related-label={label}>
        {text}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-gap-related={related.kind}
      data-gap-related-label={label}
      onClick={() => {
        if (related.kind === "entry") onOpenEntry?.(related.id);
        else if (related.kind === "requirement") onOpenRequirement?.(related.id);
      }}
      className={cn(
        "min-w-0 break-words rounded px-1 text-left text-primary underline-offset-2 hover:underline",
        focusRing(),
      )}
    >
      {text}
    </button>
  );
}

export function GapPanel({
  project,
  catalog,
  changes,
  refreshKnowledgeBase,
  confirmedRequirements,
  actor,
  onOpenEntry,
  onOpenMaterial,
  onOpenRequirement,
  refinement,
}: GapPanelProps) {
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const projectName = catalog?.projectName || project.title;
  const gaps = useMemo(() => deriveGaps(catalog, changes), [catalog, changes]);
  const refinementCounts = useMemo(
    () => resolveCoverageRefinement(catalog, refinement ?? null),
    [catalog, refinement],
  );
  const refinementPending = refinementCounts.blocking > 0;
  const allGaps = useMemo(
    () => [...gaps.missing, ...gaps.conflicts, ...gaps.customers],
    [gaps],
  );
  const gapById = useMemo(() => new Map(allGaps.map((gap) => [gap.id, gap])), [allGaps]);

  const [view, setView] = useState<"gaps" | "outline">("gaps");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [closure, setClosure] = useState<readonly FollowUpClosureRecord[]>([]);
  const [generatedAt, setGeneratedAt] = useState(() => todayISO());
  const [materialSnapshot, setMaterialSnapshot] = useState<readonly string[]>([]);
  const [liveDoc, setLiveDoc] = useState<{ id: string; revision: number } | null>(null);
  const [itemsLoaded, setItemsLoaded] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "answer" | "revert" | "auto" | null>(null);
  const loadedKeyRef = useRef<string>("");
  const autoMatchKeyRef = useRef<Set<string>>(new Set());
  const autoMatchBusyRef = useRef(false);
  const autoMatchFailedRef = useRef<{
    materials: unknown;
    items: unknown;
    snapshot: unknown;
  } | null>(null);

  const followUpDoc = useMemo(() => latestFollowUpDoc(catalog), [catalog]);
  const followUpDocId = followUpDoc?.docId ?? null;
  const followUpDocRevision = followUpDoc?.revision ?? null;

  // Switching Multica project clears every in-memory selection and list.
  useEffect(() => {
    loadedKeyRef.current = "";
    autoMatchKeyRef.current.clear();
    autoMatchBusyRef.current = false;
    autoMatchFailedRef.current = null;
    setView("gaps");
    setSelected(new Set());
    setItems([]);
    setClosure([]);
    setGeneratedAt(todayISO());
    setMaterialSnapshot([]);
    setLiveDoc(null);
    setItemsLoaded(false);
    setExportOpen(false);
    setNotice(null);
    setError(null);
    setBusy(null);
  }, [project.id]);

  // Restore the persisted follow-up list document for the current project.
  useEffect(() => {
    if (!followUpDocId) return;
    const key = `${project.id}:${followUpDocId}:${followUpDocRevision ?? 0}`;
    if (loadedKeyRef.current === key) return;
    loadedKeyRef.current = key;
    let cancelled = false;
    setItemsLoaded(false);
    void api
      .getDoc(followUpDocId)
      .then((doc) => {
        if (cancelled) return;
        const meta = parseFollowUpDoc(doc.content ?? "");
        setItems([...meta.items]);
        setClosure([...meta.closure]);
        setGeneratedAt(meta.generatedAt || todayISO());
        setMaterialSnapshot([...meta.materialSnapshot]);
        setLiveDoc({ id: followUpDocId, revision: doc.revision });
        setItemsLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLiveDoc(followUpDocId ? { id: followUpDocId, revision: followUpDocRevision ?? 1 } : null);
        setError(RESEARCH_COPY.gap.readFailed);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, followUpDocId, followUpDocRevision]);

  const matches = useMemo(
    () =>
      matchFollowUpMaterials({
        items,
        materialSnapshot,
        materials: catalog?.materials ?? [],
        gaps: allGaps,
      }),
    [items, materialSnapshot, catalog?.materials, allGaps],
  );
  const matchByItem = useMemo(
    () => new Map(matches.map((match) => [match.itemId, match])),
    [matches],
  );
  const closureSummaries = useMemo(
    () =>
      buildClosureSummaries(
        {
          projectName,
          generatedAt,
          materialSnapshot,
          items,
          closure,
        },
        catalog?.materials ?? [],
      ),
    [projectName, generatedAt, materialSnapshot, items, closure, catalog?.materials],
  );

  const toggleGap = (gapId: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(gapId);
      else next.delete(gapId);
      return next;
    });
  };

  const selectSection = (section: readonly GapItem[], checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const gap of section) {
        if (checked) next.add(gap.id);
        else next.delete(gap.id);
      }
      return next;
    });
  };

  const generateFollowUp = () => {
    const selectedGaps = allGaps.filter((gap) => selected.has(gap.id));
    if (selectedGaps.length === 0) return;
    setError(null);
    setNotice(null);
    setItems((current) => buildFollowUpItems({ gaps: selectedGaps, existing: current }));
    if (items.length === 0) {
      setGeneratedAt(todayISO());
      setMaterialSnapshot((catalog?.materials ?? []).map((material) => material.materialId));
    }
    setExportOpen(true);
  };

  const metaOf = (overrides: Partial<FollowUpDocMeta> = {}): FollowUpDocMeta => ({
    projectName,
    generatedAt,
    materialSnapshot,
    items,
    closure,
    relatedRequirements: confirmedRequirements ?? [],
    ...overrides,
  });

  const persistMeta = async (
    meta: FollowUpDocMeta,
    message: string,
  ): Promise<{ id: string; revision: number }> => {
    const content = buildFollowUpDocContent(meta);
    const existingId = liveDoc?.id ?? followUpDocId;
    if (existingId) {
      const fresh = await api.getDoc(existingId);
      const updated = await updateDoc.mutateAsync({
        id: existingId,
        baseRevision: fresh.revision,
        content,
        message,
      });
      const updatedDoc = updated as { id?: string; revision?: number };
      return {
        id: updatedDoc.id ?? existingId,
        revision: updatedDoc.revision ?? fresh.revision + 1,
      };
    }
    const folderId = catalog?.tree.folders.stages.id;
    if (!folderId) throw new Error(RESEARCH_COPY.gap.noStagesFolder);
    const created = await createDoc.mutateAsync({
      title: followUpDocTitle(projectName),
      content,
      folderId,
      message,
    });
    const createdDoc = created as { id: string; revision?: number };
    return { id: createdDoc.id, revision: createdDoc.revision ?? 1 };
  };

  const applyPersistError = (failure: unknown) => {
    const conflict = isRevisionConflict(failure);
    setError(
      conflict
        ? RESEARCH_COPY.gap.conflictHint
        : `${RESEARCH_COPY.gap.saveFailed}${errorText(failure)}`,
    );
    if (conflict) refreshKnowledgeBase();
  };

  const saveFollowUp = async () => {
    if (busy) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      const meta = metaOf();
      const saved = await persistMeta(meta, "更新追问清单");
      setLiveDoc(saved);
      loadedKeyRef.current = `${project.id}:${saved.id}:${saved.revision}`;
      setItemsLoaded(true);
      setNotice(RESEARCH_COPY.gap.saved(saved.revision));
      refreshKnowledgeBase();
    } catch (saveError) {
      applyPersistError(saveError);
    } finally {
      setBusy(null);
    }
  };

  const markAnswered = async (
    item: FollowUpItem,
    materialId?: string,
    anchor?: string,
  ) => {
    if (busy) return;
    setBusy("answer");
    setError(null);
    setNotice(null);
    const materialName = materialId
      ? materialDisplayName(
          (catalog?.materials ?? []).find((material) => material.materialId === materialId),
          materialId,
        )
      : undefined;
    try {
      const nextMeta = markFollowUpAnswered({
        meta: metaOf(),
        itemId: item.id,
        materialId,
        anchor,
        materialName,
        source: "manual",
        actor,
      });
      const saved = await persistMeta(nextMeta, `追问项 ${item.id} 标为已回答`);
      setItems([...nextMeta.items]);
      setClosure([...nextMeta.closure]);
      setLiveDoc(saved);
      loadedKeyRef.current = `${project.id}:${saved.id}:${saved.revision}`;
      setItemsLoaded(true);
      setNotice(RESEARCH_COPY.gap.saved(saved.revision));
      refreshKnowledgeBase();
    } catch (answerError) {
      applyPersistError(answerError);
    } finally {
      setBusy(null);
    }
  };

  const revertAnswer = async (item: FollowUpItem) => {
    if (busy) return;
    setBusy("revert");
    setError(null);
    setNotice(null);
    try {
      const nextMeta = revertFollowUpAnswer({
        meta: metaOf(),
        itemId: item.id,
        actor,
      });
      const saved = await persistMeta(nextMeta, `撤销追问项 ${item.id} 的回答`);
      setItems([...nextMeta.items]);
      setClosure([...nextMeta.closure]);
      setLiveDoc(saved);
      loadedKeyRef.current = `${project.id}:${saved.id}:${saved.revision}`;
      setItemsLoaded(true);
      setNotice(RESEARCH_COPY.gap.reverted);
      refreshKnowledgeBase();
    } catch (revertError) {
      applyPersistError(revertError);
    } finally {
      setBusy(null);
    }
  };

  // Automatically match parsed new materials against open follow-up items and
  // persist the auto-answered items. Runs only after a saved list is restored.
  useEffect(() => {
    if (!itemsLoaded || busy !== null || autoMatchBusyRef.current) return;
    const materials = catalog?.materials ?? [];
    const failed = autoMatchFailedRef.current;
    if (
      failed &&
      failed.materials === materials &&
      failed.items === items &&
      failed.snapshot === materialSnapshot
    ) {
      return;
    }
    const found = matchFollowUpMaterials({
      items,
      materialSnapshot,
      materials,
      gaps: allGaps,
    });
    if (found.length === 0) return;
    const fresh = found.filter(
      (match) => !autoMatchKeyRef.current.has(`${match.itemId}:${match.materialId}:${match.anchor}`),
    );
    if (fresh.length === 0) return;
    const keys = fresh.map((match) => `${match.itemId}:${match.materialId}:${match.anchor}`);
    keys.forEach((key) => autoMatchKeyRef.current.add(key));
    const { meta, applied } = applyAutoMatches({
      meta: metaOf(),
      matches: fresh,
      materials,
    });
    if (applied.length === 0) return;
    autoMatchBusyRef.current = true;
    setBusy("auto");
    setError(null);
    setNotice(null);
    void persistMeta(meta, `自动匹配标记 ${applied.length} 条追问为已回答`)
      .then((saved) => {
        autoMatchFailedRef.current = null;
        setLiveDoc(saved);
        loadedKeyRef.current = `${project.id}:${saved.id}:${saved.revision}`;
        setItems([...meta.items]);
        setClosure([...meta.closure]);
        setNotice(RESEARCH_COPY.gap.autoMatched(applied.length));
        refreshKnowledgeBase();
      })
      .catch((autoError) => {
        keys.forEach((key) => autoMatchKeyRef.current.delete(key));
        autoMatchFailedRef.current = {
          materials,
          items,
          snapshot: materialSnapshot,
        };
        applyPersistError(autoError);
      })
      .finally(() => {
        autoMatchBusyRef.current = false;
        setBusy(null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsLoaded, busy, items, materialSnapshot, catalog?.materials, allGaps]);

  const sectionItems: Readonly<Record<GapKind, readonly GapItem[]>> = {
    missing: gaps.missing,
    conflict: gaps.conflicts,
    customer: gaps.customers,
  };
  const sectionTitle: Readonly<Record<GapKind, string>> = {
    missing: RESEARCH_COPY.gap.missingTitle,
    conflict: RESEARCH_COPY.gap.conflictTitle,
    customer: RESEARCH_COPY.gap.customerTitle,
  };
  const sectionEmpty: Readonly<Record<GapKind, string>> = {
    missing: RESEARCH_COPY.gap.missingEmpty,
    conflict: RESEARCH_COPY.gap.conflictEmpty,
    customer: RESEARCH_COPY.gap.customerEmpty,
  };
  const unsaved = !liveDoc && !followUpDocId;

  return (
    <section aria-label={RESEARCH_COPY.gap.title} data-gap-panel className="grid min-h-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-baseline gap-2">
            <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.gap.title}</h2>
            <span
              data-gap-header-count
              className="text-caption tabular-nums text-muted-foreground"
            >
              {RESEARCH_COPY.gap.headerCount(allGaps.length, selected.size)}
            </span>
          </div>
          <p className="mt-1 text-caption text-muted-foreground">
            {RESEARCH_COPY.gap.headerHint}
          </p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-gap-toggle-view
          onClick={() => setView((current) => (current === "gaps" ? "outline" : "gaps"))}
          className={cn(focusRing())}
        >
          {view === "gaps" ? <List aria-hidden="true" /> : <ArrowLeft aria-hidden="true" />}
          {view === "gaps" ? RESEARCH_COPY.gap.expandOutline : RESEARCH_COPY.gap.collapseOutline}
        </Button>
      </div>

      <div
        data-gap-coverage
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card px-3 py-2"
      >
        <span className="text-label font-semibold">{RESEARCH_COPY.gap.coverageTitle}</span>
        <Badge
          variant={refinementPending ? "secondary" : "outline"}
          data-gap-coverage-degraded={refinementPending ? "true" : undefined}
          className={cn("tabular-nums", refinementPending ? "text-muted-foreground" : undefined)}
        >
          {RESEARCH_COPY.gap.coverageValue(
            gaps.coverage.covered,
            gaps.coverage.total,
            gaps.coverage.percent,
          )}
        </Badge>
        <span className="min-w-0 text-caption text-muted-foreground">
          {RESEARCH_COPY.gap.coverageHint}
        </span>
        {refinementPending ? (
          <p
            data-gap-coverage-pending
            className="min-w-0 basis-full text-caption text-muted-foreground"
          >
            {RESEARCH_COPY.gap.coveragePendingNotice(
              refinementCounts.blocking,
              refinementDetail(refinementCounts),
            )}
          </p>
        ) : null}
      </div>

      {notice ? (
        <p
          role="status"
          data-gap-notice
          className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          data-gap-error
          className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-caption text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}

      {view === "outline" ? (
        <OutlineCoverageView
          coverage={gaps.coverage}
          selected={selected}
          onToggle={toggleGap}
          onOpenEntry={onOpenEntry}
        />
      ) : (
        SECTION_ORDER.map((kind) => {
          const sectionGaps = sectionItems[kind];
          const allSelected =
            sectionGaps.length > 0 && sectionGaps.every((gap) => selected.has(gap.id));
          return (
            <section
              key={kind}
              data-gap-section={kind}
              aria-label={sectionTitle[kind]}
              className="grid min-w-0 gap-2 rounded-xl border bg-card p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-label font-semibold">{sectionTitle[kind]}</h3>
                <Badge variant="outline" className="tabular-nums">
                  {sectionGaps.length}
                </Badge>
                {sectionGaps.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-gap-select-section={kind}
                    onClick={() => selectSection(sectionGaps, !allSelected)}
                    className={cn(focusRing())}
                  >
                    {allSelected ? RESEARCH_COPY.gap.clearSection : RESEARCH_COPY.gap.selectAll}
                  </Button>
                ) : null}
              </div>
              {sectionGaps.length === 0 ? (
                <p className="text-caption text-muted-foreground">{sectionEmpty[kind]}</p>
              ) : (
                <ul className="grid min-w-0 gap-1.5">
                  {sectionGaps.map((gap) => (
                    <li
                      key={gap.id}
                      data-gap-item={gap.id}
                      data-gap-kind={kind}
                      className="flex min-w-0 items-start gap-2 rounded-lg border bg-background px-2.5 py-2"
                    >
                      <Checkbox
                        id={`gap-check-${gap.id}`}
                        data-gap-check={gap.id}
                        checked={selected.has(gap.id)}
                        onCheckedChange={(checked) => toggleGap(gap.id, checked === true)}
                        aria-label={`${sectionTitle[kind]} ${gap.title}`}
                        className="mt-0.5"
                      />
                      <div className="grid min-w-0 flex-1 gap-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <label
                            htmlFor={`gap-check-${gap.id}`}
                            className="min-w-0 break-words text-label font-medium"
                          >
                            {gap.title}
                          </label>
                          {gap.deferred ? (
                            <Badge variant="outline" data-gap-deferred>
                              {RESEARCH_COPY.gap.deferredBadge}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="min-w-0 break-words text-caption text-foreground/80">
                          {gap.reason}
                        </p>
                        <p className="min-w-0 break-words text-caption text-muted-foreground">
                          {RESEARCH_COPY.gap.basisLabel}
                          {gap.basis}
                        </p>
                        {gap.related || gap.secondaryRelated ? (
                          <div className="flex min-w-0 flex-wrap items-center gap-1 text-caption text-muted-foreground">
                            <span>{RESEARCH_COPY.gap.relatedLabel}</span>
                            {gap.related ? (
                              <RelatedLink
                                related={gap.related}
                                label="primary"
                                onOpenEntry={onOpenEntry}
                                onOpenRequirement={onOpenRequirement}
                              />
                            ) : null}
                            {gap.secondaryRelated ? (
                              <>
                                {gap.related ? <span aria-hidden="true">·</span> : null}
                                <RelatedLink
                                  related={gap.secondaryRelated}
                                  label="secondary"
                                  onOpenEntry={onOpenEntry}
                                  onOpenRequirement={onOpenRequirement}
                                />
                              </>
                            ) : null}
                          </div>
                        ) : null}
                        <div className="flex min-w-0 flex-wrap items-center gap-1 text-caption text-muted-foreground">
                          <span>{RESEARCH_COPY.gap.sourceLabel}</span>
                          {gap.refs.length === 0 ? (
                            <span>—</span>
                          ) : (
                            gap.refs.map((ref) => {
                              const entryRef = gap.entryId && ref === gap.entryId ? gap.entryId : null;
                              const materialRef = /^MAT-\d+/i.test(ref) ? ref : null;
                              if (entryRef && onOpenEntry) {
                                return (
                                  <button
                                    key={ref}
                                    type="button"
                                    data-gap-ref={ref}
                                    onClick={() => onOpenEntry(entryRef)}
                                    className={cn(
                                      "rounded px-1 font-mono text-primary underline-offset-2 hover:underline",
                                      focusRing(),
                                    )}
                                  >
                                    {ref}
                                  </button>
                                );
                              }
                              if (materialRef && onOpenMaterial) {
                                return (
                                  <button
                                    key={ref}
                                    type="button"
                                    data-gap-ref={ref}
                                    onClick={() => onOpenMaterial(materialRef)}
                                    className={cn(
                                      "rounded px-1 font-mono text-primary underline-offset-2 hover:underline",
                                      focusRing(),
                                    )}
                                  >
                                    {ref}
                                  </button>
                                );
                              }
                              return (
                                <span key={ref} data-gap-ref={ref} className="font-mono">
                                  {ref}
                                </span>
                              );
                            })
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}

      <section
        aria-label={RESEARCH_COPY.gap.followUpTitle}
        data-follow-up-list
        className="grid min-w-0 gap-2 rounded-xl border bg-card p-3"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.gap.followUpTitle}</h3>
          <Badge variant="outline" className="tabular-nums">
            {items.length}
          </Badge>
        </div>
        {materialSnapshot.length > 0 ? (
          <p className="text-caption text-muted-foreground">
            {RESEARCH_COPY.gap.snapshotHint(materialSnapshot.length)}
          </p>
        ) : null}
        {items.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.gap.followUpEmpty}</p>
        ) : (
          <ul className="grid min-w-0 gap-2">
            {items.map((item) => {
              const match = matchByItem.get(item.id);
              const gap = gapById.get(item.gapId);
              const corresponding = gap
                ? gapSourceLabel(gap.related, gap.secondaryRelated)
                : item.sourceRefs.join("、");
              const answeredMaterialName = item.answerMaterialId
                ? materialDisplayName(
                    (catalog?.materials ?? []).find(
                      (material) => material.materialId === item.answerMaterialId,
                    ),
                    item.answerMaterialId,
                  )
                : "—";
              return (
                <li
                  key={item.id}
                  data-follow-up-item={item.id}
                  data-follow-up-status={item.status}
                  className="grid min-w-0 gap-1.5 rounded-lg border bg-background px-2.5 py-2"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-mono text-caption text-muted-foreground">{item.id}</span>
                    <Badge variant="outline">{GAP_KIND_LABELS[item.kind]}</Badge>
                    <Badge
                      variant={item.status === "answered" ? "secondary" : "outline"}
                      data-follow-up-status-badge
                    >
                      {item.status === "answered" ? (
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                      ) : (
                        <CircleDashed className="size-3" aria-hidden="true" />
                      )}
                      {item.status === "answered"
                        ? RESEARCH_COPY.gap.statusAnswered
                        : RESEARCH_COPY.gap.statusOpen}
                    </Badge>
                    {corresponding ? (
                      <span
                        data-follow-up-corresponding={item.id}
                        className="min-w-0 break-words text-caption text-muted-foreground"
                      >
                        {RESEARCH_COPY.gap.correspondingLabel} {corresponding}
                      </span>
                    ) : null}
                  </div>
                  <label className="grid gap-1">
                    <span className="text-caption text-muted-foreground">
                      {RESEARCH_COPY.gap.questionLabel}
                    </span>
                    <Textarea
                      data-follow-up-question
                      aria-label={`${item.id} ${RESEARCH_COPY.gap.questionLabel}`}
                      value={item.question}
                      rows={2}
                      onChange={(event) => {
                        const value = event.target.value;
                        setItems((current) =>
                          current.map((candidate) =>
                            candidate.id === item.id ? { ...candidate, question: value } : candidate,
                          ),
                        );
                      }}
                    />
                  </label>
                  {item.sourceRefs.length > 0 ? (
                    <p className="min-w-0 break-words text-caption text-muted-foreground">
                      {RESEARCH_COPY.gap.sourceLabel}{item.sourceRefs.join("、")}
                    </p>
                  ) : null}
                  {item.status === "answered" ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <p
                        className="min-w-0 break-words text-caption text-muted-foreground"
                        data-follow-up-answered={item.id}
                        data-follow-up-answer-source={item.answerSource ?? "manual"}
                      >
                        {item.answerMaterialId
                          ? RESEARCH_COPY.gap.answeredDetail(
                              answeredMaterialName,
                              item.answerAnchor,
                              item.answeredAt ?? "—",
                            )
                          : RESEARCH_COPY.gap.answeredWith("—", item.answeredAt ?? "—")}
                      </p>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-follow-up-revert={item.id}
                        disabled={busy !== null}
                        onClick={() => void revertAnswer(item)}
                        className={cn(focusRing())}
                      >
                        <RotateCcw aria-hidden="true" />
                        {RESEARCH_COPY.gap.revertAnswer}
                      </Button>
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {match ? (
                        <>
                          <span
                            data-follow-up-match={item.id}
                            className="min-w-0 break-words rounded-md border border-primary/30 bg-primary/5 px-2 py-1 text-caption"
                          >
                            {RESEARCH_COPY.gap.suspected(match.materialId)}
                            {match.quote ? ` · ${match.quote}` : ""}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-follow-up-mark-answered={item.id}
                            disabled={busy !== null}
                            onClick={() => void markAnswered(item, match.materialId, match.anchor)}
                            className={cn(focusRing())}
                          >
                            {RESEARCH_COPY.gap.markAnswered}
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          data-follow-up-mark-answered={item.id}
                          disabled={busy !== null}
                          onClick={() => void markAnswered(item)}
                          className={cn(focusRing())}
                        >
                          {RESEARCH_COPY.gap.markAnswered}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2 border-t pt-2">
          <span
            data-gap-selected-summary
            className="min-w-0 text-caption tabular-nums text-muted-foreground"
          >
            {RESEARCH_COPY.gap.selectedSummary(selected.size, items.length)}
          </span>
          <span className="min-w-0 flex-1" />
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-gap-save
            disabled={items.length === 0 || busy !== null}
            onClick={() => void saveFollowUp()}
            className={cn(focusRing())}
          >
            <Save aria-hidden="true" />
            {busy === "save" ? RESEARCH_COPY.gap.saving : RESEARCH_COPY.gap.save}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-gap-export
            disabled={items.length === 0}
            onClick={() => setExportOpen(true)}
            className={cn(focusRing())}
          >
            <Download aria-hidden="true" />
            {RESEARCH_COPY.gap.export}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-gap-generate
            disabled={selected.size === 0}
            onClick={generateFollowUp}
            className={cn(focusRing())}
          >
            <Plus aria-hidden="true" />
            {RESEARCH_COPY.gap.generate}
          </Button>
        </div>
      </section>

      <section
        aria-label={RESEARCH_COPY.gap.closureTitle}
        data-gap-closure
        className="grid min-w-0 gap-2 rounded-xl border bg-card p-3"
      >
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.gap.closureTitle}</h3>
          <Badge variant="outline" className="tabular-nums">
            {closure.length}
          </Badge>
        </div>
        {closureSummaries.length > 0 ? (
          <ul className="grid min-w-0 gap-1.5" data-closure-summaries>
            {closureSummaries.map((summary) => {
              const seenAnchors = new Set<string>();
              const anchors = summary.anchors.filter((entry) => {
                if (!entry.anchor || seenAnchors.has(entry.anchor)) return false;
                seenAnchors.add(entry.anchor);
                return true;
              });
              return (
                <li
                  key={summary.materialId}
                  data-closure-summary={summary.materialId}
                  className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border bg-background px-2.5 py-2 text-caption"
                >
                  <span className="min-w-0 break-words">
                    {RESEARCH_COPY.gap.closureSummaryPrefix(
                      summary.total,
                      summary.materialName,
                      summary.answered,
                    )}
                  </span>
                  {anchors.length > 0 ? (
                    <span className="flex min-w-0 flex-wrap items-center gap-0.5">
                      <span>{RESEARCH_COPY.gap.summaryOpen}</span>
                      {anchors.map((entry, index) => (
                        <Fragment key={`${entry.itemId}:${entry.anchor}`}>
                          {index > 0 ? <span>{RESEARCH_COPY.gap.listSeparator}</span> : null}
                          <button
                            type="button"
                            data-closure-anchor={`${entry.itemId}:${entry.anchor}`}
                            onClick={() =>
                              onOpenMaterial?.(summary.materialId, entry.anchor)
                            }
                            className={cn(
                              "rounded px-0.5 font-mono text-primary underline-offset-2 hover:underline",
                              focusRing(),
                            )}
                          >
                            {entry.anchor}
                          </button>
                        </Fragment>
                      ))}
                      <span>{RESEARCH_COPY.gap.summaryClose}</span>
                    </span>
                  ) : (
                    <span>{RESEARCH_COPY.gap.sentenceEnd}</span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {closure.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.gap.closureEmpty}</p>
        ) : (
          <ul className="grid min-w-0 gap-1">
            {closure.map((record, index) => (
              <li
                key={`${record.date}-${record.itemId}-${index}`}
                data-closure-record={record.itemId}
                className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption"
              >
                <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="font-mono text-muted-foreground">{record.date}</span>
                <span className="font-mono text-muted-foreground">{record.itemId}</span>
                <span className="min-w-0 break-words">{record.note}</span>
                {record.actor ? (
                  <span className="text-muted-foreground">· {record.actor}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <FollowUpExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        items={items}
        projectName={projectName}
        meta={metaOf()}
        unsaved={unsaved}
        onExported={() => {
          if (unsaved) setNotice(RESEARCH_COPY.gap.exportUnsaved);
        }}
      />
    </section>
  );
}
