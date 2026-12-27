"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  docDetailOptions,
  docVersionOptions,
  docVersionsOptions,
  isDocNotFound,
  useUpdateDoc,
} from "@multica/core/docs";
import { issueTimelineOptions } from "@multica/core/issues";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  LoaderCircle,
  Pencil,
  RefreshCw,
} from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { readRootMarkers } from "../../dispatch/markers";
import { analysisArtifacts, nextAnalysisGate } from "../../lifecycle";
import { requestGatePrecheck } from "../p3/api";
import type { GatePrecheckReportView } from "../p3/model";
import type { WorkbenchRequirement } from "../workbench-model";
import { gateProblemsFromError, submitGateDecision, submitRequirementGate } from "./api";
import { useArtifactChrome } from "./artifact-chrome";
import { DOCS_COPY } from "./copy";
import {
  artifactGateCards,
  artifactHeaderTitle,
  artifactSavedAtValue,
  artifactSignatureState,
  artifactVersionLabel,
  artifactVersionMenuOptions,
  artifactVersionView,
  findArtifactSectionIndex,
  splitArtifactDocSections,
  type ArtifactGateCardView,
  type ArtifactGateItemView,
  type ArtifactSummary,
} from "./docs-artifact-panel-model";
import { parseGateComments, type GateCommentLike } from "./inline-artifact-model";
import { stageDocForRequirement, type DocsCatalog } from "./model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || "";
  if (error == null) return "";
  return String(error);
}

function errorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

function timeLabel(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface ArtifactFocusReviewAction {
  label: string;
  ariaLabel: string;
  highlighted: boolean;
  onClick: () => void;
}

export interface DocsArtifactPanelProps {
  wsId: string;
  requirement: WorkbenchRequirement;
  catalog: DocsCatalog | null;
  /** Open "待我拍板" from the gate cards footer. */
  pendingCount: number;
  onOpenPending: () => void;
  onChanged: () => void;
  onRefreshCatalog?: () => void;
  focusReview?: ArtifactFocusReviewAction | null;
  onSummaryChange?: (summary: ArtifactSummary | null) => void;
}

interface SaveErrorState {
  conflict: boolean;
  message: string;
}

interface GateErrorState {
  gateId: string;
  message: string;
}

/**
 * Right-side artifact panel of the docs workbench chat shell: document body
 * with version/status header, edit + save draft (new version through the
 * existing doc API), and the G2→G5 gate confirmation cards. Gate decisions are
 * still made by the server — the panel only renders the live precheck and
 * lets a human click to sign.
 */
export function DocsArtifactPanel({
  wsId,
  requirement,
  catalog,
  pendingCount,
  onOpenPending,
  onChanged,
  onRefreshCatalog,
  focusReview,
  onSummaryChange,
}: DocsArtifactPanelProps) {
  const copy = DOCS_COPY.artifactPanel;
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery({
    ...issueTimelineOptions(issueId),
    enabled: Boolean(issueId),
  });
  const comments = useMemo<GateCommentLike[]>(
    () =>
      (timeline.data ?? []).flatMap((entry) =>
        entry.type === "comment"
          ? [
              {
                content: entry.content,
                created_at: entry.created_at,
                author_type: entry.actor_type,
                actor_id: entry.actor_id,
                ...(entry.actor_name ? { actor_name: entry.actor_name } : {}),
              },
            ]
          : [],
      ),
    [timeline.data],
  );
  const markers = useMemo(() => readRootMarkers(comments), [comments]);
  const parsedGates = useMemo(() => parseGateComments(comments), [comments]);
  const registeredPrdId = useMemo(
    () => analysisArtifacts(markers.artifacts).current.prd?.docId ?? null,
    [markers.artifacts],
  );
  const stagePrd = catalog
    ? stageDocForRequirement(catalog.stageDocs, requirement.id, "PRD")
    : null;
  const docId = registeredPrdId ?? stagePrd?.docId ?? null;

  const detail = useQuery({
    ...docDetailOptions(wsId, docId ?? ""),
    enabled: Boolean(docId),
  });
  const versions = useQuery({
    ...docVersionsOptions(wsId, docId ?? ""),
    enabled: Boolean(docId),
  });
  const updateDoc = useUpdateDoc();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<SaveErrorState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [viewingVersion, setViewingVersion] = useState<number | null>(null);
  const [versionMenuOpen, setVersionMenuOpen] = useState(false);
  const [expandedRecord, setExpandedRecord] = useState<string | null>(null);
  const [precheck, setPrecheck] = useState<GatePrecheckReportView | null>(null);
  const [precheckLoading, setPrecheckLoading] = useState(false);
  const [precheckNonce, setPrecheckNonce] = useState(0);
  const [savingDecision, setSavingDecision] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<{ gateId: string; message: string } | null>(null);
  const [signingGate, setSigningGate] = useState<string | null>(null);
  const [gateError, setGateError] = useState<GateErrorState | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sectionRefs = useRef<Record<number, HTMLElement | null>>({});
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [focusedSection, setFocusedSection] = useState<string | null>(null);
  const chrome = useArtifactChrome();
  const versionDetail = useQuery({
    ...docVersionOptions(wsId, docId ?? "", viewingVersion ?? 0),
    enabled: Boolean(docId) && viewingVersion !== null,
  });

  const approvedGates = parsedGates.approvedGates;
  const nextGate = useMemo(() => nextAnalysisGate(approvedGates), [approvedGates]);

  useEffect(() => {
    setEditing(false);
    setDraft("");
    setDirty(false);
    setSaveError(null);
    setNotice(null);
    setVersionsOpen(false);
    setViewingVersion(null);
    setVersionMenuOpen(false);
    setExpandedRecord(null);
    setSavingDecision(null);
    setDecisionError(null);
    setGateError(null);
    setFocusedSection(null);
  }, [requirement.id, docId]);

  // Seed the draft from the loaded doc body; keep an edited draft untouched.
  useEffect(() => {
    if (!detail.data || editing || dirty) return;
    setDraft(detail.data.content);
  }, [detail.data, editing, dirty]);

  // Fetch the live precheck report for the next gate.
  useEffect(() => {
    if (!nextGate) {
      setPrecheck(null);
      return;
    }
    let cancelled = false;
    setPrecheckLoading(true);
    requestGatePrecheck({ issueId, gateId: nextGate })
      .then((result) => {
        if (!cancelled) setPrecheck(result.report);
      })
      .catch(() => {
        if (!cancelled) setPrecheck(null);
      })
      .finally(() => {
        if (!cancelled) setPrecheckLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [issueId, nextGate, precheckNonce]);

  const cards = useMemo(
    () =>
      artifactGateCards({
        approvedGates,
        records: parsedGates.records,
        precheck: precheck && precheck.gateId === nextGate ? precheck : null,
      }),
    [approvedGates, parsedGates.records, precheck, nextGate],
  );

  const revision = detail.data?.revision ?? null;
  const statusState = artifactSignatureState(approvedGates);
  const statusLabel =
    statusState === "signed" ? copy.statusSigned : copy.statusAwaiting;

  const versionView = artifactVersionView({
    viewingVersion,
    latest: detail.data
      ? {
          title: detail.data.title,
          content: detail.data.content,
          revision: detail.data.revision,
          updatedAt: detail.data.updatedAt ?? null,
        }
      : null,
    version: versionDetail.data ?? null,
    loading: versionDetail.isLoading,
    error: versionDetail.error,
    notFound:
      Boolean(docId) &&
      (isDocNotFound(versionDetail.error) ||
        (versionDetail.isSuccess && versionDetail.data == null)),
  });
  const readOnly = viewingVersion !== null || versionView.mode === "history";
  const displayContent =
    viewingVersion === null
      ? detail.data?.content ?? ""
      : versionView.mode === "history"
        ? versionView.content
        : "";
  const sections = useMemo(
    () => splitArtifactDocSections(displayContent),
    [displayContent],
  );
  const displayRevision = viewingVersion ?? revision;
  const savedAtValue = artifactSavedAtValue(
    versionView.mode === "latest" || versionView.mode === "history"
      ? versionView.updatedAt
      : null,
  );
  const savedAtLabel = savedAtValue ? copy.savedAt(savedAtValue) : null;
  const versionMenuOptions = artifactVersionMenuOptions(
    versions.data ?? [],
    revision,
  );

  useEffect(() => {
    if (!onSummaryChange) return;
    onSummaryChange(
      docId
        ? { docId, revision: detail.data?.revision ?? null, status: statusState }
        : null,
    );
  }, [onSummaryChange, docId, detail.data?.revision, statusState]);

  const commitSave = async (baseRevision: number): Promise<void> => {
    if (!docId || readOnly) return;
    const updated = await updateDoc.mutateAsync({
      id: docId,
      baseRevision,
      content: draft,
      message: "docs workbench draft",
    });
    setEditing(false);
    setDirty(false);
    setDraft(updated.content);
    setViewingVersion(null);
    setVersionMenuOpen(false);
    setNotice(copy.draftSaved(artifactVersionLabel(updated.revision)));
    setSaveError(null);
    await Promise.all([detail.refetch(), versions.refetch()]);
    onRefreshCatalog?.();
    onChanged();
    setPrecheckNonce((value) => value + 1);
  };

  const save = async () => {
    if (!docId || !detail.data || saving || readOnly) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      await commitSave(detail.data.revision);
    } catch (error) {
      if (errorStatus(error) === 409) {
        setSaveError({ conflict: true, message: copy.conflictTitle });
      } else {
        setSaveError({ conflict: false, message: `${copy.saveFailed}${errorText(error)}` });
      }
    } finally {
      setSaving(false);
    }
  };

  const refreshLatest = async () => {
    const result = await detail.refetch();
    if (result.data) {
      setDraft(result.data.content);
      setDirty(false);
    }
    setSaveError(null);
    void versions.refetch();
  };

  const retrySave = async () => {
    if (!docId || saving || readOnly) return;
    const result = await detail.refetch();
    const latest = result.data ?? detail.data;
    if (!latest) return;
    setSaving(true);
    setSaveError(null);
    try {
      await commitSave(latest.revision);
    } catch (error) {
      if (errorStatus(error) === 409) {
        setSaveError({ conflict: true, message: copy.conflictTitle });
      } else {
        setSaveError({ conflict: false, message: `${copy.saveFailed}${errorText(error)}` });
      }
    } finally {
      setSaving(false);
    }
  };

  const cancelEdit = () => {
    setDraft(detail.data?.content ?? "");
    setDirty(false);
    setEditing(false);
    setSaveError(null);
    setNotice(null);
  };

  const chooseOption = async (
    card: ArtifactGateCardView,
    item: ArtifactGateItemView,
    optionId: string,
  ) => {
    if (readOnly) return;
    const key = `${card.gateId}:${item.id}`;
    if (item.selectedOptionId === optionId || savingDecision === key) return;
    setSavingDecision(key);
    setDecisionError(null);
    try {
      await submitGateDecision({
        issueId,
        gateId: card.gateId,
        itemId: item.id,
        optionId,
      });
      setPrecheckNonce((value) => value + 1);
      void timeline.refetch();
    } catch (error) {
      setDecisionError({
        gateId: card.gateId,
        message: `${copy.decisionFailed}${errorText(error)}`,
      });
    } finally {
      setSavingDecision((value) => (value === key ? null : value));
    }
  };

  const sign = async (card: ArtifactGateCardView) => {
    if (readOnly || !card.canSign || signingGate) return;
    setSigningGate(card.gateId);
    setGateError(null);
    try {
      const choices = card.items
        .filter(
          (item) => item.kind === "confirm" && item.resolved && item.selectedOptionId !== "",
        )
        .map((item) => ({ itemId: item.id, optionId: item.selectedOptionId }));
      await submitRequirementGate({
        issueId,
        gateId: card.gateId,
        ...(choices.length > 0 ? { choices } : {}),
      });
      await timeline.refetch();
      onChanged();
      setPrecheckNonce((value) => value + 1);
    } catch (error) {
      const status = errorStatus(error);
      const problems = gateProblemsFromError(error);
      const message =
        status === 403
          ? copy.gateForbidden
          : status === 409
            ? `${copy.gateBlockedTitle}${problems.length > 0 ? `：${problems.join("；")}` : ""}`
            : `${copy.gateFailed}${problems.join("；") || errorText(error)}`;
      setGateError({ gateId: card.gateId, message });
    } finally {
      setSigningGate(null);
    }
  };

  const refreshGates = async () => {
    setGateError(null);
    await timeline.refetch();
    onChanged();
    setPrecheckNonce((value) => value + 1);
  };

  const goComplete = (item: ArtifactGateItemView) => {
    if (readOnly) return;
    setFocusedSection(item.target);
    if (editing) {
      const textarea = textareaRef.current;
      if (textarea) {
        textarea.focus();
        const index = item.target
          ? draft.split("\n").findIndex((line) => line.includes(item.target ?? ""))
          : -1;
        if (index >= 0) {
          const lines = draft.split("\n");
          const offset =
            lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0) +
            lines[index]!.length;
          textarea.setSelectionRange(offset, offset);
        }
      }
      return;
    }
    const index = findArtifactSectionIndex(sections, item.target);
    const node = index >= 0 ? sectionRefs.current[index] ?? null : null;
    if (node) {
      if (typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ block: "nearest" });
      }
      node.focus();
      return;
    }
    const body = bodyRef.current;
    if (body && typeof body.scrollIntoView === "function") {
      body.scrollIntoView({ block: "nearest" });
      body.focus();
    }
  };

  const startEdit = () => {
    if (readOnly) return;
    setEditing(true);
    setDraft(detail.data?.content ?? "");
    setDirty(false);
    setSaveError(null);
    setNotice(null);
    queueMicrotask(() => textareaRef.current?.focus());
  };

  const selectVersion = (number: number) => {
    if (!docId) return;
    if (number === revision) {
      setViewingVersion(null);
      setVersionMenuOpen(false);
      return;
    }
    if (editing && dirty) {
      setNotice(copy.finishEditingBeforeSwitch);
      return;
    }
    setEditing(false);
    setDraft(detail.data?.content ?? "");
    setDirty(false);
    setSaveError(null);
    setNotice(null);
    setViewingVersion(number);
    setVersionMenuOpen(false);
  };

  const backToLatest = () => {
    setViewingVersion(null);
    setVersionMenuOpen(false);
    setNotice(null);
  };

  const fallbackTitle =
    detail.data?.title ??
    stagePrd?.docTitle ??
    artifactHeaderTitle("PRD", requirement.title);
  const pendingVersionTitle =
    viewingVersion !== null
      ? versionDetail.data?.title ??
        artifactHeaderTitle(artifactVersionLabel(viewingVersion), requirement.title)
      : fallbackTitle;
  const docTitle =
    versionView.mode === "history"
      ? versionView.title
      : versionView.mode === "latest"
        ? detail.data?.title ?? fallbackTitle
        : pendingVersionTitle;

  const renderVersionListNotice = (scope: "menu" | "record") => {
    if (versions.isLoading) {
      return <p className="text-caption text-muted-foreground">{copy.versionLoading}</p>;
    }
    if (!versions.isError) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-caption text-destructive">
        <span className="min-w-0 break-words">{`${copy.versionListFailed}${errorText(versions.error)}`}</span>
        {scope === "menu" ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-version-menu-retry
            onClick={() => void versions.refetch()}
            className={cn(focusRing())}
          >
            {copy.retry}
          </Button>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-versions-retry
            onClick={() => void versions.refetch()}
            className={cn(focusRing())}
          >
            {copy.retry}
          </Button>
        )}
      </div>
    );
  };

  const header = (
    <header
      data-artifact-header
      className="grid shrink-0 gap-1.5 border-b border-border px-4 py-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <p data-artifact-title className="min-w-0 flex-1 truncate text-label font-medium">
          {docTitle}
        </p>
        {displayRevision !== null ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-version
            data-artifact-version-viewing={readOnly ? "history" : undefined}
            aria-label={copy.versionSelectLabel}
            aria-haspopup="listbox"
            aria-expanded={versionMenuOpen}
            onClick={() => setVersionMenuOpen((value) => !value)}
            className={cn("shrink-0 gap-1 tabular-nums", focusRing())}
          >
            {artifactVersionLabel(displayRevision)}
            <ChevronDown aria-hidden="true" />
          </Button>
        ) : null}
        <Badge
          data-artifact-status
          variant={statusState === "signed" ? "secondary" : "outline"}
          className="shrink-0"
        >
          {statusLabel}
        </Badge>
        {savedAtLabel ? (
          <span data-artifact-saved-at className="shrink-0 text-caption text-muted-foreground">
            {savedAtLabel}
          </span>
        ) : null}
        {!editing ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-edit
            disabled={!detail.data || readOnly}
            onClick={startEdit}
            className={cn(focusRing())}
          >
            <Pencil aria-hidden="true" />
            {copy.editAction}
          </Button>
        ) : null}
        {focusReview ? (
          <Button
            type="button"
            size="xs"
            variant={focusReview.highlighted ? "brand" : "outline"}
            data-artifact-panel-focus-review
            aria-label={focusReview.ariaLabel}
            onClick={focusReview.onClick}
            className={cn(focusRing())}
          >
            {focusReview.label}
          </Button>
        ) : null}
        {chrome?.surface === "drawer" && chrome.onClose ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-close
            onClick={chrome.onClose}
            className={cn(focusRing())}
          >
            {chrome.closeLabel ?? DOCS_COPY.shell.artifactClose}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-artifact-versions-toggle
          aria-expanded={versionsOpen}
          onClick={() => setVersionsOpen((value) => !value)}
          className={cn(focusRing())}
        >
          {versionsOpen ? copy.versionRecordClose : copy.versionRecordToggle}
        </Button>
        <span className="min-w-0 flex-1" />
        <button
          type="button"
          data-artifact-pending-link
          aria-label={copy.pendingLinkLabel}
          onClick={onOpenPending}
          className={cn(
            "inline-flex min-w-0 items-center gap-1 rounded-md border px-2 py-0.5 text-caption text-muted-foreground",
            focusRing(),
          )}
        >
          <span className="truncate">
            {pendingCount > 0 ? copy.pendingLink(pendingCount) : copy.pendingLinkEmpty}
          </span>
        </button>
      </div>
      {versionMenuOpen ? (
        <section
          role="listbox"
          aria-label={copy.versionMenuLabel}
          data-artifact-version-menu
          className="grid gap-1 rounded-md border bg-muted/20 p-2"
        >
          <p className="text-caption font-medium text-foreground">{copy.versionMenuLabel}</p>
          {renderVersionListNotice("menu")}
          {versionMenuOptions.length === 0 ? (
            <p className="text-caption text-muted-foreground">{copy.versionRecordEmpty}</p>
          ) : (
            <div className="grid gap-0.5">
              {versionMenuOptions.map((option) => {
                const current = option.number === (viewingVersion ?? revision);
                return (
                  <button
                    key={option.number}
                    type="button"
                    role="option"
                    aria-selected={current}
                    data-artifact-version-option={option.number}
                    data-artifact-version-option-current={current ? "true" : undefined}
                    onClick={() => selectVersion(option.number)}
                    className={cn(
                      "flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-caption text-muted-foreground hover:bg-muted/40",
                      current && "bg-muted/50 text-foreground",
                      focusRing(),
                    )}
                  >
                    <span className="min-w-0 break-words">
                      {DOCS_COPY.docVersionItem(option.number, option.message, option.action)}
                    </span>
                    {option.isLatest ? (
                      <Badge variant="outline" className="shrink-0">
                        {copy.versionLatestTag}
                      </Badge>
                    ) : null}
                    {current ? (
                      <Check className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
      {versionView.mode === "history" ? (
        <div
          data-artifact-readonly-banner
          className="flex flex-wrap items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-2 py-1 text-caption"
        >
          <span className="min-w-0 flex-1">{copy.viewingHistory(versionView.revision)}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-back-latest
            onClick={backToLatest}
            className={cn(focusRing())}
          >
            {copy.backToLatest}
          </Button>
        </div>
      ) : null}
      {readOnly ? (
        <p data-artifact-readonly-hint className="text-caption text-muted-foreground">
          {copy.historyActionsDisabled}
        </p>
      ) : null}
      {notice ? (
        <p role="status" data-artifact-notice className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {versionsOpen ? (
        <section
          aria-label={copy.versionRecordTitle}
          data-artifact-versions
          className="grid gap-1 rounded-md border bg-muted/20 p-2"
        >
          <p className="text-caption font-medium text-foreground">{copy.versionRecordTitle}</p>
          {renderVersionListNotice("record")}
          {(versions.data ?? []).length === 0 &&
          !versions.isLoading &&
          !versions.isError ? (
            <p className="text-caption text-muted-foreground">{copy.versionRecordEmpty}</p>
          ) : (versions.data ?? []).length > 0 ? (
            <ul className="grid gap-0.5">
              {(versions.data ?? []).slice(0, 8).map((version) => {
                const current = version.number === (viewingVersion ?? revision);
                return (
                  <li key={version.number}>
                    <button
                      type="button"
                      data-artifact-version-row={version.number}
                      aria-current={current ? "true" : undefined}
                      onClick={() => selectVersion(version.number)}
                      className={cn(
                        "w-full min-w-0 break-words rounded-md px-1 py-0.5 text-left text-caption text-muted-foreground hover:bg-muted/40",
                        current && "bg-muted/50 text-foreground",
                        focusRing(),
                      )}
                    >
                      {DOCS_COPY.docVersionItem(version.number, version.message, version.action)}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>
      ) : null}
    </header>
  );

  if (!docId) {
    return (
      <div data-artifact-panel-content className="flex min-h-0 flex-1 flex-col">
        {header}
        <div
          data-artifact-empty
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
        >
          <FileText className="size-5 text-muted-foreground" aria-hidden="true" />
          <p className="text-caption text-muted-foreground">{copy.noDoc}</p>
        </div>
      </div>
    );
  }

  const readOnlyBody = (
    <div
      ref={bodyRef}
      data-artifact-body
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-y-auto p-3"
    >
      {sections.map((section, index) => (
        <section
          key={`${section.key}:${section.heading}:${index}`}
          ref={(node) => {
            sectionRefs.current[index] = node;
          }}
          data-doc-section={section.key || undefined}
          data-doc-section-focus={
            section.key && focusedSection === section.key ? "true" : undefined
          }
          tabIndex={-1}
          className={cn(
            "scroll-mt-2 rounded-md outline-none py-1",
            section.key && focusedSection === section.key && "bg-primary/5 ring-1 ring-primary/30",
          )}
        >
          {section.heading ? (
            <p
              className={cn(
                "font-semibold text-foreground",
                section.level <= 1 ? "text-body" : "text-label",
              )}
            >
              {section.heading}
            </p>
          ) : null}
          {section.lines.length > 0 ? (
            <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
              {section.lines.join("\n").trim()}
            </p>
          ) : null}
        </section>
      ))}
    </div>
  );

  let body: ReactNode;
  if (viewingVersion === null) {
    if (detail.isLoading) {
      body = (
        <div
          role="status"
          className="flex items-center gap-2 p-3 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {copy.loadingDoc}
        </div>
      );
    } else if (detail.isError) {
      body = (
        <div
          role="alert"
          data-artifact-doc-error
          className="grid gap-1.5 p-3 text-caption text-destructive"
        >
          <p className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{`${copy.loadDocFailed}${errorText(detail.error)}`}</span>
          </p>
          <div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-artifact-doc-retry
              onClick={() => void detail.refetch()}
              className={cn(focusRing())}
            >
              {copy.retry}
            </Button>
          </div>
        </div>
      );
    } else if (editing) {
      body = (
        <div className="grid gap-2 p-3">
          <p data-artifact-editing-hint className="text-caption text-muted-foreground">
            {copy.editingHint}
          </p>
          <Textarea
            ref={textareaRef}
            aria-label={DOCS_COPY.docEditorLabel}
            data-artifact-editor
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setDirty(true);
              setNotice(null);
            }}
            rows={16}
            className="min-h-64 font-mono text-caption"
          />
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-artifact-edit-cancel
              onClick={cancelEdit}
              className={cn(focusRing())}
            >
              {copy.cancelEdit}
            </Button>
            <Button
              type="button"
              size="xs"
              data-artifact-save-draft
              disabled={saving || !dirty}
              onClick={() => void save()}
              className={cn(focusRing())}
            >
              {saving ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {saving ? copy.savingDraft : copy.saveDraft}
            </Button>
          </div>
          {saveError ? (
            <div
              role="alert"
              data-artifact-save-error
              className="grid gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-caption text-destructive"
            >
              <p className="font-medium">{saveError.message}</p>
              {saveError.conflict ? <p>{copy.conflictHint}</p> : null}
              {saveError.conflict ? (
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-artifact-conflict-refresh
                    onClick={() => void refreshLatest()}
                    className={cn(focusRing())}
                  >
                    <RefreshCw aria-hidden="true" />
                    {copy.conflictRefresh}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-artifact-conflict-retry
                    onClick={() => void retrySave()}
                    className={cn(focusRing())}
                  >
                    {copy.conflictRetry}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    } else {
      body = readOnlyBody;
    }
  } else if (versionView.mode === "loading") {
    body = (
      <div
        role="status"
        data-artifact-version-loading
        className="flex items-center gap-2 p-3 text-caption text-muted-foreground"
      >
        <LoaderCircle
          className="size-3.5 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        {copy.versionLoading}
      </div>
    );
  } else if (versionView.mode === "unavailable") {
    body = (
      <div
        role="alert"
        data-artifact-version-error
        className="grid gap-1.5 p-3 text-caption text-destructive"
      >
        <p className="flex items-start gap-1.5">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {versionView.reason === "not_found"
              ? copy.versionNotFound
              : `${copy.versionLoadFailed}${errorText(versionDetail.error)}`}
          </span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-version-retry
            onClick={() => void versionDetail.refetch()}
            className={cn(focusRing())}
          >
            {copy.retry}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-back-latest
            onClick={backToLatest}
            className={cn(focusRing())}
          >
            {copy.backToLatest}
          </Button>
        </div>
      </div>
    );
  } else {
    body = readOnlyBody;
  }

  return (
    <div
      data-artifact-panel-content
      data-artifact-doc={docId}
      className="flex min-h-0 flex-1 flex-col"
    >
      {header}

      {body}

      <section
        aria-label={copy.gatesTitle}
        data-artifact-gates
        className="grid max-h-[45%] shrink-0 gap-2 overflow-y-auto border-t border-border bg-muted/10 p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-label font-semibold">{copy.gatesTitle}</p>
          <span className="text-caption text-muted-foreground">
            {`· ${copy.gatesCount(cards.length)}`}
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-artifact-precheck-rerun
            disabled={!nextGate || precheckLoading}
            onClick={() => setPrecheckNonce((value) => value + 1)}
            className={cn(focusRing())}
          >
            {precheckLoading ? copy.rePrechecking : copy.rePrecheck}
          </Button>
        </div>
        {nextGate && !precheckLoading && precheck === null ? (
          <p data-gate-precheck-degraded className="text-caption text-muted-foreground">
            {copy.precheckDegraded}
          </p>
        ) : null}
        {cards.map((card) => {
          const unresolvedConfirm = card.items.some(
            (item) => item.kind === "confirm" && !item.resolved,
          );
          const hasSupplement = card.items.some((item) => item.kind === "supplement");
          const failed = card.state === "pending" && (hasSupplement || unresolvedConfirm);
          const stateLabel =
            card.state === "passed"
              ? copy.gateStates.passed
              : failed
                ? copy.gateStates.failed
                : card.state === "pending"
                  ? copy.gateStates.pending
                  : copy.gateStates.locked;
          const lockedByCode = card.lockedBy ? `G${card.lockedBy.split("_")[1] ?? ""}` : "";
          return (
            <article
              key={card.gateId}
              data-gate-card={card.gateId}
              data-gate-card-state={card.state}
              data-gate-card-failed={failed ? "true" : undefined}
              className="grid gap-1.5 rounded-lg border bg-background p-2.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-caption font-mono text-muted-foreground">{card.code}</span>
                <p className="min-w-0 flex-1 truncate text-label font-medium">{card.title}</p>
                <Badge
                  data-gate-card-state-label
                  variant={card.state === "passed" ? "secondary" : "outline"}
                  className="shrink-0"
                >
                  {stateLabel}
                </Badge>
              </div>

              {card.state === "passed" ? (
                <div className="grid gap-1">
                  {card.record ? (
                    <p data-gate-record-signer className="text-caption text-muted-foreground">
                      {copy.signer(card.record.signer, timeLabel(card.record.approvedAt))}
                    </p>
                  ) : (
                    <p className="text-caption text-muted-foreground">{copy.recordMissing}</p>
                  )}
                  {card.record ? (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        data-gate-record-toggle
                        aria-expanded={expandedRecord === card.gateId}
                        onClick={() =>
                          setExpandedRecord((value) =>
                            value === card.gateId ? null : card.gateId,
                          )
                        }
                        className={cn("justify-start text-muted-foreground", focusRing())}
                      >
                        {expandedRecord === card.gateId ? (
                          <ChevronDown aria-hidden="true" />
                        ) : (
                          <ChevronRight aria-hidden="true" />
                        )}
                        {expandedRecord === card.gateId
                          ? copy.recordCollapse
                          : copy.recordExpand}
                      </Button>
                      {expandedRecord === card.gateId ? (
                        <div
                          data-gate-record-detail
                          className="grid gap-1 rounded-md border bg-muted/20 p-2 text-caption text-muted-foreground"
                        >
                          <p>{copy.recordResult(card.record.result)}</p>
                          {card.record.decisions && card.record.decisions.length > 0 ? (
                            <div data-gate-record-decisions>
                              <p className="font-medium text-foreground">{copy.recordDecisions}</p>
                              <ul className="list-disc pl-4">
                                {card.record.decisions.map((decision, index) => (
                                  <li
                                    key={`${decision.question}:${decision.label}:${index}`}
                                    className="break-words"
                                  >
                                    {`${decision.question} → ${decision.label}`}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {card.record.documents && card.record.documents.length > 0 ? (
                            <div>
                              <p className="font-medium text-foreground">
                                {copy.recordDocuments}
                              </p>
                              <ul className="list-disc pl-4">
                                {card.record.documents.map((doc) => (
                                  <li key={`${doc.kind}:${doc.docId}`} className="break-words">
                                    {`${doc.kind} 《${doc.title}》 revision=${doc.revision}`}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {card.record.risks && card.record.risks.length > 0 ? (
                            <div>
                              <p className="font-medium text-foreground">{copy.recordRisks}</p>
                              <ul className="list-disc pl-4">
                                {card.record.risks.map((risk) => (
                                  <li key={risk} className="break-words">
                                    {risk}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}

              {card.state === "locked" ? (
                <p data-gate-locked-hint className="text-caption text-muted-foreground">
                  {copy.signLocked(lockedByCode)}
                </p>
              ) : null}

              {card.state === "pending" ? (
                <div className="grid gap-1.5">
                  {card.items.map((item) => {
                    const itemKey = `${card.gateId}:${item.id}`;
                    const saving = savingDecision === itemKey;
                    const hasOptions = item.options.length > 0;
                    const resolvedLabel =
                      item.selectedOptionLabel ||
                      item.options.find((option) => option.id === item.selectedOptionId)?.label ||
                      "";
                    return (
                      <div
                        key={item.id}
                        data-gate-item={item.id}
                        data-gate-item-kind={item.kind}
                        className="grid gap-1 rounded-md border bg-muted/10 p-2"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="shrink-0">
                            {item.kind === "supplement"
                              ? copy.itemSupplement
                              : copy.itemConfirm}
                          </Badge>
                          <p className="min-w-0 break-words text-label font-medium">
                            {item.title}
                          </p>
                        </div>
                        {item.detail ? (
                          <p className="break-words text-caption text-muted-foreground">
                            {item.detail}
                          </p>
                        ) : null}
                        {item.kind === "supplement" ? (
                          <div>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-gate-go-complete
                              data-gate-go-complete-target={item.target ?? undefined}
                              disabled={readOnly}
                              onClick={() => goComplete(item)}
                              className={cn(focusRing())}
                            >
                              {copy.goComplete}
                            </Button>
                          </div>
                        ) : hasOptions ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {item.options.map((option) => {
                              const selected =
                                item.selectedOptionId === option.id ||
                                (item.selectedOptionId === "" &&
                                  item.selectedOptionLabel !== "" &&
                                  item.selectedOptionLabel === option.label);
                              return (
                                <Button
                                  key={option.id}
                                  type="button"
                                  size="xs"
                                  variant={selected ? "brand" : "outline"}
                                  data-gate-option={option.id}
                                  aria-pressed={selected}
                                  data-gate-option-selected={selected ? "true" : undefined}
                                  disabled={saving || readOnly}
                                  onClick={() => void chooseOption(card, item, option.id)}
                                  className={cn(focusRing())}
                                >
                                  {option.label}
                                </Button>
                              );
                            })}
                            {item.resolved ? (
                              <span
                                data-gate-confirm-resolved
                                className="inline-flex items-center gap-1 text-caption text-muted-foreground"
                              >
                                <Check className="size-3.5" aria-hidden="true" />
                                {copy.confirmSaved(resolvedLabel)}
                              </span>
                            ) : null}
                            {saving ? (
                              <span className="text-caption text-muted-foreground">
                                {copy.decisionSaving}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant={item.resolved ? "brand" : "outline"}
                              data-gate-confirm-ack
                              aria-pressed={item.resolved}
                              disabled={saving || readOnly}
                              onClick={() => void chooseOption(card, item, "ack")}
                              className={cn(focusRing())}
                            >
                              {copy.confirmAck}
                            </Button>
                            {item.resolved ? (
                              <span
                                data-gate-confirm-resolved
                                className="inline-flex items-center gap-1 text-caption text-muted-foreground"
                              >
                                <Check className="size-3.5" aria-hidden="true" />
                                {copy.confirmAcked}
                              </span>
                            ) : null}
                            {saving ? (
                              <span className="text-caption text-muted-foreground">
                                {copy.decisionSaving}
                              </span>
                            ) : null}
                          </div>
                        )}
                        {item.kind === "supplement" && item.target ? (
                          <p className="text-caption text-muted-foreground">
                            {copy.itemTarget(item.target)}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}

                  {decisionError && decisionError.gateId === card.gateId ? (
                    <p
                      role="alert"
                      data-gate-decision-error
                      className="break-words text-caption text-destructive"
                    >
                      {decisionError.message}
                    </p>
                  ) : null}

                  {!card.canSign ? (
                    <p data-gate-sign-hint className="text-caption text-muted-foreground">
                      {copy.signNeedsComplete}
                    </p>
                  ) : (
                    <p data-gate-sign-hint className="text-caption text-muted-foreground">
                      {copy.signHumanOnly}
                    </p>
                  )}

                  <div>
                    <Button
                      type="button"
                      size="xs"
                      data-gate-sign
                      aria-label={copy.gateSignLabel(card.code, card.title)}
                      disabled={readOnly || !card.canSign || signingGate !== null}
                      onClick={() => void sign(card)}
                      className={cn(focusRing())}
                    >
                      {signingGate === card.gateId ? (
                        <LoaderCircle
                          className="animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : null}
                      {signingGate === card.gateId ? copy.signing : copy.signAction}
                    </Button>
                  </div>

                  {gateError && gateError.gateId === card.gateId ? (
                    <div
                      role="alert"
                      data-gate-error
                      className="grid gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-caption text-destructive"
                    >
                      <p className="break-words font-medium">{gateError.message}</p>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-gate-refresh-latest
                          onClick={() => void refreshGates()}
                          className={cn(focusRing())}
                        >
                          {copy.refreshLatest}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-gate-retry
                          disabled={signingGate !== null}
                          onClick={() => void sign(card)}
                          className={cn(focusRing())}
                        >
                          {copy.retry}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </section>
    </div>
  );
}
