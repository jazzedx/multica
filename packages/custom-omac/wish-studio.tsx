"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AtSign, FileText, Info, LoaderCircle, Paperclip, Send, Undo2, Upload, X } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import type { OmacBridge } from "./bridge-client";
import {
  dispatchBlockers,
  parseBlueprint,
  type DispatchResult,
  type OmacAttachment,
  type OmacRequirementContext,
  type PlannerKind,
  type WishBlueprint,
  type WishHistoryMessage,
  type WishPlanRequest,
} from "./model";
import { OMAC_COPY } from "./copy";
import { BlueprintEditor } from "./blueprint-editor";
import { ImpactProbe } from "./impact-probe";
import { QuestionConfirmation } from "./question-confirmation";

interface StudioMessage {
  id: number;
  kind: "user" | "draft";
  text: string;
}

interface UndoSnapshot {
  blueprint: WishBlueprint | null;
  history: WishHistoryMessage[];
  attachments: OmacAttachment[];
  plannerKind: PlannerKind | null;
}

interface WishStudioProps {
  bridge: OmacBridge;
  onDispatched: (result: DispatchResult) => void;
  /** Prefills the parent Epic so a blueprint started from a requirement links back to it. */
  initialParentIssueId?: string;
  /** Project of the linked requirement; contract task issues are filed here. */
  projectId?: string;
  /** Requirement issue/PRD input that seeds the planner's blueprint. */
  requirementContext?: OmacRequirementContext | null;
  /** False while the bridge is reconnecting; local editing stays enabled. */
  serverAvailable?: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : OMAC_COPY.unknownError;
}

export function WishStudio({
  bridge,
  onDispatched,
  initialParentIssueId,
  projectId,
  requirementContext = null,
  serverAvailable = true,
}: WishStudioProps) {
  const offline = !serverAvailable;
  const [messages, setMessages] = useState<StudioMessage[]>([]);
  const [blueprint, setBlueprint] = useState<WishBlueprint | null>(null);
  const [history, setHistory] = useState<WishHistoryMessage[]>([]);
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);
  const [plannerKind, setPlannerKind] = useState<PlannerKind | null>(null);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<OmacAttachment[]>([]);
  const [inputError, setInputError] = useState<string | null>(null);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [locked, setLocked] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [repoFiles, setRepoFiles] = useState<string[]>([]);
  const [repoFilesLoaded, setRepoFilesLoaded] = useState(false);
  const [repoFilesLoading, setRepoFilesLoading] = useState(false);
  const [repoFilesError, setRepoFilesError] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [parentIssueId, setParentIssueId] = useState(initialParentIssueId ?? "");
  const nextMessageId = useRef(1);
  const uploadInput = useRef<HTMLInputElement>(null);
  const requestSequence = useRef(0);
  const failedPlan = useRef<{ request: WishPlanRequest; userText: string } | null>(null);

  useEffect(() => () => {
    requestSequence.current += 1;
  }, []);

  useEffect(() => {
    if (initialParentIssueId !== undefined) setParentIssueId(initialParentIssueId.trim());
  }, [initialParentIssueId]);

  useEffect(() => {
    if (!requirementContext || blueprint) return;
    setInput((current) => (current.trim() ? current : requirementContext.title));
  }, [requirementContext, blueprint]);

  const visibleFiles = useMemo(() => {
    const query = fileFilter.trim().toLocaleLowerCase();
    return query
      ? repoFiles.filter((path) => path.toLocaleLowerCase().includes(query))
      : repoFiles;
  }, [fileFilter, repoFiles]);

  const blockers = useMemo(
    () => blueprint ? dispatchBlockers(blueprint) : [],
    [blueprint],
  );

  const updateClarifications = (
    next: Pick<WishBlueprint, "openQuestions" | "conflicts">,
  ) => {
    setBlueprint((current) => (current ? { ...current, ...next } : current));
  };

  const appendMessage = (kind: StudioMessage["kind"], text: string) => {
    const id = nextMessageId.current++;
    setMessages((current) => [...current, { id, kind, text }]);
  };

  const updateAttachments = (next: OmacAttachment[]) => {
    setAttachments(next);
    setBlueprint((current) => current ? { ...current, attachments: next } : current);
  };

  const runPlan = async (request: WishPlanRequest, userText: string) => {
    const sequence = requestSequence.current + 1;
    requestSequence.current = sequence;
    setPlanning(true);
    setPlanError(null);
    try {
      const result = await bridge.planWish(request);
      if (sequence !== requestSequence.current) return;
      const snapshot: UndoSnapshot = { blueprint, history, attachments, plannerKind };
      setUndoStack((current) => [...current, snapshot]);
      setBlueprint(result.blueprint);
      setAttachments(result.blueprint.attachments);
      setPlannerKind(result.planner);
      setHistory((current) => [
        ...current,
        { role: "user", content: userText },
        { role: "assistant", content: result.reply },
      ]);
      failedPlan.current = null;
      appendMessage(
        "draft",
        `${result.reply}\n${OMAC_COPY.planChangeSummary(result.changes)}`,
      );
    } catch (error) {
      if (sequence !== requestSequence.current) return;
      failedPlan.current = { request, userText };
      setPlanError(`${OMAC_COPY.planFailed} ${errorText(error)}`);
    } finally {
      if (sequence === requestSequence.current) setPlanning(false);
    }
  };

  const submitMessage = (event: FormEvent) => {
    event.preventDefault();
    if (planning) return;
    if (offline) {
      setInputError(OMAC_COPY.waitingReconnect);
      return;
    }
    const value = input.trim();
    if (!value) {
      setInputError(blueprint ? OMAC_COPY.emptyFeedback : OMAC_COPY.emptyWish);
      return;
    }

    setInputError(null);
    setDispatchError(null);
    setPlanError(null);
    failedPlan.current = null;
    const request: WishPlanRequest = {
      blueprint,
      wish: blueprint?.wish ?? value,
      ...(blueprint ? { feedback: value } : {}),
      attachments,
      history,
      ...(requirementContext ? { requirementContext } : {}),
    };
    appendMessage("user", value);
    setInput("");
    void runPlan(request, value);
  };

  const retryPlan = () => {
    const failed = failedPlan.current;
    if (!failed || planning || offline) return;
    void runPlan(failed.request, failed.userText);
  };

  const undoLastTurn = () => {
    if (planning || locked) return;
    const previous = undoStack.at(-1);
    if (!previous) return;
    setUndoStack(undoStack.slice(0, -1));
    setBlueprint(previous.blueprint);
    setHistory(previous.history);
    setAttachments(previous.attachments);
    setPlannerKind(previous.plannerKind);
    setPlanError(null);
    failedPlan.current = null;
    appendMessage(
      "draft",
      previous.blueprint
        ? OMAC_COPY.undoDone(previous.blueprint.version, previous.blueprint.tasks.length)
        : OMAC_COPY.undoToEmpty,
    );
  };

  const loadRepoFiles = async () => {
    if (offline) return;
    setRepoFilesLoading(true);
    setRepoFilesError(null);
    try {
      const files = await bridge.getRepoFiles();
      setRepoFiles(files);
      setRepoFilesLoaded(true);
    } catch (error) {
      setRepoFilesError(`${OMAC_COPY.repoFilesError} ${errorText(error)}`);
    } finally {
      setRepoFilesLoading(false);
    }
  };

  const togglePicker = () => {
    const nextOpen = !pickerOpen;
    setPickerOpen(nextOpen);
    if (nextOpen && !repoFilesLoaded && !repoFilesLoading) void loadRepoFiles();
  };

  const addRepoFile = (path: string) => {
    if (attachments.some((attachment) => attachment.kind === "repo" && attachment.path === path)) return;
    updateAttachments([...attachments, { kind: "repo", path }]);
  };

  const upload = async (file: File | undefined) => {
    if (!file || offline) return;
    setUploading(true);
    setUploadError(null);
    try {
      const result = await bridge.uploadAttachment(file);
      updateAttachments([...attachments, result.attachment]);
    } catch (error) {
      setUploadError(`${OMAC_COPY.uploadFailed} ${errorText(error)}`);
    } finally {
      setUploading(false);
      if (uploadInput.current) uploadInput.current.value = "";
    }
  };

  const dispatch = async () => {
    if (offline) {
      setDispatchError(OMAC_COPY.waitingReconnect);
      return;
    }
    if (!blueprint) {
      setDispatchError(OMAC_COPY.noDraftToDispatch);
      return;
    }

    let validated: WishBlueprint;
    try {
      validated = parseBlueprint(blueprint);
    } catch (error) {
      setDispatchError(`${OMAC_COPY.validationFailed}：${errorText(error)}`);
      return;
    }
    const blockingItems = dispatchBlockers(validated);
    if (blockingItems.length > 0) {
      setDispatchError(`${OMAC_COPY.dispatchBlocked}：${blockingItems.join("；")}`);
      return;
    }

    setLocked(true);
    setDispatchError(null);
    try {
      const result = await bridge.dispatch(
        validated,
        parentIssueId.trim() || undefined,
        projectId,
      );
      onDispatched(result);
    } catch (error) {
      setDispatchError(`${OMAC_COPY.dispatchFailed} ${errorText(error)}`);
      setLocked(false);
    }
  };

  const busy = planning || locked;

  return (
    <div className="grid h-full min-h-0 gap-4 overflow-y-auto xl:grid-cols-[minmax(320px,0.8fr)_minmax(480px,1.2fr)] xl:overflow-hidden">
      <section aria-label={OMAC_COPY.studioTitle} className="flex min-h-0 flex-col rounded-xl border bg-card shadow-sm">
        <div className="border-b p-4">
          <h2 className="text-title-sm font-semibold">{OMAC_COPY.studioTitle}</h2>
          <p className="mt-1 text-body text-muted-foreground">{OMAC_COPY.studioSubtitle}</p>
          <div className="mt-3 flex gap-2 rounded-lg bg-info/10 p-3 text-label text-info">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>{OMAC_COPY.draftNotice}</p>
          </div>
          {requirementContext ? (
            <div className="mt-3 rounded-lg border bg-background p-3 text-label">
              <div className="font-medium">{OMAC_COPY.requirementContextTitle}</div>
              <p className="mt-1 break-words text-body">
                {OMAC_COPY.requirementContextSummary(requirementContext.id, requirementContext.title)}
              </p>
              <p className="mt-1 text-caption text-muted-foreground">
                {requirementContext.prdTitle
                  ? OMAC_COPY.requirementPrdAttached(requirementContext.prdTitle)
                  : OMAC_COPY.requirementPrdMissing}
              </p>
              {requirementContext.openQuestions.length > 0 ? (
                <p className="mt-1 text-caption text-muted-foreground">
                  {OMAC_COPY.requirementQuestionsImported(requirementContext.openQuestions.length)}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div role="log" aria-live="polite" className="min-h-32 flex-1 space-y-3 overflow-y-auto p-4">
          {messages.length === 0 ? (
            <p className="text-body text-muted-foreground">{OMAC_COPY.noMessages}</p>
          ) : messages.map((message) => (
            <article key={message.id} className={message.kind === "user" ? "ml-6 rounded-lg bg-primary/10 p-3" : "mr-6 rounded-lg bg-muted p-3"}>
              <div className="mb-1 flex items-center gap-1.5 text-label font-medium">
                {message.kind === "user" ? <Send className="size-3.5" aria-hidden="true" /> : <FileText className="size-3.5" aria-hidden="true" />}
                {message.kind === "user" ? OMAC_COPY.userMessage : OMAC_COPY.draftMessage}
              </div>
              <p className="whitespace-pre-wrap break-words text-body">{message.text}</p>
            </article>
          ))}
          {blueprint ? (
            <QuestionConfirmation
              openQuestions={blueprint.openQuestions}
              conflicts={blueprint.conflicts}
              disabled={busy}
              onChange={updateClarifications}
            />
          ) : null}
          {planning ? (
            <p role="status" className="mr-6 flex items-center gap-2 rounded-lg bg-muted p-3 text-body text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {OMAC_COPY.planning}
            </p>
          ) : null}
          {planError ? (
            <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-label text-destructive">
              <p className="break-words">{planError}</p>
              <Button type="button" variant="outline" size="sm" className="mt-2" disabled={planning || offline} onClick={retryPlan}>
                {OMAC_COPY.retryPlan}
              </Button>
            </div>
          ) : null}
        </div>

        <div className="border-t p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="flex-1 text-label font-medium">{OMAC_COPY.attachments}</span>
            <Button type="button" variant="outline" size="sm" disabled={busy || offline} onClick={togglePicker} aria-expanded={pickerOpen}>
              <AtSign aria-hidden="true" />
              {pickerOpen ? OMAC_COPY.closeFilePicker : OMAC_COPY.repoFilePicker}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || offline || uploading} onClick={() => uploadInput.current?.click()}>
              {uploading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Upload aria-hidden="true" />}
              {uploading ? OMAC_COPY.uploadingFile : OMAC_COPY.uploadFile}
            </Button>
            <Input
              ref={uploadInput}
              type="file"
              className="hidden"
              aria-label={OMAC_COPY.uploadFile}
              onChange={(event) => void upload(event.target.files?.[0])}
            />
          </div>
          <p className="text-caption text-muted-foreground">{OMAC_COPY.attachmentHint}</p>

          {attachments.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {attachments.map((attachment) => {
                const name = attachment.kind === "repo" ? attachment.path : attachment.name;
                return (
                  <li key={`${attachment.kind}:${attachment.path}`}>
                    <Badge variant="secondary" className="max-w-full gap-1">
                      <Paperclip aria-hidden="true" />
                      <span className="truncate">{name}</span>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={OMAC_COPY.removeAttachment(name)}
                        className="rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50"
                        onClick={() => updateAttachments(attachments.filter((candidate) => candidate !== attachment))}
                      >
                        <X aria-hidden="true" />
                      </button>
                    </Badge>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {uploadError ? <p role="alert" className="mt-2 text-label text-destructive">{uploadError}</p> : null}

          {pickerOpen ? (
            <div className="mt-3 rounded-lg border bg-background p-3">
              <h3 className="mb-2 text-label font-medium">{OMAC_COPY.repoFilePickerTitle}</h3>
              <Input
                type="search"
                aria-label={OMAC_COPY.repoFileSearch}
                placeholder={OMAC_COPY.repoFileSearchPlaceholder}
                value={fileFilter}
                onChange={(event) => setFileFilter(event.target.value)}
              />
              {repoFilesLoading ? <p className="mt-3 text-body text-muted-foreground">{OMAC_COPY.repoFilesLoading}</p> : null}
              {repoFilesError ? (
                <div role="alert" className="mt-3 text-label text-destructive">
                  <p>{repoFilesError}</p>
                  <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void loadRepoFiles()}>
                    {OMAC_COPY.retry}
                  </Button>
                </div>
              ) : null}
              {!repoFilesLoading && !repoFilesError ? (
                <div className="mt-2 max-h-48 overflow-y-auto">
                  {visibleFiles.length === 0 ? (
                    <p className="py-2 text-body text-muted-foreground">{OMAC_COPY.repoFilesEmpty}</p>
                  ) : (
                    <ul>
                      {visibleFiles.map((path) => {
                        const selected = attachments.some((attachment) => attachment.kind === "repo" && attachment.path === path);
                        return (
                          <li key={path}>
                            <button
                              type="button"
                              aria-pressed={selected}
                              disabled={selected || busy}
                              onClick={() => addRepoFile(path)}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-caption outline-none transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none"
                            >
                              <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{path}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          <form className="mt-3" onSubmit={submitMessage}>
            <label className="grid gap-1.5 text-label font-medium">
              <span>{blueprint ? OMAC_COPY.feedbackLabel : OMAC_COPY.wishLabel}</span>
              <Textarea
                value={input}
                disabled={busy}
                placeholder={blueprint ? OMAC_COPY.feedbackPlaceholder : OMAC_COPY.wishPlaceholder}
                className="max-h-48 min-h-24 resize-y"
                onChange={(event) => setInput(event.target.value)}
              />
            </label>
            {inputError ? <p role="alert" className="mt-2 text-label text-destructive">{inputError}</p> : null}
            {offline ? (
              <p role="status" className="mt-2 text-label text-muted-foreground">{OMAC_COPY.waitingReconnect}</p>
            ) : null}
            <Button type="submit" className="mt-3 w-full" disabled={busy || offline}>
              {planning
                ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                : <Send aria-hidden="true" />}
              {planning ? OMAC_COPY.planning : blueprint ? OMAC_COPY.updateDraft : OMAC_COPY.createDraft}
            </Button>
          </form>
        </div>
      </section>

      <div className="min-h-0 overflow-y-auto rounded-xl border bg-background p-4 xl:pr-2">
        {blueprint ? (
          <>
            {plannerKind === "local" ? (
              <p role="status" className="mb-3 rounded-lg bg-info/10 p-3 text-label text-info">
                {OMAC_COPY.localPlannerNotice}
              </p>
            ) : null}
            <BlueprintEditor blueprint={blueprint} disabled={busy} onChange={setBlueprint} />
            <ImpactProbe
              bridge={bridge}
              defaultTerms={requirementContext?.title ?? ""}
              disabled={busy || offline}
            />
            <div className="sticky bottom-0 mt-4 border-t bg-background pt-4">
              <label className="mb-3 grid gap-1.5 text-label font-medium">
                <span>{OMAC_COPY.parentIssueLabel}</span>
                <Input
                  aria-label={OMAC_COPY.parentIssueLabel}
                  value={parentIssueId}
                  placeholder={OMAC_COPY.parentIssuePlaceholder}
                  disabled={busy}
                  onChange={(event) => setParentIssueId(event.target.value)}
                  aria-describedby="omac-parent-issue-hint"
                />
                <span id="omac-parent-issue-hint" className="text-caption font-normal text-muted-foreground">
                  {OMAC_COPY.parentIssueHint}
                </span>
              </label>
              {undoStack.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  className="mb-3 w-full"
                  disabled={busy}
                  onClick={undoLastTurn}
                >
                  <Undo2 aria-hidden="true" />
                  {OMAC_COPY.undoLastTurn}
                </Button>
              ) : null}
              {blockers.length > 0 ? (
                <div role="alert" className="mb-3 rounded-lg bg-destructive/10 p-3 text-label text-destructive">
                  <p>{OMAC_COPY.dispatchBlocked}</p>
                  <p>{OMAC_COPY.dispatchBlockedHint}</p>
                  <ul className="mt-1 list-disc pl-5">
                    {blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
                  </ul>
                </div>
              ) : null}
              {dispatchError ? <p role="alert" className="mb-3 whitespace-pre-wrap text-label text-destructive">{dispatchError}</p> : null}
              {offline ? (
                <p role="status" className="mb-3 text-label text-muted-foreground">{OMAC_COPY.waitingReconnect}</p>
              ) : null}
              <Button
                type="button"
                className="w-full"
                disabled={busy || blockers.length > 0 || offline}
                aria-busy={locked}
                onClick={() => void dispatch()}
              >
                {locked ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send aria-hidden="true" />}
                {locked ? OMAC_COPY.dispatching : OMAC_COPY.lockAndDispatch}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex h-full min-h-64 items-center justify-center p-6 text-center text-body text-muted-foreground">
            <p>{OMAC_COPY.noDraftToDispatch}</p>
          </div>
        )}
      </div>
    </div>
  );
}
