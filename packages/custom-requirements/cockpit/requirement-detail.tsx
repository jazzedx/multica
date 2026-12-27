"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useUpdateDoc } from "@multica/core/docs";
import { issueTimelineOptions, useCreateComment, useUpdateIssue } from "@multica/core/issues";
import type { ContractRecord, OmacRequirementContext } from "@multica/custom-omac/model";
import { AlertCircle, LoaderCircle, Send } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import type { Requirement } from "../delivery-control/model";
import { SPEC_STATUS_LABELS } from "../delivery-control/copy";
import { COCKPIT_COPY } from "./copy";
import { RequirementStageBadge, RequirementStageTrail } from "../stage-chain/stage-badge";
import { chainStageOfRow } from "../stage-chain/model";
import {
  linkedBlueprintSignals,
  linkedContractsForRequirement,
  requirementChangePartLabel,
  requirementChangeSummary,
  requirementDeliveryEvidence,
  requirementProgress,
} from "./model";
import type { RequirementPrdSource } from "./requirement-context";
import type { WorkbenchId } from "./workbench-model";
import {
  adoptCommentToIssue,
  adoptCommentToPrd,
  visibleRequirementComments,
} from "./requirement-writeback";

interface RequirementDetailProps {
  requirement: Requirement;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
  requirementContext?: OmacRequirementContext | null;
  workbench: WorkbenchId;
  onChanged: () => void;
  onSwitchWorkbench?: (workbench: WorkbenchId) => void;
  onOpenWorkbench?: (href: string | undefined) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function RequirementDetail({
  requirement,
  contracts,
  prd,
  requirementContext = null,
  workbench,
  onChanged,
  onSwitchWorkbench,
  onOpenWorkbench,
}: RequirementDetailProps) {
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery(issueTimelineOptions(issueId));
  const createComment = useCreateComment(issueId);
  const updateIssue = useUpdateIssue();
  const updateDoc = useUpdateDoc();
  const [draft, setDraft] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [adoptBusy, setAdoptBusy] = useState<string | null>(null);
  const [adoptNotice, setAdoptNotice] = useState<string | null>(null);
  const [adoptError, setAdoptError] = useState<string | null>(null);

  const progress = useMemo(
    () => requirementProgress(requirement, contracts),
    [requirement, contracts],
  );
  const signals = useMemo(
    () => linkedBlueprintSignals(requirement, contracts),
    [requirement, contracts],
  );
  const linkedCount = useMemo(
    () => linkedContractsForRequirement(requirement, contracts).length,
    [requirement, contracts],
  );
  const change = useMemo(
    () => requirementChangeSummary(requirement, contracts, requirementContext),
    [requirement, contracts, requirementContext],
  );
  const deliveryEvidence = useMemo(
    () => requirementDeliveryEvidence(requirement, contracts),
    [requirement, contracts],
  );
  const comments = useMemo(
    () => visibleRequirementComments(timeline.data),
    [timeline.data],
  );
  const requirementQuestions = useMemo(
    () => requirement.todos.filter((todo) => todo.kind === "question"),
    [requirement.todos],
  );

  const submitComment = async () => {
    const content = draft.trim();
    if (!content) {
      setCommentError(COCKPIT_COPY.commentRequired);
      return;
    }
    setCommentError(null);
    try {
      await createComment.mutateAsync({ content });
      setDraft("");
    } catch (error) {
      setCommentError(`${COCKPIT_COPY.commentFailed}${errorText(error)}`);
    }
  };

  const adopt = async (commentId: string, content: string, target: "issue" | "prd") => {
    setAdoptBusy(`${target}:${commentId}`);
    setAdoptNotice(null);
    setAdoptError(null);
    try {
      const result = target === "issue"
        ? await adoptCommentToIssue(issueId, content, {
            getIssue: (id) => api.getIssue(id),
            updateIssue: (id, data) => updateIssue.mutateAsync({ id, ...data }),
          })
        : await adoptCommentToPrd(prd!.id, content, {
            getDoc: (id) => api.getDoc(id),
            updateDoc: (id, data) => updateDoc.mutateAsync({ id, ...data }),
          });
      setAdoptNotice(result === "updated"
        ? target === "issue"
          ? COCKPIT_COPY.writeBackIssueDone
          : COCKPIT_COPY.writeBackPrdDone
        : COCKPIT_COPY.writeBackUnchanged);
      if (result === "updated") onChanged();
    } catch (error) {
      setAdoptError(`${COCKPIT_COPY.writeBackFailed}${errorText(error)}`);
    } finally {
      setAdoptBusy(null);
    }
  };

  return (
    <aside
      aria-label={COCKPIT_COPY.detailTitle}
      className="flex min-h-0 w-full flex-col gap-4 overflow-y-auto rounded-xl border bg-card p-4 xl:w-[380px] xl:shrink-0"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-caption text-muted-foreground">{requirement.id}</p>
          <h3 className="mt-0.5 break-words text-label font-semibold">{requirement.title}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <RequirementStageBadge stage={chainStageOfRow(requirement)} />
          </div>
          <RequirementStageTrail stage={chainStageOfRow(requirement)} className="mt-1.5" />
        </div>
        <Badge variant="outline" className="shrink-0">
          {COCKPIT_COPY.specBadge(SPEC_STATUS_LABELS[requirement.specStatus])}
        </Badge>
      </div>

      {change.pending ? (
        <section
          aria-label={COCKPIT_COPY.requirementChangeBannerTitle}
          className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3"
        >
          <p className="flex items-start gap-2 text-label font-medium text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{COCKPIT_COPY.requirementChangeBannerTitle}</span>
          </p>
          <p className="text-caption text-muted-foreground">
            {COCKPIT_COPY.requirementChangeParts(change.parts.map(requirementChangePartLabel))}
          </p>
          {workbench === "dev" ? (
            <p className="text-caption text-muted-foreground">
              {COCKPIT_COPY.requirementChangeConfirmInDev}
            </p>
          ) : (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSwitchWorkbench?.("dev")}
              >
                {COCKPIT_COPY.requirementChangeConfirmEngineering}
              </Button>
            </div>
          )}
        </section>
      ) : null}

      <section aria-label={COCKPIT_COPY.detailProgressTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{COCKPIT_COPY.detailProgressTitle}</h4>
        {progress ? (
          <>
            <div className="flex items-center gap-2">
              <div
                role="progressbar"
                aria-label={COCKPIT_COPY.colProgress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent}
                className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <span className="shrink-0 text-label font-medium tabular-nums">
                {COCKPIT_COPY.progressValue(progress.percent)}
              </span>
            </div>
            <p className="text-caption text-muted-foreground">
              {COCKPIT_COPY.progressBreakdown(
                progress.issueDone,
                progress.issueTotal,
                progress.taskDone,
                progress.taskTotal,
              )}
            </p>
          </>
        ) : (
          <p className="text-caption text-muted-foreground">{COCKPIT_COPY.progressNoData}</p>
        )}
      </section>

      <section aria-label={COCKPIT_COPY.requirementQuestionsTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{COCKPIT_COPY.requirementQuestionsTitle}</h4>
        {requirementQuestions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{COCKPIT_COPY.requirementQuestionsEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {requirementQuestions.map((todo, index) => (
              <li key={`${todo.text}:${index}`} className="flex items-start gap-2 text-label">
                <Badge variant={todo.blocking ? "destructive" : "outline"} className="shrink-0">
                  {todo.blocking ? COCKPIT_COPY.blockingLabel : COCKPIT_COPY.nonBlockingLabel}
                </Badge>
                <span className="min-w-0 break-words">{todo.text}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={COCKPIT_COPY.blueprintQuestionsTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{COCKPIT_COPY.blueprintQuestionsTitle}</h4>
        {signals.questions.length === 0 && signals.conflicts.length === 0 ? (
          <p className="text-caption text-muted-foreground">{COCKPIT_COPY.blueprintQuestionsEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {signals.questions.map((question) => (
              <li key={`${question.contractId}:${question.id}`} className="flex items-start gap-2 text-label">
                <Badge variant={question.blocking ? "destructive" : "outline"} className="shrink-0">
                  {question.blocking ? COCKPIT_COPY.blockingLabel : COCKPIT_COPY.nonBlockingLabel}
                </Badge>
                <span className="min-w-0 break-words">
                  {COCKPIT_COPY.blueprintQuestionItem(question.version, question.id, question.question)}
                </span>
              </li>
            ))}
            {signals.conflicts.map((conflict) => (
              <li key={`${conflict.contractId}:${conflict.id}`} className="flex items-start gap-2 text-label">
                <Badge variant={conflict.blocking ? "destructive" : "outline"} className="shrink-0">
                  {conflict.blocking ? COCKPIT_COPY.blockingLabel : COCKPIT_COPY.nonBlockingLabel}
                </Badge>
                <span className="min-w-0 break-words">
                  {COCKPIT_COPY.blueprintConflictItem(
                    conflict.version,
                    conflict.id,
                    conflict.term,
                    conflict.conflict,
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={COCKPIT_COPY.requirementActionsTitle} className="grid gap-2">
        <h4 className="text-label font-semibold">{COCKPIT_COPY.requirementActionsTitle}</h4>
        <div>
          {workbench === "research" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onSwitchWorkbench?.("docs")}
            >
              {COCKPIT_COPY.actionGoDocs}
            </Button>
          ) : null}
          {workbench === "docs" && requirement.href && onOpenWorkbench ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenWorkbench(requirement.href)}
            >
              {COCKPIT_COPY.actionOpenAnalysis}
            </Button>
          ) : null}
          {workbench === "dev" && requirement.href && onOpenWorkbench ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenWorkbench(requirement.href)}
            >
              {COCKPIT_COPY.actionOpenDelivery}
            </Button>
          ) : null}
        </div>
      </section>

      <section aria-label={COCKPIT_COPY.deliveryEvidenceTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{COCKPIT_COPY.deliveryEvidenceTitle}</h4>
        <p className="text-caption text-muted-foreground">{COCKPIT_COPY.deliveryEvidenceHint}</p>
        {linkedCount === 0 ? (
          <p className="text-caption text-muted-foreground">
            {COCKPIT_COPY.deliveryEvidenceUnavailable}
          </p>
        ) : deliveryEvidence.items.length === 0 ? (
          <p className="text-caption text-muted-foreground">{COCKPIT_COPY.deliveryEvidenceEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {deliveryEvidence.items.map((item) => {
              const kindLabel = item.link.kind === "video"
                ? COCKPIT_COPY.deliveryEvidenceVideo
                : item.link.kind === "sandbox"
                  ? COCKPIT_COPY.deliveryEvidenceSandbox
                  : COCKPIT_COPY.deliveryEvidenceLink;
              return (
                <li
                  key={`${item.contractId}:${item.taskId}:${item.link.url}`}
                  className="grid gap-1 rounded-lg border bg-background p-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={item.link.kind === "video"
                        ? "secondary"
                        : item.link.kind === "sandbox"
                          ? "outline"
                          : "outline"}
                      className="shrink-0"
                    >
                      {kindLabel}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
                      {COCKPIT_COPY.deliveryEvidenceTask(item.taskId, item.taskTitle)}
                    </span>
                  </div>
                  <p className="break-words text-caption text-muted-foreground">{item.criterion}</p>
                  <a
                    href={item.link.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={COCKPIT_COPY.deliveryEvidenceOpen(item.link.url)}
                    className="min-w-0 truncate text-caption text-info underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  >
                    {item.link.label}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        {workbench === "dev" && requirement.href && onOpenWorkbench ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenWorkbench(requirement.href)}
            >
              {COCKPIT_COPY.openWorkbenchForAcceptance}
            </Button>
          </div>
        ) : null}
      </section>

      <section aria-label={COCKPIT_COPY.commentsTitle} className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-label font-semibold">{COCKPIT_COPY.commentsTitle}</h4>
          <Badge variant="outline">{comments.length}</Badge>
        </div>
        {timeline.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {COCKPIT_COPY.loadingRequirements}
          </p>
        ) : comments.length === 0 ? (
          <p className="text-caption text-muted-foreground">{COCKPIT_COPY.commentsEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {comments.map((comment) => {
              const isAgent = comment.actorType === "agent";
              const author = comment.authorName
                ?? (isAgent ? COCKPIT_COPY.commentAuthorAgent : COCKPIT_COPY.commentAuthorMember);
              const issueBusy = adoptBusy === `issue:${comment.id}`;
              const prdBusy = adoptBusy === `prd:${comment.id}`;
              return (
                <li key={comment.id} className="rounded-lg border bg-background p-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                    <span className="font-medium text-foreground">{author}</span>
                    <span>{comment.createdAt.slice(0, 16).replace("T", " ")}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-label">{comment.content}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={adoptBusy !== null}
                      onClick={() => void adopt(comment.id, comment.content, "issue")}
                    >
                      {issueBusy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                      {COCKPIT_COPY.writeBackIssue}
                    </Button>
                    {prd ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={adoptBusy !== null}
                        onClick={() => void adopt(comment.id, comment.content, "prd")}
                      >
                        {prdBusy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                        {COCKPIT_COPY.writeBackPrd}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {!prd ? (
          <p className="text-caption text-muted-foreground">{COCKPIT_COPY.noPrdDocument}</p>
        ) : null}
        {adoptNotice ? <p role="status" className="text-caption text-muted-foreground">{adoptNotice}</p> : null}
        {adoptError ? (
          <p role="alert" className="flex items-start gap-2 text-label text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{adoptError}</span>
          </p>
        ) : null}
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitComment();
          }}
        >
          <label className="grid gap-1.5 text-label font-medium">
            <span>{COCKPIT_COPY.commentInputLabel}</span>
            <Textarea
              value={draft}
              placeholder={COCKPIT_COPY.commentPlaceholder}
              disabled={createComment.isPending}
              className="min-h-20 resize-y"
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          {commentError ? (
            <p role="alert" className="text-label text-destructive">{commentError}</p>
          ) : null}
          <Button type="submit" disabled={createComment.isPending}>
            {createComment.isPending
              ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              : <Send aria-hidden="true" />}
            {createComment.isPending ? COCKPIT_COPY.commentSubmitting : COCKPIT_COPY.commentSubmit}
          </Button>
        </form>
      </section>
    </aside>
  );
}
