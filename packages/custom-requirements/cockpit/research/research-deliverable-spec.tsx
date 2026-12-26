"use client";

import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { issueTimelineOptions } from "@multica/core/issues";
import type { IssueProperty } from "@multica/core/types";
import { ArrowRight, ExternalLink, FileText } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseGateComments } from "../docs/inline-artifact-model";
import { RESEARCH_COPY } from "./copy";
import {
  buildRequirementSpecSummary,
} from "./deliverable-model";
import { confirmerOf, requirementStateOf } from "./requirement-model";
import type { ProjectKnowledgeBase, ResearchStageDoc } from "./model";
import {
  buildSpecCardModel,
  buildSpecScopeOptions,
  type SpecTemplateKey,
} from "./spec-handoff-model";

const focusRing = () => "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

interface SpecDocSigning {
  signed: boolean | null;
  signedAt?: string;
  signer?: string;
}

export interface RequirementSpecPanelProps {
  projectName: string;
  /** Current project requirement pool (used for confirmed totals and signing lookup). */
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  catalog: ProjectKnowledgeBase | null;
  /** Opens the scope/template dialog; preset comes from 「更新文档」. */
  onRequestGenerate: (preset?: readonly string[]) => void;
  /** Open one PRD document in the docs workbench. */
  onOpenRequirementDoc: (firstRequirementId: string | null, template?: SpecTemplateKey) => void;
  /** Go to the requirements zone when there are no selectable requirements. */
  onGoRequirements?: () => void;
}

const GATE_SIGN = "gate_3";
const MAX_LISTED_CONFIRMED = 8;
const MAX_SIGNING_LOOKUPS = 10;
const OWNER_LINE_RE = /^\s*[-*]?\s*负责人\s*[:：]\s*(.+?)\s*$/m;

function requirementIdentifier(requirement: WorkbenchRequirement): string {
  return (requirement.id ?? "").trim();
}

function firstRelatedIdentifier(doc: ResearchStageDoc): string | null {
  const first = doc.relatedRequirements[0]?.trim();
  return first || null;
}

function parseDocOwner(content: unknown): string | undefined {
  if (typeof content !== "string") return undefined;
  const match = OWNER_LINE_RE.exec(content);
  const owner = match?.[1]?.trim();
  return owner || undefined;
}

export function RequirementSpecPanel({
  projectName,
  requirements,
  definitions,
  catalog,
  onRequestGenerate,
  onOpenRequirementDoc,
  onGoRequirements,
}: RequirementSpecPanelProps) {
  const summary = useMemo(
    () => buildRequirementSpecSummary({ requirements, definitions, catalog }),
    [requirements, definitions, catalog],
  );

  const scope = useMemo(
    () => buildSpecScopeOptions({ requirements, definitions }),
    [requirements, definitions],
  );
  const canGenerate = scope.propertiesReady && scope.options.length > 0;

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

  const docDetailQueries = useQueries({
    queries: summary.docs.map((doc) => ({
      queryKey: ["custom-requirements", "research-spec-doc-meta", doc.docId ?? doc.docTitle],
      queryFn: () => api.getDoc(doc.docId as string),
      enabled: Boolean(doc.docId),
      retry: false,
    })),
  });
  const docMetaByDocId = useMemo(() => {
    const map: Record<string, { updatedAt?: string; owner?: string } | undefined> = {};
    summary.docs.forEach((doc, index) => {
      if (!doc.docId) return;
      const data = docDetailQueries[index]?.data as
        | {
            updatedAt?: unknown;
            updated_at?: unknown;
            createdById?: unknown;
            created_by_id?: unknown;
            content?: unknown;
          }
        | undefined;
      if (!data) return;
      const updatedAt =
        typeof data.updatedAt === "string"
          ? data.updatedAt
          : typeof data.updated_at === "string"
            ? data.updated_at
            : undefined;
      const owner =
        parseDocOwner(data.content) ??
        (typeof data.createdById === "string" && data.createdById.trim()
          ? data.createdById.trim()
          : typeof data.created_by_id === "string" && data.created_by_id.trim()
            ? data.created_by_id.trim()
            : undefined);
      map[doc.docId] = { updatedAt, owner };
    });
    return map;
  }, [summary.docs, docDetailQueries]);

  const card = useMemo(
    () =>
      buildSpecCardModel({
        projectName,
        docs: summary.docs,
        docMetaByDocId,
        requirements,
        definitions,
        signingByRequirement,
      }),
    [projectName, summary.docs, docMetaByDocId, requirements, definitions, signingByRequirement],
  );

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
  const listedConfirmed = summary.confirmed.slice(0, MAX_LISTED_CONFIRMED);

  return (
    <section
      aria-label={RESEARCH_COPY.requirementSpec.title}
      data-research-deliverable-spec
      className="grid min-h-0 gap-3 rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h2 className="font-heading text-title-sm font-semibold">
              {RESEARCH_COPY.requirementSpec.title}
            </h2>
            <Badge variant="outline" data-spec-deliverable-count className="shrink-0 tabular-nums">
              {RESEARCH_COPY.requirementSpec.count(summary.docs.length)}
            </Badge>
          </div>
          <p className="mt-1 text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.hint}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          data-spec-generate
          disabled={!canGenerate}
          title={canGenerate ? undefined : RESEARCH_COPY.requirementSpec.generateDisabled}
          onClick={() => onRequestGenerate()}
          className={cn("shrink-0", focusRing())}
        >
          {RESEARCH_COPY.requirementSpec.generate}
          <ArrowRight aria-hidden="true" />
        </Button>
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

      {card ? (
        <article
          data-spec-card
          data-spec-card-doc={card.docId ?? ""}
          data-spec-card-signing={
            card.signed === true ? "true" : card.signed === false ? "false" : "unknown"
          }
          className="grid min-w-0 gap-2 rounded-lg border bg-background px-3 py-2.5"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <h3 className="min-w-0 flex-1 break-words text-label font-semibold text-foreground">
              {card.title}
            </h3>
            <Badge variant={card.signed === true ? "secondary" : "outline"} data-spec-card-signing-badge>
              {card.signed === true
                ? RESEARCH_COPY.requirementSpec.cardSigned
                : RESEARCH_COPY.requirementSpec.cardPendingSign}
            </Badge>
          </div>
          <p data-spec-card-meta className="min-w-0 break-words text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.cardMeta({
              version: card.versionLabel,
              coveredCount: card.coveredCount,
              confirmedCount: card.confirmedCoveredCount,
              updatedAt: card.updatedAtLabel,
              owner: card.owner,
            })}
          </p>
          <p data-spec-card-source className="min-w-0 break-words text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.cardSource(card.sourceRangeLabel, card.evidenceRefCount)}
          </p>
          {card.signed === true && (card.signer || card.signedAt) ? (
            <p data-spec-card-signer className="min-w-0 break-words text-caption text-muted-foreground">
              {RESEARCH_COPY.requirementSpec.signedBy(card.signer ?? "—", card.signedAt ?? "—")}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-spec-update-doc
              onClick={() => onRequestGenerate(card.relatedRequirementIds)}
              className={cn(focusRing())}
            >
              {RESEARCH_COPY.requirementSpec.updateDoc}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-spec-card-open-doc={card.docId ?? ""}
              onClick={() => onOpenRequirementDoc(card.relatedRequirementIds[0] ?? null, "standard")}
              className={cn(focusRing())}
            >
              <ExternalLink aria-hidden="true" />
              {RESEARCH_COPY.requirementSpec.openInDocs}
            </Button>
          </div>
        </article>
      ) : (
        <div
          data-spec-card-empty
          className="grid min-w-0 gap-1.5 rounded-lg border border-dashed bg-background px-3 py-2.5"
        >
          <p className="text-label font-medium text-foreground">
            {RESEARCH_COPY.requirementSpec.emptyDocsTitle}
          </p>
          <p className="text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementSpec.docsEmpty}
          </p>
          <div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-spec-empty-generate
              disabled={!canGenerate}
              title={canGenerate ? undefined : RESEARCH_COPY.requirementSpec.generateDisabled}
              onClick={() => onRequestGenerate()}
              className={cn(focusRing())}
            >
              {RESEARCH_COPY.requirementSpec.emptyGenerate}
            </Button>
          </div>
        </div>
      )}

      <section data-spec-steps className="grid min-w-0 gap-1.5">
        <h3 className="text-label font-semibold">{RESEARCH_COPY.requirementSpec.stepsTitle}</h3>
        <ol className="grid min-w-0 gap-1 text-caption text-muted-foreground">
          {RESEARCH_COPY.requirementSpec.steps.map((step, index) => (
            <li
              key={step.title}
              data-spec-step={index + 1}
              className="flex min-w-0 items-start gap-1.5 rounded-md border bg-background px-2 py-1"
            >
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium text-foreground">
                {index + 1}
              </span>
              <span className="min-w-0 break-words">
                <span className="font-medium text-foreground">{`${step.title}：`}</span>
                {step.hint}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <div data-spec-confirmed className="grid min-w-0 gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.requirementSpec.confirmedTitle}</h3>
        </div>
        {confirmedIds.length === 0 ? (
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
                    onClick={() => onOpenRequirementDoc(firstRequirement, "standard")}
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

      <p data-spec-reuse-note className="min-w-0 break-words text-caption text-muted-foreground">
        {RESEARCH_COPY.requirementSpec.reuseNote}
      </p>
      <span className="sr-only">{card?.docId ?? ""}</span>
    </section>
  );
}
