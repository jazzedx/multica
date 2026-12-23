"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import type { Project } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import { AlertCircle, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { useAssistantAgent } from "../assistant-picker";
import { askWorkshopAssistant } from "./api";
import { DOCS_COPY } from "./copy";
import type { DocsCatalog, DocsStageDoc } from "./model";
import {
  buildAutoDraftContext,
  buildAutoDraftContent,
  buildDraftBoxEntry,
  refreshWorkshopDocContent,
} from "./draft-model";
import {
  WORKSHOP_VARIANTS,
  buildVariantDraft,
  matchWorkshopTemplate,
  paramsFromMasterMeta,
  parseVariantMeta,
  rebuildVariantContent,
  variantStaleCheck,
  type WorkshopVariantKind,
} from "./variant-model";
import {
  assembleWorkshopContext,
  buildLocalWorkshopBody,
  buildWorkshopAssistantMessage,
  parseWorkshopDocMeta,
  workshopDiffLines,
  workshopDocBody,
  workshopDocsFromCatalog,
  type WorkshopDiffLine,
  type WorkshopTemplate,
} from "./workshop-model";

export interface VariantPanelProps {
  project: Project;
  catalog: DocsCatalog;
  requirements: readonly WorkbenchRequirement[];
  contracts?: readonly ContractRecord[];
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc: (docId: string) => void;
}

interface LoadedDocDetail {
  title: string;
  revision: number;
  content: string;
}

interface VariantListEntry {
  docId: string;
  title: string;
  revision: number;
  label: string;
  scope: string;
  status: string;
  stale: boolean;
  staleReasons: string[];
  content: string;
}

interface PendingUpdate {
  kind: "variant" | "draft";
  docId: string;
  title: string;
  baseRevision: number;
  nextContent: string;
  diff: WorkshopDiffLine[];
}

const EMPTY_CONTRACTS: readonly ContractRecord[] = [];

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function DiffView({ lines, label }: { lines: readonly WorkshopDiffLine[]; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="grid max-h-56 gap-0.5 overflow-auto rounded-md border bg-muted/20 p-2 font-mono text-caption"
    >
      {lines.map((line, index) => (
        <span
          key={`${line.kind}-${index}`}
          data-diff-kind={line.kind}
          className={cn(
            "whitespace-pre-wrap break-words",
            line.kind === "add"
              ? "text-foreground"
              : line.kind === "remove"
                ? "text-destructive line-through"
                : "text-muted-foreground",
          )}
        >
          {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
          {line.text}
        </span>
      ))}
    </div>
  );
}

export function VariantPanel({
  project,
  catalog,
  requirements,
  contracts,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
}: VariantPanelProps) {
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const projectName = catalog.projectName || project.title;
  const assistant = useAssistantAgent({
    wsId: project.workspace_id ?? "",
    requirementKey: project.id,
    kind: "workshop_assistant",
  });
  const contractList = contracts ?? EMPTY_CONTRACTS;
  const existingDocs = useMemo(
    () =>
      workshopDocsFromCatalog(catalog).filter(
        (doc): doc is DocsStageDoc & { docId: string } => Boolean(doc.docId),
      ),
    [catalog],
  );
  const [details, setDetails] = useState<Record<string, LoadedDocDetail>>({});
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [masterId, setMasterId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diffView, setDiffView] = useState<{ docId: string; title: string; lines: WorkshopDiffLine[] } | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdate | null>(null);
  const [periodLabel, setPeriodLabel] = useState("");

  useEffect(() => {
    let cancelled = false;
    const docs = existingDocs.slice(0, 24);
    if (docs.length === 0) {
      setDetails({});
      setDetailsLoading(false);
      return;
    }
    setDetailsLoading(true);
    void Promise.all(
      docs.map(async (doc) => {
        try {
          const detail = await api.getDoc(doc.docId);
          return [
            doc.docId,
            {
              title: detail.title || doc.docTitle,
              revision: detail.revision ?? doc.revision ?? 1,
              content: detail.content,
            },
          ] as const;
        } catch {
          return null;
        }
      }),
    ).then((loaded) => {
      if (cancelled) return;
      const next: Record<string, LoadedDocDetail> = {};
      for (const item of loaded) {
        if (item) next[item[0]] = item[1];
      }
      setDetails(next);
      setDetailsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [existingDocs]);

  const masterDocs = useMemo(
    () =>
      existingDocs.filter((doc) => {
        const detail = details[doc.docId];
        if (!detail) return true;
        return parseVariantMeta(detail.content) === null;
      }),
    [existingDocs, details],
  );
  const effectiveMasterId = masterDocs.some((doc) => doc.docId === masterId)
    ? masterId
    : (masterDocs[0]?.docId ?? "");
  const selectedMaster = masterDocs.find((doc) => doc.docId === effectiveMasterId) ?? null;

  const variantEntries = useMemo<VariantListEntry[]>(() => {
    const entries: VariantListEntry[] = [];
    for (const [docId, detail] of Object.entries(details)) {
      const parsed = parseVariantMeta(detail.content);
      if (!parsed) continue;
      if (effectiveMasterId && parsed.masterDocId !== effectiveMasterId) continue;
      const stale = variantStaleCheck(detail.content, catalog, requirements);
      entries.push({
        docId,
        title: detail.title,
        revision: detail.revision,
        label: parsed.label,
        scope: parsed.config.scope,
        status: parsed.meta.status,
        stale: stale.stale,
        staleReasons: stale.reasons,
        content: detail.content,
      });
    }
    return entries.sort((left, right) => left.title.localeCompare(right.title));
  }, [details, effectiveMasterId, catalog, requirements]);

  const draftEntries = useMemo(() => {
    const entries: {
      docId: string;
      title: string;
      category: string;
      status: string;
      revision: number;
      stale: boolean;
      staleReasons: string[];
    }[] = [];
    for (const [docId, detail] of Object.entries(details)) {
      const meta = parseWorkshopDocMeta(detail.content);
      if (meta.status !== "AI 草稿" && meta.status !== "待审") continue;
      const summary =
        existingDocs.find((doc) => doc.docId === docId) ?? {
          docId,
          docTitle: detail.title,
          revision: detail.revision,
          category: meta.category,
          project: projectName,
          relatedRequirements: meta.relatedRequirements,
          versionNote: meta.versionNote,
          sourceKnowledgeIds: meta.sourceKnowledgeIds,
          issues: [],
        };
      const boxEntry = buildDraftBoxEntry({
        doc: summary,
        content: detail.content,
        catalog,
        requirements,
      });
      entries.push({
        docId,
        title: detail.title,
        category: boxEntry.category,
        status: boxEntry.status,
        revision: detail.revision,
        stale: boxEntry.stale,
        staleReasons: boxEntry.staleReasons,
      });
    }
    return entries.sort((left, right) => left.title.localeCompare(right.title));
  }, [details, existingDocs, catalog, requirements, projectName]);

  const applyCreatedDetail = (docId: string, title: string, content: string, revision: number) => {
    setDetails((current) => ({
      ...current,
      [docId]: { title, revision, content },
    }));
  };

  const createVariant = async (kind: WorkshopVariantKind) => {
    if (busy) return;
    if (!selectedMaster) {
      setError(DOCS_COPY.variants.masterEmpty);
      return;
    }
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setError(DOCS_COPY.noStagesFolder);
      return;
    }
    setBusy(`variant:${kind}`);
    setError(null);
    setNotice(null);
    setAssistantNotice(null);
    try {
      const master = await api.getDoc(selectedMaster.docId);
      const draft = buildVariantDraft({
        masterDocId: selectedMaster.docId,
        masterRevision: master.revision,
        masterTitle: master.title || selectedMaster.docTitle,
        masterContent: master.content,
        kind,
        projectName,
        catalog,
        requirements,
        contracts: contractList,
      });
      const created = await createDoc.mutateAsync({
        title: draft.title,
        content: draft.content,
        folderId,
        message: `从母版生成${draft.config.label}`,
      });
      applyCreatedDetail(
        created.id,
        created.title || draft.title,
        draft.content,
        created.revision ?? 1,
      );
      setNotice(DOCS_COPY.variants.variantCreated(draft.title));
      onRefreshCatalog();
      onChanged();
    } catch (variantError) {
      setError(`${DOCS_COPY.variants.variantFailed}${errorText(variantError)}`);
    } finally {
      setBusy(null);
    }
  };

  const toggleMasterDiff = async (entry: VariantListEntry) => {
    if (diffView?.docId === entry.docId) {
      setDiffView(null);
      return;
    }
    if (!selectedMaster) return;
    setError(null);
    try {
      const master = await api.getDoc(selectedMaster.docId);
      const lines = workshopDiffLines(
        workshopDocBody(master.content),
        workshopDocBody(entry.content),
      );
      setDiffView({ docId: entry.docId, title: entry.title, lines });
    } catch (diffError) {
      setError(`${DOCS_COPY.variants.variantFailed}${errorText(diffError)}`);
    }
  };

  const prepareVariantUpdate = async (entry: VariantListEntry) => {
    if (busy) return;
    const parsed = parseVariantMeta(entry.content);
    if (!parsed || !selectedMaster) return;
    setBusy(`update:${entry.docId}`);
    setError(null);
    setNotice(null);
    try {
      const [latest, master] = await Promise.all([
        api.getDoc(entry.docId),
        api.getDoc(selectedMaster.docId),
      ]);
      const rebuilt = rebuildVariantContent({
        existingContent: latest.content,
        existingDocId: entry.docId,
        masterDocId: selectedMaster.docId,
        masterRevision: master.revision,
        masterTitle: master.title || selectedMaster.docTitle,
        masterContent: master.content,
        projectName,
        catalog,
        requirements,
        contracts: contractList,
      });
      if (!rebuilt) {
        setError(DOCS_COPY.variants.variantUpdateFailed + DOCS_COPY.variants.variantsEmpty);
        return;
      }
      setPendingUpdate({
        kind: "variant",
        docId: entry.docId,
        title: entry.title,
        baseRevision: latest.revision,
        nextContent: rebuilt.nextContent,
        diff: rebuilt.diff,
      });
    } catch (updateError) {
      setError(`${DOCS_COPY.variants.variantUpdateFailed}${errorText(updateError)}`);
    } finally {
      setBusy(null);
    }
  };

  const createAutoDraft = async (rhythmKey: "weekly" | "milestone") => {
    if (busy) return;
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setError(DOCS_COPY.noStagesFolder);
      return;
    }
    setBusy(`draft:${rhythmKey}`);
    setError(null);
    setNotice(null);
    setAssistantNotice(null);
    try {
      const context = buildAutoDraftContext({
        projectName,
        catalog,
        requirements,
        contracts: contractList,
        rhythmKey,
        periodLabel,
      });
      let body: string;
      try {
        const reply = await askWorkshopAssistant({
          projectId: project.id,
          message: buildWorkshopAssistantMessage({
            mode: "body",
            context,
            outline: context.template.outline.join("\n"),
          }),
          agentId: assistant.agentId ?? undefined,
        });
        if (!reply.available) {
          setAssistantNotice(
            `${DOCS_COPY.workshop.assistantUnavailable(reply.reason)}；${DOCS_COPY.workshop.assistantManualHint}`,
          );
          body = buildLocalWorkshopBody(context);
        } else {
          body = reply.reply;
        }
      } catch (assistantError) {
        setAssistantNotice(
          `${DOCS_COPY.workshop.assistantFailed}${errorText(assistantError)}；${DOCS_COPY.workshop.assistantManualHint}`,
        );
        body = buildLocalWorkshopBody(context);
      }
      const draft = buildAutoDraftContent({
        projectName,
        catalog,
        requirements,
        contracts: contractList,
        rhythmKey,
        periodLabel,
        body,
      });
      const created = await createDoc.mutateAsync({
        title: draft.title,
        content: draft.content,
        folderId,
        message: `按节奏起草 ${draft.rhythm.label}（仅 AI 草稿）`,
      });
      applyCreatedDetail(
        created.id,
        created.title || draft.title,
        draft.content,
        created.revision ?? 1,
      );
      setNotice(DOCS_COPY.variants.draftCreated(draft.title));
      onRefreshCatalog();
      onChanged();
    } catch (draftError) {
      setError(`${DOCS_COPY.variants.draftFailed}${errorText(draftError)}`);
    } finally {
      setBusy(null);
    }
  };

  const prepareDraftUpdate = async (entry: {
    docId: string;
    title: string;
  }) => {
    if (busy) return;
    setBusy(`update:${entry.docId}`);
    setError(null);
    setNotice(null);
    setAssistantNotice(null);
    try {
      const latest = await api.getDoc(entry.docId);
      const meta = parseWorkshopDocMeta(latest.content);
      const template: WorkshopTemplate = matchWorkshopTemplate(meta);
      const params = paramsFromMasterMeta(meta, template, {
        scope: meta.scope === "对外" ? "对外" : "内部",
        length: template.defaultLength,
        instruction: meta.purpose,
      });
      const context = assembleWorkshopContext({
        projectName,
        catalog,
        requirements,
        templateKey: template.key,
        params,
        contracts: contractList,
      });
      let body: string;
      try {
        const reply = await askWorkshopAssistant({
          projectId: project.id,
          message: buildWorkshopAssistantMessage({
            mode: "body",
            context,
            outline: template.outline.join("\n"),
          }),
          agentId: assistant.agentId ?? undefined,
        });
        if (!reply.available) {
          setAssistantNotice(
            `${DOCS_COPY.workshop.assistantUnavailable(reply.reason)}；${DOCS_COPY.workshop.assistantManualHint}`,
          );
          body = buildLocalWorkshopBody(context);
        } else {
          body = reply.reply;
        }
      } catch (assistantError) {
        setAssistantNotice(
          `${DOCS_COPY.workshop.assistantFailed}${errorText(assistantError)}；${DOCS_COPY.workshop.assistantManualHint}`,
        );
        body = buildLocalWorkshopBody(context);
      }
      const refreshed = refreshWorkshopDocContent({
        existingContent: latest.content,
        docId: entry.docId,
        projectName,
        catalog,
        requirements,
        contracts: contractList,
        body,
      });
      setPendingUpdate({
        kind: "draft",
        docId: entry.docId,
        title: entry.title,
        baseRevision: latest.revision,
        nextContent: refreshed.nextContent,
        diff: refreshed.diff,
      });
    } catch (updateError) {
      setError(`${DOCS_COPY.variants.draftUpdateFailed}${errorText(updateError)}`);
    } finally {
      setBusy(null);
    }
  };

  const applyPendingUpdate = async () => {
    if (!pendingUpdate || busy) return;
    const currentPending = pendingUpdate;
    setBusy(`apply:${currentPending.docId}`);
    setError(null);
    setNotice(null);
    try {
      const saved = await updateDoc.mutateAsync({
        id: currentPending.docId,
        baseRevision: currentPending.baseRevision,
        content: currentPending.nextContent,
        message:
          currentPending.kind === "variant"
            ? "按最新母版更新多版本文档"
            : "按最新事实更新草稿",
      });
      setPendingUpdate(null);
      applyCreatedDetail(
        currentPending.docId,
        currentPending.title,
        currentPending.nextContent,
        saved?.revision ?? currentPending.baseRevision + 1,
      );
      setNotice(
        currentPending.kind === "variant"
          ? DOCS_COPY.variants.variantUpdated
          : DOCS_COPY.variants.draftUpdated,
      );
      onRefreshCatalog();
      onChanged();
    } catch {
      setPendingUpdate(null);
      try {
        const latest = await api.getDoc(currentPending.docId);
        applyCreatedDetail(
          currentPending.docId,
          latest.title || currentPending.title,
          latest.content,
          latest.revision,
        );
        setNotice(
          currentPending.kind === "variant"
            ? DOCS_COPY.variants.variantUpdateConflict(latest.revision)
            : DOCS_COPY.variants.draftUpdateConflict(latest.revision),
        );
      } catch (conflictError) {
        setError(
          `${
            currentPending.kind === "variant"
              ? DOCS_COPY.variants.variantUpdateFailed
              : DOCS_COPY.variants.draftUpdateFailed
          }${errorText(conflictError)}`,
        );
      }
    } finally {
      setBusy(null);
    }
  };

  const pendingUpdateLabel =
    pendingUpdate?.kind === "variant"
      ? DOCS_COPY.variants.pendingVariantUpdate
      : DOCS_COPY.variants.pendingDraftUpdate;

  return (
    <section aria-label={DOCS_COPY.variants.title} data-variants-panel className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.variants.title}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.variants.hint}</p>
      </div>

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {assistantNotice ? (
        <p role="status" data-assistant-notice className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption">
          {assistantNotice}
        </p>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}

      <section aria-label={DOCS_COPY.variants.masterSectionTitle} className="grid gap-3 rounded-xl border bg-card p-4">
        <div>
          <h3 className="text-label font-semibold">{DOCS_COPY.variants.masterSectionTitle}</h3>
        </div>
        {masterDocs.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.variants.masterEmpty}</p>
        ) : (
          <>
            <div className="grid gap-1">
              <label htmlFor="variant-master" className="text-label font-medium text-foreground">
                {DOCS_COPY.variants.masterSelectLabel}
              </label>
              <select
                id="variant-master"
                value={effectiveMasterId}
                onChange={(event) => setMasterId(event.target.value)}
                className="h-8 rounded-md border bg-background px-2 text-label"
              >
                {masterDocs.map((doc) => (
                  <option key={doc.docId} value={doc.docId}>
                    {doc.docTitle}
                  </option>
                ))}
              </select>
              {selectedMaster ? (
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.variants.masterInfo(
                    details[selectedMaster.docId]?.title || selectedMaster.docTitle,
                    details[selectedMaster.docId]?.revision ?? selectedMaster.revision,
                  )}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {WORKSHOP_VARIANTS.map((config) => (
                <Button
                  key={config.kind}
                  type="button"
                  size="sm"
                  variant="outline"
                  data-variant-generate={config.kind}
                  disabled={busy !== null}
                  onClick={() => void createVariant(config.kind)}
                >
                  {busy === `variant:${config.kind}` ? (
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : null}
                  {DOCS_COPY.variants.generateVariant(config.label)}
                </Button>
              ))}
            </div>
            <ul className="grid gap-1">
              {WORKSHOP_VARIANTS.map((config) => (
                <li key={`hint-${config.kind}`} className="text-caption text-muted-foreground">
                  {config.description}
                </li>
              ))}
            </ul>
          </>
        )}

        <div className="grid gap-2">
          <h4 className="text-label font-semibold">{DOCS_COPY.variants.variantsListTitle}</h4>
          {variantEntries.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {selectedMaster ? DOCS_COPY.variants.variantsEmpty : DOCS_COPY.variants.variantListEmptyAll}
            </p>
          ) : (
            <ul className="grid gap-2">
              {variantEntries.map((entry) => (
                <li
                  key={entry.docId}
                  data-variant-item={entry.docId}
                  data-variant-stale={entry.stale ? "true" : undefined}
                  className="grid gap-2 rounded-lg border bg-background p-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => onOpenStageDoc(entry.docId)}
                      className={cn(
                        "min-w-0 break-words text-left text-label hover:underline",
                        focusRing(),
                      )}
                    >
                      {entry.title}
                    </button>
                    <Badge variant="outline">
                      {DOCS_COPY.variants.variantItem(entry.label, entry.scope, entry.status)}
                    </Badge>
                    <span className="text-caption text-muted-foreground">
                      {DOCS_COPY.docRevision(entry.revision)}
                    </span>
                    {entry.stale ? (
                      <Badge variant="secondary">{DOCS_COPY.variants.staleBadge}</Badge>
                    ) : null}
                  </div>
                  {entry.stale ? (
                    <ul className="grid gap-0.5">
                      {entry.staleReasons.map((reason) => (
                        <li key={reason} className="break-words text-caption text-destructive">
                          {`${DOCS_COPY.variants.staleReasonPrefix}${reason}`}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`${DOCS_COPY.variants.viewMasterDiff} ${entry.title}`}
                      onClick={() => void toggleMasterDiff(entry)}
                    >
                      {diffView?.docId === entry.docId
                        ? DOCS_COPY.variants.hideMasterDiff
                        : DOCS_COPY.variants.viewMasterDiff}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`${DOCS_COPY.variants.regenFromMaster} ${entry.title}`}
                      disabled={busy !== null}
                      onClick={() => void prepareVariantUpdate(entry)}
                    >
                      {busy === `update:${entry.docId}` ? (
                        <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : null}
                      {busy === `update:${entry.docId}`
                        ? DOCS_COPY.variants.regenerating
                        : DOCS_COPY.variants.regenFromMaster}
                    </Button>
                  </div>
                  {diffView?.docId === entry.docId ? (
                    <DiffView lines={diffView.lines} label={DOCS_COPY.variants.viewMasterDiff} />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section aria-label={DOCS_COPY.variants.draftSectionTitle} className="grid gap-3 rounded-xl border bg-card p-4">
        <div>
          <h3 className="text-label font-semibold">{DOCS_COPY.variants.draftSectionTitle}</h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.variants.draftTriggerHint}
          </p>
        </div>
        {assistant.picker}
        <div className="grid gap-1">
          <label htmlFor="draft-period" className="text-label font-medium text-foreground">
            {DOCS_COPY.variants.periodLabel}
          </label>
          <input
            id="draft-period"
            value={periodLabel}
            onChange={(event) => setPeriodLabel(event.target.value)}
            placeholder={DOCS_COPY.variants.periodPlaceholder}
            className="h-8 rounded-md border bg-background px-2 text-label"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            data-draft-trigger="weekly"
            disabled={busy !== null}
            onClick={() => void createAutoDraft("weekly")}
          >
            {busy === "draft:weekly" ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : null}
            {DOCS_COPY.variants.autoDraftWeekly}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-draft-trigger="milestone"
            disabled={busy !== null}
            onClick={() => void createAutoDraft("milestone")}
          >
            {busy === "draft:milestone" ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : null}
            {DOCS_COPY.variants.autoDraftMilestone}
          </Button>
        </div>

        <div className="grid gap-2">
          <h4 className="text-label font-semibold">{DOCS_COPY.variants.draftBoxTitle}</h4>
          {detailsLoading && draftEntries.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.variants.loadingDetails}</p>
          ) : draftEntries.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.variants.draftBoxEmpty}</p>
          ) : (
            <ul className="grid gap-2">
              {draftEntries.map((entry) => (
                <li
                  key={entry.docId}
                  data-draft-item={entry.docId}
                  data-draft-stale={entry.stale ? "true" : undefined}
                  className="grid gap-2 rounded-lg border bg-background p-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 break-words text-label">{entry.title}</span>
                    <Badge variant="outline">{entry.category}</Badge>
                    <Badge variant={entry.status === "待审" ? "secondary" : "outline"}>
                      {DOCS_COPY.variants.draftBoxItem(entry.status, entry.revision)}
                    </Badge>
                    {entry.stale ? (
                      <Badge variant="secondary">{DOCS_COPY.variants.staleBadge}</Badge>
                    ) : null}
                  </div>
                  {entry.stale ? (
                    <div className="grid gap-0.5">
                      <p className="text-caption text-destructive">{DOCS_COPY.variants.draftStaleHint}</p>
                      {entry.staleReasons.map((reason) => (
                        <span key={reason} className="break-words text-caption text-destructive">
                          {`${DOCS_COPY.variants.staleReasonPrefix}${reason}`}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`${DOCS_COPY.variants.openDraft} ${entry.title}`}
                      onClick={() => onOpenStageDoc(entry.docId)}
                    >
                      {DOCS_COPY.variants.openDraft}
                    </Button>
                    {entry.stale ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`${DOCS_COPY.variants.generateUpdateDiff} ${entry.title}`}
                        disabled={busy !== null}
                        onClick={() => void prepareDraftUpdate(entry)}
                      >
                        {busy === `update:${entry.docId}` ? (
                          <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        ) : null}
                        {DOCS_COPY.variants.generateUpdateDiff}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {pendingUpdate ? (
        <section
          aria-label={pendingUpdateLabel}
          data-pending-update={pendingUpdate.docId}
          className="grid gap-2 rounded-xl border bg-card p-3"
        >
          <h4 className="text-label font-semibold">{pendingUpdateLabel}</h4>
          <p className="text-caption text-muted-foreground">{pendingUpdate.title}</p>
          <DiffView lines={pendingUpdate.diff} label={pendingUpdateLabel} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy !== null}
              onClick={() => void applyPendingUpdate()}
            >
              {busy === `apply:${pendingUpdate.docId}` ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : null}
              {busy === `apply:${pendingUpdate.docId}`
                ? DOCS_COPY.variants.applyingUpdate
                : DOCS_COPY.variants.applyUpdate}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => setPendingUpdate(null)}
            >
              {DOCS_COPY.variants.discardUpdate}
            </Button>
          </div>
        </section>
      ) : null}
    </section>
  );
}
