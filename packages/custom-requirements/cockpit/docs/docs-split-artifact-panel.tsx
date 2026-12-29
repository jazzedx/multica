"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueDetailOptions, issueTimelineOptions, useCreateComment } from "@multica/core/issues";
import { AlertCircle, Check, ChevronDown, ChevronRight, LoaderCircle, Plus } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  buildAnalysisPackage,
  buildSplitSourceOptions,
  parseLatestAnalysisSplitDraft,
  parseLatestSplitSuggestions,
  analysisSplitComment,
  analysisSplitDraftComment,
  hasAnalysisSplitConfirmation,
  type AnalysisAssistantSuggestion,
  type AnalysisComment,
} from "./analysis-model";
import { createSplitChildren } from "./api";
import { DOCS_COPY } from "./copy";
import {
  buildSplitArtifactFeatures,
  flattenSplitArtifactFeatures,
  mergeSplitArtifactStory,
  splitArtifactActiveStories,
  splitArtifactCanAccept,
  splitArtifactDecisions,
  splitArtifactPrecheck,
  splitArtifactPrdSource,
  splitArtifactStoriesFromDraft,
  splitArtifactStoriesFromSuggestions,
  splitArtifactDraftChildren,
  splitArtifactStoryAcceptance,
  splitArtifactStoryStatus,
  splitArtifactVersion,
  type SplitArtifactStory,
} from "./docs-split-artifact-model";
import type { DocsCatalog } from "./model";
import { SplitSourcePicker } from "./split-source-picker";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

export interface DocsSplitArtifactPanelProps {
  wsId: string;
  requirement: WorkbenchRequirement;
  catalog: DocsCatalog | null;
  /** AI split suggestions from the latest 「需求拆分建议」 scenario reply. */
  suggestions: AnalysisAssistantSuggestion | null;
  onChanged: () => void;
}

/**
 * VTX-341 「需求拆分建议」scenario artifact: Feature → Story split tree, source
 * precheck with a per-item fix entry, boundary decisions (待确认项) and
 * 接受 / 调整. Confirmation records and L1 child issue creation stay on the
 * existing comment markers and `/api/requirements/split-children` endpoint.
 */
export function DocsSplitArtifactPanel({
  wsId,
  requirement,
  catalog,
  suggestions,
  onChanged,
}: DocsSplitArtifactPanelProps) {
  const copy = DOCS_COPY.splitArtifact;
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery({
    ...issueTimelineOptions(issueId),
    enabled: Boolean(issueId),
  });
  const detail = useQuery({
    ...issueDetailOptions(wsId, issueId),
    enabled: Boolean(wsId && issueId),
  });
  const createComment = useCreateComment(issueId);
  const comments = useMemo<AnalysisComment[]>(
    () =>
      (timeline.data ?? []).flatMap((entry) =>
        entry.type === "comment"
          ? [
              {
                content: entry.content ?? "",
                created_at: entry.created_at ?? "",
                author_type: entry.actor_type ?? null,
                author_id: entry.actor_id ?? null,
              },
            ]
          : [],
      ),
    [timeline.data],
  );
  const description = detail.data?.description ?? null;
  const draftSnapshot = useMemo(
    () => parseLatestAnalysisSplitDraft(comments, requirement.id),
    [comments, requirement.id],
  );
  const confirmed = useMemo(
    () => hasAnalysisSplitConfirmation(comments, requirement.id),
    [comments, requirement.id],
  );
  const recoveredSuggestions = useMemo(
    () => parseLatestSplitSuggestions(comments, requirement.id),
    [comments, requirement.id],
  );
  // Live suggestions from the current reply win; otherwise restore the last
  // persisted AI split snapshot from the requirement timeline.
  const effectiveSuggestions = useMemo(() => {
    const liveSuggestions = suggestions?.splitSuggestions ?? [];
    const liveProblems = suggestions?.splitProblems ?? [];
    if (liveSuggestions.length > 0 || liveProblems.length > 0) {
      return { splitSuggestions: liveSuggestions, splitProblems: liveProblems };
    }
    return recoveredSuggestions;
  }, [suggestions, recoveredSuggestions]);
  const splitProblems = effectiveSuggestions?.splitProblems ?? [];

  const [stories, setStories] = useState<SplitArtifactStory[] | null>(null);
  const [selectedStoryId, setSelectedStoryId] = useState<string | null>(null);
  const [collapsedFeatures, setCollapsedFeatures] = useState<ReadonlySet<string>>(new Set());
  const [settledDecisions, setSettledDecisions] = useState<ReadonlySet<string>>(new Set());
  const [adjusting, setAdjusting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addTitle, setAddTitle] = useState("");
  const [addScope, setAddScope] = useState("");
  const [addFeature, setAddFeature] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "accept" | "create" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const storiesRef = useRef(stories);
  storiesRef.current = stories;
  const appliedDraftKey = useRef<string | null>(null);
  const appliedSuggestionsKey = useRef<string | null>(null);
  const precheckAnchorRef = useRef<HTMLDivElement | null>(null);

  const draftKey = draftSnapshot ? JSON.stringify(draftSnapshot) : null;
  const suggestionsKey = useMemo(
    () => JSON.stringify(effectiveSuggestions?.splitSuggestions ?? []),
    [effectiveSuggestions],
  );

  // A saved draft/confirmed snapshot always wins over ephemeral AI suggestions.
  useEffect(() => {
    if (!draftKey || appliedDraftKey.current === draftKey) return;
    appliedDraftKey.current = draftKey;
    setStories(draftSnapshot ? splitArtifactStoriesFromDraft(draftSnapshot.children) : null);
  }, [draftKey, draftSnapshot]);

  // AI suggestions (live or restored from the timeline) fill the panel only
  // while there is no saved split record.
  useEffect(() => {
    if (draftKey || appliedSuggestionsKey.current === suggestionsKey) return;
    const nextSuggestions = effectiveSuggestions?.splitSuggestions ?? [];
    if (nextSuggestions.length === 0) return;
    appliedSuggestionsKey.current = suggestionsKey;
    if ((storiesRef.current ?? []).length > 0) return;
    setStories(splitArtifactStoriesFromSuggestions(nextSuggestions));
  }, [draftKey, suggestionsKey, effectiveSuggestions]);

  const analysisPackage = useMemo(
    () =>
      buildAnalysisPackage({
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        issueId,
        description,
        catalog,
        comments,
      }),
    [catalog, comments, description, issueId, requirement.id, requirement.title],
  );
  const sourceOptions = useMemo(
    () => buildSplitSourceOptions(analysisPackage, catalog),
    [analysisPackage, catalog],
  );
  const features = useMemo(
    () => buildSplitArtifactFeatures(stories ?? []),
    [stories],
  );
  const flatStories = useMemo(() => flattenSplitArtifactFeatures(features), [features]);
  const activeStories = useMemo(() => splitArtifactActiveStories(flatStories), [flatStories]);
  const version = useMemo(
    () => splitArtifactVersion(comments, requirement.id),
    [comments, requirement.id],
  );
  const prdSource = useMemo(
    () => splitArtifactPrdSource(catalog, requirement.id),
    [catalog, requirement.id],
  );
  const precheck = useMemo(
    () => splitArtifactPrecheck(flatStories, sourceOptions),
    [flatStories, sourceOptions],
  );
  const decisions = useMemo(
    () => splitArtifactDecisions(flatStories).filter((decision) => !settledDecisions.has(decision.id)),
    [flatStories, settledDecisions],
  );
  const selectedStory = flatStories.find((story) => story.id === selectedStoryId) ?? null;
  const canAccept = splitArtifactCanAccept(flatStories, precheck, decisions);
  const flatRefs = useRef<Record<string, HTMLElement | null>>({});

  const updateStory = (storyId: string, patch: Partial<SplitArtifactStory>) => {
    setStories(flatStories.map((story) => (story.id === storyId ? { ...story, ...patch } : story)));
  };

  const selectAndLocate = (storyId: string) => {
    setSelectedStoryId(storyId);
    setCollapsedFeatures((current) => {
      const next = new Set(current);
      for (const feature of features) {
        if (feature.stories.some((story) => story.id === storyId)) next.delete(feature.id);
      }
      return next;
    });
    const node = flatRefs.current[storyId];
    node?.scrollIntoView?.({ block: "nearest" });
    node?.focus?.();
  };

  const saveDraft = async () => {
    if (busy) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      await createComment.mutateAsync({
        content: analysisSplitDraftComment(requirement.id, {
          state: "draft",
          scope: [],
          exclusions: [],
          children: splitArtifactDraftChildren(flatStories),
        }),
      });
      await timeline.refetch();
      setNotice(copy.draftSaved);
      onChanged();
    } catch (caught) {
      setError(`${copy.saveFailed}${errorText(caught)}`);
    } finally {
      setBusy(null);
    }
  };

  const acceptSplit = async () => {
    if (busy || !canAccept) return;
    setBusy("accept");
    setError(null);
    setNotice(null);
    try {
      const children = splitArtifactDraftChildren(flatStories);
      await createComment.mutateAsync({
        content: analysisSplitComment(requirement.id, {
          scope: [],
          exclusions: [],
          children,
        }),
      });
      // Keep a machine-readable confirmed snapshot next to the confirmation
      // record (same pairing as the analysis session flow) so the confirmed
      // list survives reloads with its Feature grouping intact.
      await createComment.mutateAsync({
        content: analysisSplitDraftComment(requirement.id, {
          state: "confirmed",
          scope: [],
          exclusions: [],
          children,
        }),
      });
      await timeline.refetch();
      setNotice(copy.acceptDone);
      setAdjusting(false);
      onChanged();
    } catch (caught) {
      setError(`${copy.acceptFailed}${errorText(caught)}`);
    } finally {
      setBusy(null);
    }
  };

  const createChildren = async () => {
    if (busy || !confirmed || activeStories.length === 0) return;
    setBusy("create");
    setError(null);
    setNotice(null);
    try {
      const result = await createSplitChildren({
        issueId,
        children: splitArtifactDraftChildren(flatStories),
        enterGate2: false,
      });
      await timeline.refetch();
      setNotice(copy.created(result.created.length));
      onChanged();
    } catch (caught) {
      setError(`${copy.createFailed}${errorText(caught)}`);
    } finally {
      setBusy(null);
    }
  };

  const addStory = () => {
    const title = addTitle.trim();
    if (!title) {
      setAddError(copy.addTitleRequired);
      return;
    }
    setStories([
      ...flatStories,
      {
        id: "",
        feature: addFeature.trim(),
        title,
        scope: addScope.trim(),
        sources: [],
        independentAcceptance: false,
        independentDelivery: false,
        origin: "manual",
      },
    ]);
    setAddTitle("");
    setAddScope("");
    setAddFeature("");
    setAddError(null);
    setAdding(false);
  };

  const statusLabel = confirmed
    ? copy.statusConfirmed
    : (stories ?? []).length > 0
      ? copy.statusPending
      : copy.statusDraft;

  return (
    <section
      data-split-artifact
      data-split-artifact-state={confirmed ? "confirmed" : "pending"}
      aria-label={copy.regionLabel}
      className="grid min-w-0 content-start gap-2"
    >
      <header className="grid gap-1">
        <p className="break-words text-label font-semibold text-foreground" data-split-artifact-title>
          {copy.title(requirement.title)}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
          {version !== null ? (
            <span data-split-artifact-version>{`v${version}`}</span>
          ) : null}
          <Badge variant={confirmed ? "secondary" : "outline"} data-split-artifact-status>
            {statusLabel}
          </Badge>
          {prdSource ? (
            <span data-split-artifact-source>{copy.prdSourceLabel(prdSource.revision)}</span>
          ) : null}
          <span data-split-artifact-summary>
            {copy.summary(features.length, activeStories.length)}
          </span>
        </div>
      </header>

      {!stories && !timeline.isFetching ? (
        <p data-split-artifact-empty className="text-caption text-muted-foreground">
          {splitProblems.length > 0 ? copy.aiRejectedEmpty : copy.aiEmpty}
        </p>
      ) : null}

      {splitProblems.length > 0 ? (
        <section
          data-split-problems
          className="grid gap-1.5 rounded-lg border border-dashed bg-background p-2.5"
        >
          <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <AlertCircle className="size-3" aria-hidden="true" />
            <span className="font-medium text-foreground">
              {copy.splitProblemsTitle(splitProblems.length)}
            </span>
          </div>
          <ul className="grid gap-1">
            {splitProblems.map((problem, index) => (
              <li
                key={`${index}-${problem}`}
                data-split-problem-index={index}
                className="flex min-w-0 items-start gap-1.5 text-caption text-foreground"
              >
                <AlertCircle className="mt-0.5 size-3 shrink-0 text-destructive" aria-hidden="true" />
                <span className="min-w-0 flex-1 break-words">{problem}</span>
              </li>
            ))}
          </ul>
          <p className="break-words text-caption text-muted-foreground">{copy.splitProblemsHint}</p>
        </section>
      ) : null}

      <div ref={precheckAnchorRef} data-split-precheck>
        <section className="grid gap-1.5 rounded-lg border bg-background p-2.5">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
            <span className="text-label font-medium text-foreground">{copy.precheckTitle}</span>
            <Badge
              variant={precheck.state === "passed" ? "secondary" : "outline"}
              data-split-precheck-state={precheck.state}
            >
              {precheck.state === "passed" ? <Check className="size-3" aria-hidden="true" /> : null}
              {precheck.state === "passed"
                ? copy.precheckPassed
                : precheck.state === "empty"
                  ? copy.precheckEmpty
                  : copy.precheckBlocked}
            </Badge>
          </div>
          {precheck.checks.map((line) => (
            <p key={line} className="text-caption text-muted-foreground">
              {line}
            </p>
          ))}
          {precheck.items.map((item) => {
            const story = flatStories.find((entry) => entry.id === item.storyId);
            const label =
              item.kind === "missing"
                ? copy.precheckMissing(item.storyId)
                : copy.precheckInvalid(item.storyId, item.source ?? "");
            return (
              <div
                key={item.id}
                data-split-precheck-item={item.id}
                data-split-precheck-kind={item.kind}
                className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-md border border-dashed px-2 py-1"
              >
                <span className="min-w-0 flex-1 break-words text-caption text-foreground">
                  {label}
                  {story ? ` · ${story.title}` : ""}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-split-precheck-fix={item.storyId}
                  onClick={() => selectAndLocate(item.storyId)}
                >
                  {copy.fixSource}
                </Button>
              </div>
            );
          })}
        </section>
      </div>

      <section data-split-features className="grid gap-2">
        <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <span className="font-medium text-foreground">{copy.featuresTitle}</span>
          <span>{copy.featureCount(features.length)}</span>
        </div>
        {features.map((feature) => {
          const collapsed = collapsedFeatures.has(feature.id);
          return (
            <div
              key={feature.id}
              data-split-feature={feature.id}
              data-split-feature-collapsed={collapsed ? "true" : "false"}
              className="grid gap-1.5 rounded-lg border bg-background p-2"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  data-split-feature-toggle={feature.id}
                  aria-expanded={!collapsed}
                  aria-label={collapsed ? copy.expandFeature : copy.collapseFeature}
                  onClick={() =>
                    setCollapsedFeatures((current) => {
                      const next = new Set(current);
                      if (next.has(feature.id)) next.delete(feature.id);
                      else next.add(feature.id);
                      return next;
                    })
                  }
                >
                  {collapsed ? (
                    <ChevronRight className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  )}
                </Button>
                <Badge variant="outline" className="font-mono">
                  {feature.id}
                </Badge>
                <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
                  {feature.title || copy.ungroupedFeature}
                </span>
                <span className="text-caption text-muted-foreground">
                  {copy.featureStories(
                    feature.stories.filter((story) => !story.mergedInto?.trim()).length,
                  )}
                </span>
              </div>
              {collapsed ? null : (
                <ul className="grid gap-1">
                  {feature.stories.map((story) => {
                    const selected = story.id === selectedStoryId;
                    const status = splitArtifactStoryStatus(story, decisions);
                    const acceptance = splitArtifactStoryAcceptance(story);
                    const merged = status === "merged";
                    return (
                      <li key={story.id} data-split-story={story.id}>
                        <button
                          type="button"
                          ref={(node) => {
                            flatRefs.current[story.id] = node;
                          }}
                          data-split-story-select={story.id}
                          aria-pressed={selected}
                          onClick={() => setSelectedStoryId(story.id)}
                          className={`flex w-full min-w-0 items-start gap-1.5 rounded-md border px-2 py-1 text-left ${focusRing()} ${
                            selected ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted/40"
                          } ${merged ? "opacity-60" : ""}`}
                        >
                          <Badge variant="outline" className="shrink-0 font-mono">
                            {story.id}
                          </Badge>
                          <span className="grid min-w-0 flex-1 gap-0.5">
                            <span className="break-words text-caption text-foreground">
                              {story.title}
                            </span>
                            <span
                              data-split-story-acceptance
                              className="break-words text-caption text-muted-foreground"
                            >
                              {copy.acceptanceLine(acceptance ?? copy.acceptanceMissing)}
                            </span>
                          </span>
                          <Badge
                            variant="outline"
                            data-split-story-status={status}
                            data-split-story-status-value={status}
                          >
                            {copy.storyStatus[status]}
                          </Badge>
                          <Badge
                            variant={story.sources.length > 0 ? "secondary" : "outline"}
                            data-split-story-source-state={
                              story.sources.length > 0 ? "present" : "missing"
                            }
                          >
                            {story.sources.length > 0
                              ? `${copy.sourcesLabel} ${story.sources.length}`
                              : copy.detailNoSources}
                          </Badge>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </section>

      {selectedStory ? (
        <section
          data-split-story-detail={selectedStory.id}
          className="grid gap-1.5 rounded-lg border bg-background p-2.5"
        >
          <p className="text-label font-medium text-foreground">{copy.detailTitle}</p>
          {adjusting && !selectedStory.mergedInto ? (
            <div className="grid gap-1.5">
              <label className="grid gap-1 text-caption text-muted-foreground">
                {copy.editTitleLabel}
                <input
                  data-split-story-title-input
                  className="rounded-md border bg-card px-2 py-1 text-caption text-foreground"
                  value={selectedStory.title}
                  onChange={(event) => updateStory(selectedStory.id, { title: event.target.value })}
                />
              </label>
              <label className="grid gap-1 text-caption text-muted-foreground">
                {copy.editScopeLabel}
                <textarea
                  data-split-story-scope-input
                  rows={2}
                  className="rounded-md border bg-card px-2 py-1 text-caption text-foreground"
                  value={selectedStory.scope}
                  onChange={(event) => updateStory(selectedStory.id, { scope: event.target.value })}
                />
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-split-story-remove={selectedStory.id}
                  onClick={() => {
                    setStories(flatStories.filter((story) => story.id !== selectedStory.id));
                    setSelectedStoryId(null);
                  }}
                >
                  {copy.removeAction}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-1 text-caption text-muted-foreground">
              <p data-split-story-scope className="break-words">
                <span className="text-foreground">{copy.detailScope}</span>
                {selectedStory.scope || copy.detailNoScope}
              </p>
              <p data-split-story-sources className="break-words">
                <span className="text-foreground">{copy.detailSources}</span>
                {selectedStory.sources.length > 0
                  ? selectedStory.sources.join("、")
                  : copy.detailNoSources}
              </p>
              <div className="flex flex-wrap gap-1">
                <Badge
                  variant="outline"
                  data-split-story-detail-status={
                    splitArtifactStoryStatus(selectedStory, decisions)
                  }
                >
                  {copy.storyStatus[splitArtifactStoryStatus(selectedStory, decisions)]}
                </Badge>
                {selectedStory.mergedInto ? (
                  <Badge variant="outline" data-split-story-merged>
                    {copy.mergedInto(selectedStory.mergedInto)}
                  </Badge>
                ) : null}
                {selectedStory.independentAcceptance ? (
                  <Badge variant="outline">{copy.acceptanceBadge}</Badge>
                ) : null}
                {selectedStory.independentDelivery ? (
                  <Badge variant="outline">{copy.deliveryBadge}</Badge>
                ) : null}
              </div>
            </div>
          )}
          {selectedStory.mergedInto ? null : (
            <SplitSourcePicker
              index={Math.max(0, flatStories.findIndex((story) => story.id === selectedStory.id))}
              sources={selectedStory.sources}
              options={sourceOptions}
              onChange={(next) => updateStory(selectedStory.id, { sources: next })}
            />
          )}
        </section>
      ) : null}

      {decisions.length > 0 ? (
        <section data-split-decisions className="grid gap-1.5 rounded-lg border bg-background p-2.5">
          <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <AlertCircle className="size-3" aria-hidden="true" />
            <span className="font-medium text-foreground">{copy.decisionsTitle}</span>
            <span>{copy.decisionCount(decisions.length)}</span>
          </div>
          {decisions.map((decision) => (
            <div
              key={decision.id}
              data-split-decision={decision.id}
              className="grid gap-1 rounded-md border px-2 py-1.5"
            >
              <p className="break-words text-caption text-foreground">{decision.title}</p>
              <p className="break-words text-caption text-muted-foreground">{decision.detail}</p>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-split-decision-merge={decision.id}
                  onClick={() => {
                    setStories(
                      mergeSplitArtifactStory(flatStories, decision.storyId, decision.targetStoryId),
                    );
                    setSettledDecisions((current) => new Set([...current, decision.id]));
                  }}
                >
                  {copy.mergeInto(decision.targetStoryId)}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-split-decision-keep={decision.id}
                  onClick={() =>
                    setSettledDecisions((current) => new Set([...current, decision.id]))
                  }
                >
                  {copy.keepIndependent}
                </Button>
              </div>
            </div>
          ))}
          <p data-split-decisions-hint className="break-words text-caption text-muted-foreground">
            {copy.decisionsHint}
          </p>
        </section>
      ) : null}

      <section data-split-actions className="grid gap-1.5 rounded-lg border bg-background p-2.5">
        {adding ? (
          <div className="grid gap-1.5" data-split-add-form>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {copy.addTitleLabel}
              <input
                data-split-add-title
                className="rounded-md border bg-card px-2 py-1 text-caption text-foreground"
                value={addTitle}
                onChange={(event) => setAddTitle(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {copy.addScopeLabel}
              <textarea
                data-split-add-scope
                rows={2}
                className="rounded-md border bg-card px-2 py-1 text-caption text-foreground"
                value={addScope}
                onChange={(event) => setAddScope(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {copy.addFeatureLabel}
              <input
                data-split-add-feature
                className="rounded-md border bg-card px-2 py-1 text-caption text-foreground"
                value={addFeature}
                onChange={(event) => setAddFeature(event.target.value)}
              />
            </label>
            {addError ? (
              <p data-split-add-error className="text-caption text-destructive">
                {addError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
              <Button type="button" size="xs" data-split-add-submit onClick={addStory}>
                {copy.addSubmit}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-split-add-cancel
                onClick={() => {
                  setAdding(false);
                  setAddError(null);
                }}
              >
                {copy.addCancel}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-split-add
              onClick={() => {
                setAdding(true);
                setAdjusting(true);
              }}
            >
              <Plus className="size-3" aria-hidden="true" />
              {copy.addAction}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-split-adjust
              onClick={() => setAdjusting((value) => !value)}
            >
              {adjusting ? copy.adjustDone : copy.adjustAction}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-split-save-draft
              disabled={busy !== null || activeStories.length === 0}
              onClick={() => void saveDraft()}
            >
              {busy === "save" ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : null}
              {busy === "save" ? copy.savingDraft : copy.saveDraft}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            data-split-accept
            disabled={busy !== null || !canAccept || confirmed}
            onClick={() => void acceptSplit()}
          >
            {busy === "accept" ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : null}
            {copy.acceptAction}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-split-create-children
            disabled={busy !== null || !confirmed || activeStories.length === 0}
            onClick={() => void createChildren()}
          >
            {copy.createAction(activeStories.length)}
          </Button>
        </div>
        {!canAccept && !confirmed ? (
          <p data-split-accept-hint className="text-caption text-muted-foreground">
            {copy.acceptHint}
          </p>
        ) : null}
        {!confirmed ? (
          <p className="text-caption text-muted-foreground">{copy.confirmFirst}</p>
        ) : null}
        {busy === "create" ? (
          <p className="flex items-center gap-1 text-caption text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            {copy.creating}
          </p>
        ) : null}
        {notice ? (
          <p data-split-notice className="text-caption text-foreground">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p data-split-error className="text-caption text-destructive">
            {error}
          </p>
        ) : null}
      </section>
    </section>
  );
}
