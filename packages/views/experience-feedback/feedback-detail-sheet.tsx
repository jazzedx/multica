"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import {
  experienceFeedbackCommentsOptions,
  experienceFeedbackDetailOptions,
  refreshExperienceFeedback,
} from "@multica/core/experience-feedback/queries";
import { normalizeFeedbackSceneKey, useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Pencil, X } from "@multica/ui/icons";
import { toast } from "sonner";
import { useT } from "../i18n";
import { ReadonlyContent } from "../editor";
import { RelativeTime } from "../common/relative-time";
import { paths, issueRouteRef } from "@multica/core/paths";
import { AppLink } from "../navigation";
import { FeedbackDetailAttachments } from "./feedback-detail-attachments";
import { FeedbackTypeTag } from "./feedback-type-tag";
import { FeedbackTypePicker } from "./feedback-type-picker";
import { FeedbackSceneSelect } from "./feedback-scene-select";
import { FeedbackStatusBadge } from "./feedback-status-badge";
import { FeedbackWorkflowDiagram } from "./feedback-workflow-diagram";
import { FeedbackEventTimeline } from "./feedback-event-timeline";
import { FeedbackCommentThread } from "./feedback-comment-thread";
import { FeedbackCommentComposer } from "./feedback-comment-composer";
import { FeedbackHandlerCell } from "./feedback-handler-cell";
import { FeedbackLinkedIssueCell, type LinkedIssueChoice } from "./feedback-linked-issue-cell";
import { FeedbackVerifyPassConfirmDialog } from "./feedback-verify-pass-confirm";
import { FeedbackDeclineConfirmDialog } from "./feedback-decline-confirm";
import { FeedbackRichEditorField } from "./feedback-rich-editor-field";
import { FeedbackRichTextField } from "./feedback-rich-text-field";
import { FeedbackCopyButton } from "./feedback-copy-button";
import { experienceFeedbackStatusLabel } from "./feedback-labels";
import { feedbackWriteErrorMessage } from "./feedback-errors";

const SECTION_TITLE = "mb-2 text-label font-medium text-muted-foreground";

export type FeedbackDetailTab = "detail" | "workflow" | "comments" | "activity";
type DetailTab = FeedbackDetailTab;

/**
 * 反馈详情 as a floating modal (Ones' issue popup shape) rather than the old
 * side sheet: the body is the point of the modal, so it gets the full width
 * and is edited in place with the rich-text editor.
 */
export function FeedbackDetailSheet({
  workspaceId,
  refId,
  initialEditing = false,
  initialTab = "detail",
  onClose,
}: {
  workspaceId: string;
  refId: string | null;
  /** Open straight into edit mode (the list's pencil) once the detail loads. */
  initialEditing?: boolean;
  /** Tab shown when the sheet opens, e.g. comments for a verification reject. */
  initialTab?: DetailTab;
  onClose: () => void;
}) {
  const { t } = useT("issues");
  const queryClient = useQueryClient();
  const open = !!refId;
  const detailQuery = useQuery({
    ...experienceFeedbackDetailOptions(workspaceId, refId ?? ""),
    enabled: open && !!workspaceId && !!refId,
  });
  const commentsQuery = useQuery({
    ...experienceFeedbackCommentsOptions(workspaceId, refId ?? ""),
    enabled: open && !!workspaceId && !!refId,
  });

  const [tab, setTab] = useState<DetailTab>("detail");
  const [comment, setComment] = useState("");
  const [verifyNote, setVerifyNote] = useState("");
  const [verifyPassConfirmOpen, setVerifyPassConfirmOpen] = useState(false);
  const [declineConfirmOpen, setDeclineConfirmOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftType, setDraftType] = useState<string>();
  const [draftScene, setDraftScene] = useState<string>();
  const editorKeyRef = useRef(0);
  // Set while the sheet opens in edit mode; consumed once the detail is loaded
  // so the drafts can be seeded from it.
  const editOnLoadRef = useRef(false);

  const detail = detailQuery.data;

  useEffect(() => {
    setTab(initialTab);
    setEditing(false);
    setVerifyNote("");
    // An unsent comment belongs to the feedback it was typed on; never carry
    // it over to the next one.
    setComment("");
    setVerifyPassConfirmOpen(false);
    setDeclineConfirmOpen(false);
    editOnLoadRef.current = open && initialEditing;
  }, [refId, open, initialEditing, initialTab]);

  // Refetches the active detail, comments, list and summary in one pass, so
  // the mutations below need no extra detail refetch.
  const invalidateAll = useCallback(
    () => refreshExperienceFeedback(queryClient, workspaceId),
    [queryClient, workspaceId],
  );

  // A failed write usually means the detail is stale: refresh it so a retry
  // starts from the current state.
  const writeFailed = useCallback(
    (err: unknown, fallback: string) => {
      void invalidateAll();
      toast.error(feedbackWriteErrorMessage(err, { fallback, conflict: t(($) => $.feedback_board.conflict) }));
    },
    [invalidateAll, t],
  );

  const transitionMutation = useMutation({
    mutationFn: (body: {
      action: string;
      to_status?: string;
      note?: string;
      handler_type?: string;
      handler_id?: string;
      issue_id?: string;
    }) => api.transitionExperienceFeedback(workspaceId, refId!, body),
    onSuccess: async () => {
      await invalidateAll();
      toast.success(t(($) => $.feedback_ui.toast.status_updated));
      // A verify-reject note is now a comment; keep it out of the box.
      setVerifyNote("");
      setVerifyPassConfirmOpen(false);
      setDeclineConfirmOpen(false);
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.action_failed)),
  });

  const linkMutation = useMutation({
    mutationFn: (issue: LinkedIssueChoice | null) =>
      api.transitionExperienceFeedback(workspaceId, refId!, {
        action: issue?.action ?? "link_issue",
        issue_id: issue?.id ?? "",
      }),
    onSuccess: async (_data, issue) => {
      await invalidateAll();
      toast.success(
        issue && issue.action !== "remove_issue"
          ? t(($) => $.feedback_ui.toast.linked)
          : t(($) => $.feedback_ui.toast.unlinked),
      );
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.link_failed)),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updateExperienceFeedback(workspaceId, refId!, {
        title: draftTitle.trim(),
        body: draftBody.trim(),
        scene_key: draftScene ?? detail!.scene_key,
        type_key: draftType,
      }),
    onSuccess: async () => {
      await invalidateAll();
      setEditing(false);
      toast.success(t(($) => $.feedback_ui.toast.saved));
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.save_failed)),
  });

  const commentMutation = useMutation({
    mutationFn: ({
      content,
      attachmentIds,
    }: {
      content: string;
      attachmentIds?: string[];
    }) => api.createExperienceFeedbackComment(workspaceId, refId!, content, attachmentIds),
    onSuccess: async () => {
      setComment("");
      // Refresh the detail, comments, list and summary together so the list's
      // comment count updates as soon as a comment is posted.
      await invalidateAll();
      toast.success(t(($) => $.feedback_ui.toast.comment_sent));
    },
    onError: () => toast.error(t(($) => $.feedback_ui.toast.comment_failed)),
  });

  const { groups, labelFor: sceneLabel, sceneLineFor } = useFeedbackSceneCatalog();
  const canEdit = !!detail?.permissions.can_edit;

  const startEditing = useCallback(() => {
    if (!detail?.permissions.can_edit) return;
    setTab("detail");
    setDraftTitle(detail.title);
    setDraftBody(detail.body);
    setDraftType(undefined);
    setDraftScene(undefined);
    editorKeyRef.current += 1;
    setEditing(true);
  }, [detail]);

  useEffect(() => {
    if (!editOnLoadRef.current || !detail) return;
    editOnLoadRef.current = false;
    startEditing();
  }, [detail, startEditing]);

  const transitions = detail?.transitions ?? [];
  const showOps = !!detail && transitions.length > 0;

  const tabs = useMemo(() => {
    if (!detail) return [] as { key: DetailTab; label: string }[];
    const commentCount = commentsQuery.data?.length ?? 0;
    return [
      { key: "detail", label: t(($) => $.feedback_ui.detail.tab_detail) },
      { key: "workflow", label: t(($) => $.feedback_ui.detail.tab_workflow) },
      {
        key: "comments",
        label: commentCount
          ? t(($) => $.feedback_ui.detail.tab_comments_count, { n: commentCount })
          : t(($) => $.feedback_ui.detail.tab_comments),
      },
      { key: "activity", label: t(($) => $.feedback_ui.detail.tab_activity) },
    ] as { key: DetailTab; label: string }[];
  }, [detail, commentsQuery.data, t]);
  const closeLabel = t(($) => $.feedback_ui.detail.close);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      disablePointerDismissal
    >
      {/* The sheet draws its own close button in the header, so the dialog's
          built-in one is turned off — otherwise two X's stack at the corner. */}
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[min(92%,54rem)] flex-col gap-0 p-0 sm:max-w-4xl"
      >
        {detailQuery.isLoading ? (
          <div className="flex items-center justify-between gap-3 p-6">
            <p className="text-caption text-muted-foreground">{t(($) => $.feedback_board.loading)}</p>
            <IconButton label={closeLabel} onClick={onClose}>
              <X className="size-4" />
            </IconButton>
          </div>
        ) : !detail ? (
          <div className="flex items-center justify-between gap-3 p-6">
            <p className="text-caption text-muted-foreground">
              {detailQuery.isError
                ? t(($) => $.feedback_ui.detail.not_found)
                : t(($) => $.feedback_ui.detail.no_data)}
            </p>
            <IconButton label={closeLabel} onClick={onClose}>
              <X className="size-4" />
            </IconButton>
          </div>
        ) : (
          <>
            <DialogHeader className="shrink-0 gap-0 border-b border-border px-5 pb-3 pt-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1">
                      <span className="font-mono text-micro text-muted-foreground">{detail.display_id}</span>
                      <FeedbackCopyButton
                        target={{ display_id: detail.display_id, title: detail.title, url: detail.url }}
                        size="xs"
                      />
                    </span>
                    {!editing && <FeedbackTypeTag typeKey={detail.type_key} />}
                    <FeedbackStatusBadge status={detail.status} typeKey={detail.type_key} />
                    <FeedbackLinkedIssueCell
                      row={detail}
                      showEmptyValue={false}
                      className="text-micro"
                      onLink={(_row, issue) => linkMutation.mutate(issue)}
                    />
                  </div>
                  {editing ? (
                    <Input
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      maxLength={500}
                      className="h-9 text-title-sm font-medium"
                      aria-label={t(($) => $.feedback_ui.detail.title_label)}
                    />
                  ) : (
                    <DialogTitle className="text-title-sm font-medium tracking-tight">
                      {detail.title}
                    </DialogTitle>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
                    {!editing && <span title={sceneLineFor(detail.scene_key)}>{sceneLabel(detail.scene_key)}</span>}
                    <span>
                      {t(($) => $.feedback_board.reporter)} {detail.reporter.name?.trim() || "—"}
                      <RelativeTime value={detail.updated_at} className="ml-1 text-muted-foreground" />
                    </span>
                    <FeedbackHandlerCell
                      row={detail}
                      label={t(($) => $.feedback_board.handler)}
                      showEmptyValue={false}
                      className="text-caption"
                      onAssign={(_row, handler) =>
                        transitionMutation.mutate({
                          action: "set_handler",
                          handler_type: handler.type,
                          handler_id: handler.id,
                        })
                      }
                    />
                    {/* The linked task drives the feedback only once it is
                        accepted; until then say so rather than imply sync. */}
                    {detail.linked_issue ? (
                      <span>
                        {detail.status === "pending"
                          ? t(($) => $.feedback_links.pending_hint)
                          : t(($) => $.feedback_links.sync_hint)}
                      </span>
                    ) : null}
                  </div>
                  {detail.source_issues?.length ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                      {t(($) => $.feedback_board.source_issues)}
                      {detail.source_issues.map((issue) => (
                        <AppLink
                          key={issue.id}
                          className="text-info hover:underline"
                          href={paths.workspace(issue.workspace_slug).issueDetail(issueRouteRef(issue))}
                        >
                          {issue.identifier}
                        </AppLink>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {canEdit && !editing ? (
                    <IconButton label={t(($) => $.feedback_ui.detail.edit)} onClick={startEditing}>
                      <Pencil className="size-4" />
                    </IconButton>
                  ) : null}
                  <IconButton label={closeLabel} onClick={onClose}>
                    <X className="size-4" />
                  </IconButton>
                </div>
              </div>
              <nav className="mt-3 flex items-center gap-1" aria-label={t(($) => $.feedback_ui.detail.tabs_label)}>
                {tabs.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    aria-current={tab === entry.key ? "page" : undefined}
                    onClick={() => setTab(entry.key)}
                    className={
                      tab === entry.key
                        ? "rounded-md bg-surface-selected px-2 py-1 text-caption font-medium text-foreground"
                        : "rounded-md px-2 py-1 text-caption text-muted-foreground hover:bg-surface-hover"
                    }
                  >
                    {entry.label}
                  </button>
                ))}
              </nav>
            </DialogHeader>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-4">
                {tab === "detail" ? (
                  <section aria-label={t(($) => $.feedback_ui.detail.description)}>
                    {editing ? (
                      <div className="flex min-w-0 flex-col gap-3">
                        <fieldset disabled={saveMutation.isPending} className="grid min-w-0 gap-1.5">
                          <legend className="mb-1.5 text-label">{t(($) => $.feedback_board.type)}</legend>
                          <FeedbackTypePicker value={draftType ?? detail.type_key} onValueChange={setDraftType} />
                        </fieldset>
                        <div className="grid gap-1.5">
                          <Label htmlFor="feedback-edit-scene" className="text-label">
                            {t(($) => $.feedback_board.scene)}
                          </Label>
                          <FeedbackSceneSelect
                            id="feedback-edit-scene"
                            groups={groups}
                            value={draftScene ?? normalizeFeedbackSceneKey(detail.scene_key)}
                            onValueChange={setDraftScene}
                          />
                        </div>
                        <FeedbackRichEditorField
                          key={editorKeyRef.current}
                          value={draftBody}
                          onChange={setDraftBody}
                          placeholder={t(($) => $.feedback_ui.detail.body_placeholder)}
                          ariaLabel={t(($) => $.feedback_ui.detail.body_label)}
                          className="min-h-56"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setEditing(false)}
                            disabled={saveMutation.isPending}
                          >
                            {t(($) => $.feedback_board.cancel)}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => saveMutation.mutate()}
                            disabled={!canEdit || saveMutation.isPending || !draftTitle.trim() || !(draftScene ?? detail.scene_key)}
                          >
                            {saveMutation.isPending
                              ? t(($) => $.feedback_ui.detail.saving)
                              : t(($) => $.feedback_ui.detail.save)}
                          </Button>
                        </div>
                      </div>
                    ) : detail.body.trim() ? (
                      <div className="text-body">
                        <ReadonlyContent content={detail.body} />
                      </div>
                    ) : (
                      <p className="text-caption text-muted-foreground">{t(($) => $.feedback_board.empty_body)}</p>
                    )}

                    <FeedbackDetailAttachments
                      key={detail.id}
                      workspaceId={workspaceId}
                      feedbackId={detail.id}
                      canEdit={canEdit}
                      attachments={detail.attachments}
                    />

                    {showOps ? (
                      <div className="mt-5 border-t border-border pt-3">
                        <h3 className={SECTION_TITLE}>{t(($) => $.feedback_board.actions)}</h3>
                        <div className="flex flex-wrap gap-1.5">
                          {detail.permissions.can_accept && detail.status === "pending" ? (
                            <Button
                              size="sm"
                              className="h-7"
                              disabled={transitionMutation.isPending}
                              onClick={() => transitionMutation.mutate({ action: "accept" })}
                            >
                              {t(($) => $.feedback_board.accept)}
                            </Button>
                          ) : null}
                          {detail.permissions.can_accept && detail.status === "pending" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7"
                              disabled={transitionMutation.isPending}
                              onClick={() => setDeclineConfirmOpen(true)}
                            >
                              {t(($) => $.feedback_board.declined)}
                            </Button>
                          ) : null}
                          {detail.transitions
                            .filter((tr) => tr.action !== "accept" && tr.action !== "decline")
                            .map((tr) => (
                              <Button
                                key={`${tr.action}:${tr.to_status}`}
                                size="sm"
                                variant={
                                  tr.action === "verify_reject" || tr.action === "rollback"
                                    ? "outline"
                                    : "default"
                                }
                                className="h-7"
                                disabled={transitionMutation.isPending}
                                onClick={() => {
                                  if (tr.action === "verify_reject") {
                                    setTab("comments");
                                    return;
                                  }
                                  if (tr.action === "verify_pass") {
                                    setVerifyPassConfirmOpen(true);
                                    return;
                                  }
                                  transitionMutation.mutate({
                                    action: tr.action,
                                    to_status: tr.to_status,
                                  });
                                }}
                              >
                                {tr.action === "verify_pass"
                                  ? t(($) => $.feedback_ui.detail.verify_pass)
                                  : tr.action === "verify_reject"
                                    ? t(($) => $.feedback_ui.detail.verify_reject)
                                    : tr.action === "rollback"
                                      ? t(($) => $.feedback_ui.detail.rollback_to, {
                                          status: experienceFeedbackStatusLabel(t, tr.to_status, detail.type_key),
                                        })
                                      : experienceFeedbackStatusLabel(t, tr.to_status, detail.type_key)}
                              </Button>
                            ))}
                        </div>
                      </div>
                    ) : null}
                  </section>
                ) : null}

                {tab === "workflow" ? (
                  <section aria-label={t(($) => $.feedback_ui.detail.workflow_section)}>
                    <h3 className={SECTION_TITLE}>{t(($) => $.feedback_board.diagram)}</h3>
                    <FeedbackWorkflowDiagram
                      row={detail}
                      pending={transitionMutation.isPending}
                      onTransitionStatus={(choice) => {
                        if (choice.action === "verify_pass") {
                          setVerifyPassConfirmOpen(true);
                          return;
                        }
                        if (choice.action === "decline") {
                          setDeclineConfirmOpen(true);
                          return;
                        }
                        // A verification reject needs a note: send the user to
                        // the verification section instead of rejecting blind.
                        if (choice.action === "verify_reject") {
                          setTab("comments");
                          return;
                        }
                        transitionMutation.mutate({
                          action: choice.action,
                          to_status: choice.to_status,
                        });
                      }}
                    />
                    <h3 className={`${SECTION_TITLE} mt-5`}>{t(($) => $.feedback_board.history)}</h3>
                    <FeedbackEventTimeline events={detail.events} typeKey={detail.type_key} sceneLabel={sceneLabel} />
                  </section>
                ) : null}

                {tab === "comments" ? (
                  <section aria-label={t(($) => $.feedback_ui.detail.tab_comments)}>
                    {detail.status === "awaiting_verification" && detail.permissions.can_verify ? (
                      <div className="mb-4 rounded-lg border border-border bg-surface p-4">
                        <h4 className="mb-2 text-label font-medium">{t(($) => $.feedback_board.verify)}</h4>
                        <p className="mb-2 text-label text-muted-foreground">
                          {t(($) => $.feedback_board.verify_hint)}
                        </p>
                        <div className="mb-2 flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            disabled={transitionMutation.isPending}
                            onClick={() => setVerifyPassConfirmOpen(true)}
                          >
                            {t(($) => $.feedback_board.pass)}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={transitionMutation.isPending || !verifyNote.trim()}
                            onClick={() =>
                              transitionMutation.mutate({
                                action: "verify_reject",
                                note: verifyNote.trim(),
                              })
                            }
                          >
                            {t(($) => $.feedback_board.unresolved)}
                          </Button>
                        </div>
                        <FeedbackRichTextField
                          id="feedback-verify-note"
                          value={verifyNote}
                          onChange={setVerifyNote}
                          placeholder={t(($) => $.feedback_ui.detail.verify_note_placeholder)}
                          rows={3}
                          aria-label={t(($) => $.feedback_ui.detail.verify_note_label)}
                        />
                      </div>
                    ) : null}
                    <FeedbackCommentThread
                      comments={commentsQuery.data ?? []}
                      reporterUserId={detail.reporter.id}
                    />
                  </section>
                ) : null}

                {tab === "activity" ? (
                  <section aria-label={t(($) => $.feedback_ui.detail.tab_activity)}>
                    <FeedbackEventTimeline events={detail.events} typeKey={detail.type_key} sceneLabel={sceneLabel} />
                  </section>
                ) : null}
              </div>

              {/* Keep the composer mounted across tabs: uploaded images live
                  in its draft, and switching to another tab must not discard
                  them. `hidden` also keeps it out of the accessibility tree. */}
              <div hidden={tab !== "comments"}>
                <FeedbackCommentComposer
                  key={refId ?? ""}
                  value={comment}
                  onChange={setComment}
                  pending={commentMutation.isPending}
                  onSubmit={(content, attachmentIds) =>
                    commentMutation
                      .mutateAsync({ content, attachmentIds })
                      .then(() => undefined)
                  }
                />
              </div>
            </div>
          </>
        )}
      </DialogContent>
      {detail ? (
        <>
          <FeedbackVerifyPassConfirmDialog
            target={{ display_id: detail.display_id, type_key: detail.type_key }}
            open={verifyPassConfirmOpen}
            onOpenChange={setVerifyPassConfirmOpen}
            onConfirm={() => transitionMutation.mutate({ action: "verify_pass" })}
            pending={transitionMutation.isPending}
          />
          <FeedbackDeclineConfirmDialog
            target={{ display_id: detail.display_id, type_key: detail.type_key }}
            open={declineConfirmOpen}
            onOpenChange={setDeclineConfirmOpen}
            onConfirm={(note) => transitionMutation.mutate({ action: "decline", ...(note ? { note } : {}) })}
            pending={transitionMutation.isPending}
          />
        </>
      ) : null}
    </Dialog>
  );
}

