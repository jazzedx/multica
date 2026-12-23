"use client";

import { useState, type FormEvent } from "react";
import { CheckCircle2, CircleDashed, LoaderCircle, RefreshCw, Send, X, XCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import type { OmacBridge } from "./bridge-client";
import type {
  AcceptanceCriterion,
  BridgeState,
  ContractRecord,
  ContractTask,
  RequirementChangeState,
} from "./model";
import { parseEvidenceLinks } from "./evidence";
import { OMAC_COPY } from "./copy";

interface TaskDetailProps {
  bridge: OmacBridge;
  contract: ContractRecord;
  task: ContractTask;
  /** Task ID as shown on the board; defaults to the contract-local ID. */
  taskLabel?: string;
  changeState?: RequirementChangeState | null;
  /** False while the bridge is reconnecting; server writes are disabled then. */
  serverAvailable?: boolean;
  onState: (state: BridgeState) => void;
  onContractUpdated?: (contract: ContractRecord) => void;
  onClose: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : OMAC_COPY.unknownError;
}

function AcceptanceIcon({ status }: { status: AcceptanceCriterion["status"] }) {
  if (status === "passed") return <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />;
  if (status === "failed") return <XCircle className="size-4 shrink-0 text-destructive" aria-hidden="true" />;
  return <CircleDashed className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

export function TaskDetail({
  bridge,
  contract,
  task,
  taskLabel,
  changeState = null,
  serverAvailable = true,
  onState,
  onContractUpdated,
  onClose,
}: TaskDetailProps) {
  const [hitlMessage, setHitlMessage] = useState("");
  const [pending, setPending] = useState<"hitl" | "refresh" | "ack" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const suspended = Boolean(changeState?.suspended);
  const taskSuspended = Boolean(suspended && changeState?.affectedTaskIds.includes(task.id));
  const changedParts: string[] = [];
  if (changeState?.issueChanged) changedParts.push(OMAC_COPY.requirementIssueChanged);
  if (changeState?.prdChanged) changedParts.push(OMAC_COPY.requirementPrdChanged);
  if (changeState?.questionsChanged) changedParts.push(OMAC_COPY.requirementQuestionsChanged);

  const acknowledgeChange = async () => {
    if (!changeState || !serverAvailable) return;
    setPending("ack");
    setError(null);
    setNotice(null);
    try {
      const updated = await bridge.ackRequirementChange(
        contract.id,
        changeState.currentFingerprint,
      );
      onContractUpdated?.(updated);
      setNotice(OMAC_COPY.requirementAckSuccess);
    } catch (cause) {
      setError(`${OMAC_COPY.requirementAckFailed} ${errorText(cause)}`);
    } finally {
      setPending(null);
    }
  };

  const refresh = async () => {
    if (!serverAvailable) return;
    setPending("refresh");
    setError(null);
    setNotice(null);
    try {
      const result = await bridge.refresh(contract.id);
      onState(result);
      setNotice(OMAC_COPY.refreshSuccess);
    } catch (cause) {
      setError(`${OMAC_COPY.actionFailed} ${errorText(cause)}`);
    } finally {
      setPending(null);
    }
  };

  const injectHitl = async (event: FormEvent) => {
    event.preventDefault();
    if (!serverAvailable) return;
    const message = hitlMessage.trim();
    if (!message) {
      setError(OMAC_COPY.hitlEmpty);
      return;
    }
    setPending("hitl");
    setError(null);
    setNotice(null);
    try {
      await bridge.injectHitl(contract.id, task.id, message);
      setHitlMessage("");
      setNotice(OMAC_COPY.hitlSuccess);
    } catch (cause) {
      setError(`${OMAC_COPY.actionFailed} ${errorText(cause)}`);
    } finally {
      setPending(null);
    }
  };

  return (
    <aside aria-label={OMAC_COPY.taskDetail} className="flex h-full min-h-0 w-full shrink-0 flex-col rounded-xl border bg-card shadow-sm lg:w-[380px] lg:rounded-l-none">
      <header className="flex shrink-0 items-start gap-2 border-b p-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{taskLabel ?? task.id}</Badge>
            <Badge variant="secondary">{OMAC_COPY.stages[task.stage]}</Badge>
          </div>
          <h2 className="mt-2 break-words text-title-sm font-semibold">{task.title}</h2>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={OMAC_COPY.closeTaskDetail} onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <dl className="grid gap-3 text-body">
          <div>
            <dt className="text-label font-medium text-muted-foreground">{OMAC_COPY.multicaIdentifier}</dt>
            <dd className="mt-1 break-words font-medium">{task.issueIdentifier ?? OMAC_COPY.notLinked}</dd>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-label font-medium text-muted-foreground">{OMAC_COPY.role}</dt>
              <dd className="mt-1">{task.role}</dd>
            </div>
            <div>
              <dt className="text-label font-medium text-muted-foreground">{OMAC_COPY.dependencies}</dt>
              <dd className="mt-1 break-words">{task.deps.length > 0 ? task.deps.join(", ") : OMAC_COPY.noDependencies}</dd>
            </div>
          </div>
        </dl>

        {suspended && changeState ? (
          <div role="alert" className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-label text-destructive">
            <p className="font-medium">{OMAC_COPY.requirementChangedTitle}</p>
            {changedParts.length > 0 ? (
              <p className="mt-1 break-words">{OMAC_COPY.requirementChangedParts(changedParts)}</p>
            ) : null}
            <p className="mt-1">{OMAC_COPY.affectedTasks(changeState.affectedTaskIds.length)}</p>
            {taskSuspended ? <p className="mt-2">{OMAC_COPY.suspendedTaskNotice}</p> : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={pending !== null || !serverAvailable}
              aria-busy={pending === "ack"}
              onClick={() => void acknowledgeChange()}
            >
              {pending === "ack" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
              {pending === "ack" ? OMAC_COPY.requirementAckBusy : OMAC_COPY.requirementAckAction}
            </Button>
          </div>
        ) : null}

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4 w-full"
          disabled={pending !== null || !serverAvailable}
          aria-busy={pending === "refresh"}
          onClick={() => void refresh()}
        >
          {pending === "refresh" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
          {pending === "refresh" ? OMAC_COPY.refreshingMultica : OMAC_COPY.refreshMultica}
        </Button>

        {error ? <p role="alert" className="mt-3 rounded-lg bg-destructive/10 p-3 text-label text-destructive">{error}</p> : null}
        {notice ? <p role="status" className="mt-3 rounded-lg bg-success/10 p-3 text-label text-success">{notice}</p> : null}

        <section className="mt-5" aria-label={OMAC_COPY.acceptanceTitle}>
          <h3 className="text-title-sm font-semibold">{OMAC_COPY.acceptanceTitle}</h3>
          {task.acceptance.length === 0 ? (
            <p className="mt-2 text-body text-muted-foreground">{OMAC_COPY.noAcceptance}</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {task.acceptance.map((criterion, index) => (
                <li key={`${index}-${criterion.text}`} className="rounded-lg border p-3">
                  <div className="flex items-start gap-2">
                    <AcceptanceIcon status={criterion.status} />
                    <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-body">{criterion.text}</p>
                    <Badge variant={criterion.status === "failed" ? "destructive" : criterion.status === "passed" ? "secondary" : "outline"}>
                      {OMAC_COPY.acceptanceStatus[criterion.status]}
                    </Badge>
                  </div>
                  <div className="mt-2 border-t pt-2">
                    <span className="text-label font-medium text-muted-foreground">{OMAC_COPY.evidence}</span>
                    <p className="mt-1 whitespace-pre-wrap break-words text-caption text-muted-foreground">
                      {criterion.evidence || OMAC_COPY.noEvidence}
                    </p>
                    {criterion.evidence && parseEvidenceLinks(criterion.evidence).length > 0 ? (
                      <ul className="mt-2 grid gap-1.5">
                        {parseEvidenceLinks(criterion.evidence).map((link) => (
                          <li key={link.url} className="flex min-w-0 items-center gap-2 rounded-lg border bg-background p-2">
                            <Badge
                              variant={link.kind === "video" ? "secondary" : link.kind === "sandbox" ? "outline" : "outline"}
                              className="shrink-0"
                            >
                              {link.kind === "video"
                                ? OMAC_COPY.evidenceVideoBadge
                                : link.kind === "sandbox"
                                  ? OMAC_COPY.evidenceSandboxBadge
                                  : OMAC_COPY.evidenceExternalTitle}
                            </Badge>
                            <a
                              href={link.url}
                              target="_blank"
                              rel="noreferrer noopener"
                              aria-label={OMAC_COPY.evidenceOpenLink(link.url)}
                              className="min-w-0 flex-1 truncate text-caption text-info underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                            >
                              {link.label}
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-5" aria-label={OMAC_COPY.logsTitle}>
          <h3 className="text-title-sm font-semibold">{OMAC_COPY.logsTitle}</h3>
          {task.logs.length === 0 ? (
            <p className="mt-2 text-body text-muted-foreground">{OMAC_COPY.noLogs}</p>
          ) : (
            <ol className="mt-3 space-y-2 rounded-lg bg-muted/60 p-3 font-mono text-caption">
              {task.logs.map((log, index) => (
                <li key={`${log.ts}-${index}`} className="grid gap-1">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <time dateTime={new Date(log.ts).toISOString()}>{new Date(log.ts).toLocaleString("zh-CN")}</time>
                    <Badge variant={log.level === "error" ? "destructive" : "outline"}>{OMAC_COPY.logLevel[log.level]}</Badge>
                  </div>
                  <pre className={log.level === "error" ? "whitespace-pre-wrap break-words text-destructive" : "whitespace-pre-wrap break-words text-foreground"}>{log.line}</pre>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="mt-5" aria-label={OMAC_COPY.hitlTitle}>
          <h3 className="text-title-sm font-semibold">{OMAC_COPY.hitlTitle}</h3>
          <form className="mt-3" onSubmit={(event) => void injectHitl(event)}>
            <label className="grid gap-1.5 text-label font-medium">
              <span>{OMAC_COPY.hitlLabel}</span>
              <Textarea
                value={hitlMessage}
                placeholder={OMAC_COPY.hitlPlaceholder}
                disabled={pending !== null || taskSuspended}
                className="min-h-24 resize-y"
                onChange={(event) => setHitlMessage(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              className="mt-3 w-full"
              disabled={pending !== null || taskSuspended || !serverAvailable}
              aria-busy={pending === "hitl"}
            >
              {pending === "hitl" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send aria-hidden="true" />}
              {pending === "hitl" ? OMAC_COPY.hitlSubmitting : OMAC_COPY.hitlSubmit}
            </Button>
            {!serverAvailable ? (
              <p role="status" className="mt-2 text-label text-muted-foreground">
                {OMAC_COPY.waitingReconnect}
              </p>
            ) : null}
          </form>
        </section>
      </div>
    </aside>
  );
}
