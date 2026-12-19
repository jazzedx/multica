"use client";

import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { docDetailOptions, docVersionsOptions } from "@multica/core/docs";
import { issueTimelineOptions } from "@multica/core/issues";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { readRootMarkers } from "../../dispatch/markers";
import type { WorkbenchRequirement } from "../workbench-model";
import { DOCS_COPY } from "./copy";
import type { DocsCatalog } from "./model";
import { buildStudioArtifacts } from "./spec-workspace-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export interface StudioArtifactsPanelProps {
  wsId: string;
  requirement: WorkbenchRequirement;
  catalog: DocsCatalog;
  onOpenStageDoc: (docId: string) => void;
}

function useStudioArtifacts(
  requirement: WorkbenchRequirement,
  catalog: DocsCatalog,
) {
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery(issueTimelineOptions(issueId));
  const items = useMemo(() => {
    const comments = (timeline.data ?? []).flatMap((entry) =>
      entry.type === "comment"
        ? [{ content: entry.content, created_at: entry.created_at }]
        : [],
    );
    const markers = readRootMarkers(comments);
    return buildStudioArtifacts({
      catalog,
      requirementId: requirement.id,
      markers: markers.artifacts,
    });
  }, [catalog, requirement.id, timeline.data]);
  return items;
}

/** Right-rail 产物 tab: requirement stage docs + registered artifact markers. */
export function StudioArtifactsPanel({
  wsId,
  requirement,
  catalog,
  onOpenStageDoc,
}: StudioArtifactsPanelProps) {
  const items = useStudioArtifacts(requirement, catalog);
  return (
    <section aria-label={DOCS_COPY.artifactsTitle} data-studio-artifacts className="grid gap-2">
      <div>
        <h3 className="text-label font-semibold">{DOCS_COPY.artifactsTitle}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.artifactsHint}</p>
      </div>
      {items.length === 0 ? (
        <p
          data-studio-artifacts-empty
          className="rounded-lg border border-dashed px-3 py-3 text-caption text-muted-foreground"
        >
          {DOCS_COPY.artifactsEmpty}
        </p>
      ) : (
        <ul className="grid gap-2">
          {items.map((item) => (
            <li
              key={`${wsId}-${item.docId}`}
              data-studio-artifact={item.docId}
              className="grid gap-1.5 rounded-lg border bg-background p-2.5"
            >
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                <button
                  type="button"
                  data-artifact-open={item.docId}
                  onClick={() => onOpenStageDoc(item.docId)}
                  className={cn(
                    "min-w-0 flex-1 break-words rounded-sm text-left text-label font-medium text-foreground hover:underline",
                    focusRing(),
                  )}
                >
                  {item.title}
                </button>
                <Badge variant="outline" className="shrink-0">
                  {DOCS_COPY.artifactRevision(item.revision)}
                </Badge>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                <span className="break-words">{item.category}</span>
                {item.status ? (
                  <span className="break-words">{DOCS_COPY.artifactStatus(item.status)}</span>
                ) : null}
                <Badge variant={item.registered ? "secondary" : "outline"} className="shrink-0">
                  {item.registered
                    ? DOCS_COPY.artifactRegistered
                    : DOCS_COPY.artifactMissing}
                </Badge>
              </div>
              <div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-artifact-open-library={item.docId}
                  onClick={() => onOpenStageDoc(item.docId)}
                >
                  {DOCS_COPY.artifactOpenLibrary}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Right-rail 版本 tab: existing doc version history with a current-revision fallback. */
export function StudioVersionsPanel({
  wsId,
  requirement,
  catalog,
  onOpenStageDoc,
}: StudioArtifactsPanelProps) {
  const items = useStudioArtifacts(requirement, catalog);
  const versionQueries = useQueries({
    queries: items.map((item) => ({
      ...docVersionsOptions(wsId, item.docId),
      enabled: Boolean(wsId && item.docId),
    })),
  });
  const detailQueries = useQueries({
    queries: items.map((item) => ({
      ...docDetailOptions(wsId, item.docId),
      enabled: Boolean(wsId && item.docId),
    })),
  });
  const loading =
    items.length > 0 &&
    versionQueries.length > 0 &&
    versionQueries.every((query) => query.isLoading) &&
    detailQueries.every((query) => query.isLoading);

  return (
    <section aria-label={DOCS_COPY.versionsTitle} data-studio-versions className="grid gap-2">
      <div>
        <h3 className="text-label font-semibold">{DOCS_COPY.versionsTitle}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.versionsHint}</p>
      </div>
      {items.length === 0 ? (
        <p
          data-studio-versions-empty
          className="rounded-lg border border-dashed px-3 py-3 text-caption text-muted-foreground"
        >
          {DOCS_COPY.versionsEmpty}
        </p>
      ) : loading ? (
        <p role="status" className="text-caption text-muted-foreground">
          {DOCS_COPY.versionsLoading}
        </p>
      ) : (
        <ul className="grid gap-2">
          {items.map((item, index) => {
            const versions = [...(versionQueries[index]?.data ?? [])].sort(
              (left, right) => right.number - left.number,
            );
            const versionError = Boolean(versionQueries[index]?.isError);
            const detail = detailQueries[index]?.data as
              | { revision?: number; updatedAt?: string }
              | undefined;
            const currentRevision =
              typeof detail?.revision === "number" ? detail.revision : item.revision;
            const updatedAt =
              typeof detail?.updatedAt === "string" && detail.updatedAt
                ? detail.updatedAt
                : null;
            return (
              <li
                key={`${wsId}-${item.docId}`}
                data-studio-version-doc={item.docId}
                className="grid gap-1.5 rounded-lg border bg-background p-2.5"
              >
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                  <button
                    type="button"
                    onClick={() => onOpenStageDoc(item.docId)}
                    className={cn(
                      "min-w-0 flex-1 break-words rounded-sm text-left text-label font-medium text-foreground hover:underline",
                      focusRing(),
                    )}
                  >
                    {item.title}
                  </button>
                  <Badge variant="outline" className="shrink-0">
                    {DOCS_COPY.artifactRevision(currentRevision)}
                  </Badge>
                </div>
                {versionError ? (
                  <p className="text-caption text-muted-foreground">{DOCS_COPY.versionsUnavailable}</p>
                ) : null}
                {versions.length > 0 ? (
                  <ul className="grid gap-1">
                    {versions.map((version) => (
                      <li
                        key={version.number}
                        data-studio-version-item={`${item.docId}:${version.number}`}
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
                    data-studio-version-fallback={item.docId}
                    className="grid gap-0.5 text-caption text-muted-foreground"
                  >
                    <p>{DOCS_COPY.versionsHistoryEmpty}</p>
                    <p>{DOCS_COPY.versionsCurrentRevision(currentRevision)}</p>
                    {updatedAt ? <p>{DOCS_COPY.versionsUpdatedAt(updatedAt)}</p> : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
