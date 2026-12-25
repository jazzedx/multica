"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { isImeComposing } from "@multica/core/utils";
import {
  experienceFeedbackKeys,
  refreshExperienceFeedback,
} from "@multica/core/experience-feedback/queries";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import { toast } from "sonner";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useT } from "../i18n";
import { FeedbackStatusBadge } from "./feedback-status-badge";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import { FeedbackSceneSelect } from "./feedback-scene-select";
import { FeedbackTypePicker } from "./feedback-type-picker";
import { FeedbackRichEditorField } from "./feedback-rich-editor-field";
import {
  FeedbackAttachmentField,
  type FeedbackAttachmentDraft,
} from "./feedback-attachment-field";

/**
 * The new-feedback dialog, laid out as a form: a full-width titled dialog,
 * a two-column property row (type, scene) above a full-width rich text
 * body, and a pinned footer that says what is still missing.
 */
export function FeedbackCreateDialog({
  open,
  onOpenChange,
  workspaceId,
  initial,
  onExisting,
  keepsDraftOnExisting = false,
  onOpenChangeComplete,
}: {
  open: boolean;
  onExisting: (ref: string) => void;
  /**
   * The host keeps this dialog mounted while the existing item is shown, so
   * viewing a similar feedback can keep the draft for a later reopen. Without
   * it the draft is lost on close, and the user confirms that first.
   */
  keepsDraftOnExisting?: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called when the open or close animation ends (the modal registry unmounts on close). */
  onOpenChangeComplete?: (open: boolean) => void;
  workspaceId: string;
  /** Prefill when the dialog is opened to edit an existing feedback. */
  initial?: Pick<ExperienceFeedbackListItem, "type_key" | "scene_key"> | null;
}) {
  const { t } = useT("issues");
  const queryClient = useQueryClient();
  const { groups: sceneGroups, defaultSceneKey } = useFeedbackSceneCatalog();
  const [typeKey, setTypeKey] = useState("problem");
  const [sceneKey, setSceneKey] = useState(defaultSceneKey);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<FeedbackAttachmentDraft[]>([]);
  const [attachmentEpoch, setAttachmentEpoch] = useState(0);
  const submittedRef = useRef(false);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const uploadingAttachments = attachments.some((item) => item.status === "uploading");
  // The "still missing" hint only speaks up once the user tried to submit;
  // before that the disabled button is the only signal.
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  // The similar item whose "View existing" (feedback_matches.open) was
  // clicked once on a draft that closing would lose; the second click confirms.
  const [discardArmed, setDiscardArmed] = useState<string | null>(null);
  const hasDraft = body.trim() !== "" || attachments.length > 0;
  const term = title.trim();
  const debounced = useDebouncedValue(term, 300);
  const checking = open && term.length >= 2 && term === debounced;
  const similar = useQuery({
    queryKey: [...experienceFeedbackKeys.all(workspaceId), "similar", debounced, sceneKey],
    queryFn: () => api.similarExperienceFeedback(workspaceId, debounced, sceneKey),
    enabled: checking,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const matches = checking && !similar.isFetching && !similar.isError ? similar.data ?? [] : [];

  // Type and scene belong to the draft like title and body: a reopen keeps
  // them, and only a prefill or a successful submit replaces them.
  const hasInitial = !!initial;
  const initialType = initial?.type_key;
  const initialScene = initial?.scene_key;
  useEffect(() => {
    if (!open) return;
    if (hasInitial) {
      setTypeKey(initialType ?? "problem");
      setSceneKey(initialScene ?? defaultSceneKey);
    } else {
      setSceneKey((prev) => prev || defaultSceneKey);
    }
    setSubmitAttempted(false);
  }, [open, defaultSceneKey, hasInitial, initialType, initialScene]);

  // Closing the dialog abandons every upload that was never bound to a
  // feedback item. Successful submission clears attachments itself and sets
  // submittedRef first, so bound files are kept.
  const handleOpenChange = (next: boolean) => {
    setDiscardArmed(null);
    if (!next) {
      if (!submittedRef.current) {
        for (const item of attachmentsRef.current) {
          if (item.status === "done" && item.id) {
            void api.deleteAttachment(item.id, { workspaceId }).catch(() => {});
          }
        }
      }
      submittedRef.current = false;
      setAttachments([]);
      setAttachmentEpoch((n) => n + 1);
    }
    onOpenChange(next);
  };

  // Leaving the page with the dialog open abandons the draft the same way,
  // unless a submit is binding those attachments right now.
  const pendingRef = useRef(false);
  useEffect(
    () => () => {
      if (submittedRef.current || pendingRef.current) return;
      for (const item of attachmentsRef.current) {
        if (item.status === "done" && item.id) {
          void api.deleteAttachment(item.id, { workspaceId }).catch(() => {});
        }
      }
    },
    // Runs on unmount only; the refs hold the latest draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // A reply can be lost after the write commits. Keep the key with this
  // draft until the submitted content changes or the server confirms it.
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const createMutation = useMutation({
    mutationFn: async (attachmentIds: string[]) => {
      const draft = {
        type_key: typeKey,
        title: term,
        body: body.trim(),
        scene_key: sceneKey,
        ...(attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
      };
      const fingerprint = JSON.stringify([workspaceId, draft]);
      if (attempt.current?.fingerprint !== fingerprint) {
        const key = globalThis.crypto?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        attempt.current = { fingerprint, key };
      }
      const saved = await api.createExperienceFeedback(workspaceId, draft, attempt.current.key);
      if (!saved) throw new Error("Invalid feedback response");
    },
    onSuccess: async () => {
      attempt.current = null;
      submittedRef.current = true;
      setAttachments([]);
      await refreshExperienceFeedback(queryClient, workspaceId);
      toast.success(t(($) => $.feedback_ui.toast.submitted));
      handleOpenChange(false);
      setTitle("");
      setBody("");
      setTypeKey("problem");
      setSceneKey(defaultSceneKey);
    },
    onError: () => toast.error(t(($) => $.feedback_ui.toast.submit_failed)),
  });

  pendingRef.current = createMutation.isPending;

  const missing = [
    !title.trim() ? t(($) => $.feedback_board.title) : null,
    !sceneKey ? t(($) => $.feedback_ui.create.missing_scene) : null,
  ].filter(Boolean) as string[];

  const submit = () => {
    setSubmitAttempted(true);
    if (createMutation.isPending || uploadingAttachments) return;
    // A disabled submit would never explain itself; keep it enabled and,
    // on a gap, say what is missing and put the cursor there.
    if (missing.length > 0) {
      if (!title.trim()) titleRef.current?.focus();
      return;
    }
    const attachmentIds = attachmentsRef.current
      .filter((item) => item.status === "done" && item.id)
      .map((item) => item.id as string);
    createMutation.mutate(attachmentIds);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Esc and the close button must not abandon the draft while it is
        // being submitted: the cleanup would delete the attachments the
        // in-flight request is binding to the new feedback.
        if (!next && createMutation.isPending) return;
        handleOpenChange(next);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent className="flex max-h-[min(92%,50rem)] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b border-border px-5 pb-3 pt-4">
          <DialogTitle>{t(($) => $.feedback_board.new)}</DialogTitle>
          <p className="mt-1 text-caption text-muted-foreground">
            {t(($) => $.feedback_board.scope)}
          </p>
        </DialogHeader>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {/* The type picker takes the whole row: its three cards need ~200px
              each for the one-line hint, which half a row never gave them. */}
          <div className="grid gap-1.5">
            <Label htmlFor="feedback-type" className="text-label">
              {t(($) => $.feedback_board.type)} <span className="text-destructive">*</span>
            </Label>
            <FeedbackTypePicker id="feedback-type" value={typeKey} onValueChange={setTypeKey} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="feedback-scene" className="text-label">
              {t(($) => $.feedback_board.scene)} <span className="text-destructive">*</span>
            </Label>
            <FeedbackSceneSelect
              id="feedback-scene"
              groups={sceneGroups}
              value={sceneKey}
              onValueChange={setSceneKey}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="feedback-title" className="text-label">
              {t(($) => $.feedback_board.title)} <span className="text-destructive">*</span>
            </Label>
            <Input
              ref={titleRef}
              id="feedback-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={500}
              placeholder={t(($) => $.feedback_ui.create.title_placeholder)}
              autoComplete="off"
              className="h-9"
            />
            {checking && similar.isError && (
              <p role="status" className="text-caption text-muted-foreground">
                {t(($) => $.feedback_matches.failed)}
              </p>
            )}
            {matches.length > 0 && (
              <div aria-live="polite" className="space-y-1 rounded-lg border bg-muted/30 p-2">
                <p className="text-caption text-muted-foreground">{t(($) => $.feedback_matches.hint)}</p>
                {matches.map((match) => (
                  <div key={match.display_id} className="flex min-w-0 items-center gap-2 text-caption">
                    <span className="shrink-0 font-mono text-muted-foreground">{match.display_id}</span>
                    <span className="min-w-0 flex-1 truncate" title={match.title}>{match.title}</span>
                    <FeedbackStatusBadge status={match.status} typeKey={match.type_key} />
                    <Button size="sm" variant="ghost" disabled={createMutation.isPending} onClick={() => {
                      if (hasDraft && keepsDraftOnExisting) {
                        // Leave without discarding: the draft and its
                        // uploads are still here when the dialog reopens.
                        setDiscardArmed(null);
                        // An upload still in flight finishes after its field
                        // unmounts and is discarded there; drop its row too.
                        setAttachments((prev) => prev.filter((item) => item.status !== "uploading"));
                        onOpenChange(false);
                        onExisting(match.display_id);
                        return;
                      }
                      if (hasDraft && discardArmed !== match.display_id) {
                        setDiscardArmed(match.display_id);
                        return;
                      }
                      handleOpenChange(false);
                      onExisting(match.display_id);
                    }}>
                      {discardArmed === match.display_id
                        ? t(($) => $.feedback_matches.discard_and_open)
                        : t(($) => $.feedback_matches.open)}
                    </Button>
                  </div>
                ))}
                {discardArmed ? (
                  <p role="alert" className="text-caption text-destructive">
                    {t(($) => $.feedback_matches.discard_hint)}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="feedback-body" className="text-label">{t(($) => $.feedback_board.body)}</Label>
            <FeedbackRichEditorField
              id="feedback-body"
              value={body}
              onChange={setBody}
              placeholder={t(($) => $.feedback_ui.create.body_placeholder)}
              ariaLabel={t(($) => $.feedback_board.body)}
              className="min-h-40"
            />
          </div>

          <FeedbackAttachmentField
            key={attachmentEpoch}
            workspaceId={workspaceId}
            value={attachments}
            onChange={setAttachments}
            disabled={createMutation.isPending}
          />
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-5 py-3">
          <p className="text-caption text-muted-foreground">
            {uploadingAttachments
              ? t(($) => $.feedback_board.attachment_uploading_hint)
              : submitAttempted && missing.length > 0
                ? t(($) => $.feedback_ui.create.missing, {
                    fields: missing.join(t(($) => $.feedback_ui.create.list_separator)),
                  })
                : t(($) => $.feedback_ui.create.footer_hint)}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={createMutation.isPending}
            >
              {t(($) => $.feedback_board.cancel)}
            </Button>
            <Button
              type="button"
              disabled={createMutation.isPending || uploadingAttachments}
              onClick={submit}
            >
              {createMutation.isPending
                ? t(($) => $.feedback_ui.create.submitting)
                : matches.length
                  ? t(($) => $.feedback_matches.submit)
                  : t(($) => $.feedback_ui.create.submit)}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
