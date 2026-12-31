"use client";

import { useRef, useState } from "react";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { useCurrentWorkspace } from "@multica/core/paths";
import { issueReviewOptions } from "@multica/core/workbench";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { toast } from "sonner";
import { useRunT } from "./i18n";
import { denied } from "./queries";

type Props = {
  issueId: string;
  issueRevision: number;
  runId: string;
  revision: number;
  onReviewed: () => void;
};

export function DeliveryReview({ issueId, issueRevision, runId, revision, onReviewed }: Props) {
  const { t } = useRunT();
  const wsId = useCurrentWorkspace()?.id ?? "";
  const userId = useAuthStore((s) => s.user?.id) ?? "";
  const [note, setNote] = useState("");
  const busy = useRef(false);
  const update = useUpdateIssue();
  const preview = useQuery({
    ...issueReviewOptions(wsId, userId, issueId, issueRevision),
    enabled: !!wsId && !!userId && revision > 0,
    // Keep the exact preview the person is deciding on. A stale reply or
    // revision is rejected by the existing review transaction.
    refetchOnWindowFocus: false,
    refetchOnReconnect: "always",
  });
  const data = preview.data;
  const reason = note.trim();
  const disabled = !reason || update.isPending || preview.isFetching || preview.isPaused;
  function decide(decision: "approve" | "return") {
    const target = data?.[decision];
    if (!data || disabled || busy.current || !target || target.handoff || !onlineManager.isOnline()) return;
    busy.current = true;
    const review = {
      decision,
      note: reason,
      reply_id: data.reply?.id,
      reply_revision: data.reply?.revision,
      handoff: target.handoff,
      delivery_run_id: runId,
      delivery_revision: revision,
    };
    void update.mutateAsync({
      id: issueId,
      review,
      expected_revision: data.revision,
      status: target.status,
      stop_previous_assignee_runs: false,
      suppress_run: true,
    }).then(onReviewed, () => {
      toast.error(t(($) => $.reviewFailed));
      onReviewed();
    }).finally(() => { busy.current = false; });
  }
  if (preview.isPending) return <p role="status">{t(($) => $.loading)}</p>;
  if (denied(preview.error)) return <p role="status">{t(($) => $.denied)}</p>;
  if (data && data.revision !== issueRevision) return <p role="status">{t(($) => $.conflict)}</p>;
  if (preview.error || data?.approve?.status !== "done" || data.approve.handoff) {
    return <p role="status">{t(($) => $.reviewUnavailable)}</p>;
  }
  return (
    <fieldset className="min-w-0 space-y-2" disabled={update.isPending}>
      <legend className="font-medium">{t(($) => $.reviewTitle)} · {t(($) => $.version, { revision })}</legend>
      {data.reply && <p className="whitespace-pre-wrap break-words text-muted-foreground">{data.reply.excerpt}{data.reply.truncated && "…"}</p>}
      <label className="block space-y-1">
        <span>{t(($) => $.reviewReason)}</span>
        <Textarea required value={note} maxLength={1000} onChange={(event) => setNote(event.currentTarget.value)} />
      </label>
      <div role="group" aria-label={t(($) => $.reviewDecision)} className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="brand" disabled={disabled} onClick={() => decide("approve")}>
          {t(($) => $.reviewConfirm)}
        </Button>
        {data.return?.status === "in_progress" && !data.return.handoff && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => decide("return")}>
            {t(($) => $.reviewReturn)}
          </Button>
        )}
      </div>
    </fieldset>
  );
}
