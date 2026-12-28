"use client";

import { useQuery } from "@tanstack/react-query";
import { experienceFeedbackLinkedIssueOptions } from "@multica/core/experience-feedback/queries";
import type { Label } from "@multica/core/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useLocale, useT } from "../i18n";
import { ReadonlyContent } from "../editor";
import { RelativeTime } from "../common/relative-time";
import { LabelChip } from "../labels/label-chip";
import { useStatusLabel } from "../issues/utils/status-label";
import { priorityLabel } from "../issues/utils/priority-label";
import { formatActivity } from "../issues/components/activity-text";
import { AttachmentList } from "../issues/components/comment-card";
import type { ExperienceFeedbackLinkedIssueActivity } from "@multica/core/experience-feedback/types";

/**
 * Read-only view of a task linked from another workspace (VTX-452). The task
 * lives in the hub workspace; the viewer stays where they are and gets no
 * edit, status, comment or assign action here.
 */
export function FeedbackLinkedIssueDialog({
  wsId,
  refId,
  issueId,
  identifier,
  open,
  onOpenChange,
}: {
  wsId: string;
  refId: string;
  issueId: string;
  identifier: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT("issues");
  const locale = useLocale();
  const statusLabel = useStatusLabel(wsId);
  const query = useQuery({
    ...experienceFeedbackLinkedIssueOptions(wsId, refId, issueId),
    enabled: open && !!wsId && !!refId && !!issueId,
  });
  const detail = query.data ?? null;
  const status = detail?.status ?? "";
  const statusText = detail?.status_name || (status ? statusLabel(status) : "");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-micro text-muted-foreground">
              {detail?.identifier || identifier}
            </span>
            <span className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 text-caption font-medium text-muted-foreground">
              {t(($) => $.feedback_links.read_only_badge)}
            </span>
          </div>
          <DialogTitle className="pr-8 text-title-sm font-medium tracking-tight">
            {detail?.title || identifier}
          </DialogTitle>
          <DialogDescription className="text-caption">
            {t(($) => $.feedback_links.read_only_hint)}
          </DialogDescription>
        </DialogHeader>

        {query.isLoading ? (
          <p className="py-6 text-center text-body text-muted-foreground">
            {t(($) => $.feedback_links.loading)}
          </p>
        ) : query.isError || !detail ? (
          <p className="py-6 text-center text-body text-muted-foreground">
            {t(($) => $.feedback_links.load_failed)}
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-caption">
              <Field label={t(($) => $.feedback_links.field_status)}>
                <span
                  className={cn(
                    "inline-flex rounded-md px-1.5 py-0.5 font-medium",
                    detail.status_category === "in_progress"
                      ? "bg-info/15 text-info"
                      : detail.status_category === "done"
                        ? "bg-success/15 text-success"
                        : "bg-muted text-muted-foreground",
                  )}
                >
                  {statusText}
                </span>
              </Field>
              <Field label={t(($) => $.feedback_links.field_priority)}>
                {detail.priority ? priorityLabel(detail.priority, t) : "—"}
              </Field>
              <Field label={t(($) => $.feedback_links.field_assignee)}>
                {detail.assignee_name?.trim() || t(($) => $.feedback_links.unassigned)}
              </Field>
              <Field label={t(($) => $.feedback_links.field_creator)}>
                {detail.creator_name?.trim() || "—"}
              </Field>
              <Field label={t(($) => $.feedback_links.field_created)}>
                <RelativeTime value={detail.created_at} />
              </Field>
              <Field label={t(($) => $.feedback_links.field_updated)}>
                <RelativeTime value={detail.updated_at} />
              </Field>
              {detail.start_date ? (
                <Field label={t(($) => $.feedback_links.field_start_date)}>{detail.start_date}</Field>
              ) : null}
              {detail.due_date ? (
                <Field label={t(($) => $.feedback_links.field_due_date)}>{detail.due_date}</Field>
              ) : null}
            </dl>
            {detail.labels.length > 0 ? (
              <div className="flex flex-col gap-1">
                <span className="text-label font-medium text-muted-foreground">
                  {t(($) => $.feedback_links.field_labels)}
                </span>
                <div className="flex flex-wrap gap-1">
                  {detail.labels.map((label) => (
                    <LabelChip
                      key={label.id || label.name}
                      label={
                        {
                          id: label.id,
                          workspace_id: "",
                          name: label.name,
                          color: label.color,
                          created_at: "",
                          updated_at: "",
                        } as Label
                      }
                    />
                  ))}
                </div>
              </div>
            ) : null}
            <div className="min-w-0">
              <span className="mb-1 block text-label font-medium text-muted-foreground">
                {t(($) => $.feedback_links.field_description)}
              </span>
              {detail.description.trim() ? (
                <ReadonlyContent
                  content={detail.description}
                  attachments={detail.attachments}
                  className="text-body"
                />
              ) : (
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.feedback_links.description_empty)}
                </p>
              )}
            </div>
            <LinkedIssueActivity
              entries={detail.activity}
              actorNames={detail.actor_names}
              resolveStatusLabel={(key) => detail.status_names[key] || statusLabel(key)}
              locale={locale}
            />
          </div>
        )}

        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {t(($) => $.feedback_links.close)}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-label text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-body">{children}</dd>
    </div>
  );
}

function LinkedIssueActivity({
  entries,
  actorNames,
  resolveStatusLabel,
  locale,
}: {
  entries: ExperienceFeedbackLinkedIssueActivity[];
  actorNames: Record<string, string>;
  resolveStatusLabel: (key: string) => string;
  locale: string;
}) {
  const { t } = useT("issues");
  const resolveActorName = (type: string, id: string) => actorNames[`${type}:${id}`] || "";
  return (
    <div className="min-w-0">
      <span className="mb-2 block text-label font-medium text-muted-foreground">
        {t(($) => $.feedback_links.field_activity)}
      </span>
      {entries.length === 0 ? (
        <p className="text-caption text-muted-foreground">
          {t(($) => $.feedback_links.activity_empty)}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {entries.map((entry) => {
            const actorName = entry.actor_name || actorNames[`${entry.actor_type}:${entry.actor_id}`] || "";
            const time = <RelativeTime value={entry.created_at} className="ml-auto shrink-0 text-caption text-muted-foreground" />;
            if (entry.type === "comment") {
              if (!entry.content?.trim()) return null;
              return (
                <li key={entry.id} className="min-w-0 rounded-lg border border-border p-3">
                  <div className="mb-1.5 flex items-center gap-2 text-caption">
                    {actorName ? <span className="font-medium text-foreground">{actorName}</span> : null}
                    {time}
                  </div>
                  <ReadonlyContent
                    content={entry.content}
                    attachments={entry.attachments}
                    className="text-body"
                  />
                  <AttachmentList
                    attachments={entry.attachments}
                    content={entry.content}
                    className="mt-1.5"
                  />
                </li>
              );
            }
            const text = formatActivity(entry, t, locale, resolveActorName, resolveStatusLabel);
            return (
              <li key={entry.id} className="flex min-w-0 items-baseline gap-2 text-caption text-muted-foreground">
                <span className="min-w-0 flex-1">
                  {actorName ? <span className="font-medium text-foreground">{actorName} </span> : null}
                  {text}
                </span>
                {time}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
