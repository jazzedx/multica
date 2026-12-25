"use client";

import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import { resolveEvidenceRef, type EvidenceRef } from "./evidence-references";
import type { EntryChangeInfo, KnowledgeBaseEntry, ProjectKnowledgeBase } from "./model";
import {
  pageLinkTexts,
  pageState,
  parseEntryEvidence,
  parseWikiLinks,
  resolveWikiLink,
  type Backlink,
  type PageRef,
} from "./knowledge-model";
import { KnowledgeLinksText } from "./knowledge-links";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const stateClass: Record<string, string> = {
  待核实: "border-amber-500/40 text-amber-700 dark:text-amber-400",
  已确认: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
  有冲突: "border-rose-500/40 text-rose-700 dark:text-rose-400",
  已废弃: "border-surface-border text-muted-foreground",
};

export function KnowledgeStateBadge({ state }: { state: string }) {
  return (
    <Badge variant="outline" data-page-state={state} className={cn("shrink-0", stateClass[state])}>
      {state}
    </Badge>
  );
}

/**
 * One LLM-wiki knowledge page: frontmatter, body (summary, key points,
 * details), evidence references, outgoing links and backlinks, change history
 * and the human-only state actions.
 */
export function KnowledgePage({
  catalog,
  page,
  pages,
  backlinks,
  change,
  aiSuggestions,
  busy,
  onSelectPage,
  onCreateHint,
  onOpenEvidence,
  onConfirm,
  onUnconfirm,
  onDeprecate,
  onEdit,
  onArbitrate,
  onGoReview,
  linkedRequirements,
  onOpenRequirement,
}: {
  catalog: ProjectKnowledgeBase;
  page: PageRef;
  pages: readonly PageRef[];
  backlinks: readonly Backlink[];
  change?: EntryChangeInfo | null;
  aiSuggestions?: readonly { id: string; title: string; content: string }[];
  busy?: boolean;
  onSelectPage: (entryId: string) => void;
  onCreateHint: (title: string) => void;
  onOpenEvidence: (ref: EvidenceRef) => void;
  onConfirm: () => void;
  onUnconfirm: () => void;
  onDeprecate: () => void;
  onEdit: () => void;
  onArbitrate?: (decision: string, decisionCode?: "adopt_new" | "keep_existing") => void;
  onGoReview?: () => void;
  linkedRequirements?: readonly { id: string; title: string; state: string }[];
  onOpenRequirement?: (requirementId: string) => void;
}) {
  const entry: KnowledgeBaseEntry = page.entry;
  const state = pageState(entry, change);
  const secondaryType = (entry.secondaryType ?? "").trim();
  const flowStage = (entry.flowStage ?? "").trim().toUpperCase();
  const keyPoints = (entry.keyPoints ?? []).filter((item) => item.trim());
  const details = (entry.details ?? "").trim();
  const evidence = parseEntryEvidence(entry);
  const outgoing = pageLinkTexts(entry)
    .flatMap((text) => parseWikiLinks(text))
    .map((link) => ({ link, target: resolveWikiLink(link, pages) }));
  const changeLog = entry.changeLog ?? [];
  const suggestions = aiSuggestions ?? [];
  const linked = linkedRequirements ?? [];

  return (
    <article
      data-knowledge-page={entry.id}
      aria-label={`${RESEARCH_COPY.knowledge.frontmatterLabel} ${entry.id}`}
      className="grid min-w-0 gap-3 rounded-xl border border-surface-border bg-background p-3"
    >
      <header className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 truncate text-title-sm font-semibold text-foreground">{entry.title}</h2>
          <span className="shrink-0 font-mono text-caption text-muted-foreground">#{entry.id}</span>
          <KnowledgeStateBadge state={state} />
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            <Button type="button" size="xs" variant="outline" onClick={onEdit}>
              {RESEARCH_COPY.entryEditTitle}
            </Button>
          </span>
        </div>
        <dl className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
          <div className="flex items-center gap-1">
            <dt>{page.categoryTitle}</dt>
            {secondaryType ? <dd data-secondary-type={secondaryType} className="text-foreground">{secondaryType}</dd> : null}
          </div>
          {page.categoryKey === "business_process" && flowStage ? (
            <div className="flex items-center gap-1">
              <dt>{RESEARCH_COPY.knowledge.flowStageLabel}</dt>
              <dd data-flow-stage={flowStage} className="text-foreground">
                {RESEARCH_COPY.knowledge.flowStage[flowStage as "AS-IS" | "TO-BE"] ?? flowStage}
              </dd>
            </div>
          ) : null}
          <div className="flex items-center gap-1">
            <dt>{RESEARCH_COPY.knowledge.ownerLabel}</dt>
            <dd className="text-foreground">{entry.owner?.trim() || RESEARCH_COPY.knowledge.ownerUnset}</dd>
          </div>
          <div className="flex items-center gap-1">
            <dt>{RESEARCH_COPY.knowledge.updatedAtLabel}</dt>
            <dd className="text-foreground">{entry.updatedAt?.trim() || "—"}</dd>
          </div>
        </dl>
      </header>

      <section className="grid min-w-0 gap-1" aria-label={RESEARCH_COPY.knowledge.summaryLabel}>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.summaryLabel}</h3>
        <p className="min-w-0 whitespace-pre-wrap break-words text-body">
          <KnowledgeLinksText
            text={entry.content}
            pages={pages}
            onSelectPage={onSelectPage}
            onCreateHint={onCreateHint}
          />
        </p>
      </section>

      {keyPoints.length > 0 ? (
        <section className="grid min-w-0 gap-1" aria-label={RESEARCH_COPY.knowledge.keyPointsLabel}>
          <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.keyPointsLabel}</h3>
          <ul className="grid list-disc gap-1 pl-5 text-body">
            {keyPoints.map((point, index) => (
              <li key={index} className="min-w-0 break-words">
                <KnowledgeLinksText text={point} pages={pages} onSelectPage={onSelectPage} onCreateHint={onCreateHint} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {details ? (
        <section className="grid min-w-0 gap-1" aria-label={RESEARCH_COPY.knowledge.detailsLabel}>
          <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.detailsLabel}</h3>
          <div className="grid gap-1 text-body">
            {details.split("\n").map((line, index) => (
              <p key={index} className="min-w-0 whitespace-pre-wrap break-words">
                <KnowledgeLinksText text={line} pages={pages} onSelectPage={onSelectPage} onCreateHint={onCreateHint} />
              </p>
            ))}
          </div>
        </section>
      ) : null}

      <section className="grid min-w-0 gap-1.5" aria-label={RESEARCH_COPY.knowledge.evidenceTitle}>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.evidenceTitle}</h3>
        {evidence.refs.length === 0 && evidence.invalid.length === 0 && evidence.materialFallback.length === 0 ? (
          <p className="text-caption text-muted-foreground" data-no-evidence="true">
            {RESEARCH_COPY.knowledge.evidenceEmpty}
          </p>
        ) : null}
        <div className="grid min-w-0 gap-1.5">
          {evidence.refs.map((ref) => (
            <EvidenceReferenceCard
              key={`${ref.materialId}#${ref.anchor}`}
              evidence={resolveEvidenceRef(catalog, ref)}
              onOpen={onOpenEvidence}
            />
          ))}
          {evidence.materialFallback.map((materialId) => (
            <p key={materialId} className="text-caption text-muted-foreground">
              {RESEARCH_COPY.knowledge.evidenceMaterialHint(materialId)}
            </p>
          ))}
          {evidence.invalid.map((value) => (
            <p key={value} className="text-caption text-muted-foreground">
              {RESEARCH_COPY.knowledge.evidenceInvalid(value)}
            </p>
          ))}
        </div>
      </section>

      <section className="grid min-w-0 gap-1.5" aria-label={RESEARCH_COPY.knowledge.linksTitle}>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.linksTitle}</h3>
        {outgoing.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.linksEmpty}</p>
        ) : (
          <ul className="grid gap-1 text-caption">
            {outgoing.map((item, index) => (
              <li key={index} className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-mono text-muted-foreground">[[{item.link.title}]]</span>
                {item.target ? (
                  <button
                    type="button"
                    onClick={() => onSelectPage(item.target!.id)}
                    className={cn("rounded-sm text-primary underline underline-offset-2", focusRing)}
                  >
                    {item.target.id}
                  </button>
                ) : (
                  <span className="text-muted-foreground">{RESEARCH_COPY.knowledge.linksUnresolved}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid min-w-0 gap-1.5" aria-label={RESEARCH_COPY.knowledge.backlinksTitle}>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.backlinksTitle}</h3>
        {backlinks.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.backlinksEmpty}</p>
        ) : (
          <ul className="grid gap-1">
            {backlinks.map((item) => (
              <li key={`${item.sourceId}-${item.snippet}`} className="min-w-0">
                <button
                  type="button"
                  aria-label={RESEARCH_COPY.knowledge.backlinkJumpLabel(item.sourceTitle)}
                  onClick={() => onSelectPage(item.sourceId)}
                  className={cn(
                    "grid w-full min-w-0 gap-0.5 rounded-lg border border-surface-border bg-surface px-2.5 py-1.5 text-left transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                    focusRing,
                  )}
                >
                  <span className="text-caption font-medium text-foreground">{item.sourceTitle}</span>
                  <span className="min-w-0 truncate text-caption text-muted-foreground">{item.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid min-w-0 gap-1.5" aria-label={RESEARCH_COPY.requirementLinkedTitle} data-knowledge-linked-requirements>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.requirementLinkedTitle}</h3>
        {linked.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementLinkedEmpty}</p>
        ) : (
          <ul className="grid gap-1">
            {linked.map((row) => (
              <li key={row.id} className="min-w-0">
                <button
                  type="button"
                  aria-label={RESEARCH_COPY.requirementLinkedOpen(row.id)}
                  onClick={() => onOpenRequirement?.(row.id)}
                  className={cn(
                    "flex w-full min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-surface-border bg-surface px-2.5 py-1.5 text-left transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                    focusRing,
                  )}
                >
                  <span className="shrink-0 font-mono text-caption text-muted-foreground">{row.id}</span>
                  <span className="min-w-0 break-words text-caption font-medium text-foreground">{row.title}</span>
                  <Badge variant="outline" data-requirement-state={row.state} className="ml-auto shrink-0">
                    {row.state}
                  </Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid min-w-0 gap-1.5" aria-label={RESEARCH_COPY.knowledge.historyTitle}>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.historyTitle}</h3>
        {changeLog.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.historyEmpty}</p>
        ) : (
          <ol className="grid gap-1 text-caption">
            {[...changeLog].reverse().map((record, index) => (
              <li key={`${record.at}-${index}`} className="min-w-0 break-words text-muted-foreground">
                <span className="font-mono text-foreground">{record.at}</span>
                {" · "}
                <span>{record.actor}</span>
                {" · "}
                <span>{record.action}</span>
                {" · "}
                <span>{record.summary}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="grid min-w-0 gap-1.5" aria-label={RESEARCH_COPY.knowledge.aiSuggestionsTitle}>
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.knowledge.aiSuggestionsTitle}</h3>
        <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.aiReadonly}</p>
        {suggestions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.aiSuggestionsEmpty}</p>
        ) : (
          <ul className="grid gap-1 text-caption">
            {suggestions.map((draft) => (
              <li key={draft.id} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                <span className="min-w-0 break-words font-medium text-foreground">{draft.title || draft.id}</span>
                {draft.content ? (
                  <span className="min-w-0 break-words text-muted-foreground">{`：${draft.content}`}</span>
                ) : null}
                <span className="shrink-0 font-mono text-micro text-muted-foreground">{draft.id}</span>
              </li>
            ))}
          </ul>
        )}
        {suggestions.length > 0 && onGoReview ? (
          <Button type="button" size="xs" variant="outline" onClick={onGoReview} data-knowledge-go-review>
            {RESEARCH_COPY.review.goReview}
          </Button>
        ) : null}
      </section>

      <footer className="flex flex-wrap items-center gap-1.5" aria-label={RESEARCH_COPY.knowledge.actionsLabel}>
        {state === "有冲突" && onArbitrate ? (
          <div
            role="group"
            aria-label={RESEARCH_COPY.knowledge.arbitrateLabel}
            data-arbitrate-group
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          >
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => onArbitrate(RESEARCH_COPY.conflictAdoptNew, "adopt_new")}
            >
              {RESEARCH_COPY.conflictAdoptNew}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onArbitrate(RESEARCH_COPY.conflictKeepExisting, "keep_existing")}
            >
              {RESEARCH_COPY.conflictKeepExisting}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onArbitrate(RESEARCH_COPY.conflictMerge)}
            >
              {RESEARCH_COPY.conflictMerge}
            </Button>
          </div>
        ) : null}
        {state === "已确认" ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onUnconfirm}>
            {RESEARCH_COPY.knowledge.unconfirm}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={busy || state === "已废弃"}
            title={RESEARCH_COPY.knowledge.confirmHint}
            onClick={onConfirm}
          >
            {RESEARCH_COPY.knowledge.confirm}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || state === "已废弃"}
          onClick={onDeprecate}
        >
          {RESEARCH_COPY.knowledge.deprecate}
        </Button>
        <span className="min-w-0 text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.confirmHint}</span>
      </footer>
    </article>
  );
}
