"use client";

import { AlertTriangle, FileText } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { contractRoundNumbers, OMAC_STAGES, type ContractRecord, type ContractTask, type RequirementChangeState } from "./model";
import { OMAC_COPY } from "./copy";

interface StageBoardProps {
  contracts: ContractRecord[];
  selectedTaskKey?: string | null;
  requirementChanges?: Record<string, RequirementChangeState>;
  onOpenTask: (contractId: string, taskId: string) => void;
}

function taskKey(contractId: string, taskId: string): string {
  return `${contractId}:${taskId}`;
}

function executionVariant(execution: ContractRecord["execution"]): "secondary" | "outline" | "destructive" {
  if (execution === "failed") return "destructive";
  if (execution === "started") return "secondary";
  return "outline";
}

export function StageBoard({
  contracts,
  selectedTaskKey,
  requirementChanges = {},
  onOpenTask,
}: StageBoardProps) {
  const totalTasks = contracts.reduce((count, contract) => count + contract.tasks.length, 0);
  const rounds = contractRoundNumbers(contracts);
  const showRounds = contracts.length > 1;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-title-sm font-semibold">{OMAC_COPY.boardTitle}</h2>
          <p className="mt-1 text-body text-muted-foreground">{OMAC_COPY.boardSubtitle}</p>
        </div>
        <Badge variant="outline">{OMAC_COPY.allTasks(totalTasks)}</Badge>
      </div>

      {contracts.length > 0 ? (
        <div className="mb-4 grid gap-2">
          {contracts.map((contract) => {
            const change = requirementChanges[contract.id];
            const round = showRounds ? rounds.get(contract.id) : undefined;
            return (
            <section
              key={contract.id}
              aria-label={round === undefined ? contract.wish : `${OMAC_COPY.contractRound(round)} ${contract.wish}`}
              className="rounded-lg border bg-card p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                {round === undefined ? null : (
                  <Badge variant="secondary" className="shrink-0">{OMAC_COPY.contractRound(round)}</Badge>
                )}
                <span className="min-w-0 flex-1 truncate text-label font-medium">{contract.wish}</span>
                {change?.suspended ? (
                  <Badge variant="destructive">{OMAC_COPY.suspendedBadge}</Badge>
                ) : null}
                <Badge variant={executionVariant(contract.execution)}>{OMAC_COPY.execution[contract.execution]}</Badge>
                <Badge variant={contract.sync === "failed" ? "destructive" : "outline"}>{OMAC_COPY.sync[contract.sync]}</Badge>
              </div>
              <div className="mt-2 break-all font-mono text-caption text-muted-foreground">
                <span className="font-sans">{OMAC_COPY.contractPath}</span>
                <span>{`: ${contract.contractPath}`}</span>
              </div>
              {change?.suspended ? (
                <p role="alert" className="mt-2 flex gap-2 rounded-lg bg-destructive/10 p-2 text-label text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>
                    {OMAC_COPY.contractSuspendedNotice}
                    {` ${OMAC_COPY.affectedTasks(change.affectedTaskIds.length)}`}
                  </span>
                </p>
              ) : null}
              {contract.execution === "not_configured" ? (
                <p role="alert" className="mt-2 flex gap-2 rounded-lg bg-warning/10 p-2 text-label text-warning">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{OMAC_COPY.executionNotConfigured}</span>
                </p>
              ) : null}
              {contract.sync === "failed" && contract.syncError ? (
                <p role="alert" className="mt-2 text-label text-destructive">{`${OMAC_COPY.syncFailed}：${contract.syncError}`}</p>
              ) : null}
            </section>
            );
          })}
        </div>
      ) : null}

      {totalTasks === 0 ? (
        <div className="grid min-h-48 place-items-center rounded-xl border border-dashed p-6 text-center text-body text-muted-foreground">
          <p>{OMAC_COPY.emptyBoard}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:min-w-[1100px] lg:grid-cols-5">
          {OMAC_STAGES.map((stage) => {
            const tasks = contracts.flatMap((contract) => (
              contract.tasks
                .filter((task) => task.stage === stage.id)
                .map((task) => ({ contract, task }))
            ));
            return (
              <section key={stage.id} aria-label={OMAC_COPY.stages[stage.id]} className="flex min-h-40 min-w-0 flex-col rounded-xl border bg-muted/30 p-2">
                <header className="flex items-center gap-2 px-1 py-2">
                  <h3 className="min-w-0 flex-1 text-label font-semibold">{OMAC_COPY.stages[stage.id]}</h3>
                  <Badge variant="secondary">{tasks.length}</Badge>
                </header>
                <div className="flex flex-1 flex-col gap-2">
                  {tasks.length === 0 ? (
                    <p className="grid flex-1 place-items-center p-3 text-center text-caption text-muted-foreground">{OMAC_COPY.emptyStage}</p>
                  ) : tasks.map(({ contract, task }) => (
                    <TaskCard
                      key={taskKey(contract.id, task.id)}
                      contract={contract}
                      task={task}
                      label={OMAC_COPY.taskDisplayId(
                        task.id,
                        showRounds ? rounds.get(contract.id) : undefined,
                      )}
                      suspended={Boolean(requirementChanges[contract.id]?.suspended
                        && requirementChanges[contract.id]?.affectedTaskIds.includes(task.id))}
                      selected={selectedTaskKey === taskKey(contract.id, task.id)}
                      onOpen={() => onOpenTask(contract.id, task.id)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {totalTasks > 0 ? <p className="mt-3 text-caption text-muted-foreground">{OMAC_COPY.selectTaskHint}</p> : null}
    </div>
  );
}

function TaskCard({ contract, task, label, suspended, selected, onOpen }: {
  contract: ContractRecord;
  task: ContractTask;
  label: string;
  suspended: boolean;
  selected: boolean;
  onOpen: () => void;
}) {
  const passed = task.acceptance.filter((criterion) => criterion.status === "passed").length;
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={OMAC_COPY.openTask(label, task.title)}
      aria-pressed={selected}
      onClick={onOpen}
      className={cn(
        "h-auto w-full flex-col items-start gap-2 whitespace-normal rounded-lg p-3 text-left shadow-sm",
        selected && "border-brand bg-brand/10 hover:bg-brand/15",
        suspended && "border-destructive/50",
      )}
    >
      <span className="flex w-full flex-wrap items-center gap-2">
        <Badge variant="outline">{label}</Badge>
        <span className="text-caption text-muted-foreground">{task.role}</span>
        {suspended ? <Badge variant="destructive">{OMAC_COPY.suspendedBadge}</Badge> : null}
      </span>
      <span className="w-full break-words text-label font-medium">{task.title}</span>
      <span className="w-full truncate text-caption text-muted-foreground">{contract.wish}</span>
      <span className="flex w-full flex-wrap items-center gap-2 text-caption text-muted-foreground">
        <span>{task.issueIdentifier ?? OMAC_COPY.notLinked}</span>
        <span>{`${passed}/${task.acceptance.length}`}</span>
      </span>
    </Button>
  );
}
