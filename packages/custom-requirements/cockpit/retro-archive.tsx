"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueTimelineOptions, useCreateComment } from "@multica/core/issues";
import type { ContractRecord } from "@multica/custom-omac/model";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import type { Requirement } from "../delivery-control/model";
import { SPEC_STATUS_LABELS } from "../delivery-control/copy";
import {
  dualConfirmationComment,
  type ArchiveConfirmationParty,
} from "../pipeline/archive-model";
import { COCKPIT_COPY } from "./copy";
import { retroArchiveStateFromComments } from "./model";
import type { RequirementPrdSource } from "./requirement-context";

interface RetroArchivePanelProps {
  requirement: Requirement;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Merged retro view: business knowledge archive and engineering practice
 * archive panels, each confirmed independently by posting the gate marker
 * comment the archive writer reads on the requirement root issue.
 */
export function RetroArchivePanel({ requirement, contracts, prd }: RetroArchivePanelProps) {
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery(issueTimelineOptions(issueId));
  const createComment = useCreateComment(issueId);
  const [busy, setBusy] = useState<ArchiveConfirmationParty | null>(null);
  const [error, setError] = useState<string | null>(null);

  const comments = useMemo(
    () =>
      (timeline.data ?? []).flatMap((entry) =>
        entry.type === "comment"
          ? [{ content: entry.content, created_at: entry.created_at }]
          : [],
      ),
    [timeline.data],
  );
  const state = useMemo(() => retroArchiveStateFromComments(comments), [comments]);

  const confirm = async (party: ArchiveConfirmationParty) => {
    setBusy(party);
    setError(null);
    try {
      await createComment.mutateAsync({ content: dualConfirmationComment(party) });
      await timeline.refetch();
    } catch (confirmError) {
      setError(`${COCKPIT_COPY.retroConfirmFailed}${errorText(confirmError)}`);
    } finally {
      setBusy(null);
    }
  };

  const renderPanel = (
    party: ArchiveConfirmationParty,
    title: string,
    description: string,
    lines: readonly string[],
    actionLabel: string,
  ) => {
    const signed = state.confirmations[party];
    const confirming = busy === party;
    return (
      <article
        aria-label={title}
        className="flex min-w-0 flex-col gap-2 rounded-xl border bg-background p-3"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-label font-semibold">{title}</h3>
            <p className="mt-1 text-caption text-muted-foreground">{description}</p>
          </div>
          <Badge variant={signed ? "secondary" : "outline"} className="shrink-0">
            {signed ? COCKPIT_COPY.retroSigned : COCKPIT_COPY.retroUnsigned}
          </Badge>
        </div>
        <ul className="grid gap-1 text-caption text-muted-foreground">
          {lines.map((line) => (
            <li key={line} className="break-words">{line}</li>
          ))}
        </ul>
        <div className="mt-1">
          <Button
            type="button"
            size="sm"
            variant={signed ? "outline" : "default"}
            disabled={signed || busy !== null}
            onClick={() => void confirm(party)}
          >
            {confirming ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : null}
            {confirming ? COCKPIT_COPY.retroConfirming : actionLabel}
          </Button>
        </div>
      </article>
    );
  };

  return (
    <section
      aria-label={COCKPIT_COPY.retroTitle}
      className="shrink-0 border-b bg-card px-4 py-3 sm:px-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{COCKPIT_COPY.retroTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{COCKPIT_COPY.retroHint}</p>
        </div>
        <Badge variant={state.ready ? "secondary" : "outline"} className="shrink-0">
          {state.ready ? COCKPIT_COPY.retroReady : COCKPIT_COPY.retroPending}
        </Badge>
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {renderPanel(
          "business",
          COCKPIT_COPY.retroBusinessTitle,
          COCKPIT_COPY.retroBusinessDesc,
          [
            prd ? COCKPIT_COPY.retroPrdAttached : COCKPIT_COPY.retroPrdMissing,
            COCKPIT_COPY.specBadge(SPEC_STATUS_LABELS[requirement.specStatus]),
            COCKPIT_COPY.retroContracts(contracts.length),
          ],
          COCKPIT_COPY.retroConfirmBusiness,
        )}
        {renderPanel(
          "engineering",
          COCKPIT_COPY.retroEngineeringTitle,
          COCKPIT_COPY.retroEngineeringDesc,
          [
            COCKPIT_COPY.retroContracts(contracts.length),
            contracts.length > 0
              ? COCKPIT_COPY.blueprintBadge(
                  contracts.reduce((max, contract) => Math.max(max, contract.version), 0),
                )
              : COCKPIT_COPY.noBlueprint,
          ],
          COCKPIT_COPY.retroConfirmEngineering,
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-2 flex items-start gap-2 text-label text-destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
    </section>
  );
}
