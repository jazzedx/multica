"use client";

import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { docCommentsOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { useCreateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions, workflowMiddleKeys } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { projectDetailOptions } from "@multica/core/projects/queries";
import type { IssuePriority, Project } from "@multica/core/types";
import { AlertCircle, ArrowRight, FileText, LoaderCircle, Send, Upload } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { ContractRecord, OmacRequirementContext } from "@multica/custom-omac/model";
import { useOptionalNavigation } from "@multica/views/navigation";
import { requirementProgress } from "../model";
import {
  REQUIREMENT_SOURCES,
  withSourceTrace,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  type RequirementSource,
} from "../../model";
import { RequirementDetail } from "../requirement-detail";
import type { RequirementPrdSource } from "../requirement-context";
import {
  requirementOriginLabel,
  workbenchSliceLabel,
  workbenchUrl,
  type WorkbenchRequirement,
} from "../workbench-model";
import { askResearchAssistant, type ResearchAssistantZone } from "./api";
import { RESEARCH_COPY } from "./copy";
import {
  KNOWLEDGE_ENTRY_STATUSES,
  MATERIAL_TYPES,
  PRIORITY_OPTIONS,
  appendMaterialAttachment,
  assistantTraceComment,
  candidateInitialStatus,
  categoryForEntry,
  isOpenQuestion,
  knowledgeBaseSummary,
  knowledgeLinkedToMaterial,
  materialDocTitle,
  nextKnowledgeId,
  nextMaterialId,
  openQuestions,
  parseMaterialAttachments,
  replaceMaterialSearchableText,
  renderMaterialDoc,
  splitIdField,
  todayISO,
  upsertKnowledgeEntry,
  hasKnowledgeEntry,
  type KnowledgeBaseCategory,
  type KnowledgeBaseEntry,
  type KnowledgeBaseMaterial,
  type ProjectKnowledgeBase,
} from "./model";
import { useProjectKnowledgeBase } from "./use-knowledge-base";

type ResearchZone = "overview" | "materials" | "knowledge" | "output";

const RESEARCH_ZONES: readonly ResearchZone[] = ["overview", "materials", "knowledge", "output"];

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-label font-medium text-foreground">
        {label}
      </label>
      {children}
      {hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function StatePanel({
  text,
  tone,
  loading,
  action,
  title,
}: {
  text?: string;
  tone?: "destructive";
  loading?: boolean;
  action?: React.ReactNode;
  title?: string;
}) {
  const destructive = tone === "destructive";
  return (
    <div
      role={destructive ? "alert" : "status"}
      className={cn(
        "grid min-h-32 place-items-center rounded-xl border border-dashed p-6 text-center",
        destructive
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "text-muted-foreground",
      )}
    >
      <div className="grid max-w-md justify-items-center gap-2">
        {title ? <p className="text-title-sm font-semibold text-foreground">{title}</p> : null}
        <p className="flex items-center gap-2 text-body">
          {loading ? (
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : destructive ? (
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          ) : null}
          {text}
        </p>
        {action}
      </div>
    </div>
  );
}

function ErrorLine({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export interface ResearchWorkbenchProps {
  wsId: string;
  slug: string;
  project: Project;
  candidates: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
  requirementContext: OmacRequirementContext | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
}

export function ResearchWorkbench({
  wsId,
  slug,
  project,
  candidates,
  selected,
  contracts,
  prd,
  requirementContext,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
}: ResearchWorkbenchProps) {
  const navigation = useOptionalNavigation();
  const knowledgeBase = useProjectKnowledgeBase(wsId, project.id);
  const [zone, setZone] = useState<ResearchZone>("overview");
  const [selectedMaterialDocId, setSelectedMaterialDocId] = useState<string | null>(null);
  const [selectedCategoryKey, setSelectedCategoryKey] = useState<string | null>(null);
  const catalog = knowledgeBase.catalog;

  const openKnowledgeCategory = (key: string) => {
    setSelectedCategoryKey(key);
    setZone("knowledge");
  };

  const openMaterial = (docId: string | null) => {
    setSelectedMaterialDocId(docId);
    setZone("materials");
  };

  const goDocsAnalysis = (requirementId?: string | null) => {
    if (!navigation) return;
    navigation.push(
      workbenchUrl(slug, "docs", {
        project: project.id,
        req: requirementId ?? null,
      }),
    );
  };

  const knowledgeGate = (content: React.ReactNode) => {
    if (knowledgeBase.isLoading) {
      return <StatePanel loading text={RESEARCH_COPY.loadingKnowledgeBase} />;
    }
    if (knowledgeBase.isError) {
      return (
        <StatePanel
          tone="destructive"
          text={`${RESEARCH_COPY.loadKnowledgeBaseFailed}：${errorText(knowledgeBase.error)}`}
          action={
            <Button type="button" variant="outline" size="sm" onClick={knowledgeBase.refresh}>
              {RESEARCH_COPY.retry}
            </Button>
          }
        />
      );
    }
    if (!catalog) {
      return <StatePanel text={RESEARCH_COPY.loadingKnowledgeBase} loading />;
    }
    return content;
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div
        role="tablist"
        aria-label={RESEARCH_COPY.zonesLabel}
        className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1"
      >
        {RESEARCH_ZONES.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={zone === key}
            onClick={() => setZone(key)}
            className={cn(
              "rounded-md px-3 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
              "hover:text-foreground",
              focusRing(),
              "motion-reduce:transition-none",
              zone === key
                ? "bg-background font-medium text-foreground shadow-sm"
                : "text-muted-foreground",
            )}
          >
            {RESEARCH_COPY.zoneLabels[key]}
          </button>
        ))}
      </div>

      <section
        role="tabpanel"
        aria-label={RESEARCH_COPY.zoneLabels[zone]}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      >
        {zone === "overview"
          ? knowledgeGate(
              <OverviewZone
                catalog={catalog}
                candidates={candidates}
                onOpenMaterials={openMaterial}
                onOpenKnowledgeCategory={openKnowledgeCategory}
                onOpenKnowledge={() => setZone("knowledge")}
                onOpenOutput={() => setZone("output")}
              />,
            )
          : zone === "materials"
            ? knowledgeGate(
                <MaterialsZone
                  wsId={wsId}
                  projectId={project.id}
                  catalog={catalog!}
                  refreshKnowledgeBase={knowledgeBase.refresh}
                  selectedDocId={selectedMaterialDocId}
                  onSelectDocId={setSelectedMaterialDocId}
                />,
              )
            : zone === "knowledge"
              ? knowledgeGate(
                  <KnowledgeZone
                    wsId={wsId}
                    projectId={project.id}
                    catalog={catalog!}
                    refreshKnowledgeBase={knowledgeBase.refresh}
                    selectedCategoryKey={selectedCategoryKey}
                    onSelectCategoryKey={setSelectedCategoryKey}
                    onGoDocsAnalysis={() => goDocsAnalysis(selected?.id ?? null)}
                  />,
                )
              : (
                  <OutputZone
                    wsId={wsId}
                    project={project}
                    candidates={candidates}
                    selected={selected}
                    contracts={contracts}
                    prd={prd}
                    requirementContext={requirementContext}
                    catalog={catalog}
                    onSelectRequirement={onSelectRequirement}
                    onChanged={onChanged}
                    onOpenWorkbench={onOpenWorkbench}
                    onGoDocsAnalysis={goDocsAnalysis}
                  />
                )}
      </section>
    </div>
  );
}

function OverviewZone({
  catalog,
  candidates,
  onOpenMaterials,
  onOpenKnowledgeCategory,
  onOpenKnowledge,
  onOpenOutput,
}: {
  catalog: ProjectKnowledgeBase | null;
  candidates: readonly WorkbenchRequirement[];
  onOpenMaterials: (docId: string | null) => void;
  onOpenKnowledgeCategory: (key: string) => void;
  onOpenKnowledge: () => void;
  onOpenOutput: () => void;
}) {
  const summary = useMemo(() => knowledgeBaseSummary(catalog), [catalog]);
  const pendingQuestions = useMemo(
    () => openQuestions(catalog).filter((entry) => entry.status === "待确认" || entry.status === ""),
    [catalog],
  );
  const pendingMaterials = useMemo(
    () =>
      (catalog?.materials ?? []).filter(
        (material) => material.status === "待处理" || material.status === "处理中" || !material.status,
      ),
    [catalog],
  );
  const knowledgeEntries = useMemo(
    () => (catalog?.knowledge ?? []).flatMap((category) => category.entries),
    [catalog],
  );
  const stats = [
    {
      key: "materials",
      label: RESEARCH_COPY.statMaterials,
      count: summary.materials,
      action: RESEARCH_COPY.statOpenMaterials,
      onOpen: () => onOpenMaterials(null),
    },
    {
      key: "knowledge",
      label: RESEARCH_COPY.statKnowledge,
      count: summary.knowledgeEntries,
      action: RESEARCH_COPY.statOpenKnowledge,
      onOpen: onOpenKnowledge,
    },
    {
      key: "openQuestions",
      label: RESEARCH_COPY.statOpenQuestions,
      count: summary.pendingOpenQuestions,
      action: RESEARCH_COPY.statOpenQuestionsAction,
      onOpen: () => {
        if (catalog?.knowledge.some((category) => category.prefix.toUpperCase() === "OQ")) {
          onOpenKnowledgeCategory(
            catalog.knowledge.find((category) => category.prefix.toUpperCase() === "OQ")!.key,
          );
        } else {
          onOpenKnowledge();
        }
      },
    },
    {
      key: "candidates",
      label: RESEARCH_COPY.statCandidates,
      count: candidates.length,
      action: RESEARCH_COPY.statOpenCandidates,
      onOpen: onOpenOutput,
    },
  ];

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.overviewTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.overviewHint}</p>
      </div>

      <ul aria-label={RESEARCH_COPY.overviewTitle} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <li
            key={stat.key}
            data-stat={stat.key}
            className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4"
          >
            <span className="text-caption text-muted-foreground">{stat.label}</span>
            <span className="font-heading text-title font-semibold tabular-nums">{stat.count}</span>
            <Button type="button" variant="outline" size="xs" className="self-start" onClick={stat.onOpen}>
              {stat.action}
            </Button>
          </li>
        ))}
      </ul>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label={RESEARCH_COPY.pendingTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.pendingTitle}</h3>
          {pendingQuestions.length === 0 && pendingMaterials.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">{RESEARCH_COPY.pendingEmpty}</p>
          ) : (
            <div className="mt-3 grid gap-3">
              {pendingQuestions.length > 0 ? (
                <div className="grid gap-2">
                  <p className="text-caption font-medium text-muted-foreground">
                    {RESEARCH_COPY.pendingOpenQuestions}
                  </p>
                  <ul className="grid gap-1.5">
                    {pendingQuestions.map((entry) => {
                      const category = categoryForEntry(catalog, entry.id);
                      return (
                        <li
                          key={entry.id}
                          data-pending-entry={entry.id}
                          className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1.5"
                        >
                          <span className="min-w-0 flex-1 break-words text-label">
                            <span className="mr-1.5 font-mono text-caption text-muted-foreground">{entry.id}</span>
                            {entry.title}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => {
                              if (category) onOpenKnowledgeCategory(category.key);
                              else onOpenKnowledge();
                            }}
                          >
                            {RESEARCH_COPY.goZone}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {pendingMaterials.length > 0 ? (
                <div className="grid gap-2">
                  <p className="text-caption font-medium text-muted-foreground">
                    {RESEARCH_COPY.pendingMaterials}
                  </p>
                  <ul className="grid gap-1.5">
                    {pendingMaterials.map((material) => (
                      <li
                        key={material.docId ?? material.materialId}
                        data-pending-material={material.materialId}
                        className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5"
                      >
                        <span className="min-w-0 flex-1 truncate text-label">
                          <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                            {material.materialId}
                          </span>
                          {material.name}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => onOpenMaterials(material.docId)}
                        >
                          {RESEARCH_COPY.goZone}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>

        <section aria-label={RESEARCH_COPY.recentTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.recentTitle}</h3>
          {catalog && catalog.materials.length === 0 && knowledgeEntries.length === 0 && candidates.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">{RESEARCH_COPY.recentEmpty}</p>
          ) : (
            <div className="mt-3 grid gap-3">
              {candidates.length > 0 ? (
                <div className="grid gap-1.5">
                  <p className="text-caption font-medium text-muted-foreground">
                    {RESEARCH_COPY.recentCandidates}
                  </p>
                  <ul className="grid gap-1">
                    {candidates.slice(0, 5).map((row) => (
                      <li key={row.id} className="truncate text-label">
                        <span className="mr-1.5 font-mono text-caption text-muted-foreground">{row.id}</span>
                        {row.title}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {catalog && catalog.materials.length > 0 ? (
                <div className="grid gap-1.5">
                  <p className="text-caption font-medium text-muted-foreground">
                    {RESEARCH_COPY.recentMaterials}
                  </p>
                  <ul className="grid gap-1">
                    {catalog.materials.slice(0, 5).map((material) => (
                      <li key={material.docId ?? material.materialId} className="truncate text-label">
                        <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                          {material.materialId}
                        </span>
                        {material.name}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {knowledgeEntries.length > 0 ? (
                <div className="grid gap-1.5">
                  <p className="text-caption font-medium text-muted-foreground">
                    {RESEARCH_COPY.recentKnowledge}
                  </p>
                  <ul className="grid gap-1">
                    {knowledgeEntries.slice(0, 5).map((entry) => (
                      <li key={entry.id} className="truncate text-label">
                        <span className="mr-1.5 font-mono text-caption text-muted-foreground">{entry.id}</span>
                        {entry.title}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function MaterialsZone({
  wsId,
  projectId,
  catalog,
  refreshKnowledgeBase,
  selectedDocId,
  onSelectDocId,
}: {
  wsId: string;
  projectId: string;
  catalog: ProjectKnowledgeBase;
  refreshKnowledgeBase: () => void;
  selectedDocId: string | null;
  onSelectDocId: (docId: string | null) => void;
}) {
  const createDoc = useCreateDoc();
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [materialType, setMaterialType] = useState<string>("访谈纪要");
  const [source, setSource] = useState("");
  const [collectedAt, setCollectedAt] = useState(() => todayISO());
  const [related, setRelated] = useState("");
  const [searchable, setSearchable] = useState("");
  const [createPending, setCreatePending] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);

  const materials = catalog.materials;
  const selected: KnowledgeBaseMaterial | null =
    materials.find((material) => material.docId === selectedDocId) ?? materials[0] ?? null;
  const materialsFolderId = catalog.tree.folders.materials.id;

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (createPending) return;
    if (!title.trim()) {
      setCreateError(RESEARCH_COPY.materialTitleRequired);
      return;
    }
    if (!source.trim()) {
      setCreateError(RESEARCH_COPY.materialSourceRequired);
      return;
    }
    if (!materialsFolderId || !catalog.exists) {
      setCreateError(RESEARCH_COPY.knowledgeBaseMissing);
      return;
    }
    setCreatePending(true);
    setCreateError(null);
    setCreatedNotice(null);
    try {
      const materialId = nextMaterialId(materials);
      const docTitle = materialDocTitle(materialId, title);
      const content = renderMaterialDoc({
        materialId,
        name: title,
        materialType,
        source,
        collectedAt: collectedAt || todayISO(),
        relatedRequirements: splitIdField(related),
        status: "待处理",
        searchableText: searchable,
      });
      const doc = await createDoc.mutateAsync({
        title: docTitle,
        content,
        folderId: materialsFolderId,
        message: "调研工作台新建素材",
      });
      setTitle("");
      setSource("");
      setRelated("");
      setSearchable("");
      setShowCreate(false);
      setCreatedNotice(`${materialId} ${title.trim()}`);
      onSelectDocId(doc.id);
      refreshKnowledgeBase();
    } catch (error) {
      setCreateError(`${RESEARCH_COPY.materialCreateFailed}${errorText(error)}`);
    } finally {
      setCreatePending(false);
    }
  };

  return (
    <div className="grid min-h-0 gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.materialsTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.materialsHint}</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => setShowCreate((value) => !value)}>
          {RESEARCH_COPY.newMaterial}
        </Button>
      </div>

      {createdNotice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {`已创建素材文档 ${createdNotice}`}
        </p>
      ) : null}

      {showCreate ? (
        <form
          aria-label={RESEARCH_COPY.newMaterial}
          onSubmit={submitCreate}
          className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
        >
          <Field id="research-material-title" label={RESEARCH_COPY.materialTitleLabel}>
            <input
              id="research-material-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className={inputClass}
              placeholder="例如：门店补货访谈纪要"
            />
          </Field>
          <Field id="research-material-type" label={RESEARCH_COPY.materialTypeLabel}>
            <select
              id="research-material-type"
              value={materialType}
              onChange={(event) => setMaterialType(event.target.value)}
              className={inputClass}
            >
              {MATERIAL_TYPES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
          <Field id="research-material-source" label={RESEARCH_COPY.materialSourceLabel}>
            <input
              id="research-material-source"
              value={source}
              onChange={(event) => setSource(event.target.value)}
              className={inputClass}
              placeholder={RESEARCH_COPY.materialSourcePlaceholder}
            />
          </Field>
          <Field id="research-material-collected" label={RESEARCH_COPY.materialCollectedAtLabel}>
            <input
              id="research-material-collected"
              type="date"
              value={collectedAt}
              onChange={(event) => setCollectedAt(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field
            id="research-material-related"
            label={RESEARCH_COPY.materialRelatedLabel}
            hint={RESEARCH_COPY.materialRelatedPlaceholder}
          >
            <input
              id="research-material-related"
              value={related}
              onChange={(event) => setRelated(event.target.value)}
              className={inputClass}
              placeholder={RESEARCH_COPY.materialRelatedPlaceholder}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field
              id="research-material-searchable"
              label={RESEARCH_COPY.materialSearchableLabel}
              hint={RESEARCH_COPY.materialSearchableHint}
            >
              <textarea
                id="research-material-searchable"
                value={searchable}
                onChange={(event) => setSearchable(event.target.value)}
                rows={4}
                className={inputClass}
                placeholder={RESEARCH_COPY.materialSearchablePlaceholder}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={createPending}>
              {createPending ? RESEARCH_COPY.creatingMaterial : RESEARCH_COPY.createMaterial}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setShowCreate(false);
                setCreateError(null);
              }}
            >
              {RESEARCH_COPY.materialCancelEdit}
            </Button>
            {createError ? <ErrorLine>{createError}</ErrorLine> : null}
          </div>
        </form>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <section aria-label={RESEARCH_COPY.materialListTitle} className="flex min-w-0 flex-col gap-2">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.materialListTitle}</h3>
          {materials.length === 0 ? (
            <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
              {RESEARCH_COPY.materialEmpty}
            </p>
          ) : (
            <ul className="grid gap-1.5">
              {materials.map((material) => {
                const rowSelected = selected?.docId === material.docId;
                return (
                  <li key={material.docId ?? material.materialId}>
                    <button
                      type="button"
                      data-material={material.materialId}
                      aria-pressed={rowSelected}
                      disabled={!material.docId}
                      onClick={() => onSelectDocId(material.docId)}
                      className={cn(
                        "flex w-full min-w-0 flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors duration-150",
                        "hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60",
                        focusRing(),
                        "motion-reduce:transition-none",
                        rowSelected ? "border-primary/40 bg-primary/5" : "bg-card",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="shrink-0 font-mono text-caption text-muted-foreground">
                          {material.materialId || "未编号"}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-label font-medium">
                          {material.name || material.docTitle}
                        </span>
                      </span>
                      <span className="truncate text-caption text-muted-foreground">
                        {[material.materialType, material.source, material.status].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="flex min-w-0 flex-col gap-4">
          {selected ? (
            <MaterialDetail
              key={selected.docId ?? selected.materialId}
              wsId={wsId}
              catalog={catalog}
              material={selected}
              refreshKnowledgeBase={refreshKnowledgeBase}
            />
          ) : (
            <div className="rounded-xl border border-dashed p-6 text-center text-caption text-muted-foreground">
              {RESEARCH_COPY.materialDetailEmpty}
            </div>
          )}
          <AssistantPanel
            wsId={wsId}
            projectId={projectId}
            zone="research.materials"
            targetDoc={selected?.docId ? { id: selected.docId, title: selected.docTitle || selected.name } : null}
          />
        </div>
      </div>
    </div>
  );
}

function MaterialDetail({
  wsId,
  catalog,
  material,
  refreshKnowledgeBase,
}: {
  wsId: string;
  catalog: ProjectKnowledgeBase;
  material: KnowledgeBaseMaterial;
  refreshKnowledgeBase: () => void;
}) {
  const updateDoc = useUpdateDoc();
  const docId = material.docId;
  const docQuery = useQuery({
    queryKey: ["custom-requirements", "material-doc", wsId, docId ?? "none"],
    queryFn: () => api.getDoc(docId!),
    enabled: Boolean(docId),
    staleTime: 0,
  });
  const [editing, setEditing] = useState(false);
  const [bodyText, setBodyText] = useState(material.searchableText);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const linkedKnowledge = useMemo(
    () => knowledgeLinkedToMaterial(catalog, material.materialId),
    [catalog, material.materialId],
  );
  const attachments = docQuery.data ? parseMaterialAttachments(docQuery.data.content) : [];

  const saveBody = async () => {
    if (!docId || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const fresh = await api.getDoc(docId);
      const content = replaceMaterialSearchableText(fresh.content, bodyText);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: fresh.revision,
        content,
        message: "补录素材正文",
      });
      refreshKnowledgeBase();
      await docQuery.refetch();
      setEditing(false);
    } catch (error) {
      setSaveError(`${RESEARCH_COPY.materialSaveFailed}${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  };

  const uploadFile = async (file: File) => {
    if (!docId || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      const attachment = await api.uploadFile(file);
      const fresh = await api.getDoc(docId);
      const content = appendMaterialAttachment(fresh.content, {
        name: attachment.filename || file.name,
        url: attachment.url,
      });
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: fresh.revision,
        content,
        message: `上传素材附件 ${attachment.filename || file.name}`,
      });
      refreshKnowledgeBase();
      await docQuery.refetch();
    } catch (error) {
      setUploadError(`${RESEARCH_COPY.materialUploadFailed}${errorText(error)}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <section aria-label={RESEARCH_COPY.materialDetailTitle} className="grid gap-4 rounded-xl border bg-card p-4">
      <div className="min-w-0">
        <h3 className="font-heading text-title-sm font-semibold">
          <span className="mr-2 font-mono text-label text-muted-foreground">{material.materialId}</span>
          {material.name || material.docTitle}
        </h3>
        <p className="mt-1 break-words text-caption text-muted-foreground">{material.docTitle}</p>
      </div>

      <dl className="grid gap-2 text-label sm:grid-cols-2">
        <div>
          <dt className="text-caption text-muted-foreground">{RESEARCH_COPY.materialTypeLabel}</dt>
          <dd>{material.materialType || RESEARCH_COPY.materialNone}</dd>
        </div>
        <div>
          <dt className="text-caption text-muted-foreground">{RESEARCH_COPY.materialSourceLabel}</dt>
          <dd className="break-words">{material.source || RESEARCH_COPY.materialNone}</dd>
        </div>
        <div>
          <dt className="text-caption text-muted-foreground">{RESEARCH_COPY.materialCollectedAtLabel}</dt>
          <dd>{material.collectedAt || RESEARCH_COPY.materialNone}</dd>
        </div>
        <div>
          <dt className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledgeEntryStatusLabel}</dt>
          <dd>{material.status || RESEARCH_COPY.materialNone}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-caption text-muted-foreground">{RESEARCH_COPY.materialRelatedLabel}</dt>
          <dd className="break-words">
            {material.relatedRequirements.length > 0
              ? material.relatedRequirements.join("、")
              : RESEARCH_COPY.materialNone}
          </dd>
        </div>
      </dl>

      {material.issues.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2">
          <p className="text-caption font-medium text-destructive">{RESEARCH_COPY.materialIssuesTitle}</p>
          <ul className="grid gap-0.5">
            {material.issues.map((issue) => (
              <li key={issue} className="break-words text-caption text-destructive">
                {issue}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-label font-semibold">{RESEARCH_COPY.materialBodyTitle}</h4>
          {!editing ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!docId}
              onClick={() => {
                setBodyText(material.searchableText);
                setSaveError(null);
                setEditing(true);
              }}
            >
              {RESEARCH_COPY.materialEditBody}
            </Button>
          ) : null}
        </div>
        {editing ? (
          <div className="grid gap-2">
            <textarea
              aria-label={RESEARCH_COPY.materialSearchableLabel}
              value={bodyText}
              onChange={(event) => setBodyText(event.target.value)}
              rows={5}
              className={inputClass}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={saving} onClick={() => void saveBody()}>
                {saving ? RESEARCH_COPY.materialSaving : RESEARCH_COPY.materialSaveBody}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setSaveError(null);
                }}
              >
                {RESEARCH_COPY.materialCancelEdit}
              </Button>
              {saveError ? <ErrorLine>{saveError}</ErrorLine> : null}
            </div>
          </div>
        ) : (
          <p className="whitespace-pre-wrap break-words rounded-lg border bg-background px-3 py-2 text-label">
            {material.searchableText || RESEARCH_COPY.materialBodyEmpty}
          </p>
        )}
      </section>

      <section aria-label={RESEARCH_COPY.materialAttachmentsTitle} className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-label font-semibold">{RESEARCH_COPY.materialAttachmentsTitle}</h4>
          <div className="flex items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              aria-label={RESEARCH_COPY.materialUpload}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void uploadFile(file);
              }}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!docId || uploading}
              aria-busy={uploading}
              onClick={() => fileInput.current?.click()}
            >
              {uploading ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Upload aria-hidden="true" />
              )}
              {uploading ? RESEARCH_COPY.materialUploading : RESEARCH_COPY.materialUpload}
            </Button>
          </div>
        </div>
        {uploadError ? <ErrorLine>{uploadError}</ErrorLine> : null}
        {!docId ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialDocMissing}</p>
        ) : docQuery.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {RESEARCH_COPY.loadingKnowledgeBase}
          </p>
        ) : docQuery.isError ? (
          <ErrorLine>{`${RESEARCH_COPY.materialLoadDocFailed}${errorText(docQuery.error)}`}</ErrorLine>
        ) : attachments.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialAttachmentsEmpty}</p>
        ) : (
          <ul className="grid gap-1">
            {attachments.map((attachment) => (
              <li key={`${attachment.name}:${attachment.url}`}>
                <a
                  href={attachment.url}
                  target="_blank"
                  rel="noreferrer"
                  className={cn("break-words text-label text-primary hover:underline", focusRing())}
                >
                  {attachment.name}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={RESEARCH_COPY.materialLinkedKnowledgeTitle} className="grid gap-2">
        <h4 className="text-label font-semibold">{RESEARCH_COPY.materialLinkedKnowledgeTitle}</h4>
        {linkedKnowledge.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialLinkedKnowledgeEmpty}</p>
        ) : (
          <ul className="grid gap-1">
            {linkedKnowledge.map((entry) => (
              <li key={entry.id} className="flex min-w-0 items-center gap-2 text-label">
                <span className="shrink-0 font-mono text-caption text-muted-foreground">{entry.id}</span>
                <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                <EntryStatusBadge entry={entry} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

function EntryStatusBadge({ entry }: { entry: KnowledgeBaseEntry }) {
  const variant =
    entry.status === "已确认" ? "secondary" : entry.status === "已废弃" ? "outline" : "outline";
  return <Badge variant={variant}>{entry.status || RESEARCH_COPY.knowledgePendingBadge}</Badge>;
}

function KnowledgeZone({
  wsId,
  projectId,
  catalog,
  refreshKnowledgeBase,
  selectedCategoryKey,
  onSelectCategoryKey,
  onGoDocsAnalysis,
}: {
  wsId: string;
  projectId: string;
  catalog: ProjectKnowledgeBase;
  refreshKnowledgeBase: () => void;
  selectedCategoryKey: string | null;
  onSelectCategoryKey: (key: string) => void;
  onGoDocsAnalysis: () => void;
}) {
  const updateDoc = useUpdateDoc();
  const categories = catalog.knowledge;
  const active: KnowledgeBaseCategory | null =
    categories.find((category) => category.key === selectedCategoryKey) ?? categories[0] ?? null;
  const [editing, setEditing] = useState<
    | { mode: "create"; categoryKey: string }
    | { mode: "edit"; entry: KnowledgeBaseEntry; categoryKey: string }
    | null
  >(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [related, setRelated] = useState("");
  const [status, setStatus] = useState<string>("待确认");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const allEntryIds = useMemo(
    () => categories.flatMap((category) => category.entries.map((entry) => entry.id)),
    [categories],
  );

  const startCreate = (category: KnowledgeBaseCategory) => {
    setEditing({ mode: "create", categoryKey: category.key });
    setTitle("");
    setContent("");
    setSource("");
    setRelated("");
    setStatus("待确认");
    setFormError(null);
    setNotice(null);
  };

  const startEdit = (entry: KnowledgeBaseEntry, categoryKey: string) => {
    setEditing({ mode: "edit", entry, categoryKey });
    setTitle(entry.title);
    setContent(entry.content);
    setSource(entry.source);
    setRelated(entry.relatedRequirements.join("、"));
    setStatus(entry.status || "待确认");
    setFormError(null);
    setNotice(null);
  };

  const submitEntry = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing || saving) return;
    const category = categories.find((item) => item.key === editing.categoryKey);
    if (!category) return;
    if (!title.trim()) {
      setFormError(RESEARCH_COPY.knowledgeEntryTitleRequired);
      return;
    }
    if (!content.trim()) {
      setFormError(RESEARCH_COPY.knowledgeEntryContentRequired);
      return;
    }
    if (!source.trim()) {
      setFormError(RESEARCH_COPY.knowledgeEntrySourceRequired);
      return;
    }
    const entryId =
      editing.mode === "edit"
        ? editing.entry.id
        : nextKnowledgeId(category.prefix, allEntryIds);
    const draft = {
      id: entryId,
      title: title.trim(),
      content: content.trim(),
      source: source.trim(),
      relatedRequirements: splitIdField(related),
      status,
    };
    setSaving(true);
    setFormError(null);
    try {
      let targetDocId: string | null = null;
      let targetContent: string | null = null;
      let targetRevision = 0;
      const candidatesDocs = [...category.documents];
      if (editing.mode === "edit") {
        for (const summary of candidatesDocs) {
          const doc = await api.getDoc(summary.id);
          if (hasKnowledgeEntry(doc.content, entryId)) {
            targetDocId = doc.id;
            targetContent = doc.content;
            targetRevision = doc.revision;
            break;
          }
        }
      }
      if (!targetDocId) {
        const first = candidatesDocs[0];
        if (!first) {
          setFormError(RESEARCH_COPY.knowledgeEntryDocMissing);
          setSaving(false);
          return;
        }
        const doc = await api.getDoc(first.id);
        targetDocId = doc.id;
        targetContent = doc.content;
        targetRevision = doc.revision;
      }
      const updated = upsertKnowledgeEntry(targetContent ?? "", draft);
      await updateDoc.mutateAsync({
        id: targetDocId,
        baseRevision: targetRevision,
        content: updated,
        message: editing.mode === "edit" ? `编辑知识条目 ${entryId}` : `新增知识条目 ${entryId}`,
      });
      setNotice(`${entryId} ${draft.title}`);
      setEditing(null);
      refreshKnowledgeBase();
    } catch (error) {
      setFormError(`${RESEARCH_COPY.knowledgeEntrySaveFailed}${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  };

  const targetDoc = active?.documents[0]
    ? { id: active.documents[0].id, title: active.documents[0].title }
    : null;

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.knowledgeTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.knowledgeHint}</p>
      </div>

      {categories.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
          {RESEARCH_COPY.knowledgeEmpty}
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <div
            role="group"
            aria-label={RESEARCH_COPY.knowledgeCategoriesLabel}
            className="flex min-w-0 flex-col gap-1.5"
          >
            {categories.map((category) => {
              const activeCategory = active?.key === category.key;
              const openQuestion = category.prefix.toUpperCase() === "OQ";
              return (
                <button
                  key={category.key}
                  type="button"
                  data-category={category.key}
                  aria-pressed={activeCategory}
                  onClick={() => {
                    onSelectCategoryKey(category.key);
                    setEditing(null);
                  }}
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-label transition-colors duration-150",
                    "hover:bg-muted/40",
                    focusRing(),
                    "motion-reduce:transition-none",
                    activeCategory
                      ? openQuestion
                        ? "border-primary/40 bg-primary/5 font-medium"
                        : "border-primary/40 bg-primary/5 font-medium"
                      : "bg-card",
                  )}
                >
                  <span className="min-w-0 truncate">
                    {category.title}
                    <span className="ml-1.5 font-mono text-caption text-muted-foreground">{category.prefix}</span>
                  </span>
                  <Badge variant="outline" className="shrink-0 tabular-nums">
                    {category.entries.length}
                  </Badge>
                </button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            {active ? (
              <section aria-label={active.title} className="grid gap-3 rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-heading text-title-sm font-semibold">
                      {active.title}
                      <span className="ml-2 font-mono text-caption text-muted-foreground">{active.prefix}</span>
                    </h3>
                    <p className="mt-0.5 text-caption text-muted-foreground">
                      {`${active.documents.length} 篇文档 · ${active.entries.length} 条条目`}
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => startCreate(active)}>
                    {RESEARCH_COPY.knowledgeAddEntry}
                  </Button>
                </div>

                {notice ? (
                  <p role="status" className="rounded-md border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
                    {`已保存 ${notice}`}
                  </p>
                ) : null}

                {editing ? (
                  <form
                    aria-label={editing.mode === "edit" ? RESEARCH_COPY.knowledgeEditEntryTitle : RESEARCH_COPY.knowledgeNewEntryTitle}
                    onSubmit={submitEntry}
                    className="grid gap-3 rounded-lg border bg-background p-3 sm:grid-cols-2"
                  >
                    <p className="text-label font-semibold sm:col-span-2">
                      {editing.mode === "edit"
                        ? RESEARCH_COPY.knowledgeEditEntryTitle
                        : RESEARCH_COPY.knowledgeNewEntryTitle}
                    </p>
                    <Field id="research-knowledge-id" label={RESEARCH_COPY.knowledgeIdLabel}>
                      <input
                        id="research-knowledge-id"
                        value={
                          editing.mode === "edit"
                            ? editing.entry.id
                            : nextKnowledgeId(active.prefix, allEntryIds)
                        }
                        readOnly
                        className={inputClass}
                      />
                    </Field>
                    <Field id="research-knowledge-title" label={RESEARCH_COPY.knowledgeEntryTitleLabel}>
                      <input
                        id="research-knowledge-title"
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        className={inputClass}
                      />
                    </Field>
                    <div className="sm:col-span-2">
                      <Field id="research-knowledge-content" label={RESEARCH_COPY.knowledgeEntryContentLabel}>
                        <textarea
                          id="research-knowledge-content"
                          value={content}
                          onChange={(event) => setContent(event.target.value)}
                          rows={3}
                          className={inputClass}
                        />
                      </Field>
                    </div>
                    <Field id="research-knowledge-source" label={RESEARCH_COPY.knowledgeEntrySourceLabel}>
                      <input
                        id="research-knowledge-source"
                        value={source}
                        onChange={(event) => setSource(event.target.value)}
                        className={inputClass}
                        placeholder={RESEARCH_COPY.knowledgeEntrySourcePlaceholder}
                      />
                    </Field>
                    <Field id="research-knowledge-related" label={RESEARCH_COPY.knowledgeEntryRelatedLabel}>
                      <input
                        id="research-knowledge-related"
                        value={related}
                        onChange={(event) => setRelated(event.target.value)}
                        className={inputClass}
                        placeholder={RESEARCH_COPY.materialRelatedPlaceholder}
                      />
                    </Field>
                    <Field
                      id="research-knowledge-status"
                      label={RESEARCH_COPY.knowledgeEntryStatusLabel}
                      hint={RESEARCH_COPY.knowledgeEntryStatusHint}
                    >
                      <select
                        id="research-knowledge-status"
                        value={status}
                        onChange={(event) => setStatus(event.target.value)}
                        className={inputClass}
                      >
                        {KNOWLEDGE_ENTRY_STATUSES.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                      <Button type="submit" size="sm" disabled={saving}>
                        {saving ? RESEARCH_COPY.knowledgeSavingEntry : RESEARCH_COPY.knowledgeSaveEntry}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() => {
                          setEditing(null);
                          setFormError(null);
                        }}
                      >
                        {RESEARCH_COPY.materialCancelEdit}
                      </Button>
                      {formError ? <ErrorLine>{formError}</ErrorLine> : null}
                    </div>
                  </form>
                ) : null}

                {active.entries.length === 0 ? (
                  <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
                    {RESEARCH_COPY.knowledgeEmpty}
                  </p>
                ) : (
                  <ul className="grid gap-2">
                    {active.entries.map((entry) => {
                      const openQuestion = isOpenQuestion(entry);
                      return (
                        <li
                          key={entry.id}
                          data-entry={entry.id}
                          data-open-question={openQuestion ? "true" : undefined}
                          className={cn(
                            "flex min-w-0 flex-col gap-1.5 rounded-xl border p-3",
                            openQuestion ? "border-primary/40 bg-primary/5" : "bg-background",
                          )}
                        >
                          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <p className="break-words text-label font-medium">
                                <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                                  {entry.id}
                                </span>
                                {entry.title}
                              </p>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                              {openQuestion ? (
                                <Badge variant="secondary">{RESEARCH_COPY.knowledgeOpenQuestionBadge}</Badge>
                              ) : null}
                              <EntryStatusBadge entry={entry} />
                            </div>
                          </div>
                          {entry.content ? (
                            <p className="whitespace-pre-wrap break-words text-label text-muted-foreground">
                              {entry.content}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
                            {entry.source ? (
                              <span className="break-words">{`${RESEARCH_COPY.knowledgeSourcePrefix}${entry.source}`}</span>
                            ) : null}
                            <span className="break-words">
                              {`${RESEARCH_COPY.knowledgeRelatedPrefix}${
                                entry.relatedRequirements.length > 0
                                  ? entry.relatedRequirements.join("、")
                                  : RESEARCH_COPY.materialNone
                              }`}
                            </span>
                            {entry.sourceMaterialIds.length > 0 ? (
                              <span className="break-words">
                                {`${RESEARCH_COPY.knowledgeLinkedMaterialPrefix}${entry.sourceMaterialIds.join("、")}`}
                              </span>
                            ) : null}
                          </div>
                          {entry.issues.length > 0 ? (
                            <ul className="grid gap-0.5">
                              {entry.issues.map((issue) => (
                                <li key={issue} className="break-words text-caption text-destructive">
                                  {`${RESEARCH_COPY.knowledgeIssueLabel}：${issue}`}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              aria-label={`${RESEARCH_COPY.knowledgeEditEntry} ${entry.id}`}
                              onClick={() => startEdit(entry, active.key)}
                            >
                              {RESEARCH_COPY.knowledgeEditEntry}
                            </Button>
                            {openQuestion ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                aria-label={`${RESEARCH_COPY.knowledgeAnalyzeEntry} ${entry.id}`}
                                onClick={onGoDocsAnalysis}
                              >
                                <ArrowRight aria-hidden="true" />
                                {RESEARCH_COPY.knowledgeAnalyzeEntry}
                              </Button>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ) : null}

            <AssistantPanel
              wsId={wsId}
              projectId={projectId}
              zone="research.knowledge"
              targetDoc={targetDoc}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function AssistantPanel({
  wsId,
  projectId,
  zone,
  targetDoc,
}: {
  wsId: string;
  projectId: string;
  zone: ResearchAssistantZone;
  targetDoc: { id: string; title: string } | null;
}) {
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [reply, setReply] = useState<{ question: string; answer: string; available: boolean } | null>(null);

  const comments = useQuery({
    ...docCommentsOptions(wsId, targetDoc?.id ?? "none"),
    enabled: Boolean(targetDoc?.id),
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (asking) return;
    const message = question.trim();
    if (!message) {
      setError(RESEARCH_COPY.assistantQuestionRequired);
      return;
    }
    if (!targetDoc) {
      setError(RESEARCH_COPY.assistantNoTarget);
      return;
    }
    setAsking(true);
    setError(null);
    setTraceError(null);
    try {
      const result = await askResearchAssistant({ projectId, zone, message });
      const answer = result.available
        ? result.reply
        : `${RESEARCH_COPY.assistantUnavailable}${result.reason}`;
      setReply({ question: message, answer, available: result.available });
      setQuestion("");
      try {
        await api.createDocComment(targetDoc.id, {
          content: assistantTraceComment(message, answer),
          anchorQuote: targetDoc.title.slice(0, 4000) || "追问助手",
          anchorPrefix: "",
          anchorSuffix: "",
        });
        await queryClient.invalidateQueries({
          queryKey: docCommentsOptions(wsId, targetDoc.id).queryKey,
        });
      } catch (traceFailure) {
        setTraceError(`${RESEARCH_COPY.assistantTraceFailed}${errorText(traceFailure)}`);
      }
    } catch (failure) {
      setError(`${RESEARCH_COPY.assistantFailed}${errorText(failure)}`);
    } finally {
      setAsking(false);
    }
  };

  const recentComments = (comments.data ?? []).slice(-5);

  return (
    <section aria-label={RESEARCH_COPY.assistantTitle} className="grid gap-3 rounded-xl border bg-card p-4">
      <div>
        <h3 className="flex items-center gap-1.5 text-label font-semibold">
          <Send className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {RESEARCH_COPY.assistantTitle}
        </h3>
        <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.assistantHint}</p>
      </div>

      {!targetDoc ? (
        <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-3 text-caption text-muted-foreground">
          {RESEARCH_COPY.assistantNoTarget}
        </p>
      ) : null}

      <form onSubmit={submit} className="grid gap-2">
        <label htmlFor="research-assistant-question" className="sr-only">
          {RESEARCH_COPY.assistantQuestionLabel}
        </label>
        <textarea
          id="research-assistant-question"
          aria-label={RESEARCH_COPY.assistantQuestionLabel}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          rows={2}
          className={inputClass}
          placeholder={RESEARCH_COPY.assistantQuestionPlaceholder}
          disabled={!targetDoc}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" variant="outline" disabled={asking || !targetDoc}>
            {asking ? (
              <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Send aria-hidden="true" />
            )}
            {asking ? RESEARCH_COPY.assistantAsking : RESEARCH_COPY.assistantAsk}
          </Button>
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          {traceError ? <ErrorLine>{traceError}</ErrorLine> : null}
        </div>
      </form>

      {reply ? (
        <div
          data-assistant-reply
          role="status"
          className="grid gap-1 rounded-lg border bg-background px-3 py-2"
        >
          <p className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.assistantReplyTitle}</p>
          <p className="whitespace-pre-wrap break-words text-label">{reply.answer}</p>
        </div>
      ) : null}

      <section aria-label={RESEARCH_COPY.assistantCommentsTitle} className="grid gap-1.5">
        <h4 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.assistantCommentsTitle}</h4>
        {recentComments.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.assistantCommentsEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {recentComments.map((comment) => (
              <li
                key={comment.id}
                className="whitespace-pre-wrap break-words rounded-md bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground"
              >
                {comment.content}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

function OutputZone({
  wsId,
  project,
  candidates,
  selected,
  contracts,
  prd,
  requirementContext,
  catalog,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
  onGoDocsAnalysis,
}: {
  wsId: string;
  project: Project;
  candidates: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
  requirementContext: OmacRequirementContext | null;
  catalog: ProjectKnowledgeBase | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  onGoDocsAnalysis: (requirementId?: string | null) => void;
}) {
  const createIssue = useCreateIssue();
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const projectDetail = useQuery(projectDetailOptions(wsId, project.id));
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [targetVersion, setTargetVersion] = useState("");
  const [traceMaterials, setTraceMaterials] = useState<string[]>([]);
  const [traceKnowledge, setTraceKnowledge] = useState<string[]>([]);
  const [feedback, setFeedback] = useState("");
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);

  const materialOptions = catalog?.materials ?? [];
  const knowledgeOptions = useMemo(
    () => (catalog?.knowledge ?? []).flatMap((category) => category.entries),
    [catalog],
  );
  const selectedCandidate =
    selected && candidates.some((row) => row.id === selected.id) ? selected : null;
  const trace = selectedCandidate?.sourceTrace ?? null;

  const toggle = (list: string[], value: string, update: (next: string[]) => void) => {
    update(list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);
  };

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) {
      setCreateError(RESEARCH_COPY.candidateTitleRequired);
      return;
    }
    const labelIds = resolveRequirementLabels(labels.data ?? [], source);
    if (!labelIds.requirement) {
      setCreateError(RESEARCH_COPY.candidateLabelMissing);
      return;
    }
    setCreating(true);
    setCreateError(null);
    setCreatedNotice(null);
    try {
      const workflow =
        (workflows.data ?? []).find((entry) => entry.id === projectDetail.data?.workflow_id) ??
        (workflows.data ?? []).find((entry) => entry.is_default) ??
        null;
      const status = candidateInitialStatus(workflow ? workflowMiddleKeys(workflow) : []);
      const body = withSourceTrace(description, {
        source,
        materials: traceMaterials,
        knowledge: traceKnowledge,
        feedback,
        note,
      });
      const propertyIds = resolveRequirementProperties(properties.data ?? [], source);
      const created = await createIssue.mutateAsync({
        title: title.trim(),
        description: body,
        status,
        priority,
        project_id: project.id,
        label_ids: [labelIds.requirement, labelIds.source].filter(
          (id): id is string => typeof id === "string",
        ),
        properties: requirementPropertyValues(propertyIds, targetVersion, {
          requirementType: "标准",
          startPhase: "调研",
        }),
      });
      const createdId = created.identifier || created.id;
      setTitle("");
      setDescription("");
      setTargetVersion("");
      setTraceMaterials([]);
      setTraceKnowledge([]);
      setFeedback("");
      setNote("");
      setShowCreate(false);
      setCreatedNotice(RESEARCH_COPY.candidateCreated(createdId));
      onChanged();
      if (createdId) onSelectRequirement(createdId);
    } catch (error) {
      setCreateError(`${RESEARCH_COPY.candidateCreateFailed}${errorText(error)}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.outputTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.outputHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{RESEARCH_COPY.outputCount(candidates.length)}</Badge>
          <Button type="button" size="sm" variant="outline" onClick={() => setShowCreate((value) => !value)}>
            {RESEARCH_COPY.newCandidate}
          </Button>
        </div>
      </div>

      {createdNotice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {createdNotice}
        </p>
      ) : null}

      {showCreate ? (
        <form
          aria-label={RESEARCH_COPY.newCandidate}
          onSubmit={submitCreate}
          className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
        >
          <Field id="research-candidate-title" label={RESEARCH_COPY.candidateTitleLabel}>
            <input
              id="research-candidate-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field id="research-candidate-source" label={RESEARCH_COPY.candidateSourceLabel}>
            <select
              id="research-candidate-source"
              value={source}
              onChange={(event) => setSource(event.target.value as RequirementSource)}
              className={inputClass}
            >
              {REQUIREMENT_SOURCES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
          <Field id="research-candidate-priority" label={RESEARCH_COPY.candidatePriorityLabel}>
            <select
              id="research-candidate-priority"
              value={priority}
              onChange={(event) => setPriority(event.target.value as IssuePriority)}
              className={inputClass}
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Field id="research-candidate-version" label={RESEARCH_COPY.candidateTargetVersionLabel}>
            <input
              id="research-candidate-version"
              value={targetVersion}
              onChange={(event) => setTargetVersion(event.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field id="research-candidate-description" label={RESEARCH_COPY.candidateDescriptionLabel}>
              <textarea
                id="research-candidate-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                className={inputClass}
                placeholder={RESEARCH_COPY.candidateDescriptionPlaceholder}
              />
            </Field>
          </div>

          <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
            <legend className="px-1 text-label font-medium">{RESEARCH_COPY.candidateTraceMaterialsLabel}</legend>
            {materialOptions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialEmpty}</p>
            ) : (
              <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
                {materialOptions.map((material) => (
                  <label key={material.materialId || material.docId} className="flex min-w-0 items-center gap-2 text-label">
                    <input
                      type="checkbox"
                      checked={traceMaterials.includes(material.materialId)}
                      onChange={() => toggle(traceMaterials, material.materialId, setTraceMaterials)}
                    />
                    <span className="min-w-0 truncate">
                      <span className="mr-1 font-mono text-caption text-muted-foreground">{material.materialId}</span>
                      {material.name}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
            <legend className="px-1 text-label font-medium">{RESEARCH_COPY.candidateTraceKnowledgeLabel}</legend>
            {knowledgeOptions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledgeEmpty}</p>
            ) : (
              <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
                {knowledgeOptions.map((entry) => (
                  <label key={entry.id} className="flex min-w-0 items-center gap-2 text-label">
                    <input
                      type="checkbox"
                      checked={traceKnowledge.includes(entry.id)}
                      onChange={() => toggle(traceKnowledge, entry.id, setTraceKnowledge)}
                    />
                    <span className="min-w-0 truncate">
                      <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
                      {entry.title}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <Field id="research-candidate-feedback" label={RESEARCH_COPY.candidateTraceFeedbackLabel}>
            <input
              id="research-candidate-feedback"
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              className={inputClass}
              placeholder={RESEARCH_COPY.candidateTraceFeedbackPlaceholder}
            />
          </Field>
          <Field id="research-candidate-note" label={RESEARCH_COPY.candidateTraceNoteLabel}>
            <input
              id="research-candidate-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className={inputClass}
            />
          </Field>
          <p className="text-caption text-muted-foreground sm:col-span-2">{RESEARCH_COPY.candidateTraceHint}</p>

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={creating}>
              {creating ? RESEARCH_COPY.candidateCreating : RESEARCH_COPY.candidateCreate}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={creating}
              onClick={() => {
                setShowCreate(false);
                setCreateError(null);
              }}
            >
              {RESEARCH_COPY.materialCancelEdit}
            </Button>
            {createError ? <ErrorLine>{createError}</ErrorLine> : null}
          </div>
        </form>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {candidates.length === 0 ? (
            <div className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center">
              <div>
                <p className="font-medium text-foreground">{RESEARCH_COPY.outputEmptyTitle}</p>
                <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.outputEmptyHint}</p>
              </div>
            </div>
          ) : (
            <CandidateTable
              candidates={candidates}
              contracts={contracts}
              selectedId={selectedCandidate?.id ?? null}
              onSelect={onSelectRequirement}
              onGoDocsAnalysis={onGoDocsAnalysis}
              onOpenWorkbench={onOpenWorkbench}
            />
          )}
        </div>

        {selectedCandidate ? (
          <div className="flex min-w-0 flex-col gap-3 xl:w-[380px] xl:shrink-0">
            <section aria-label={RESEARCH_COPY.candidateTraceTitle} className="grid gap-2 rounded-xl border bg-card p-4">
              <h3 className="text-label font-semibold">{RESEARCH_COPY.candidateTraceTitle}</h3>
              {!trace?.present ? (
                <p className="text-caption text-muted-foreground">{RESEARCH_COPY.candidateTraceEmpty}</p>
              ) : (
                <dl className="grid gap-1.5 text-caption">
                  <div className="flex gap-1.5">
                    <dt className="shrink-0 text-muted-foreground">{`${RESEARCH_COPY.candidateTraceSource}：`}</dt>
                    <dd className="break-words">{trace.source ?? RESEARCH_COPY.materialNone}</dd>
                  </div>
                  {trace.materials.length > 0 ? (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 text-muted-foreground">{`${RESEARCH_COPY.candidateTraceMaterials}：`}</dt>
                      <dd className="break-words">{trace.materials.join("、")}</dd>
                    </div>
                  ) : null}
                  {trace.knowledge.length > 0 ? (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 text-muted-foreground">{`${RESEARCH_COPY.candidateTraceKnowledge}：`}</dt>
                      <dd className="break-words">{trace.knowledge.join("、")}</dd>
                    </div>
                  ) : null}
                  {trace.feedback ? (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 text-muted-foreground">{`${RESEARCH_COPY.candidateTraceFeedback}：`}</dt>
                      <dd className="break-words">{trace.feedback}</dd>
                    </div>
                  ) : null}
                  {trace.note ? (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 text-muted-foreground">{`${RESEARCH_COPY.candidateTraceNote}：`}</dt>
                      <dd className="break-words">{trace.note}</dd>
                    </div>
                  ) : null}
                </dl>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {selectedCandidate.requirementType === "轻量" ? (
                  <p className="text-caption text-muted-foreground">{RESEARCH_COPY.candidateLightweightNote}</p>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onGoDocsAnalysis(selectedCandidate.id)}
                  >
                    <ArrowRight aria-hidden="true" />
                    {RESEARCH_COPY.candidateAnalyze}
                  </Button>
                )}
              </div>
            </section>
            <RequirementDetail
              requirement={selectedCandidate}
              contracts={contracts}
              prd={prd}
              requirementContext={requirementContext}
              workbench="research"
              onChanged={onChanged}
              onOpenWorkbench={onOpenWorkbench}
            />
          </div>
        ) : candidates.length > 0 ? (
          <p className="text-caption text-muted-foreground xl:w-[380px] xl:shrink-0">
            {RESEARCH_COPY.candidateSelectHint}
          </p>
        ) : null}
      </div>
      <span className="sr-only">{`${project.id} ${wsId}`}</span>
    </div>
  );
}

function CandidateTable({
  candidates,
  contracts,
  selectedId,
  onSelect,
  onGoDocsAnalysis,
  onOpenWorkbench,
}: {
  candidates: readonly WorkbenchRequirement[];
  contracts: readonly ContractRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onGoDocsAnalysis: (id?: string | null) => void;
  onOpenWorkbench: (href: string | undefined) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-xl border bg-card">
      <table className="w-full min-w-[760px] border-collapse text-left text-label">
        <thead>
          <tr className="bg-muted/40 text-caption text-muted-foreground">
            <th className="px-3 py-2 font-medium">{RESEARCH_COPY.colId}</th>
            <th className="px-3 py-2 font-medium">{RESEARCH_COPY.colTitle}</th>
            <th className="px-3 py-2 font-medium">{RESEARCH_COPY.colStatus}</th>
            <th className="px-3 py-2 font-medium">{RESEARCH_COPY.colOrigin}</th>
            <th className="px-3 py-2 font-medium">{RESEARCH_COPY.colPriority}</th>
            <th className="px-3 py-2 font-medium">{RESEARCH_COPY.colProgress}</th>
            <th className="px-3 py-2 font-medium" />
          </tr>
        </thead>
        <tbody>
          {candidates.map((row) => {
            const rowSelected = row.id === selectedId;
            const progress = requirementProgress(row, contracts);
            const open = (event: MouseEvent | KeyboardEvent) => {
              event.stopPropagation();
              onOpenWorkbench(row.href);
            };
            const analyze = (event: MouseEvent | KeyboardEvent) => {
              event.stopPropagation();
              onGoDocsAnalysis(row.id);
            };
            const lightweight = row.requirementType === "轻量";
            return (
              <tr
                key={row.id}
                data-requirement={row.id}
                data-selected={rowSelected}
                tabIndex={0}
                onClick={() => onSelect(row.id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onSelect(row.id);
                }}
                className={cn(
                  "cursor-pointer border-t transition-colors hover:bg-muted/40 motion-reduce:transition-none",
                  focusRing(),
                  rowSelected ? "bg-primary/5" : undefined,
                )}
              >
                <td className="whitespace-nowrap px-3 py-2 font-mono text-caption text-muted-foreground">{row.id}</td>
                <td className="px-3 py-2 font-medium">{row.title}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <Badge variant="outline">{workbenchSliceLabel("research", row)}</Badge>
                </td>
                <td className="whitespace-nowrap px-3 py-2">{requirementOriginLabel(row)}</td>
                <td className="whitespace-nowrap px-3 py-2">{row.priority}</td>
                <td className="px-3 py-2 tabular-nums" data-progress={progress ? progress.percent : ""}>
                  {progress
                    ? RESEARCH_COPY.progressValue(progress.percent)
                    : RESEARCH_COPY.progressUnavailable}
                </td>
                <td className="px-3 py-2 text-right">
                  <div className="flex justify-end gap-1.5">
                    {!lightweight ? (
                      <Button type="button" variant="outline" size="xs" onClick={analyze} onKeyDown={analyze}>
                        {RESEARCH_COPY.candidateAnalyze}
                      </Button>
                    ) : null}
                    {row.href ? (
                      <Button type="button" variant="outline" size="xs" onClick={open} onKeyDown={open}>
                        {RESEARCH_COPY.candidateOpenWorkbench}
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
