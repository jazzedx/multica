"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Columns3, FilePen, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { PageHeader } from "@multica/views/layout/page-header";
import { OmacBridgeClient, type OmacBridge } from "./bridge-client";
import type { BridgeState, ContractRecord, DispatchResult } from "./model";
import { OMAC_COPY } from "./copy";
import { WishStudio } from "./wish-studio";
import { StageBoard } from "./stage-board";
import { TaskDetail } from "./task-detail";

export interface OmacConsolePageProps {
  bridge?: OmacBridge;
}

type ConsoleView = "studio" | "board";
type ConnectionStatus = "loading" | "connected" | "error";

const EMPTY_STATE: BridgeState = { contracts: [] };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : OMAC_COPY.unknownError;
}

function upsertContract(state: BridgeState, contract: ContractRecord): BridgeState {
  const exists = state.contracts.some((candidate) => candidate.id === contract.id);
  return {
    contracts: exists
      ? state.contracts.map((candidate) => candidate.id === contract.id ? contract : candidate)
      : [contract, ...state.contracts],
  };
}

export function OmacConsolePage({ bridge }: OmacConsolePageProps = {}) {
  const [ownedBridge] = useState(() => new OmacBridgeClient());
  const client = bridge ?? ownedBridge;
  const [view, setView] = useState<ConsoleView>("studio");
  const [state, setState] = useState<BridgeState>(EMPTY_STATE);
  const [connection, setConnection] = useState<ConnectionStatus>("loading");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [selectedTask, setSelectedTask] = useState<{ contractId: string; taskId: string } | null>(null);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    setConnection("loading");
    setConnectionError(null);

    void client.getState().then((nextState) => {
      if (!active) return;
      setState(nextState);
      setConnection("connected");
    }).catch((error) => {
      if (!active) return;
      setConnection("error");
      setConnectionError(`${OMAC_COPY.connectionFailed} ${errorText(error)}`);
    });

    try {
      unsubscribe = client.subscribe((nextState) => {
        if (!active) return;
        setState(nextState);
        setConnection("connected");
        setConnectionError(null);
      }, (error) => {
        if (!active) return;
        setConnection("error");
        setConnectionError(error.message);
      });
    } catch (error) {
      setConnection("error");
      setConnectionError(errorText(error));
    }

    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, connectionAttempt]);

  const selected = useMemo(() => {
    if (!selectedTask) return null;
    const contract = state.contracts.find((candidate) => candidate.id === selectedTask.contractId);
    const task = contract?.tasks.find((candidate) => candidate.id === selectedTask.taskId);
    return contract && task ? { contract, task } : null;
  }, [selectedTask, state]);

  const handleDispatched = (result: DispatchResult) => {
    setState((current) => upsertContract(current, result.contract));
    setSelectedTask(null);
    setView("board");
  };

  const handleState = (nextState: BridgeState) => {
    setState(nextState);
  };

  const connectionLabel = connection === "connected"
    ? OMAC_COPY.connected
    : connection === "loading"
      ? OMAC_COPY.connecting
      : OMAC_COPY.disconnected;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <PageHeader className="bg-background">
        <h1 className="min-w-0 flex-1 truncate text-title-sm font-semibold max-sm:hidden">{OMAC_COPY.product}</h1>
        <div className="flex-1 sm:hidden" />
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
        <Badge variant={connection === "error" ? "destructive" : "outline"} className="max-lg:hidden">
          {connection === "loading" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {connectionLabel}
        </Badge>
        {connection === "error" ? (
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={OMAC_COPY.reconnect}
            onClick={() => setConnectionAttempt((attempt) => attempt + 1)}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        ) : null}
      </PageHeader>

      {connection === "error" ? (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-destructive/10 px-4 py-2 text-label text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-medium">{OMAC_COPY.disconnected}</span>
          <span className="min-w-0 flex-1 break-words">{connectionError}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setConnectionAttempt((attempt) => attempt + 1)}>
            <RefreshCw aria-hidden="true" />
            {OMAC_COPY.reconnect}
          </Button>
        </div>
      ) : null}

      <main className="min-h-0 flex-1">
        {view === "studio" ? (
          <div className="h-full min-h-0 p-4">
            <WishStudio bridge={client} onDispatched={handleDispatched} />
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
            <StageBoard
              contracts={state.contracts}
              selectedTaskKey={selectedTask ? `${selectedTask.contractId}:${selectedTask.taskId}` : null}
              onOpenTask={(contractId, taskId) => setSelectedTask({ contractId, taskId })}
            />
            {selected ? (
              <TaskDetail
                key={`${selected.contract.id}:${selected.task.id}`}
                bridge={client}
                contract={selected.contract}
                task={selected.task}
                onState={handleState}
                onClose={() => setSelectedTask(null)}
              />
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
