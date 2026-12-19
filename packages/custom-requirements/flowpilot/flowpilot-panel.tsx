"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { FLOWPILOT_COPY } from "./copy";
import {
  FLOWPILOT_SNAPSHOT_PATH,
  FLOWPILOT_SYNC_PATH,
  flowpilotQueryKey,
  guardrailLabelKeys,
  needsSync,
  parseFlowpilotSnapshot,
  parseFlowpilotSyncResult,
  type FlowpilotSnapshot,
} from "./model";

const EMPTY_SNAPSHOT: FlowpilotSnapshot = {
  active: false,
  issueId: "",
  status: "",
  labels: {
    needs_ui: false,
    needs_db_migration: false,
    biz_approved: false,
    need_human_help: false,
  },
  breaker: { returns: 0, limit: 3, remaining: 3, tripped: false },
  acceptancePack: null,
  batch: null,
  wakeups: [],
};

async function fetchFlowpilotSnapshot(issueId: string): Promise<FlowpilotSnapshot> {
  const raw = await api.request(FLOWPILOT_SNAPSHOT_PATH(issueId));
  const parsed = parseFlowpilotSnapshot(raw);
  if (!parsed) throw new Error(FLOWPILOT_COPY.invalidResponse);
  return parsed;
}

async function syncFlowpilotIssue(issueId: string) {
  const raw = await api.request(FLOWPILOT_SYNC_PATH(issueId), { method: "POST" });
  const parsed = parseFlowpilotSyncResult(raw);
  if (!parsed) throw new Error(FLOWPILOT_COPY.invalidResponse);
  return parsed;
}

/**
 * v1.1 pipeline guardrails on the issue page: label flags, the return
 * circuit breaker, the QA acceptance pack, the Milestone batch verdict and the
 * wakeup rule states, with a sync action that reconciles missing rules. It
 * renders nothing outside the v1.1 eight-column workflow.
 */
export function FlowpilotPanel({ issueId }: { issueId: string }) {
  const wsId = useWorkspaceId();
  const queryClient = useQueryClient();
  const queryKey = flowpilotQueryKey(wsId, issueId);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const snapshotQuery = useQuery({
    queryKey,
    queryFn: () => fetchFlowpilotSnapshot(issueId),
  });

  const syncMutation = useMutation({
    mutationFn: () => syncFlowpilotIssue(issueId),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result.snapshot);
      setSyncError(null);
      setSyncMessage(
        FLOWPILOT_COPY.syncResult(result.created.length, result.attachedLabel),
      );
      if (result.errors.length > 0) {
        setSyncError(`${FLOWPILOT_COPY.syncErrors}：${result.errors.join("；")}`);
      }
    },
    onError: (err) => {
      setSyncMessage(null);
      setSyncError(err instanceof Error ? err.message : String(err));
    },
  });

  const snapshot = snapshotQuery.data ?? EMPTY_SNAPSHOT;
  const labels = useMemo(() => guardrailLabelKeys(snapshot.labels), [snapshot.labels]);
  const canSync = needsSync(snapshot);

  if (!snapshot.active) return null;

  const pack = snapshot.acceptancePack;
  const batch = snapshot.batch;

  return (
    <Card size="sm" className="mb-3 shadow-none">
      <CardHeader>
        <CardTitle>{FLOWPILOT_COPY.title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {labels.length > 0 ? (
            <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.labelsTitle}</span>
          ) : null}
          {labels.map((key) => (
            <Badge key={key} variant={key === "need_human_help" ? "destructive" : "outline"}>
              {`${FLOWPILOT_COPY.labels[key]}（${FLOWPILOT_COPY.labelNames[key]}）`}
            </Badge>
          ))}
          {snapshot.labels.milestone ? (
            <Badge variant="secondary">{FLOWPILOT_COPY.milestone(snapshot.labels.milestone)}</Badge>
          ) : null}
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.breakerTitle}</span>
            <Badge variant={snapshot.breaker.tripped ? "destructive" : "outline"}>
              {FLOWPILOT_COPY.breakerCount(snapshot.breaker.returns, snapshot.breaker.limit)}
            </Badge>
            <span className="text-caption text-muted-foreground">
              {snapshot.breaker.tripped
                ? FLOWPILOT_COPY.breakerTripped
                : FLOWPILOT_COPY.breakerOk(snapshot.breaker.remaining)}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.acceptanceTitle}</span>
            {pack ? (
              <Badge variant={pack.complete ? "default" : "outline"}>
                {pack.complete ? FLOWPILOT_COPY.acceptanceComplete : FLOWPILOT_COPY.acceptanceIncomplete}
              </Badge>
            ) : (
              <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.acceptanceMissing}</span>
            )}
          </div>
          {pack ? (
            <div className="flex flex-col gap-1 text-body">
              {pack.requirement ? (
                <span>{`${FLOWPILOT_COPY.requirement}：${pack.requirement}`}</span>
              ) : null}
              {pack.branch ? <span>{`${FLOWPILOT_COPY.branch}：${pack.branch}`}</span> : null}
              {pack.previewUrl ? (
                <span>
                  {`${FLOWPILOT_COPY.previewUrl}：`}
                  <a
                    className="text-primary underline underline-offset-2"
                    href={pack.previewUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {pack.previewUrl}
                  </a>
                </span>
              ) : null}
              {pack.summary ? <span>{`${FLOWPILOT_COPY.summary}：${pack.summary}`}</span> : null}
              {pack.evidence.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.evidenceTitle}</span>
                  {pack.evidence.map((item, index) => (
                    <div key={index} className="flex items-start gap-2">
                      <Badge variant={item.checked ? "secondary" : "outline"}>
                        {item.checked ? FLOWPILOT_COPY.evidenceChecked : FLOWPILOT_COPY.evidenceUnchecked}
                      </Badge>
                      <span>{item.text}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {pack.guide ? <span>{`${FLOWPILOT_COPY.guide}：${pack.guide}`}</span> : null}
            </div>
          ) : null}
        </div>

        {batch ? (
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.batchTitle}</span>
              <Badge variant={batch.state === "waiting" ? "outline" : "default"}>
                {FLOWPILOT_COPY.batchStates[batch.state]}
              </Badge>
              <span className="text-caption text-muted-foreground">
                {FLOWPILOT_COPY.batchProgress(batch.ready, batch.total)}
              </span>
            </div>
            {batch.waiting.length > 0 ? (
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.batchWaitingTitle}</span>
                {batch.waiting.map((issue) => (
                  <span key={issue.id} className="text-body">
                    {`${issue.identifier} ${issue.title}（${issue.status}）`}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <span className="text-caption text-muted-foreground">{FLOWPILOT_COPY.wakeupsTitle}</span>
          {snapshot.wakeups.map((wakeup) => (
            <div key={wakeup.key} className="flex flex-wrap items-center gap-2">
              <Badge variant={wakeup.status === "active" ? "secondary" : "outline"}>
                {FLOWPILOT_COPY.wakeupStatuses[wakeup.status]}
              </Badge>
              <span className="text-body">{`${wakeup.agent}：${wakeup.purpose}`}</span>
            </div>
          ))}
          {snapshotQuery.isError ? (
            <p className="text-caption text-destructive">
              {snapshotQuery.error instanceof Error
                ? snapshotQuery.error.message
                : String(snapshotQuery.error)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!canSync || syncMutation.isPending}
              onClick={() => void syncMutation.mutate()}
            >
              {syncMutation.isPending ? FLOWPILOT_COPY.syncing : FLOWPILOT_COPY.sync}
            </Button>
            {syncMessage ? (
              <span className="text-caption text-muted-foreground">{syncMessage}</span>
            ) : null}
          </div>
          {syncError ? <p className="text-caption text-destructive">{syncError}</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}
