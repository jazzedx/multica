"use client";

import { useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { docDetailOptions, docVersionsOptions } from "@multica/core/docs";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import type { DocsCatalog } from "./model";
import { parseWorkshopDocMeta } from "./workshop-model";
import {
  buildWorkshopCitations,
  buildWorkshopPreview,
  workshopCitationsEmpty,
  type WorkshopCitationSource,
  type WorkshopWorkspaceSnapshot,
} from "./workshop-workspace-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function PanelState({
  text,
  loading,
  destructive,
}: {
  text: string;
  loading?: boolean;
  destructive?: boolean;
}) {
  return (
    <div
      role={destructive ? "alert" : "status"}
      className={cn(
        "flex min-w-0 items-start gap-2 rounded-lg border border-dashed px-3 py-3 text-caption",
        destructive
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "text-muted-foreground",
      )}
    >
      {loading ? (
        <LoaderCircle
          className="mt-0.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : destructive ? (
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      ) : null}
      <span className="min-w-0 break-words">{text}</span>
    </div>
  );
}

export function WorkshopPreviewPanel({
  snapshot,
}: {
  snapshot: WorkshopWorkspaceSnapshot | null;
}) {
  const preview = useMemo(() => {
    if (!snapshot) return null;
    if (snapshot.selectedDocId) {
      if (snapshot.docContent == null) return null;
      return buildWorkshopPreview({
        title: snapshot.docTitle ?? snapshot.title,
        content: snapshot.docContent,
      });
    }
    return buildWorkshopPreview({
      title: snapshot.title,
      outline: snapshot.outline,
      body: snapshot.body,
    });
  }, [snapshot]);

  if (!snapshot) {
    return (
      <section aria-label={DOCS_COPY.workshop.previewTitle} data-workshop-preview>
        <PanelState loading text={DOCS_COPY.workshop.previewLoading} />
      </section>
    );
  }

  if (snapshot.selectedDocId && snapshot.docLoading) {
    return (
      <section aria-label={DOCS_COPY.workshop.previewTitle} data-workshop-preview>
        <PanelState loading text={DOCS_COPY.workshop.previewLoading} />
      </section>
    );
  }

  if (snapshot.selectedDocId && snapshot.docError) {
    return (
      <section aria-label={DOCS_COPY.workshop.previewTitle} data-workshop-preview>
        <PanelState destructive text={DOCS_COPY.workshop.previewLoadFailed} />
      </section>
    );
  }

  if (!preview) {
    return (
      <section
        aria-label={DOCS_COPY.workshop.previewTitle}
        data-workshop-preview
        data-workshop-preview-empty
        className="grid gap-2"
      >
        <div>
          <h3 className="text-label font-semibold">{DOCS_COPY.workshop.previewTitle}</h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.workshop.previewHint}
          </p>
        </div>
        <p className="rounded-lg border border-dashed px-3 py-3 text-caption text-muted-foreground">
          {DOCS_COPY.workshop.previewEmpty}
        </p>
      </section>
    );
  }

  const sourceLabel =
    preview.source === "body"
      ? DOCS_COPY.workshop.previewSourceBody
      : DOCS_COPY.workshop.previewSourceOutline;

  return (
    <section
      aria-label={DOCS_COPY.workshop.previewTitle}
      data-workshop-preview
      data-workshop-preview-source={preview.source}
      className="grid gap-2"
    >
      <div>
        <h3 className="text-label font-semibold">{DOCS_COPY.workshop.previewTitle}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">
          {DOCS_COPY.workshop.previewHint}
        </p>
      </div>
      <div className="grid gap-2 rounded-lg border bg-background p-2.5">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
          <p className="min-w-0 flex-1 break-words text-label font-medium">
            {preview.title || snapshot.title}
          </p>
          <Badge variant="outline" className="shrink-0">
            {sourceLabel}
          </Badge>
        </div>
        <div className="grid gap-2">
          {preview.sections.map((section, index) => (
            <article
              key={`${section.heading}-${index}`}
              data-workshop-preview-section={section.heading || `section-${index}`}
              className="grid gap-1"
            >
              {section.heading ? (
                <h4 className="break-words text-caption font-semibold text-foreground">
                  {section.heading}
                </h4>
              ) : null}
              {section.lines.length > 0 ? (
                <ul className="grid gap-0.5">
                  {section.lines.map((line, lineIndex) => (
                    <li
                      key={`${line}-${lineIndex}`}
                      className="break-words text-caption text-muted-foreground"
                    >
                      {line}
                    </li>
                  ))}
                </ul>
              ) : null}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function CitationList({
  title,
  items,
  kind,
  render,
}: {
  title: string;
  items: readonly WorkshopCitationSource[];
  kind: string;
  render: (item: WorkshopCitationSource) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-1" data-workshop-citation-group={kind}>
      <h4 className="text-caption font-medium text-muted-foreground">{title}</h4>
      <ul className="grid gap-1">
        {items.map((item) => (
          <li key={`${kind}-${item.id}-${item.ref ?? ""}`} className="min-w-0">
            {render(item)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WorkshopCitationsPanel({
  snapshot,
  catalog,
  onOpenStageDoc,
  onOpenKnowledge,
}: {
  snapshot: WorkshopWorkspaceSnapshot | null;
  catalog: DocsCatalog | null;
  onOpenStageDoc?: (docId: string) => void;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
}) {
  const citations = useMemo(
    () =>
      buildWorkshopCitations({
        context: snapshot?.context ?? null,
        meta: snapshot?.meta ?? null,
        catalog,
      }),
    [snapshot, catalog],
  );

  if (!snapshot) {
    return (
      <section aria-label={DOCS_COPY.workshop.citationsTitle} data-workshop-citations>
        <PanelState loading text={DOCS_COPY.loadingKnowledgeBase} />
      </section>
    );
  }

  if (snapshot.selectedDocId && snapshot.docLoading) {
    return (
      <section aria-label={DOCS_COPY.workshop.citationsTitle} data-workshop-citations>
        <PanelState loading text={DOCS_COPY.workshop.previewLoading} />
      </section>
    );
  }

  if (snapshot.selectedDocId && snapshot.docError) {
    return (
      <section aria-label={DOCS_COPY.workshop.citationsTitle} data-workshop-citations>
        <PanelState destructive text={DOCS_COPY.workshop.previewLoadFailed} />
      </section>
    );
  }

  const empty = workshopCitationsEmpty(citations);
  const docTitleClass = cn(
    "min-w-0 break-words rounded-sm text-left text-caption font-medium text-foreground hover:underline",
    focusRing(),
  );
  const rowClass =
    "flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-caption";

  return (
    <section
      aria-label={DOCS_COPY.workshop.citationsTitle}
      data-workshop-citations
      className="grid gap-2"
    >
      <div>
        <h3 className="text-label font-semibold">{DOCS_COPY.workshop.citationsTitle}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">
          {DOCS_COPY.workshop.citationsHint}
        </p>
      </div>
      {empty ? (
        <p
          data-workshop-citations-empty
          className="rounded-lg border border-dashed px-3 py-3 text-caption text-muted-foreground"
        >
          {DOCS_COPY.workshop.citationsEmpty}
        </p>
      ) : (
        <>
          <CitationList
            title={DOCS_COPY.workshop.citationsStageDocsTitle}
            items={citations.stageDocs}
            kind="stageDoc"
            render={(item) => (
              <div
                data-workshop-citation-stage-doc={item.docId ?? item.id}
                className={rowClass}
              >
                {item.docId && onOpenStageDoc ? (
                  <button
                    type="button"
                    data-workshop-citation-open={item.docId}
                    title={DOCS_COPY.workshop.citationsOpenDocHint(item.ref ?? item.id)}
                    onClick={() => onOpenStageDoc(item.docId!)}
                    className={docTitleClass}
                  >
                    {item.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 break-words text-label">{item.title}</span>
                )}
                {item.ref ? (
                  <span className="font-mono text-caption text-muted-foreground">{item.ref}</span>
                ) : null}
              </div>
            )}
          />
          <CitationList
            title={DOCS_COPY.workshop.citationsArchiveDocsTitle}
            items={citations.archiveDocs}
            kind="archiveDoc"
            render={(item) => (
              <div
                data-workshop-citation-archive-doc={item.docId ?? item.id}
                className={rowClass}
              >
                {item.docId && onOpenStageDoc ? (
                  <button
                    type="button"
                    data-workshop-citation-open={item.docId}
                    title={DOCS_COPY.workshop.citationsOpenDocHint(item.ref ?? item.id)}
                    onClick={() => onOpenStageDoc(item.docId!)}
                    className={docTitleClass}
                  >
                    {item.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 break-words text-label">{item.title}</span>
                )}
                {item.ref ? (
                  <span className="font-mono text-caption text-muted-foreground">{item.ref}</span>
                ) : null}
              </div>
            )}
          />
          <CitationList
            title={DOCS_COPY.workshop.citationsConfirmedKnowledgeTitle}
            items={citations.confirmedKnowledge}
            kind="confirmedKnowledge"
            render={(item) => (
              <div
                data-workshop-citation-confirmed-knowledge={item.id}
                className={rowClass}
              >
                <span className="font-mono text-caption text-muted-foreground">{item.id}</span>
                {item.categoryKey && onOpenKnowledge ? (
                  <button
                    type="button"
                    data-workshop-citation-open-knowledge={item.id}
                    title={DOCS_COPY.workshop.citationsOpenKnowledgeHint(item.id)}
                    onClick={() => onOpenKnowledge(item.categoryKey)}
                    className={docTitleClass}
                  >
                    {item.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 break-words text-label">{item.title}</span>
                )}
                <Badge variant="outline" className="shrink-0">
                  {DOCS_COPY.workshop.sourceConfirmed}
                </Badge>
              </div>
            )}
          />
          <CitationList
            title={DOCS_COPY.workshop.citationsMaterialsTitle}
            items={citations.excludedMaterials}
            kind="materials"
            render={(item) => (
              <div data-workshop-citation-material={item.id} className={rowClass}>
                <span className="min-w-0 flex-1 break-words text-label">{item.title}</span>
                <Badge variant="outline" className="shrink-0">
                  {DOCS_COPY.workshop.citationsMaterialsBadge}
                </Badge>
              </div>
            )}
          />
          <CitationList
            title={DOCS_COPY.workshop.citationsUnconfirmedTitle}
            items={citations.unconfirmed}
            kind="unconfirmed"
            render={(item) => (
              <div data-workshop-citation-unconfirmed={item.id} className={rowClass}>
                <span className="font-mono text-caption text-muted-foreground">{item.id}</span>
                {item.categoryKey && onOpenKnowledge ? (
                  <button
                    type="button"
                    data-workshop-citation-open-knowledge={item.id}
                    title={DOCS_COPY.workshop.citationsOpenKnowledgeHint(item.id)}
                    onClick={() => onOpenKnowledge(item.categoryKey)}
                    className={docTitleClass}
                  >
                    {item.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 break-words text-label">{item.title}</span>
                )}
                <Badge variant="secondary" className="shrink-0">
                  {DOCS_COPY.workshop.citationsUnconfirmedBadge}
                </Badge>
              </div>
            )}
          />
        </>
      )}
    </section>
  );
}

export function WorkshopVersionsPanel({
  wsId,
  snapshot,
  onOpenStageDoc,
}: {
  wsId: string;
  snapshot: WorkshopWorkspaceSnapshot | null;
  onOpenStageDoc?: (docId: string) => void;
}) {
  const docId = snapshot?.selectedDocId ?? "";
  const detail = useQuery({
    ...docDetailOptions(wsId, docId),
    enabled: Boolean(wsId && docId),
  });
  const versions = useQuery({
    ...docVersionsOptions(wsId, docId),
    enabled: Boolean(wsId && docId),
  });

  if (!snapshot) {
    return (
      <section aria-label={DOCS_COPY.rightPanelTabs.versions} data-workshop-versions>
        <PanelState loading text={DOCS_COPY.workshop.versionsTabLoading} />
      </section>
    );
  }

  if (!snapshot.selectedDocId) {
    return (
      <section
        aria-label={DOCS_COPY.rightPanelTabs.versions}
        data-workshop-versions
        data-workshop-versions-empty
        className="grid gap-2"
      >
        <div>
          <h3 className="text-label font-semibold">{DOCS_COPY.rightPanelTabs.versions}</h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.workshop.versionsTabHint}
          </p>
        </div>
        <p className="rounded-lg border border-dashed px-3 py-3 text-caption text-muted-foreground">
          {DOCS_COPY.workshop.versionsTabEmpty}
        </p>
      </section>
    );
  }

  if (detail.isLoading || versions.isLoading) {
    return (
      <section aria-label={DOCS_COPY.rightPanelTabs.versions} data-workshop-versions>
        <PanelState loading text={DOCS_COPY.workshop.versionsTabLoading} />
      </section>
    );
  }

  const meta = detail.data ? parseWorkshopDocMeta(detail.data.content) : snapshot.meta;
  const status = meta?.status ?? snapshot.docStatus ?? "";
  const revision = detail.data?.revision ?? snapshot.revision ?? null;
  const title = detail.data?.title ?? snapshot.docTitle ?? snapshot.title;
  const versionItems = [...(versions.data ?? [])].sort(
    (left, right) => right.number - left.number,
  );

  return (
    <section
      aria-label={DOCS_COPY.rightPanelTabs.versions}
      data-workshop-versions
      data-workshop-version-doc={snapshot.selectedDocId}
      className="grid gap-2"
    >
      <div>
        <h3 className="text-label font-semibold">{DOCS_COPY.rightPanelTabs.versions}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">
          {DOCS_COPY.workshop.versionsTabHint}
        </p>
      </div>
      <div className="grid gap-1.5 rounded-lg border bg-background p-2.5">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
          <p className="min-w-0 flex-1 break-words text-label font-medium">{title}</p>
          <Badge variant="outline" className="shrink-0">
            {DOCS_COPY.artifactRevision(revision)}
          </Badge>
        </div>
        {versions.isError ? (
          <div
            data-workshop-versions-error
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
          >
            <span className="min-w-0 break-words">
              {DOCS_COPY.workshop.versionsTabUnavailable}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void versions.refetch()}
            >
              {DOCS_COPY.retry}
            </Button>
          </div>
        ) : versionItems.length > 0 ? (
          <ul className="grid gap-1">
            {versionItems.map((version) => (
              <li
                key={version.number}
                data-workshop-version-item={`${snapshot.selectedDocId}:${version.number}`}
                className="flex min-w-0 flex-wrap items-baseline justify-between gap-2 text-caption text-muted-foreground"
              >
                <span className="min-w-0 break-words">
                  {DOCS_COPY.docVersionItem(
                    version.number,
                    version.message ?? "",
                    version.action ?? "",
                  )}
                </span>
                {version.createdAt ? (
                  <span className="shrink-0 font-mono">
                    {DOCS_COPY.versionsItemDate(version.createdAt)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div
            data-workshop-version-fallback={snapshot.selectedDocId}
            className="grid gap-0.5 text-caption text-muted-foreground"
          >
            <p>{DOCS_COPY.workshop.versionsTabNoHistory}</p>
            <p>{DOCS_COPY.workshop.versionsTabCurrent(status, revision)}</p>
          </div>
        )}
        {onOpenStageDoc ? (
          <div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-workshop-version-open={snapshot.selectedDocId}
              onClick={() => onOpenStageDoc(snapshot.selectedDocId!)}
            >
              {DOCS_COPY.workshop.versionsTabOpenDoc}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
