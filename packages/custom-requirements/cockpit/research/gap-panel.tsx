"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import type { Project } from "@multica/core/types";
import { AlertCircle, CheckCircle2, CircleDashed, Download, FileText, Plus, Save } from "@multica/ui/icons";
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
import {
  GAP_KIND_LABELS,
  buildFollowUpDocContent,
  buildFollowUpExport,
  buildFollowUpItems,
  deriveGaps,
  followUpDocTitle,
  markFollowUpAnswered,
  matchFollowUpMaterials,
  parseFollowUpDoc,
  type FollowUpClosureRecord,
  type FollowUpDocMeta,
  type FollowUpItem,
  type GapItem,
  type GapKind,
} from "./gap-model";
import { GapOutlineView } from "./gap-outline";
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

function sanitizeFilenamePart(value: string): string {
  return value.trim().replace(/[/\\:*?"<>|\s]+/g, "-") || "项目";
}

function downloadMarkdown(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : "";
  const link = document.createElement("a");
  link.href = url || `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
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
  /** Opens a material referenced by a gap item. */
  onOpenMaterial?: (materialId: string) => void;
  /** MULT-251 refinement summary; when omitted the counts are derived from the catalog. */
  refinement?: CoverageRefinementInput | null;
  /** Gap zone view; `outline` renders the standard-outline coverage view above the lists. */
  view?: "list" | "outline";
  /** Focus one gap section after entering the zone. */
  focusSection?: "missing" | "conflict" | "customer";
  /** Switch the gaps view (the workbench syncs the URL). */
  onChangeView?: (view: "list" | "outline") => void;
}

const SECTION_ORDER: readonly GapKind[] = ["missing", "conflict", "customer"];

export function GapPanel({
  project,
  catalog,
  changes,
  refreshKnowledgeBase,
  confirmedRequirements,
  actor,
  onOpenEntry,
  onOpenMaterial,
  refinement,
  view = "list",
  focusSection,
  onChangeView,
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

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [closure, setClosure] = useState<readonly FollowUpClosureRecord[]>([]);
  const [generatedAt, setGeneratedAt] = useState(() => todayISO());
  const [materialSnapshot, setMaterialSnapshot] = useState<readonly string[]>([]);
  const [liveDoc, setLiveDoc] = useState<{ id: string; revision: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "answer" | null>(null);
  const loadedKeyRef = useRef<string>("");
  const sectionRefs = useRef<Partial<Record<GapKind, HTMLElement | null>>>({});

  // Locate the requested gap section (from an overview todo/card link).
  useEffect(() => {
    if (!focusSection) return;
    const target = sectionRefs.current[focusSection];
    if (!target) return;
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
    }
    const heading = target.querySelector<HTMLElement>("h3");
    heading?.focus();
  }, [focusSection]);

  const followUpDoc = useMemo(() => latestFollowUpDoc(catalog), [catalog]);
  const followUpDocId = followUpDoc?.docId ?? null;
  const followUpDocRevision = followUpDoc?.revision ?? null;

  // Switching Multica project clears every in-memory selection and list.
  useEffect(() => {
    loadedKeyRef.current = "";
    setSelected(new Set());
    setItems([]);
    setClosure([]);
    setGeneratedAt(todayISO());
    setMaterialSnapshot([]);
    setLiveDoc(null);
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
      setNotice(RESEARCH_COPY.gap.saved(saved.revision));
      refreshKnowledgeBase();
    } catch (saveError) {
      const conflict = isRevisionConflict(saveError);
      setError(
        conflict
          ? RESEARCH_COPY.gap.conflictHint
          : `${RESEARCH_COPY.gap.saveFailed}${errorText(saveError)}`,
      );
      if (conflict) refreshKnowledgeBase();
    } finally {
      setBusy(null);
    }
  };

  const markAnswered = async (item: FollowUpItem, materialId?: string) => {
    if (busy) return;
    setBusy("answer");
    setError(null);
    setNotice(null);
    try {
      const nextMeta = markFollowUpAnswered({
        meta: metaOf(),
        itemId: item.id,
        materialId,
        actor,
      });
      setItems([...nextMeta.items]);
      setClosure([...nextMeta.closure]);
      const saved = await persistMeta(nextMeta, `追问项 ${item.id} 标为已回答`);
      setLiveDoc(saved);
      loadedKeyRef.current = `${project.id}:${saved.id}:${saved.revision}`;
      setNotice(RESEARCH_COPY.gap.saved(saved.revision));
      refreshKnowledgeBase();
    } catch (answerError) {
      const conflict = isRevisionConflict(answerError);
      setError(
        conflict
          ? RESEARCH_COPY.gap.conflictHint
          : `${RESEARCH_COPY.gap.saveFailed}${errorText(answerError)}`,
      );
      if (conflict) refreshKnowledgeBase();
    } finally {
      setBusy(null);
    }
  };

  const exportFollowUp = () => {
    setError(null);
    const meta = metaOf();
    const text = buildFollowUpExport({ projectName, meta });
    const date = generatedAt.replace(/-/g, "") || todayISO().replace(/-/g, "");
    downloadMarkdown(`追问清单-${sanitizeFilenamePart(projectName)}-${date}.md`, text);
    if (!liveDoc && !followUpDocId) setNotice(RESEARCH_COPY.gap.exportUnsaved);
  };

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

  return (
    <section aria-label={RESEARCH_COPY.gap.title} data-gap-panel className="grid min-h-0 gap-4">
      <div className="min-w-0">
        <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.gap.title}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.gap.hint}</p>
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

      {view === "outline" ? (
        <div className="grid min-w-0 gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-gap-outline-back
            onClick={() => onChangeView?.("list")}
            className={cn("self-start", focusRing())}
          >
            {RESEARCH_COPY.gap.outlineBackToList}
          </Button>
          <GapOutlineView coverage={gaps.coverage} />
        </div>
      ) : null}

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

      {SECTION_ORDER.map((kind) => {
        const sectionGaps = sectionItems[kind];
        const allSelected =
          sectionGaps.length > 0 && sectionGaps.every((gap) => selected.has(gap.id));
        return (
          <section
            key={kind}
            ref={(node) => {
              sectionRefs.current[kind] = node;
            }}
            data-gap-section={kind}
            aria-label={sectionTitle[kind]}
            className="grid min-w-0 gap-2 rounded-xl border bg-card p-3"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 tabIndex={-1} className="text-label font-semibold outline-none">
                {sectionTitle[kind]}
              </h3>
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
                      <p className="min-w-0 break-words text-caption text-foreground/80">{gap.reason}</p>
                      <p className="min-w-0 break-words text-caption text-muted-foreground">
                        {RESEARCH_COPY.gap.basisLabel}{gap.basis}
                      </p>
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
      })}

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
          <span className="text-caption text-muted-foreground">
            {RESEARCH_COPY.gap.generateHint(selected.size)}
          </span>
          <span className="min-w-0 flex-1" />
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
            onClick={exportFollowUp}
            className={cn(focusRing())}
          >
            <Download aria-hidden="true" />
            {RESEARCH_COPY.gap.export}
          </Button>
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
                    {gap?.title ? (
                      <span className="min-w-0 truncate text-caption text-muted-foreground">
                        {gap.title}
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
                    <p className="text-caption text-muted-foreground" data-follow-up-answered>
                      {RESEARCH_COPY.gap.answeredWith(
                        item.answerMaterialId ?? "MAT",
                        item.answeredAt ?? "—",
                      )}
                    </p>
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
                            onClick={() => void markAnswered(item, match.materialId)}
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
    </section>
  );
}
