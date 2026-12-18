"use client";

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { useCreateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions, workflowMiddleKeys } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { projectDetailOptions } from "@multica/core/projects/queries";
import type { IssuePriority, Project } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import { AlertCircle, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { ANALYSIS_GATE_TITLES } from "../../lifecycle";
import {
  REQUIREMENT_SOURCES,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  withSourceTrace,
  type RequirementSource,
} from "../../model";
import type { RequirementPrdSource } from "../requirement-context";
import { workbenchSliceLabel, type WorkbenchRequirement } from "../workbench-model";
import { DOCS_COPY } from "./copy";
import {
  KNOWLEDGE_ENTRY_STATUSES,
  PRIORITY_OPTIONS,
  STAGE_DOC_CATEGORIES,
  allKnowledgeEntries,
  buildStageDocContent,
  candidateInitialStatus,
  categoryDocForWriteback,
  categoryForEntry,
  docsCatalogSummary,
  filterStageDocs,
  hasKnowledgeEntry,
  isOpenQuestion,
  nextEntryIdForCategory,
  nextGateForStatus,
  openQuestions,
  splitIdList,
  stageCategoryCounts,
  upsertKnowledgeEntry,
  withStageDocSourceKnowledgeRef,
  type DocsCatalog,
  type DocsKnowledgeCategory,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
  type StageDocCategory,
} from "./model";
import { RequirementAnalysis } from "./requirement-analysis";
import { SpecStudio } from "./spec-studio";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import { useProjectKnowledgeBase } from "./use-knowledge-base";
import { WorkshopZone } from "./workshop";

type DocsZone = "studio" | "overview" | "analysis" | "workshop" | "stageDocs" | "knowledge";

const DOCS_ZONES: readonly DocsZone[] = [
  "studio",
  "overview",
  "analysis",
  "workshop",
  "stageDocs",
  "knowledge",
];

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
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

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function StatePanel({
  text,
  tone,
  loading,
  action,
}: {
  text: string;
  tone?: "destructive";
  loading?: boolean;
  action?: ReactNode;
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

export interface DocsWorkbenchProps {
  wsId: string;
  project: Project;
  /** Standard requirements in the docs slice (待分析 / 分析中). */
  requirements: readonly WorkbenchRequirement[];
  /** Optional full project requirement pool for delivery/training docs. */
  projectRequirements?: readonly WorkbenchRequirement[];
  /** Optional dev-workbench contracts cited by delivery/acceptance docs. */
  contracts?: readonly ContractRecord[];
  selected: WorkbenchRequirement | null;
  prd: RequirementPrdSource | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
}

/**
 * FDE docs workbench (MULT-94): four zones over the existing project doc
 * folder and requirement APIs — 概览 / 需求分析 / 阶段文档 / 知识引用.
 * Analysis artifacts live in `03 阶段文档`, knowledge entries in `02 业务知识`
 * and gate decisions are recorded on the root requirement timeline through
 * `/api/requirements/gate`; nothing here introduces separate storage or a
 * second review object.
 */
export function DocsWorkbench({
  wsId,
  project,
  requirements,
  projectRequirements,
  contracts,
  selected,
  prd,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
}: DocsWorkbenchProps) {
  const knowledgeBase = useProjectKnowledgeBase(wsId, project.id);
  const [zone, setZone] = useState<DocsZone>("studio");
  const [stageCategory, setStageCategory] = useState<StageDocCategory | "全部">("全部");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [knowledgeCategoryKey, setKnowledgeCategoryKey] = useState<string | null>(null);
  const catalog = knowledgeBase.catalog;

  const analysisRows = useMemo(
    () => requirements.filter((row) => row.requirementType !== "轻量"),
    [requirements],
  );
  const openStageDocs = (category: StageDocCategory | "全部") => {
    setStageCategory(category);
    setZone("stageDocs");
  };

  const openKnowledge = (categoryKey?: string | null) => {
    setKnowledgeCategoryKey(categoryKey ?? null);
    setZone("knowledge");
  };

  const openAnalysis = (requirementId?: string) => {
    if (requirementId) onSelectRequirement(requirementId);
    setZone("analysis");
  };

  const knowledgeGate = (content: ReactNode) => {
    if (knowledgeBase.isLoading) {
      return <StatePanel loading text={DOCS_COPY.loadingKnowledgeBase} />;
    }
    if (knowledgeBase.isError) {
      return (
        <StatePanel
          tone="destructive"
          text={`${DOCS_COPY.loadKnowledgeBaseFailed}：${errorText(knowledgeBase.error)}`}
          action={
            <Button type="button" variant="outline" size="sm" onClick={knowledgeBase.refresh}>
              {DOCS_COPY.retry}
            </Button>
          }
        />
      );
    }
    if (!catalog) {
      return <StatePanel text={DOCS_COPY.loadingKnowledgeBase} loading />;
    }
    return content;
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div
        role="tablist"
        aria-label={DOCS_COPY.zonesLabel}
        className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1"
      >
        {DOCS_ZONES.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            data-zone={key}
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
            {DOCS_COPY.zones[key]}
          </button>
        ))}
      </div>

      <section
        role="tabpanel"
        aria-label={DOCS_COPY.zones[zone]}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      >
        {zone === "studio"
          ? knowledgeGate(
              <SpecStudio
                wsId={wsId}
                project={project}
                catalog={catalog!}
                selectedRequirementId={selected?.id ?? null}
                onRefreshCatalog={knowledgeBase.refresh}
                onChanged={onChanged}
              />,
            )
          : zone === "overview"
          ? knowledgeGate(
              <OverviewZone
                catalog={catalog!}
                requirements={analysisRows}
                onOpenStageDocs={openStageDocs}
                onOpenAnalysis={openAnalysis}
                onOpenKnowledge={openKnowledge}
              />,
            )
          : zone === "analysis"
            ? knowledgeGate(
                <AnalysisZone
                  wsId={wsId}
                  project={project}
                  requirements={analysisRows}
                  selected={selected}
                  prd={prd}
                  catalog={catalog!}
                  onSelectRequirement={onSelectRequirement}
                  onChanged={onChanged}
                  onRefreshCatalog={knowledgeBase.refresh}
                  onOpenWorkbench={onOpenWorkbench}
                  onOpenStageDoc={(docId) => {
                    setSelectedDocId(docId);
                    setZone("stageDocs");
                  }}
                  onOpenKnowledge={(categoryKey) => {
                    setKnowledgeCategoryKey(categoryKey ?? null);
                    setZone("knowledge");
                  }}
                />,
              )
            : zone === "workshop"
              ? knowledgeGate(
                  <WorkshopZone
                    wsId={wsId}
                    project={project}
                    catalog={catalog!}
                    requirements={requirements}
                    projectRequirements={projectRequirements}
                    contracts={contracts}
                    onRefreshCatalog={knowledgeBase.refresh}
                    onChanged={onChanged}
                    onOpenStageDoc={(docId) => {
                      setSelectedDocId(docId);
                      setZone("stageDocs");
                    }}
                  />,
                )
            : zone === "stageDocs"
              ? knowledgeGate(
                  <StageDocsZone
                    wsId={wsId}
                    project={project}
                    catalog={catalog!}
                    category={stageCategory}
                    onSelectCategory={setStageCategory}
                    selectedDocId={selectedDocId}
                    onSelectDocId={setSelectedDocId}
                    onRefreshCatalog={knowledgeBase.refresh}
                    onChanged={onChanged}
                  />,
                )
              : knowledgeGate(
                  <KnowledgeZone
                    catalog={catalog!}
                    categoryKey={knowledgeCategoryKey}
                    onSelectCategoryKey={setKnowledgeCategoryKey}
                    onRefreshCatalog={knowledgeBase.refresh}
                  />,
                )}
      </section>
    </div>
  );
}

function OverviewZone({
  catalog,
  requirements,
  onOpenStageDocs,
  onOpenAnalysis,
  onOpenKnowledge,
}: {
  catalog: DocsCatalog;
  requirements: readonly WorkbenchRequirement[];
  onOpenStageDocs: (category: StageDocCategory | "全部") => void;
  onOpenAnalysis: (requirementId?: string) => void;
  onOpenKnowledge: (categoryKey?: string | null) => void;
}) {
  const summary = useMemo(() => docsCatalogSummary(catalog), [catalog]);
  const categoryCounts = useMemo(() => stageCategoryCounts(catalog.stageDocs), [catalog]);
  const gateTodos = useMemo(
    () =>
      requirements.flatMap((row) => {
        const nextGate = nextGateForStatus(row.statusKey);
        return nextGate
          ? [{ id: row.id, gate: nextGate, title: ANALYSIS_GATE_TITLES[nextGate] }]
          : [];
      }),
    [requirements],
  );
  const recentDocs = useMemo(
    () =>
      [...catalog.stageDocs]
        .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))
        .slice(0, 5),
    [catalog.stageDocs],
  );
  const openQuestionCategory = catalog.knowledge.find(
    (category) => category.prefix.toUpperCase() === "OQ",
  );

  const stats = [
    {
      key: "stageDocs",
      label: DOCS_COPY.statStageDocs,
      count: summary.stageDocs,
      action: DOCS_COPY.openStageDocs,
      onOpen: () => onOpenStageDocs("全部"),
    },
    {
      key: "requirements",
      label: DOCS_COPY.statRequirements,
      count: requirements.length,
      action: DOCS_COPY.openAnalysis,
      onOpen: () => onOpenAnalysis(),
    },
    {
      key: "knowledge",
      label: DOCS_COPY.statKnowledge,
      count: summary.knowledgeEntries,
      action: DOCS_COPY.zones.knowledge,
      onOpen: () => onOpenKnowledge(),
    },
    {
      key: "openQuestions",
      label: DOCS_COPY.statOpenQuestions,
      count: summary.pendingOpenQuestions,
      action: DOCS_COPY.knowledgeOpenTitle,
      onOpen: () =>
        openQuestionCategory
          ? onOpenKnowledge(openQuestionCategory.key)
          : onOpenKnowledge(),
    },
  ];

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.overviewTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.overviewHint}</p>
      </div>

      <ul aria-label={DOCS_COPY.overviewTitle} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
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
        <section aria-label={DOCS_COPY.overviewStageDocsTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{DOCS_COPY.overviewStageDocsTitle}</h3>
          {catalog.stageDocs.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">
              {DOCS_COPY.overviewStageDocsEmpty}
            </p>
          ) : (
            <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
              {categoryCounts.map((entry) => (
                <li key={entry.category}>
                  <button
                    type="button"
                    data-stage-category={entry.category}
                    onClick={() => onOpenStageDocs(entry.category)}
                    className={cn(
                      "flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2 text-left text-label transition-colors duration-150",
                      "hover:bg-muted/40",
                      focusRing(),
                      "motion-reduce:transition-none",
                    )}
                  >
                    <span className="min-w-0 truncate">{entry.category}</span>
                    <Badge variant="outline" className="shrink-0 tabular-nums">
                      {entry.count}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label={DOCS_COPY.overviewPendingTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{DOCS_COPY.overviewPendingTitle}</h3>
          {requirements.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">
              {DOCS_COPY.overviewPendingEmpty}
            </p>
          ) : (
            <ul className="mt-3 grid gap-1.5">
              {requirements.map((row) => (
                <li
                  key={row.id}
                  data-overview-requirement={row.id}
                  className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2"
                >
                  <span className="min-w-0 flex-1 break-words text-label">
                    <span className="mr-1.5 font-mono text-caption text-muted-foreground">{row.id}</span>
                    {row.title}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onOpenAnalysis(row.id)}
                  >
                    {DOCS_COPY.openAnalysis}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label={DOCS_COPY.overviewGateTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{DOCS_COPY.overviewGateTitle}</h3>
          {gateTodos.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">{DOCS_COPY.overviewGateEmpty}</p>
          ) : (
            <ul className="mt-3 grid gap-1.5">
              {gateTodos.map((todo) => (
                <li
                  key={todo.id}
                  data-gate-todo={todo.gate}
                  className="flex min-w-0 items-center gap-2 rounded-lg border bg-background px-3 py-2 text-label"
                >
                  <span className="min-w-0 break-words">
                    {DOCS_COPY.overviewGateItem(todo.id, todo.title)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label={DOCS_COPY.overviewRecentTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{DOCS_COPY.overviewRecentTitle}</h3>
          {recentDocs.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">{DOCS_COPY.overviewRecentEmpty}</p>
          ) : (
            <ul className="mt-3 grid gap-1.5">
              {recentDocs.map((doc) => (
                <li
                  key={doc.docId ?? doc.docTitle}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2 text-label"
                >
                  <span className="min-w-0 truncate">{doc.docTitle}</span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {DOCS_COPY.overviewRecentDoc(doc.docTitle, doc.revision ?? 0)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function AnalysisZone({
  wsId,
  project,
  requirements,
  selected,
  prd,
  catalog,
  onSelectRequirement,
  onChanged,
  onRefreshCatalog,
  onOpenWorkbench,
  onOpenStageDoc,
  onOpenKnowledge,
}: {
  wsId: string;
  project: Project;
  requirements: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  prd: RequirementPrdSource | null;
  catalog: DocsCatalog;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onRefreshCatalog: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  onOpenStageDoc: (docId: string) => void;
  onOpenKnowledge: (categoryKey?: string | null) => void;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);
  const selectedRow =
    selected && requirements.some((row) => row.id === selected.id) ? selected : null;

  return (
    <div className="grid min-h-0 gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.analysisTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.analysisHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{DOCS_COPY.analysisCount(requirements.length)}</Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowCreate((value) => !value)}
          >
            {DOCS_COPY.supplementRequirement}
          </Button>
        </div>
      </div>

      {createdNotice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {createdNotice}
        </p>
      ) : null}

      {showCreate ? (
        <SupplementRequirementForm
          wsId={wsId}
          project={project}
          catalog={catalog}
          onCancel={() => setShowCreate(false)}
          onCreated={(createdId) => {
            setShowCreate(false);
            setCreatedNotice(DOCS_COPY.candidateCreated(createdId));
            onChanged();
            onSelectRequirement(createdId);
          }}
        />
      ) : null}

      <div className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {requirements.length === 0 ? (
            <div className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center">
              <div>
                <p className="font-medium text-foreground">{DOCS_COPY.analysisEmptyTitle}</p>
                <p className="mt-1 text-caption text-muted-foreground">
                  {DOCS_COPY.analysisEmptyHint}
                </p>
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-xl border bg-card">
              <table className="w-full min-w-[560px] border-collapse text-left text-label">
                <thead>
                  <tr className="bg-muted/40 text-caption text-muted-foreground">
                    <th className="px-3 py-2 font-medium">{DOCS_COPY.colRequirement}</th>
                    <th className="px-3 py-2 font-medium">{DOCS_COPY.colTitle}</th>
                    <th className="px-3 py-2 font-medium">{DOCS_COPY.colSlice}</th>
                    <th className="px-3 py-2 font-medium">{DOCS_COPY.colPriority}</th>
                    <th className="px-3 py-2 font-medium">{DOCS_COPY.colStatus}</th>
                  </tr>
                </thead>
                <tbody>
                  {requirements.map((row) => {
                    const rowSelected = selectedRow?.id === row.id;
                    return (
                      <tr
                        key={row.id}
                        data-requirement={row.id}
                        data-selected={rowSelected}
                        tabIndex={0}
                        onClick={() => onSelectRequirement(row.id)}
                        onKeyDown={(event) => {
                          if (event.key !== "Enter" && event.key !== " ") return;
                          event.preventDefault();
                          onSelectRequirement(row.id);
                        }}
                        className={cn(
                          "cursor-pointer border-t transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                          rowSelected ? "bg-primary/5" : undefined,
                        )}
                      >
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-caption text-muted-foreground">
                          {row.id}
                        </td>
                        <td className="px-3 py-2 font-medium">{row.title}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <Badge variant="outline">{workbenchSliceLabel("docs", row)}</Badge>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">{row.priority}</td>
                        <td className="whitespace-nowrap px-3 py-2">{row.status}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {selectedRow ? (
          <RequirementAnalysis
            key={selectedRow.id}
            wsId={wsId}
            project={project}
            requirement={selectedRow}
            catalog={catalog}
            prd={prd}
            onChanged={onChanged}
            onRefreshCatalog={onRefreshCatalog}
            onOpenWorkbench={onOpenWorkbench}
            onOpenStageDoc={onOpenStageDoc}
            onOpenKnowledge={onOpenKnowledge}
          />
        ) : (
          <p className="flex min-h-32 items-start gap-2 rounded-xl border border-dashed bg-muted/20 p-4 text-caption text-muted-foreground">
            <FileText className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {DOCS_COPY.analysisSelectHint}
          </p>
        )}
      </div>
    </div>
  );
}

function SupplementRequirementForm({
  wsId,
  project,
  catalog,
  onCancel,
  onCreated,
}: {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  onCancel: () => void;
  onCreated: (createdId: string) => void;
}) {
  const createIssue = useCreateIssue();
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const projectDetail = useQuery(projectDetailOptions(wsId, project.id));
  const [title, setTitle] = useState("");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [targetVersion, setTargetVersion] = useState("");
  const [description, setDescription] = useState("");
  const [traceKnowledge, setTraceKnowledge] = useState<string[]>([]);
  const [traceMaterials, setTraceMaterials] = useState<string[]>([]);
  const [feedback, setFeedback] = useState("");
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const knowledgeOptions = useMemo(() => allKnowledgeEntries(catalog), [catalog]);
  const materialOptions = catalog.materials;

  const toggle = (list: string[], value: string, update: (next: string[]) => void) => {
    update(list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) {
      setError(DOCS_COPY.candidateTitleRequired);
      return;
    }
    const labelIds = resolveRequirementLabels(labels.data ?? [], source);
    if (!labelIds.requirement) {
      setError(DOCS_COPY.candidateLabelMissing);
      return;
    }
    setCreating(true);
    setError(null);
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
      onCreated(createdId);
    } catch (createError) {
      setError(`${DOCS_COPY.candidateCreateFailed}${errorText(createError)}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <form
      aria-label={DOCS_COPY.supplementRequirement}
      onSubmit={submit}
      className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
    >
      <Field id="docs-candidate-title" label={DOCS_COPY.candidateTitleLabel}>
        <input
          id="docs-candidate-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field id="docs-candidate-source" label={DOCS_COPY.candidateSourceLabel}>
        <select
          id="docs-candidate-source"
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
      <Field id="docs-candidate-priority" label={DOCS_COPY.candidatePriorityLabel}>
        <select
          id="docs-candidate-priority"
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
      <Field id="docs-candidate-version" label={DOCS_COPY.candidateTargetVersionLabel}>
        <input
          id="docs-candidate-version"
          value={targetVersion}
          onChange={(event) => setTargetVersion(event.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="sm:col-span-2">
        <Field id="docs-candidate-description" label={DOCS_COPY.candidateDescriptionLabel}>
          <Textarea
            id="docs-candidate-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            className="text-caption"
          />
        </Field>
      </div>

      <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
        <legend className="px-1 text-label font-medium">{DOCS_COPY.candidateTraceKnowledgeLabel}</legend>
        {knowledgeOptions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.knowledgeEmpty}</p>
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

      <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
        <legend className="px-1 text-label font-medium">{DOCS_COPY.candidateTraceMaterialLabel}</legend>
        {materialOptions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.stageDocsEmpty}</p>
        ) : (
          <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
            {materialOptions.map((material) => (
              <label
                key={material.materialId || material.docId || material.name}
                className="flex min-w-0 items-center gap-2 text-label"
              >
                <input
                  type="checkbox"
                  checked={traceMaterials.includes(material.materialId)}
                  onChange={() => toggle(traceMaterials, material.materialId, setTraceMaterials)}
                />
                <span className="min-w-0 truncate">
                  <span className="mr-1 font-mono text-caption text-muted-foreground">
                    {material.materialId}
                  </span>
                  {material.name}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <Field id="docs-candidate-feedback" label={DOCS_COPY.candidateFeedbackLabel}>
        <input
          id="docs-candidate-feedback"
          value={feedback}
          onChange={(event) => setFeedback(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field id="docs-candidate-note" label={DOCS_COPY.candidateNoteLabel}>
        <input
          id="docs-candidate-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={inputClass}
        />
      </Field>

      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={creating}>
          {creating ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {creating ? DOCS_COPY.candidateSubmitting : DOCS_COPY.candidateSubmit}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={creating} onClick={onCancel}>
          {DOCS_COPY.cancel}
        </Button>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
      </div>
    </form>
  );
}

function StageDocsZone({
  wsId,
  project,
  catalog,
  category,
  onSelectCategory,
  selectedDocId,
  onSelectDocId,
  onRefreshCatalog,
  onChanged,
}: {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  category: StageDocCategory | "全部";
  onSelectCategory: (category: StageDocCategory | "全部") => void;
  selectedDocId: string | null;
  onSelectDocId: (docId: string | null) => void;
  onRefreshCatalog: () => void;
  onChanged: () => void;
}) {
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const counts = useMemo(() => stageCategoryCounts(catalog.stageDocs), [catalog]);
  const filtered = useMemo(
    () => filterStageDocs(catalog.stageDocs, category),
    [catalog.stageDocs, category],
  );
  const selectedDoc: DocsStageDoc | null =
    filtered.find((doc) => doc.docId === selectedDocId) ?? filtered[0] ?? null;
  const allEntries = useMemo(() => allKnowledgeEntries(catalog), [catalog]);

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [createCategory, setCreateCategory] = useState<StageDocCategory>("PRD");
  const [related, setRelated] = useState("");
  const [versionNote, setVersionNote] = useState("v1");
  const [body, setBody] = useState("");
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [refChoice, setRefChoice] = useState("");
  const [refBusy, setRefBusy] = useState(false);
  const [refNotice, setRefNotice] = useState<string | null>(null);
  const [refError, setRefError] = useState<string | null>(null);

  useEffect(() => {
    setRefChoice("");
    setRefNotice(null);
    setRefError(null);
  }, [selectedDoc?.docId]);

  const folderId = catalog.tree.folders.stages.id;

  const toggleSource = (id: string) => {
    setSourceIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      setCreateError(DOCS_COPY.artifactTitleRequired);
      return;
    }
    if (!folderId) {
      setCreateError(DOCS_COPY.noStagesFolder);
      return;
    }
    setSaving(true);
    setCreateError(null);
    try {
      const content = buildStageDocContent({
        title: title.trim(),
        project: catalog.projectName || project.title,
        relatedRequirements: splitIdList(related),
        category: createCategory,
        versionNote,
        sourceKnowledgeIds: sourceIds,
        body,
      });
      const created = await createDoc.mutateAsync({
        title: title.trim(),
        content,
        folderId,
        message: `创建阶段文档 ${createCategory}`,
      });
      setTitle("");
      setRelated("");
      setVersionNote("v1");
      setBody("");
      setSourceIds([]);
      setShowCreate(false);
      onSelectDocId(created.id);
      onRefreshCatalog();
    } catch (createFailure) {
      setCreateError(`${DOCS_COPY.artifactCreateFailed}${errorText(createFailure)}`);
    } finally {
      setSaving(false);
    }
  };

  const appendReference = async () => {
    if (!selectedDoc?.docId || !refChoice || refBusy) return;
    setRefBusy(true);
    setRefNotice(null);
    setRefError(null);
    try {
      const current = await api.getDoc(selectedDoc.docId);
      const content = withStageDocSourceKnowledgeRef(current.content, refChoice);
      await updateDoc.mutateAsync({
        id: current.id,
        baseRevision: current.revision,
        content,
        message: `引用知识条目 ${refChoice}`,
      });
      setRefNotice(DOCS_COPY.stageDocRefDone);
      onRefreshCatalog();
      onChanged();
    } catch (refFailure) {
      setRefError(`${DOCS_COPY.stageDocRefFailed}${errorText(refFailure)}`);
    } finally {
      setRefBusy(false);
    }
  };

  return (
    <div className="grid min-h-0 gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.stageDocsTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.stageDocsHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{DOCS_COPY.stageDocsCount(catalog.stageDocs.length)}</Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowCreate((value) => !value)}
          >
            {DOCS_COPY.stageDocsNew}
          </Button>
        </div>
      </div>

      {showCreate ? (
        <form
          aria-label={DOCS_COPY.stageDocsNewFormLabel}
          onSubmit={submitCreate}
          className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
        >
          <Field id="stage-doc-create-title" label={DOCS_COPY.artifactTitleLabel}>
            <input
              id="stage-doc-create-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field id="stage-doc-create-category" label={DOCS_COPY.stageDocCategoryLabel}>
            <select
              id="stage-doc-create-category"
              value={createCategory}
              onChange={(event) => setCreateCategory(event.target.value as StageDocCategory)}
              className={inputClass}
            >
              {STAGE_DOC_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
          <Field id="stage-doc-create-related" label={DOCS_COPY.stageDocRelatedLabel}>
            <input
              id="stage-doc-create-related"
              value={related}
              onChange={(event) => setRelated(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field id="stage-doc-create-version" label={DOCS_COPY.artifactVersionLabel}>
            <input
              id="stage-doc-create-version"
              value={versionNote}
              onChange={(event) => setVersionNote(event.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field id="stage-doc-create-body" label={DOCS_COPY.artifactBodyLabel}>
              <Textarea
                id="stage-doc-create-body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={4}
                className="font-mono text-caption"
              />
            </Field>
          </div>
          {allEntries.length > 0 ? (
            <fieldset className="grid gap-1 sm:col-span-2">
              <legend className="text-label font-medium">{DOCS_COPY.artifactKnowledgeLabel}</legend>
              <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto">
                {allEntries.map((entry) => (
                  <label key={entry.id} className="flex items-center gap-1 text-caption">
                    <input
                      type="checkbox"
                      checked={sourceIds.includes(entry.id)}
                      onChange={() => toggleSource(entry.id)}
                    />
                    <span className="font-mono">{entry.id}</span>
                    <span className="max-w-32 truncate">{entry.title}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {createError ? <ErrorLine>{createError}</ErrorLine> : null}
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? DOCS_COPY.artifactCreating : DOCS_COPY.artifactCreateSubmit}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setShowCreate(false);
                setCreateError(null);
              }}
            >
              {DOCS_COPY.cancel}
            </Button>
          </div>
        </form>
      ) : null}

      <div
        role="group"
        aria-label={DOCS_COPY.stageDocsFilterLabel}
        className="flex flex-wrap items-center gap-1.5"
      >
        {(["全部", ...STAGE_DOC_CATEGORIES] as const).map((value) => {
          const count =
            value === "全部"
              ? catalog.stageDocs.length
              : (counts.find((entry) => entry.category === value)?.count ?? 0);
          const active = category === value;
          return (
            <button
              key={value}
              type="button"
              data-stage-filter={value}
              aria-pressed={active}
              onClick={() => onSelectCategory(value)}
              className={cn(
                "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-caption transition-colors duration-150",
                "hover:bg-muted/40",
                focusRing(),
                "motion-reduce:transition-none",
                active ? "border-primary/40 bg-primary/5 font-medium" : "bg-card",
              )}
            >
              <span>{value}</span>
              <span className="tabular-nums text-muted-foreground">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <section aria-label={DOCS_COPY.stageDocsListLabel} className="flex min-w-0 flex-col gap-2">
          {filtered.length === 0 ? (
            <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
              {DOCS_COPY.stageDocsEmpty}
            </p>
          ) : (
            <ul className="grid gap-1.5">
              {filtered.map((doc) => {
                const rowSelected = selectedDoc?.docId === doc.docId;
                return (
                  <li key={doc.docId ?? doc.docTitle}>
                    <button
                      type="button"
                      data-doc={doc.docId ?? doc.docTitle}
                      aria-pressed={rowSelected}
                      disabled={!doc.docId}
                      onClick={() => onSelectDocId(doc.docId)}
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
                        <span className="min-w-0 flex-1 truncate text-label font-medium">
                          {doc.docTitle}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                        <Badge variant="outline">{doc.category || "其他"}</Badge>
                        <span>{DOCS_COPY.docRevision(doc.revision ?? 0)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="flex min-w-0 flex-col gap-4">
          {selectedDoc?.docId ? (
            <section
              aria-label={DOCS_COPY.stageDocsTitle}
              className="grid gap-3 rounded-xl border bg-card p-4"
            >
              <div className="min-w-0">
                <h3 className="break-words font-heading text-title-sm font-semibold">
                  {selectedDoc.docTitle}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{selectedDoc.category || "其他"}</Badge>
                  <span className="text-caption text-muted-foreground">
                    {DOCS_COPY.docRevision(selectedDoc.revision ?? 0)}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
                  <span>{DOCS_COPY.stageDocRelated(selectedDoc.relatedRequirements)}</span>
                  <span>{DOCS_COPY.stageDocSourceKnowledge(selectedDoc.sourceKnowledgeIds)}</span>
                </div>
              </div>

              {selectedDoc.issues.length > 0 ? (
                <div className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2">
                  <p className="text-caption font-medium text-destructive">
                    {DOCS_COPY.stageDocIssuesTitle}
                  </p>
                  <ul className="grid gap-0.5">
                    {selectedDoc.issues.map((issue) => (
                      <li key={issue} className="break-words text-caption text-destructive">
                        {issue}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <StageDocEditor
                key={selectedDoc.docId}
                wsId={wsId}
                docId={selectedDoc.docId}
                onSaved={() => {
                  onRefreshCatalog();
                  onChanged();
                }}
              />

              <section className="grid gap-2 rounded-lg border bg-muted/20 p-3">
                <h4 className="text-label font-semibold">{DOCS_COPY.stageDocRefTitle}</h4>
                {allEntries.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{DOCS_COPY.stageDocRefEmpty}</p>
                ) : (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-caption text-muted-foreground">
                        {DOCS_COPY.stageDocRefLabel}
                      </span>
                      <select
                        aria-label={DOCS_COPY.stageDocRefLabel}
                        value={refChoice}
                        onChange={(event) => setRefChoice(event.target.value)}
                        className={inputClass}
                      >
                        <option value="">{DOCS_COPY.stageDocRefLabel}</option>
                        {allEntries.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.id} {entry.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!refChoice || refBusy}
                      onClick={() => void appendReference()}
                    >
                      {refBusy ? (
                        <LoaderCircle
                          className="animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : null}
                      {DOCS_COPY.stageDocRefAdd}
                    </Button>
                  </div>
                )}
                {refNotice ? (
                  <p role="status" className="text-caption text-muted-foreground">
                    {refNotice}
                  </p>
                ) : null}
                {refError ? <ErrorLine>{refError}</ErrorLine> : null}
              </section>
            </section>
          ) : (
            <p className="flex min-h-32 items-start gap-2 rounded-xl border border-dashed bg-muted/20 p-4 text-caption text-muted-foreground">
              <FileText className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {DOCS_COPY.stageDocsSelectHint}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function KnowledgeZone({
  catalog,
  categoryKey,
  onSelectCategoryKey,
  onRefreshCatalog,
}: {
  catalog: DocsCatalog;
  categoryKey: string | null;
  onSelectCategoryKey: (key: string) => void;
  onRefreshCatalog: () => void;
}) {
  const updateDoc = useUpdateDoc();
  const categories = catalog.knowledge;
  const active: DocsKnowledgeCategory | null =
    categories.find((category) => category.key === categoryKey) ?? categories[0] ?? null;
  const questions = useMemo(() => openQuestions(catalog), [catalog]);
  const [editing, setEditing] = useState<
    | { mode: "create"; categoryKey: string }
    | { mode: "edit"; categoryKey: string; entry: DocsKnowledgeEntry }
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

  const editingCategory = editing ? categories.find((category) => category.key === editing.categoryKey) ?? null : null;
  const entryId = editing
    ? editing.mode === "edit"
      ? editing.entry.id
      : editingCategory
        ? nextEntryIdForCategory(catalog, editingCategory)
        : ""
    : "";

  const startCreate = (category: DocsKnowledgeCategory) => {
    setEditing({ mode: "create", categoryKey: category.key });
    setTitle("");
    setContent("");
    setSource("");
    setRelated("");
    setStatus("待确认");
    setFormError(null);
    setNotice(null);
  };

  const startEdit = (entry: DocsKnowledgeEntry, ownerKey: string) => {
    setEditing({ mode: "edit", categoryKey: ownerKey, entry });
    setTitle(entry.title);
    setContent(entry.content);
    setSource(entry.source);
    setRelated(entry.relatedRequirements.join("、"));
    setStatus(entry.status || "待确认");
    setFormError(null);
    setNotice(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing || saving) return;
    const category = editingCategory;
    if (!category) {
      setFormError(DOCS_COPY.knowledgeNoDoc);
      return;
    }
    if (!title.trim()) {
      setFormError(DOCS_COPY.knowledgeTitleRequired);
      return;
    }
    if (!content.trim()) {
      setFormError(DOCS_COPY.knowledgeContentRequired);
      return;
    }
    setSaving(true);
    setFormError(null);
    setNotice(null);
    try {
      let target: { id: string; content: string; revision: number } | null = null;
      if (editing.mode === "edit") {
        for (const summary of category.documents) {
          const doc = await api.getDoc(summary.id);
          if (hasKnowledgeEntry(doc.content, entryId)) {
            target = { id: doc.id, content: doc.content, revision: doc.revision };
            break;
          }
        }
      }
      if (!target) {
        const summary = categoryDocForWriteback(category);
        if (!summary) {
          setFormError(DOCS_COPY.knowledgeNoDoc);
          setSaving(false);
          return;
        }
        const doc = await api.getDoc(summary.id);
        target = { id: doc.id, content: doc.content, revision: doc.revision };
      }
      const nextContent = upsertKnowledgeEntry(target.content, {
        id: entryId,
        title: title.trim(),
        content: content.trim(),
        source: source.trim(),
        relatedRequirements: splitIdList(related),
        status,
      });
      await updateDoc.mutateAsync({
        id: target.id,
        baseRevision: target.revision,
        content: nextContent,
        message: `${editing.mode === "edit" ? "编辑" : "新增"}知识条目 ${entryId}`,
      });
      setNotice(DOCS_COPY.knowledgeSaved);
      setEditing(null);
      onRefreshCatalog();
    } catch (saveError) {
      setFormError(`${DOCS_COPY.knowledgeSaveFailed}${errorText(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.knowledgeTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.knowledgeHint}</p>
      </div>

      <section aria-label={DOCS_COPY.knowledgeOpenTitle} className="rounded-xl border bg-card p-4">
        <h3 className="text-label font-semibold">{DOCS_COPY.knowledgeOpenTitle}</h3>
        {questions.length === 0 ? (
          <p className="mt-2 text-caption text-muted-foreground">{DOCS_COPY.knowledgeOpenEmpty}</p>
        ) : (
          <ul className="mt-3 grid gap-1.5">
            {questions.map((entry) => {
              const owner = categoryForEntry(catalog, entry.id);
              return (
                <li
                  key={entry.id}
                  data-open-question={entry.id}
                  className={cn(
                    "flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5",
                    entry.status === "已确认"
                      ? "border-border bg-background"
                      : "border-primary/30 bg-primary/5",
                  )}
                >
                  <span className="min-w-0 flex-1 break-words text-label">
                    <span className="mr-1.5 font-mono text-caption text-muted-foreground">{entry.id}</span>
                    {entry.title}
                  </span>
                  <Badge variant={entry.status === "已确认" ? "secondary" : "outline"}>
                    {entry.status || "待确认"}
                  </Badge>
                  {owner ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onSelectCategoryKey(owner.key)}
                    >
                      {owner.title}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {notice ? (
        <p role="status" className="rounded-md border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {categories.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
          {DOCS_COPY.knowledgeEmpty}
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <div
            role="group"
            aria-label={DOCS_COPY.knowledgeTitle}
            className="flex min-w-0 flex-col gap-1.5"
          >
            {categories.map((category) => {
              const activeCategory = active?.key === category.key;
              return (
                <button
                  key={category.key}
                  type="button"
                  data-knowledge-category={category.key}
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
                    activeCategory ? "border-primary/40 bg-primary/5 font-medium" : "bg-card",
                  )}
                >
                  <span className="min-w-0 truncate">
                    {category.title}
                    <span className="ml-1.5 font-mono text-caption text-muted-foreground">
                      {category.prefix}
                    </span>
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
                      <span className="ml-2 font-mono text-caption text-muted-foreground">
                        {active.prefix}
                      </span>
                    </h3>
                    <p className="mt-0.5 text-caption text-muted-foreground">
                      {DOCS_COPY.knowledgeCount(active.entries.length)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => startCreate(active)}
                  >
                    {DOCS_COPY.knowledgeAdd}
                  </Button>
                </div>

                {editing ? (
                  <form
                    aria-label={DOCS_COPY.knowledgeFormLabel}
                    onSubmit={submit}
                    className="grid gap-3 rounded-lg border bg-background p-3 sm:grid-cols-2"
                  >
                    <p className="text-label font-semibold sm:col-span-2">
                      {editing.mode === "edit" ? DOCS_COPY.knowledgeEdit : DOCS_COPY.knowledgeAdd}
                    </p>
                    <Field id="knowledge-entry-id" label={DOCS_COPY.knowledgeIdLabel}>
                      <input
                        id="knowledge-entry-id"
                        readOnly
                        value={entryId}
                        className={inputClass}
                      />
                    </Field>
                    {editing.mode === "create" ? (
                      <Field id="knowledge-entry-category" label={DOCS_COPY.knowledgeCategoryLabel}>
                        <select
                          id="knowledge-entry-category"
                          value={editing.categoryKey}
                          onChange={(event) =>
                            setEditing({ mode: "create", categoryKey: event.target.value })
                          }
                          className={inputClass}
                        >
                          {categories.map((category) => (
                            <option key={category.key} value={category.key}>
                              {category.title}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : null}
                    <Field id="knowledge-entry-title" label={DOCS_COPY.knowledgeTitleLabel}>
                      <input
                        id="knowledge-entry-title"
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        className={inputClass}
                      />
                    </Field>
                    <div className="sm:col-span-2">
                      <Field id="knowledge-entry-content" label={DOCS_COPY.knowledgeContentLabel}>
                        <Textarea
                          id="knowledge-entry-content"
                          value={content}
                          onChange={(event) => setContent(event.target.value)}
                          rows={3}
                          className="text-caption"
                        />
                      </Field>
                    </div>
                    <div className="sm:col-span-2">
                      <Field
                        id="knowledge-entry-source"
                        label={DOCS_COPY.knowledgeSourceLabel}
                        hint={DOCS_COPY.knowledgeSourceLabelHint}
                      >
                        <input
                          id="knowledge-entry-source"
                          value={source}
                          onChange={(event) => setSource(event.target.value)}
                          className={inputClass}
                        />
                      </Field>
                    </div>
                    <Field id="knowledge-entry-requirements" label={DOCS_COPY.knowledgeRequirementsLabel}>
                      <input
                        id="knowledge-entry-requirements"
                        value={related}
                        onChange={(event) => setRelated(event.target.value)}
                        className={inputClass}
                      />
                    </Field>
                    <Field
                      id="knowledge-entry-status"
                      label={DOCS_COPY.knowledgeStatusLabel}
                      hint={DOCS_COPY.knowledgeStatusHint}
                    >
                      <select
                        id="knowledge-entry-status"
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
                    {formError ? (
                      <div className="sm:col-span-2">
                        <ErrorLine>{formError}</ErrorLine>
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                      <Button type="submit" size="sm" disabled={saving}>
                        {saving ? DOCS_COPY.knowledgeSaving : DOCS_COPY.knowledgeSave}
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
                        {DOCS_COPY.cancel}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {active.entries.length === 0 ? (
                  <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
                    {DOCS_COPY.knowledgeEmpty}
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
                            <p className="min-w-0 flex-1 break-words text-label font-medium">
                              <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                                {entry.id}
                              </span>
                              {entry.title}
                            </p>
                            <Badge variant={entry.status === "已确认" ? "secondary" : "outline"}>
                              {entry.status || "待确认"}
                            </Badge>
                          </div>
                          {entry.content ? (
                            <p className="whitespace-pre-wrap break-words text-label text-muted-foreground">
                              {entry.content}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
                            {entry.source ? (
                              <span className="break-words">{`${DOCS_COPY.knowledgeSourceLabel}：${entry.source}`}</span>
                            ) : null}
                            <span className="break-words">
                              {`${DOCS_COPY.knowledgeRequirementsLabel}：${
                                entry.relatedRequirements.length > 0
                                  ? entry.relatedRequirements.join("、")
                                  : "无"
                              }`}
                            </span>
                          </div>
                          {entry.issues.length > 0 ? (
                            <ul className="grid gap-0.5">
                              {entry.issues.map((issue) => (
                                <li key={issue} className="break-words text-caption text-destructive">
                                  {issue}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              aria-label={`${DOCS_COPY.knowledgeEdit} ${entry.id}`}
                              onClick={() => startEdit(entry, active.key)}
                            >
                              {DOCS_COPY.knowledgeEdit}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
