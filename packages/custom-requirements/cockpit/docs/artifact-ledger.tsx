"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import type { AnalysisGateId } from "../../lifecycle";
import { AlertCircle, Check, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import type { InlineArtifactRef, InlineGateRecord } from "./inline-artifact-model";
import {
  WITHDRAWAL_WINDOW_MINUTES,
  buildSignoffEntries,
  buildVersionEntries,
  deriveWithdrawalWindow,
  type DocVersionLike,
} from "./ledger-model";

export interface ArtifactLedgerProps {
  wsId?: string;
  artifactRef: InlineArtifactRef;
  currentRevision: number;
  hasDoc: boolean;
  versions: readonly DocVersionLike[];
  versionsState: "no-doc" | "loading" | "error" | "ready";
  versionsErrorText: string;
  onRetryVersions: () => void;
  gateAvailable: boolean;
  gateStatus: "loading" | "error" | "forbidden" | "ready";
  gateErrorText: string;
  onRetryGate: () => void;
  approvedGates: readonly AnalysisGateId[];
  nextGate: AnalysisGateId | null;
  records: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  onJumpToVersion: (version: number) => void;
  onRestoreVersion: (version: number) => void;
  restoringVersion: number | null;
  restoreError: string | null;
  restoreNotice: string | null;
  now?: number;
}

export function ArtifactLedger({
  wsId,
  artifactRef,
  currentRevision,
  hasDoc,
  versions,
  versionsState,
  versionsErrorText,
  onRetryVersions,
  gateAvailable,
  gateStatus,
  gateErrorText,
  onRetryGate,
  approvedGates,
  nextGate,
  records,
  onJumpToVersion,
  onRestoreVersion,
  restoringVersion,
  restoreError,
  restoreNotice,
  now,
}: ArtifactLedgerProps) {
  const copy = DOCS_COPY.inlineArtifact;
  const membersQuery = useQuery({
    ...memberListOptions(wsId ?? ""),
    enabled: Boolean(wsId),
  });
  const agentsQuery = useQuery({
    ...agentListOptions(wsId ?? ""),
    enabled: Boolean(wsId),
  });
  const resolveAuthorName = useMemo(() => {
    const members = membersQuery.data ?? [];
    const agents = agentsQuery.data ?? [];
    return (type: string, id: string): string | null => {
      if (type === "agent") {
        return agents.find((agent) => agent.id === id)?.name ?? null;
      }
      if (type === "member") {
        const member = members.find(
          (candidate) =>
            candidate.id === id || (candidate as { user_id?: string }).user_id === id,
        );
        return member?.name ?? null;
      }
      return null;
    };
  }, [membersQuery.data, agentsQuery.data]);
  const versionEntries = useMemo(
    () =>
      buildVersionEntries({
        versions,
        currentRevision,
        docId: artifactRef.docId,
        records,
        resolveAuthorName,
      }),
    [versions, currentRevision, artifactRef.docId, records, resolveAuthorName],
  );
  const signoffEntries = useMemo(
    () =>
      buildSignoffEntries({
        records,
        approvedGates,
        nextGate,
        docId: artifactRef.docId,
      }),
    [records, approvedGates, nextGate, artifactRef.docId],
  );
  const withdrawal = useMemo(
    () =>
      deriveWithdrawalWindow({
        records,
        docId: artifactRef.docId,
        versions,
        ...(typeof now === "number" ? { now } : {}),
      }),
    [records, artifactRef.docId, versions, now],
  );
  const signedEntries = signoffEntries.filter((entry) => entry.state === "signed");
  const pendingEntry = signoffEntries.find((entry) => entry.state === "awaiting-human") ?? null;
  const restoring = restoringVersion !== null;

  const renderWithdrawal = () => {
    if (!hasDoc) {
      return (
        <p data-ledger-withdrawal-note className="text-caption text-muted-foreground">
          {copy.ledgerVersionsNoDoc}
        </p>
      );
    }
    if (withdrawal.state === "open" && withdrawal.gateCode && withdrawal.boundRevision !== null && withdrawal.targetVersion !== null) {
      return (
        <div className="grid gap-1.5">
          <p data-withdrawal-window="open" className="break-words text-caption text-foreground">
            {copy.ledgerWithdrawalOpen(
              withdrawal.gateCode,
              withdrawal.boundRevision,
              withdrawal.targetVersion,
              withdrawal.expiresAt ? withdrawal.expiresAt.slice(0, 16).replace("T", " ") : "",
              WITHDRAWAL_WINDOW_MINUTES,
            )}
          </p>
          <div>
            <Button
              type="button"
              size="xs"
              data-ledger-withdraw={withdrawal.targetVersion}
              disabled={restoring}
              onClick={() => onRestoreVersion(withdrawal.targetVersion as number)}
            >
              {restoringVersion === withdrawal.targetVersion ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {copy.ledgerWithdrawalAction(withdrawal.targetVersion)}
            </Button>
          </div>
        </div>
      );
    }
    if (withdrawal.gateId !== null) {
      const gateCode = withdrawal.gateCode ?? "";
      const bound = withdrawal.boundRevision;
      const note =
        bound === null
          ? copy.ledgerWithdrawalNoBinding
          : withdrawal.targetVersion === null
            ? copy.ledgerWithdrawalNoTarget(gateCode, bound)
            : copy.ledgerWithdrawalClosed(gateCode, bound, WITHDRAWAL_WINDOW_MINUTES);
      return (
        <p data-withdrawal-window="closed" className="break-words text-caption text-muted-foreground">
          {note}
        </p>
      );
    }
    return (
      <p data-withdrawal-window="idle" className="break-words text-caption text-muted-foreground">
        {copy.ledgerWithdrawalIdle}
      </p>
    );
  };

  return (
    <section
      aria-label={copy.ledgerTitle}
      data-artifact-ledger
      className="grid gap-2.5 rounded-lg border bg-background p-2.5"
    >
      <header className="grid gap-0.5">
        <p className="text-caption font-medium text-foreground">{copy.ledgerTitle}</p>
        <p className="break-words text-caption text-muted-foreground">{copy.ledgerImmutableHint}</p>
      </header>

      {restoreNotice ? (
        <p
          role="status"
          data-ledger-restore-notice
          className="break-words rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-caption text-foreground"
        >
          {restoreNotice}
        </p>
      ) : null}
      {restoreError ? (
        <p
          role="alert"
          data-ledger-restore-error
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{restoreError}</span>
        </p>
      ) : null}

      <section aria-label={copy.ledgerVersionsTitle} data-ledger-versions className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">{copy.ledgerVersionsTitle}</p>
        {versionsState === "no-doc" || !hasDoc ? (
          <p
            data-ledger-versions-empty="no-doc"
            className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground"
          >
            {copy.ledgerVersionsNoDoc}
          </p>
        ) : versionsState === "loading" ? (
          <p
            role="status"
            data-ledger-versions-state="loading"
            className="flex items-center gap-1.5 text-caption text-muted-foreground"
          >
            <LoaderCircle
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {copy.ledgerVersionsLoading}
          </p>
        ) : versionsState === "error" ? (
          <div
            role="alert"
            data-ledger-versions-state="error"
            className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
          >
            <p className="min-w-0 flex-1 break-words">
              {copy.ledgerVersionsFailed(versionsErrorText)}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-ledger-versions-retry
              onClick={onRetryVersions}
            >
              {copy.retry}
            </Button>
          </div>
        ) : versionEntries.length === 0 ? (
          <p
            data-ledger-versions-empty="empty"
            className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground"
          >
            {copy.ledgerVersionsEmpty}
          </p>
        ) : (
          <ul className="grid gap-1.5">
            {versionEntries.map((entry) => (
              <li
                key={entry.number}
                data-ledger-version={entry.number}
                data-ledger-version-current={entry.isCurrent ? "true" : "false"}
                className={cn(
                  "grid gap-1 rounded-md border p-2 text-caption",
                  entry.isCurrent ? "border-primary/30 bg-primary/5" : "bg-background",
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="shrink-0">
                    {copy.ledgerVersionNumber(entry.number)}
                  </Badge>
                  {entry.isCurrent ? (
                    <span data-ledger-version-current-badge className="text-foreground">
                      {copy.ledgerVersionCurrent}
                    </span>
                  ) : null}
                  <span className="text-muted-foreground">
                    {copy.ledgerVersionAction(entry.actionLabel)}
                  </span>
                  {entry.boundSignoffs.length > 0 ? (
                    <span data-ledger-version-signoff className="text-primary">
                      {copy.ledgerVersionBoundSignoff(
                        entry.boundSignoffs.map((signoff) => signoff.gateCode).join("、"),
                      )}
                    </span>
                  ) : null}
                </div>
                <p data-ledger-version-time className="text-muted-foreground">
                  {copy.ledgerVersionTime(entry.timeLabel)}
                </p>
                <p data-ledger-version-author className="break-words text-muted-foreground">
                  {copy.ledgerVersionAuthor(entry.authorLabel)}
                </p>
                <p data-ledger-version-summary className="break-words text-foreground">
                  {copy.ledgerVersionSummary(entry.summary)}
                </p>
                {entry.basis.length > 0 ? (
                  <ul data-ledger-version-basis className="grid gap-0.5 text-muted-foreground">
                    {entry.basis.map((basis) => (
                      <li key={basis} className="break-words">
                        {copy.ledgerVersionBasis(basis)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p data-ledger-version-basis-empty className="text-muted-foreground">
                    {copy.ledgerVersionBasisEmpty}
                  </p>
                )}
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-ledger-version-diff={entry.number}
                    onClick={() => onJumpToVersion(entry.number)}
                  >
                    {copy.ledgerVersionDiffAction(entry.number)}
                  </Button>
                  {!entry.isCurrent ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-ledger-version-restore={entry.number}
                      disabled={restoring}
                      onClick={() => onRestoreVersion(entry.number)}
                    >
                      {restoringVersion === entry.number ? (
                        <LoaderCircle
                          className="animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : null}
                      {restoringVersion === entry.number
                        ? copy.ledgerVersionRestoring(entry.number)
                        : copy.ledgerVersionRestoreAction(entry.number)}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={copy.ledgerWithdrawalTitle} data-ledger-withdrawal data-withdrawal-state={withdrawal.state} className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">{copy.ledgerWithdrawalTitle}</p>
        {renderWithdrawal()}
      </section>

      <section aria-label={copy.ledgerSignoffsTitle} data-ledger-signoffs className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">{copy.ledgerSignoffsTitle}</p>
        {!gateAvailable ? (
          <p
            data-ledger-signoff-empty="no-requirement"
            className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground"
          >
            {copy.ledgerSignoffsNoRequirement}
          </p>
        ) : gateStatus === "loading" ? (
          <p
            role="status"
            data-ledger-signoff-state="loading"
            className="flex items-center gap-1.5 text-caption text-muted-foreground"
          >
            <LoaderCircle
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {copy.ledgerSignoffsLoading}
          </p>
        ) : gateStatus === "error" || gateStatus === "forbidden" ? (
          <div
            role="alert"
            data-ledger-signoff-state={gateStatus}
            className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
          >
            <p className="min-w-0 flex-1 break-words">
              {gateStatus === "forbidden"
                ? copy.ledgerSignoffsForbidden
                : copy.ledgerSignoffsFailed(gateErrorText)}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-ledger-signoff-retry
              onClick={onRetryGate}
            >
              {copy.retry}
            </Button>
          </div>
        ) : (
          <>
            {signedEntries.length === 0 ? (
              <p
                data-ledger-signoff-empty="empty"
                className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground"
              >
                {copy.ledgerSignoffsEmpty}
              </p>
            ) : (
              <ul className="grid gap-1.5">
                {signedEntries.map((entry) => (
                  <li
                    key={entry.gateId}
                    data-ledger-signoff={entry.gateId}
                    data-ledger-signoff-state="signed"
                    className="grid gap-1 rounded-md border border-primary/30 bg-primary/5 p-2 text-caption"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="shrink-0">
                        {entry.gateCode}
                      </Badge>
                      <span className="min-w-0 break-words font-medium text-foreground">
                        {entry.gateTitle}
                      </span>
                      <span className="ml-auto inline-flex items-center gap-1 text-primary">
                        <Check className="size-3.5 shrink-0" aria-hidden="true" />
                        {copy.ledgerSignoffStates.signed}
                      </span>
                    </div>
                    {entry.recordSynced ? (
                      <>
                        <p data-ledger-signoff-signer className="break-words text-muted-foreground">
                          {copy.ledgerSignoffSigner(entry.signer ?? "")}
                        </p>
                        <p data-ledger-signoff-time className="text-muted-foreground">
                          {copy.ledgerSignoffTime(entry.approvedAtLabel ?? "")}
                        </p>
                        <p data-ledger-signoff-result className="break-words text-foreground">
                          {copy.ledgerSignoffResult(entry.result ?? "")}
                        </p>
                        {entry.handling ? (
                          <p data-ledger-signoff-handling className="break-words text-muted-foreground">
                            {entry.handling === "risks-recorded"
                              ? copy.ledgerSignoffHandlingRisks
                              : copy.ledgerSignoffHandlingPassed}
                          </p>
                        ) : null}
                        {entry.risks.length > 0 ? (
                          <div data-ledger-signoff-risks={entry.risks.length} className="grid gap-0.5">
                            <p className="text-muted-foreground">
                              {copy.ledgerSignoffRisks(entry.risks.length)}
                            </p>
                            <ul className="list-disc pl-4 text-muted-foreground">
                              {entry.risks.map((risk) => (
                                <li key={risk} className="break-words">
                                  {risk}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        {entry.documents.length === 0 ? (
                          <p
                            data-ledger-signoff-binding-empty
                            className="text-muted-foreground"
                          >
                            {copy.ledgerSignoffBindingEmpty}
                          </p>
                        ) : (
                          <ul className="grid gap-0.5">
                            {entry.documents.map((doc) => (
                              <li
                                key={`${doc.kind}-${doc.docId}-${doc.revision}`}
                                data-ledger-signoff-binding={`${doc.docId}:${doc.revision}`}
                                className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground"
                              >
                                <span className="min-w-0 break-words">
                                  {copy.ledgerSignoffBinding(doc.kind, doc.title, doc.revision)}
                                </span>
                                {artifactRef.docId && doc.docId === artifactRef.docId ? (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    data-ledger-jump-version={doc.revision}
                                    onClick={() => onJumpToVersion(doc.revision)}
                                  >
                                    {copy.ledgerSignoffLocate(doc.revision)}
                                  </Button>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    ) : (
                      <p data-ledger-signoff-syncing className="text-muted-foreground">
                        {copy.ledgerSignoffSyncing}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {pendingEntry ? (
              <div
                data-ledger-signoff-pending={pendingEntry.gateId}
                data-ledger-signoff-state="awaiting-human"
                className="grid gap-1 rounded-md border border-dashed p-2 text-caption"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="shrink-0">
                    {pendingEntry.gateCode}
                  </Badge>
                  <span className="min-w-0 break-words font-medium text-foreground">
                    {pendingEntry.gateTitle}
                  </span>
                  <span className="ml-auto text-muted-foreground">
                    {copy.ledgerSignoffStates.awaiting}
                  </span>
                </div>
                <p data-ledger-awaiting-note className="break-words text-muted-foreground">
                  {copy.ledgerSignoffAwaitingNote}
                </p>
              </div>
            ) : null}
          </>
        )}
      </section>
    </section>
  );
}
