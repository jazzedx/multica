"use client";

import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { issueTimelineOptions } from "@multica/core/issues";
import type { IssueProperty } from "@multica/core/types";
import { ArrowRight, ExternalLink, FileText } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseGateComments } from "../docs/inline-artifact-model";
import { RESEARCH_COPY } from "./copy";
import { buildRequirementSpecSummary } from "./deliverable-model";
import { confirmerOf, requirementStateOf } from "./requirement-model";
import type { ProjectKnowledgeBase, ResearchStageDoc } from "./model";

const focusRing = () => "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

interface SpecDocSigning {
  signed: boolean | null;
  signedAt?: string;
  signer?: string;
}

export interface RequirementSpecPanelProps {
  /** Current project requirement pool (used for confirmed totals and signing lookup). */
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  catalog: ProjectKnowledgeBase | null;
  /** Jump to the docs workbench PRD scenario with the confirmed requirements. */
  onOpenRequirementSpec: (requirementIds: readonly string[]) => void;
  /** Open one PRD document in the docs workbench. */
  onOpenRequirementDoc: (firstRequirementId: string | null) => void;
  /** Go to the requirements zone when there are no confirmed requirements. */
  onGoRequirements?: () => void;
}

const GATE_SIGN = "gate_3";
const MAX_LISTED_CONFIRMED = 8;
const MAX_SIGNING_LOOKUPS = 10;

function requirementIdentifier(requirement: WorkbenchRequirement): string {
  return (requirement.id ?? "").trim();
}

function firstRelatedIdentifier(doc: ResearchStageDoc): string | null {
  const first = doc.relatedRequirements[0]?.trim();
  return first || null;
}

export function RequirementSpecPanel({
  requirements,
  definitions,
  catalog,
  onOpenRequirementSpec,
  onOpenRequirementDoc,
  onGoRequirements,
}: RequirementSpecPanelProps) {
  const summary = useMemo(
    () => buildRequirementSpecSummary({ requirements, definitions, catalog }),
    [requirements, definitions, catalog],
  );

  const signingTargets = useMemo(() => {
    const identifiers: string[] = [];
    for (const doc of summary.docs) {
      for (const identifier of doc.relatedRequirements) {
        const normalized = identifier.trim().toUpperCase();
        if (!normalized || identifiers.includes(normalized)) continue;
        identifiers.push(normalized);
        if (identifiers.length >= MAX_SIGNING_LOOKUPS) break;
      }
      if (identifiers.length >= MAX_SIGNING_LOOKUPS) break;
    }
    return identifiers.map((identifier) => {
      const requirement = requirements.find(
        (row) => requirementIdentifier(row).toUpperCase() === identifier,
      );
      return { identifier, issueId: requirement?.issueId ?? null };
    });
  }, [summary.docs, requirements]);

  const issueIds = useMemo(
    () => Array.from(new Set(signingTargets.map((target) => target.issueId).filter((id): id is string => Boolean(id)))),
    [signingTargets],
  );
  const timelineQueries = useQueries({
    queries: issueIds.map((issueId) => ({
      ...issueTimelineOptions(issueId),
      enabled: Boolean(issueId),
    })),
  });

  const signingByRequirement = useMemo(() => {
    const map = new Map<string, SpecDocSigning>();
    for (const target of signingTargets) {
      if (!target.issueId) {
        map.set(target.identifier, { signed: null });
        continue;
      }
      const index = issueIds.indexOf(target.issueId);
      const query = index >= 0 ? timelineQueries[index] : undefined;
      if (!query || query.isError || query.data === undefined) {
        map.set(target.identifier, { signed: null });
        continue;
      }
      const comments = (query.data ?? []).flatMap((entry) =>
        entry && entry.type === "comment"
          ? [
              {
                content: entry.content ?? "",
                created_at: entry.created_at ?? "",
                author_type: entry.actor_type ?? "",
                actor_id: entry.actor_id ?? "",
                ...(entry.actor_name ? { actor_name: entry.actor_name } : {}),
              },
            ]
          : [],
      );
      const parsed = parseGateComments(comments);
      if (parsed.approvedGates.includes(GATE_SIGN)) {
        const record = parsed.records[GATE_SIGN];
        map.set(target.identifier, {
          signed: true,
          signedAt: record?.approvedAt,
          signer: record?.signer,
        });
      } else {
        map.set(target.identifier, { signed: false });
      }
    }
    return map;
  }, [signingTargets, issueIds, timelineQueries]);

  const signingForDoc = (doc: ResearchStageDoc): SpecDocSigning => {
    const identifiers = doc.relatedRequirements.map((item) => item.trim().toUpperCase()).filter(Boolean);
    if (identifiers.length === 0) return { signed: null };
    const states = identifiers.map((identifier) => signingByRequirement.get(identifier));
    if (states.some((state) => state?.signed === null || state === undefined)) {
      // Mixed availability: still surface a concrete signature when one exists.
      if (states.some((state) => state?.signed === true)) {
        return states.find((state) => state?.signed === true)!;
      }
      return { signed: null };
    }
    if (states.some((state) => state?.signed === false)) return { signed: false };
    return states[0] ?? { signed: null };
  };

  const confirmedIds = summary.confirmed.map((requirement) => requirementIdentifier(requirement));
  const canGenerate = confirmedIds.length > 0;
  const listedConfirmed = summary.confirmed.slice(0, MAX_LISTED_CONFIRMED);

  return (
    <section
      aria-label={RESEARCH_COPY.requirementSpec.title}
      data-research-deliverable-spec
      className="grid min-h-0 gap-3 rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-title-sm font-semibold">
            {RESEARCH_COPY.requirementSpec.title}
          </h2>
          <p className="mt-1 text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.hint}
          </p>
        </div>
        <Badge variant="outline" className="shrink-0 tabular-nums">
          {RESEARCH_COPY.requirementSpec.docsTitle} {summary.docs.length}
        </Badge>
      </div>

      <div
        data-spec-summary
        className="grid min-w-0 gap-1.5 rounded-lg border bg-background px-3 py-2"
      >
        {!summary.propertiesReady ? (
          <p role="status" className="text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.propertiesNotReady}
          </p>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption">
          <Badge variant="secondary" data-spec-confirmed-count>
            {RESEARCH_COPY.requirementSpec.confirmedCount(summary.confirmed.length, summary.total)}
          </Badge>
          <Badge variant="outline">{RESEARCH_COPY.requirementSpec.pendingCount(summary.pendingCount)}</Badge>
          <Badge variant="outline">
            {RESEARCH_COPY.requirementSpec.coverageValue(
              summary.coverage.covered,
              summary.coverage.total,
              summary.coverage.percent,
            )}
          </Badge>
          <Badge variant="outline">
            {RESEARCH_COPY.requirementSpec.knowledgeValue(
              summary.knowledge.total,
              summary.knowledge.confirmed,
            )}
          </Badge>
        </div>
      </div>

      <div data-spec-confirmed className="grid min-w-0 gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.requirementSpec.confirmedTitle}</h3>
          <span className="min-w-0 flex-1" />
          <Button
            type="button"
            size="sm"
            data-spec-generate
            disabled={!canGenerate}
            title={canGenerate ? undefined : RESEARCH_COPY.requirementSpec.generateDisabled}
            onClick={() => onOpenRequirementSpec(confirmedIds)}
            className={cn(focusRing())}
          >
            {RESEARCH_COPY.requirementSpec.generate}
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
        {!canGenerate ? (
          <p className="text-caption text-muted-foreground">
            {summary.propertiesReady
              ? RESEARCH_COPY.requirementSpec.confirmedEmpty
              : RESEARCH_COPY.requirementSpec.propertiesNotReady}
            {onGoRequirements ? (
              <button
                type="button"
                data-spec-go-requirements
                onClick={onGoRequirements}
                className={cn("ml-1 rounded text-primary underline-offset-2 hover:underline", focusRing())}
              >
                {RESEARCH_COPY.zoneLabels.requirements}
              </button>
            ) : null}
          </p>
        ) : (
          <ul className="grid min-w-0 gap-1">
            {listedConfirmed.map((requirement) => (
              <li
                key={requirement.id}
                data-spec-confirmed-item={requirement.id}
                className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-caption"
              >
                <span className="font-mono text-muted-foreground">{requirement.id}</span>
                <span className="min-w-0 flex-1 break-words text-label">{requirement.title}</span>
                <Badge variant="secondary">
                  {requirementStateOf(requirement, definitions)}
                </Badge>
                {confirmerOf(requirement, definitions) ? (
                  <Badge variant="outline">{confirmerOf(requirement, definitions)}</Badge>
                ) : null}
              </li>
            ))}
            {summary.confirmed.length > MAX_LISTED_CONFIRMED ? (
              <li className="text-caption text-muted-foreground">
                {RESEARCH_COPY.requirementSpec.moreDocs(summary.confirmed.length)}
              </li>
            ) : null}
          </ul>
        )}
        <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementSpec.multiHint}</p>
      </div>

      <div data-spec-docs className="grid min-w-0 gap-2">
        <h3 className="text-label font-semibold">{RESEARCH_COPY.requirementSpec.docsTitle}</h3>
        {summary.docs.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.docsEmpty}
          </p>
        ) : (
          <ul className="grid min-w-0 gap-1.5">
            {summary.docs.map((doc) => {
              const signing = signingForDoc(doc);
              const firstRequirement = firstRelatedIdentifier(doc);
              return (
                <li
                  key={doc.docId ?? doc.docTitle}
                  data-spec-doc={doc.docId ?? doc.docTitle}
                  data-spec-doc-signed={
                    signing.signed === true ? "true" : signing.signed === false ? "false" : "unknown"
                  }
                  className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2.5 py-2 text-caption"
                >
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 break-words text-label font-medium">
                    {doc.docTitle}
                  </span>
                  <Badge variant="outline" data-spec-doc-version>
                    {RESEARCH_COPY.requirementSpec.docVersion(doc.revision)}
                  </Badge>
                  {doc.versionNote ? (
                    <span className="min-w-0 max-w-full break-words text-muted-foreground">
                      {doc.versionNote}
                    </span>
                  ) : null}
                  {doc.relatedRequirements.length > 0 ? (
                    <span
                      data-spec-doc-related
                      className="min-w-0 break-words text-muted-foreground"
                    >
                      {RESEARCH_COPY.requirementSpec.relatedLabel}
                      {doc.relatedRequirements.join("、")}
                    </span>
                  ) : null}
                  <Badge
                    variant={signing.signed === true ? "secondary" : "outline"}
                    data-spec-doc-signing
                    title={
                      signing.signed === null ? RESEARCH_COPY.requirementSpec.signingUnknownHint : undefined
                    }
                  >
                    {signing.signed === true
                      ? RESEARCH_COPY.requirementSpec.signed
                      : signing.signed === false
                        ? RESEARCH_COPY.requirementSpec.pendingSign
                        : RESEARCH_COPY.requirementSpec.unknownSign}
                  </Badge>
                  {signing.signed === true && (signing.signer || signing.signedAt) ? (
                    <span className="min-w-0 break-words text-muted-foreground">
                      {RESEARCH_COPY.requirementSpec.signedBy(
                        signing.signer ?? "—",
                        signing.signedAt ?? "—",
                      )}
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-spec-open-doc={doc.docId ?? doc.docTitle}
                    onClick={() => onOpenRequirementDoc(firstRequirement)}
                    className={cn(focusRing())}
                  >
                    <ExternalLink aria-hidden="true" />
                    {RESEARCH_COPY.requirementSpec.openInDocs}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
