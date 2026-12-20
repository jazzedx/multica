"use client";

import { useMemo, useState } from "react";
import { Columns3, FilePen } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import type { OmacBridge } from "./bridge-client";
import {
  contractRoundNumbers,
  requirementChangeState,
  type BridgeState,
  type ContractRecord,
  type DispatchResult,
  type OmacRequirementContext,
  type RequirementChangeState,
} from "./model";
import { OMAC_COPY } from "./copy";
import { WishStudio } from "./wish-studio";
import { StageBoard } from "./stage-board";
import { TaskDetail } from "./task-detail";

export type OmacWorkspaceView = "studio" | "board";

export interface OmacLinkedRequirement {
  /** The requirement's issue reference, prefilled as the blueprint's parent Epic. */
  id: string;
  /** Visible label for the linked requirement chip. */
  label: string;
}

export interface OmacWorkspaceProps {
  bridge: OmacBridge;
  state: BridgeState;
  onState: (state: BridgeState) => void;
  /** Prefilled parent Epic when the blueprint starts from a requirement. */
  initialParentIssueId?: string;
  /** Project the linked requirement belongs to; contract tasks are filed here. */
  projectId?: string;
  /** Requirement issue/PRD context passed through to Wish Studio planning. */
  requirementContext?: OmacRequirementContext | null;
  linkedRequirement?: OmacLinkedRequirement | null;
  /** False while the bridge is reconnecting; local editing stays enabled. */
  serverAvailable?: boolean;
}

function upsertContract(state: BridgeState, contract: ContractRecord): BridgeState {
  const exists = state.contracts.some((candidate) => candidate.id === contract.id);
  return {
    contracts: exists
      ? state.contracts.map((candidate) => (candidate.id === contract.id ? contract : candidate))
      : [contract, ...state.contracts],
  };
}

/**
 * Wish Studio and the five-stage board with their own view switch, without the
 * page header. Both the standalone console page and the dual-cabin cockpit
 * mount this over a connection state they own.
 */
export function OmacWorkspace({
  bridge,
  state,
  onState,
  initialParentIssueId,
  projectId,
  requirementContext = null,
  linkedRequirement = null,
  serverAvailable = true,
}: OmacWorkspaceProps) {
  const [view, setView] = useState<OmacWorkspaceView>("studio");
  const [selectedTask, setSelectedTask] = useState<{ contractId: string; taskId: string } | null>(null);

  const selected = useMemo(() => {
    if (!selectedTask) return null;
    const contract = state.contracts.find((candidate) => candidate.id === selectedTask.contractId);
    const task = contract?.tasks.find((candidate) => candidate.id === selectedTask.taskId);
    return contract && task ? { contract, task } : null;
  }, [selectedTask, state]);

  const requirementChanges = useMemo(() => {
    const changes: Record<string, RequirementChangeState> = {};
    for (const contract of state.contracts) {
      const change = requirementChangeState(contract, requirementContext);
      if (change) changes[contract.id] = change;
    }
    return changes;
  }, [state.contracts, requirementContext]);

  const rounds = useMemo(
    () => contractRoundNumbers(state.contracts),
    [state.contracts],
  );

  const handleDispatched = (result: DispatchResult) => {
    onState(upsertContract(state, result.contract));
    setSelectedTask(null);
    setView("board");
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        <div className="min-w-0 flex-1">
          {linkedRequirement ? (
            <Badge variant="outline" className="max-w-full" title={linkedRequirement.label}>
              <span className="truncate">{OMAC_COPY.linkedRequirementChip(linkedRequirement.id)}</span>
            </Badge>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          variant={view === "studio" ? "brandSubtle" : "ghost"}
          aria-pressed={view === "studio"}
          onClick={() => setView("studio")}
        >
          <FilePen aria-hidden="true" />
          {OMAC_COPY.studioTab}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={view === "board" ? "brandSubtle" : "ghost"}
          aria-pressed={view === "board"}
          onClick={() => setView("board")}
        >
          <Columns3 aria-hidden="true" />
          {OMAC_COPY.boardTab}
        </Button>
      </div>

      <div className="min-h-0 flex-1">
        {view === "studio" ? (
          <div className="h-full min-h-0 p-4">
            <WishStudio
              bridge={bridge}
              onDispatched={handleDispatched}
              initialParentIssueId={initialParentIssueId}
              projectId={projectId}
              requirementContext={requirementContext}
              serverAvailable={serverAvailable}
            />
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
            <StageBoard
              contracts={state.contracts}
              selectedTaskKey={selectedTask ? `${selectedTask.contractId}:${selectedTask.taskId}` : null}
              requirementChanges={requirementChanges}
              onOpenTask={(contractId, taskId) => setSelectedTask({ contractId, taskId })}
            />
            {selected ? (
              <TaskDetail
                key={`${selected.contract.id}:${selected.task.id}`}
                bridge={bridge}
                contract={selected.contract}
                task={selected.task}
                taskLabel={OMAC_COPY.taskDisplayId(
                  selected.task.id,
                  state.contracts.length > 1 ? rounds.get(selected.contract.id) : undefined,
                )}
                changeState={requirementChanges[selected.contract.id] ?? null}
                serverAvailable={serverAvailable}
                onState={onState}
                onContractUpdated={(contract) => onState(upsertContract(state, contract))}
                onClose={() => setSelectedTask(null)}
              />
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
