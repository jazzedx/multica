"use client";

import { useBoardClock } from "../use-board-clock";

import { useEffect, useId, useState } from "react";
import { type UseQueryResult, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@multica/core/api";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { issueKeys } from "@multica/core/issues/queries";
import { useActorName } from "@multica/core/workspace/hooks";
import type { Issue } from "@multica/core/types";
import { type IssueReview, type ReviewIntent } from "@multica/core/workbench";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from "@multica/ui/components/ui/dialog";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { ArrowUpRight, Check } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useStatusLabel } from "../../issues/utils/status-label";
import { AppLink } from "../../navigation";
import { WorkflowHandoffConfirmDialog } from "../../workflows/handoff-confirm-dialog";
import { useBoardsT } from "../i18n";

type ReviewDraft = {
  decision: ReviewIntent;
  review: IssueReview;
  target: NonNullable<IssueReview["return"]>;
};

function sameDelivery(draft: ReviewDraft, latest: IssueReview | undefined) {
  const target = latest?.[draft.decision];
  return (
    latest?.revision === draft.review.revision &&
    latest.reply?.id === draft.review.reply?.id &&
    latest.reply?.revision === draft.review.reply?.revision &&
    draft.target.status === target?.status &&
    draft.target.handoff === target.handoff
  );
}

export function TaskReviewPanel({
  issue,
  query,
  issueHref,
}: {
  issue: Issue;
  query: UseQueryResult<IssueReview>;
  issueHref: string;
}) {
  const { t } = useBoardsT();
  const clock = useBoardClock();
  const { getActorName } = useActorName();
  const wsId = issue.workspace_id;
  const statusLabel = useStatusLabel(wsId);
  const qc = useQueryClient();
  const update = useUpdateIssue();
  const fieldId = useId();
  const [draft, setDraft] = useState<ReviewDraft | null>(null);
  const [note, setNote] = useState("");
  const [pause, setPause] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const data = query.data;
  const inReview = issue.status === "in_review";
  const changed = !!data && data.revision !== issue.revision;
  useEffect(() => {
    if (changed) void qc.invalidateQueries({ queryKey: issueKeys.detail(wsId, issue.id) });
  }, [changed, qc, wsId, issue.id]);
  const stale = !!draft && (changed || (!!data && !sameDelivery(draft, data)));
  const canSubmit =
    !!draft &&
    !!data &&
    !query.isError &&
    !stale &&
    !conflict &&
    !update.isPending &&
    (draft.decision !== "return" || note.trim().length > 0);
  const date = clock.long;

  function begin(decision: ReviewIntent) {
    const target = data?.[decision];
    if (!target || !data || changed || query.isError) return;
    setConflict(false);
    setNote("");
    setError(null);
    setPause(false);
    // Freeze the reply and revision when confirmation opens. A realtime
    // refresh must never silently confirm a different delivery.
    setDraft({ decision, review: data, target });
  }
  function submit(stopPreviousRuns = false) {
    setHandoff(false);
    if (!draft || !canSubmit) return;
    const { review, decision, target } = draft;
    setError(null);
    update.mutate(
      {
        id: issue.id,
        status: target.status,
        expected_revision: review.revision,
        stop_previous_assignee_runs: stopPreviousRuns,
        suppress_run: pause,
        review: {
          decision,
          note: note.trim(),
          handoff: target.handoff,
          reply_id: review.reply?.id,
          reply_revision: review.reply?.revision,
        },
      },
      {
        onSuccess(saved) {
          setDraft(null);
          toast.success(t(($) => $.task.review.submitted, { status: statusLabel(saved.status) }));
        },
        onError(err) {
          setConflict(err instanceof ApiError && err.status === 409);
          setError(
            err instanceof ApiError && err.status === 409
              ? t(($) => $.task.review.changed)
              : t(($) => $.task.review.save_error),
          );
          void query.refetch();
        },
      },
    );
  }
  if (!draft && !inReview && !data?.history.length && !query.isError) return null;
  const reply = data?.reply;
  return (
    <>
      <section className="space-y-2 rounded-xl border bg-card p-3.5 text-label">
        <h3 className="font-semibold">
          {inReview ? t(($) => $.task.review.title) : t(($) => $.task.review.previous)}
        </h3>
        {query.isError || changed ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 text-caption text-warning"
          >
            {changed ? t(($) => $.task.review.changed) : t(($) => $.task.review.read_error)}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void query.refetch();
                void qc.invalidateQueries({ queryKey: issueKeys.detail(wsId, issue.id) });
              }}
            >
              {t(($) => $.retry)}
            </Button>
          </div>
        ) : !data ? (
          <p className="text-muted-foreground">{t(($) => $.task.review.loading)}</p>
        ) : (
          <>
            {inReview ? (
              <>
                {reply ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
                      <span>{t(($) => $.task.review.source)}</span>
                      <span className="max-w-full truncate text-foreground">
                        {getActorName("agent", reply.author_id)}
                      </span>
                      <time dateTime={reply.updated_at}>{date(reply.updated_at)}</time>
                    </div>
                    <p
                      dir="auto"
                      className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-3 leading-relaxed [overflow-wrap:anywhere]"
                    >
                      {reply.excerpt}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                      {reply.truncated && <span>{t(($) => $.task.review.truncated)}</span>}
                      <AppLink
                        className="inline-flex items-center gap-1 text-brand hover:underline"
                        href={issueHref + "#comment-" + reply.id}
                      >
                        {t(($) => $.task.review.show_original)}
                        <ArrowUpRight className="size-3" aria-hidden />
                      </AppLink>
                    </div>
                  </div>
                ) : (
                  <p className="text-caption text-muted-foreground">{t(($) => $.task.review.no_reply)}</p>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {data.approve && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={update.isPending}
                      onClick={() => begin("approve")}
                    >
                      <Check className="size-3.5" aria-hidden />
                      {t(($) => $.task.drawer.action_confirm)}
                    </Button>
                  )}
                  {data.return && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={update.isPending}
                      onClick={() => begin("return")}
                    >
                      {t(($) => $.task.drawer.action_return)}
                    </Button>
                  )}
                  {!data.approve && !data.return && (
                    <p className="text-caption text-muted-foreground">{t(($) => $.task.review.read_only)}</p>
                  )}
                </div>
              </>
            ) : null}
            {data.history.length ? (
              <ul className={cn("divide-y text-caption", inReview && "border-t")}>
                {data.history.map((item) => (
                  <li key={item.id} className="space-y-1 py-2 last:pb-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-muted-foreground">
                      <span
                        className={cn(
                          "font-medium",
                          item.decision === "approve" ? "text-success" : "text-warning",
                        )}
                      >
                        {item.decision === "approve"
                          ? t(($) => $.task.review.approved)
                          : t(($) => $.task.review.returned)}
                      </span>
                      <span className="max-w-full truncate">{getActorName("member", item.reviewer_id)}</span>
                      <time dateTime={item.created_at}>{date(item.created_at)}</time>
                    </div>
                    {item.note ? (
                      <p dir="auto" className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                        {item.note}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </section>
      <Dialog
        open={!!draft && !handoff}
        onOpenChange={(open) => {
          if (!open && !update.isPending) setDraft(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {draft?.decision === "return"
                ? t(($) => $.task.drawer.confirm_return_title)
                : t(($) => $.task.drawer.confirm_approve_title)}
            </DialogTitle>
            <DialogDescription>
              {draft?.decision === "return"
                ? t(($) => $.task.drawer.confirm_return_body, { status: statusLabel(draft.target.status) })
                : t(($) => $.task.drawer.confirm_approve_body, {
                    status: draft ? statusLabel(draft.target.status) : "",
                  })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="text-label font-medium" htmlFor={fieldId}>
              {draft?.decision === "return"
                ? t(($) => $.task.review.note_required)
                : t(($) => $.task.review.note_optional)}
            </label>
            <Textarea
              id={fieldId}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={update.isPending}
              rows={4}
              maxLength={1000}
              required={draft?.decision === "return"}
              placeholder={
                draft?.decision === "return" ? t(($) => $.task.review.note_placeholder) : undefined
              }
            />
            <p className="text-caption text-muted-foreground">{t(($) => $.task.review.note_saved)}</p>
          </div>
          {draft &&
          !draft.target.handoff &&
          draft.decision === "return" &&
          (issue.assignee_type === "agent" || issue.assignee_type === "squad") ? (
            <label className="flex items-center gap-2 text-label">
              <Checkbox
                checked={pause}
                disabled={update.isPending}
                onCheckedChange={(checked) => setPause(checked === true)}
              />
              {t(($) => $.task.review.pause_run)}
            </label>
          ) : null}
          {stale || error || query.isError ? (
            <p role="alert" className="text-label text-destructive">
              {stale ? t(($) => $.task.review.changed) : (error ?? t(($) => $.task.review.read_error))}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={update.isPending}
              onClick={() => setDraft(null)}
            >
              {t(($) => $.task.drawer.confirm_cancel)}
            </Button>
            <Button
              type="button"
              disabled={!canSubmit}
              onClick={() => {
                if (draft?.target.handoff) setHandoff(true);
                else submit();
              }}
            >
              {draft?.target.handoff
                ? t(($) => $.task.review.confirm_next)
                : t(($) => $.task.drawer.confirm_ok)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <WorkflowHandoffConfirmDialog
        issue={handoff ? { id: issue.id, identifier: issue.identifier } : null}
        toStatus={draft?.target.status ?? ""}
        onCancel={() => setHandoff(false)}
        onConfirm={({ stopPreviousRuns }) => submit(stopPreviousRuns)}
      />
    </>
  );
}
