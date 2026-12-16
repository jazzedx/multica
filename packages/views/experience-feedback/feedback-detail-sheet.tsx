"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import {
  experienceFeedbackCommentsOptions,
  experienceFeedbackDetailOptions,
  experienceFeedbackKeys,
} from "@multica/core/experience-feedback/queries";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import { Sheet, SheetContent } from "@multica/ui/components/ui/sheet";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { X } from "@multica/ui/icons";
import { toast } from "sonner";
import { FeedbackTypeTag } from "./feedback-type-tag";
import { FeedbackStatusBadge } from "./feedback-status-badge";
import { FeedbackEventTimeline } from "./feedback-event-timeline";
import { FeedbackCommentThread } from "./feedback-comment-thread";
import { FeedbackCommentComposer } from "./feedback-comment-composer";
import { FeedbackAcceptAssign } from "./feedback-accept-assign";
import { FeedbackVerifyPassConfirmDialog } from "./feedback-verify-pass-confirm";

const SECTION_TITLE = "mb-2.5 text-label font-semibold text-muted-foreground";

export function FeedbackDetailSheet({
  workspaceId,
  refId,
  onClose,
}: {
  workspaceId: string;
  refId: string | null;
  onClose: () => void;
}) {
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
  const [comment, setComment] = useState("");
  const [verifyNote, setVerifyNote] = useState("");
  const [verifyPassConfirmOpen, setVerifyPassConfirmOpen] = useState(false);

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: experienceFeedbackKeys.all(workspaceId) });
  };

  const transitionMutation = useMutation({
    mutationFn: (body: {
      action: string;
      note?: string;
      handler_type?: string;
      handler_id?: string;
      issue_id?: string;
    }) => api.transitionExperienceFeedback(workspaceId, refId!, body),
    onSuccess: async () => {
      await invalidateAll();
      await detailQuery.refetch();
      toast.success("流程状态已更新");
      setVerifyPassConfirmOpen(false);
    },
    onError: () => toast.error("操作失败"),
  });

  const commentMutation = useMutation({
    mutationFn: () => api.createExperienceFeedbackComment(workspaceId, refId!, comment.trim()),
    onSuccess: async () => {
      setComment("");
      await commentsQuery.refetch();
      toast.success("评论已发送");
    },
    onError: () => toast.error("评论失败"),
  });

  const { labelFor: sceneLabel, sceneLineFor } = useFeedbackSceneCatalog();
  const detail = detailQuery.data;
  const showOps =
    detail &&
    ((detail.status === "pending" && detail.permissions.can_accept) ||
      (detail.status === "accepted" && detail.permissions.can_accept) ||
      detail.status === "in_progress");

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="flex flex-col gap-0 overflow-hidden p-0 data-[side=right]:w-[40vw] data-[side=right]:max-w-[40vw] data-[side=right]:sm:max-w-[40vw]"
      >
        {detailQuery.isLoading || !detail ? (
          <div className="p-6 text-caption text-muted-foreground">加载中…</div>
        ) : (
          <>
            <header className="shrink-0 rounded-bl-page border-b border-border bg-surface px-5 py-4">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="mb-1.5 font-mono text-[11px] text-faint-foreground">{detail.display_id}</p>
                  <h2 className="text-title-sm font-semibold tracking-tight">{detail.title}</h2>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <FeedbackStatusBadge status={detail.status} typeKey={detail.type_key} />
                    <FeedbackTypeTag typeKey={detail.type_key} />
                    <span className="text-caption text-muted-foreground" title={sceneLineFor(detail.scene_key)}>
                      {sceneLabel(detail.scene_key)}
                    </span>
                  </div>
                </div>
                <IconButton label="关闭" onClick={onClose} className="shrink-0">
                  <X className="size-4" />
                </IconButton>
              </div>
            </header>

            {showOps ? (
              <section className="shrink-0 border-b border-border bg-page-canvas px-[18px] py-3">
                <h3 className={SECTION_TITLE}>处理操作</h3>
                <div className="flex flex-wrap gap-1.5">
                  {detail.permissions.can_accept && detail.status === "pending" ? (
                    <Button
                      size="sm"
                      className="h-7"
                      disabled={transitionMutation.isPending}
                      onClick={() => transitionMutation.mutate({ action: "accept" })}
                    >
                      接纳
                    </Button>
                  ) : null}
                  {detail.permissions.can_accept &&
                  (detail.status === "accepted" || detail.status === "in_progress") ? (
                    <FeedbackAcceptAssign
                      disabled={transitionMutation.isPending}
                      onAssign={({ type, id }) =>
                        transitionMutation.mutate({
                          action: "set_handler",
                          handler_type: type,
                          handler_id: id,
                        })
                      }
                    />
                  ) : null}
                  {detail.status === "pending" && detail.permissions.can_accept ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7"
                      disabled={transitionMutation.isPending}
                      onClick={() => transitionMutation.mutate({ action: "decline" })}
                    >
                      未接纳
                    </Button>
                  ) : null}
                  {detail.status === "accepted" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7"
                      disabled={transitionMutation.isPending}
                      onClick={() => transitionMutation.mutate({ action: "start_progress" })}
                    >
                      开始处理
                    </Button>
                  ) : null}
                  {detail.status === "in_progress" && detail.permissions.can_accept ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7"
                      disabled={transitionMutation.isPending}
                      onClick={() => transitionMutation.mutate({ action: "request_verification" })}
                    >
                      提请验证
                    </Button>
                  ) : null}
                </div>
              </section>
            ) : null}

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <h3 className={SECTION_TITLE}>流程状态与流转</h3>
                <FeedbackEventTimeline events={detail.events} typeKey={detail.type_key} />

                {detail.status === "awaiting_verification" && detail.permissions.can_verify ? (
                  <div className="mt-4 rounded-lg border border-border bg-surface p-3.5">
                    <h4 className="mb-2 text-body-sm font-semibold">修复已部署，请你验证</h4>
                    <p className="mb-2.5 text-body-sm text-muted-foreground">
                      验证通过 → 已关闭（说明可选）；仍未解决须说明或附图（与评论同款）→ 回到进行中。
                    </p>
                    <div className="mb-2.5 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={transitionMutation.isPending}
                        onClick={() => setVerifyPassConfirmOpen(true)}
                      >
                        通过
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={transitionMutation.isPending || !verifyNote.trim()}
                        onClick={() =>
                          transitionMutation.mutate({ action: "verify_reject", note: verifyNote.trim() })
                        }
                      >
                        仍未解决
                      </Button>
                    </div>
                    <Textarea
                      value={verifyNote}
                      onChange={(e) => setVerifyNote(e.target.value)}
                      rows={3}
                      placeholder="打回时必填：文字说明和/或图片…"
                      aria-label="验证打回说明"
                      className="rounded-lg"
                    />
                  </div>
                ) : null}

                <section className="mt-5 border-t border-border pt-4" aria-label="评论">
                  <h3 className={SECTION_TITLE}>评论</h3>
                  <FeedbackCommentThread
                    comments={commentsQuery.data ?? []}
                    reporterUserId={detail.reporter.id}
                  />
                </section>
              </div>

              <FeedbackCommentComposer
                value={comment}
                onChange={setComment}
                pending={commentMutation.isPending}
                onSubmit={() => commentMutation.mutate()}
              />
            </div>
          </>
        )}
      </SheetContent>
      {detail ? (
        <FeedbackVerifyPassConfirmDialog
          target={{ display_id: detail.display_id, type_key: detail.type_key }}
          open={verifyPassConfirmOpen}
          onOpenChange={setVerifyPassConfirmOpen}
          onConfirm={() => transitionMutation.mutate({ action: "verify_pass" })}
          pending={transitionMutation.isPending}
        />
      ) : null}
    </Sheet>
  );
}