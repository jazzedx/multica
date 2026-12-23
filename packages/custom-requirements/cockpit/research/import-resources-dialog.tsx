"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCreateDoc } from "@multica/core/docs";
import { AlertCircle, FolderGit, LoaderCircle, X } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { fetchProjectResources, importProjectResources } from "./api";
import { RESEARCH_COPY } from "./copy";
import {
  materialDocTitle,
  nextMaterialId,
  renderMaterialDoc,
  todayISO,
  type ProjectImportMaterial,
  type ProjectKnowledgeBase,
  type ProjectResourceSummary,
} from "./model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function previewContent(content: string): string {
  const chars = Array.from(content.trim());
  return chars.length > 180 ? `${chars.slice(0, 180).join("")}…` : chars.join("");
}

export function ImportProjectResourcesDialog({
  open,
  onOpenChange,
  projectId,
  catalog,
  agentId,
  refreshKnowledgeBase,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  catalog: ProjectKnowledgeBase;
  agentId?: string | null;
  refreshKnowledgeBase: () => void;
  onImported: (message: string) => void;
}) {
  const createDoc = useCreateDoc();
  const [resources, setResources] = useState<ProjectResourceSummary[] | null>(null);
  const [loadingResources, setLoadingResources] = useState(false);
  const [resourcesError, setResourcesError] = useState<string | null>(null);
  const [scope, setScope] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [resultReply, setResultReply] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ProjectImportMaterial[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const scanControllerRef = useRef<AbortController | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const loadResources = useCallback(async () => {
    setLoadingResources(true);
    setResourcesError(null);
    try {
      const list = await fetchProjectResources(projectId);
      if (!openRef.current) return;
      setResources(list);
    } catch (failure) {
      if (!openRef.current) return;
      setResources([]);
      setResourcesError(`${RESEARCH_COPY.importResourceLoadResourcesFailed}${errorText(failure)}`);
    } finally {
      if (openRef.current) setLoadingResources(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!open) {
      scanControllerRef.current?.abort();
      scanControllerRef.current = null;
      setScanning(false);
      return;
    }
    setScope("");
    setScanError(null);
    setResultReply(null);
    setCandidates([]);
    setSelectedPaths([]);
    setWriteError(null);
    setResources(null);
    void loadResources();
  }, [open, projectId, loadResources]);

  useEffect(() => () => scanControllerRef.current?.abort(), []);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      if (writing) return;
      scanControllerRef.current?.abort();
    }
    onOpenChange(next);
  };

  const scan = async (event: FormEvent) => {
    event.preventDefault();
    if (scanning || writing) return;
    setScanning(true);
    setScanError(null);
    setResultReply(null);
    setCandidates([]);
    setSelectedPaths([]);
    setWriteError(null);
    const controller = new AbortController();
    scanControllerRef.current = controller;
    try {
      const reply = await importProjectResources({
        projectId,
        message: scope,
        agentId: agentId ?? undefined,
        signal: controller.signal,
      });
      if (!openRef.current) return;
      if (!reply.available) {
        setScanError(reply.reason);
        return;
      }
      setResultReply(reply.reply);
      setCandidates(reply.materials);
      setSelectedPaths(reply.materials.map((material) => material.path));
    } catch (failure) {
      if (!openRef.current || controller.signal.aborted) return;
      setScanError(`${RESEARCH_COPY.importResourceFailed}${errorText(failure)}`);
    } finally {
      if (scanControllerRef.current === controller) scanControllerRef.current = null;
      if (openRef.current) setScanning(false);
    }
  };

  const cancelScan = () => {
    scanControllerRef.current?.abort();
    scanControllerRef.current = null;
    setScanning(false);
  };

  const togglePath = (path: string, checked: boolean) => {
    setSelectedPaths((current) => {
      if (checked) return current.includes(path) ? current : [...current, path];
      return current.filter((item) => item !== path);
    });
  };

  const allSelected = candidates.length > 0 && selectedPaths.length === candidates.length;
  const someSelected = selectedPaths.length > 0 && !allSelected;

  const writeSelected = async () => {
    if (writing || scanning) return;
    const chosen = candidates.filter((material) => selectedPaths.includes(material.path));
    if (chosen.length === 0) return;
    const materialsFolderId = catalog.tree.folders.materials.id;
    if (!materialsFolderId || !catalog.exists) {
      setWriteError(RESEARCH_COPY.knowledgeBaseMissing);
      return;
    }
    setWriting(true);
    setWriteError(null);
    const allocated: { materialId: string; docTitle: string }[] = [];
    try {
      for (const material of chosen) {
        const materialId = nextMaterialId([...catalog.materials, ...allocated]);
        const docTitle = materialDocTitle(materialId, material.title);
        const content = renderMaterialDoc({
          materialId,
          name: material.title,
          materialType: material.materialType,
          source: RESEARCH_COPY.importResourceSource(material.path),
          collectedAt: todayISO(),
          relatedRequirements: [],
          status: "待处理",
          searchableText: material.content,
        });
        await createDoc.mutateAsync({
          title: docTitle,
          content,
          folderId: materialsFolderId,
          message: RESEARCH_COPY.importResourceMaterialMessage,
        });
        allocated.push({ materialId, docTitle });
      }
      refreshKnowledgeBase();
      onImported(RESEARCH_COPY.importResourceDone(allocated.map((item) => item.materialId).join("、")));
      onOpenChange(false);
    } catch (failure) {
      if (allocated.length > 0) refreshKnowledgeBase();
      setWriteError(`${RESEARCH_COPY.importResourceFailed}${errorText(failure)}`);
    } finally {
      setWriting(false);
    }
  };

  const noResources = resources !== null && resources.length === 0 && !loadingResources && !resourcesError;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        id="research-import-panel"
        data-import-dialog
        showCloseButton={false}
        className="min-w-0 grid-cols-1 gap-3 sm:max-w-[560px]"
      >
        <DialogHeader className="min-w-0 gap-0">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <DialogTitle className="flex min-w-0 flex-1 items-center gap-1.5 break-words text-caption font-semibold">
              <FolderGit className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 break-words">{RESEARCH_COPY.importResourceTitle}</span>
            </DialogTitle>
            <button
              type="button"
              aria-label={RESEARCH_COPY.importResourceClose}
              onClick={() => handleOpenChange(false)}
              disabled={writing}
              className={cn(
                "shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50",
                focusRing(),
              )}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </DialogHeader>

        <p className="min-w-0 break-words text-caption text-muted-foreground">
          {RESEARCH_COPY.importResourceHint}
        </p>

        <section aria-label={RESEARCH_COPY.importResourceResourcesLabel} className="grid min-w-0 gap-1.5">
          <p className="text-caption font-medium text-muted-foreground">
            {RESEARCH_COPY.importResourceResourcesLabel}
          </p>
          {loadingResources ? (
            <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
              <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {RESEARCH_COPY.importResourceLoadingResources}
            </p>
          ) : resourcesError ? (
            <div role="alert" className="grid gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive">
              <p className="flex min-w-0 items-start gap-1.5 break-words">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{resourcesError}</span>
              </p>
              <div>
                <Button type="button" size="xs" variant="outline" onClick={() => void loadResources()} disabled={loadingResources}>
                  {RESEARCH_COPY.importResourceRetry}
                </Button>
              </div>
            </div>
          ) : noResources ? (
            <p data-import-no-resources className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground">
              {RESEARCH_COPY.importResourceNoResources}
            </p>
          ) : resources ? (
            <ul className="grid min-w-0 gap-1">
              {resources.map((resource) => (
                <li
                  key={resource.id}
                  className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-caption"
                >
                  <Badge variant="secondary" className="shrink-0">
                    {resource.kind === "github_repo"
                      ? RESEARCH_COPY.importResourceSourceKindRepo
                      : RESEARCH_COPY.importResourceSourceKindLocal}
                  </Badge>
                  <span className="min-w-0 break-all font-medium text-foreground">{resource.label}</span>
                  <span className="min-w-0 break-all font-mono text-muted-foreground">
                    {resource.kind === "github_repo"
                      ? resource.ref
                        ? `${resource.url} @ ${resource.ref}`
                        : resource.url
                      : resource.localPath}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <form onSubmit={(event) => void scan(event)} className="grid min-w-0 gap-2">
          <div className="grid min-w-0 gap-1">
            <label htmlFor="research-import-scope" className="text-caption font-medium text-muted-foreground">
              {RESEARCH_COPY.importResourceScopeLabel}
            </label>
            <input
              id="research-import-scope"
              data-import-scope
              aria-label={RESEARCH_COPY.importResourceScopeLabel}
              value={scope}
              onChange={(event) => setScope(event.target.value)}
              disabled={scanning || writing || noResources}
              placeholder={RESEARCH_COPY.importResourceScopePlaceholder}
              className={inputClass}
            />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="ml-auto shrink-0"
              disabled={writing}
              onClick={() => handleOpenChange(false)}
            >
              {RESEARCH_COPY.materialCancelEdit}
            </Button>
            {scanning ? (
              <Button type="button" size="xs" variant="outline" className="shrink-0" onClick={cancelScan}>
                {RESEARCH_COPY.importResourceCancelScan}
              </Button>
            ) : null}
            <Button
              type="submit"
              size="xs"
              className="shrink-0"
              disabled={scanning || writing || loadingResources || noResources}
            >
              {scanning ? (
                <>
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {RESEARCH_COPY.importResourceScanning}
                </>
              ) : (
                RESEARCH_COPY.importResourceScan
              )}
            </Button>
          </div>
          {scanError ? (
            <p role="alert" className="flex min-w-0 items-start gap-1.5 break-words rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{scanError}</span>
            </p>
          ) : null}
        </form>

        {resultReply ? (
          <section data-import-result className="grid min-w-0 gap-2">
            <p role="status" className="min-w-0 break-words text-caption text-muted-foreground">
              {resultReply}
            </p>
            {candidates.length === 0 ? (
              <p data-import-empty className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground">
                {RESEARCH_COPY.importResourceResultEmpty}
              </p>
            ) : (
              <>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="flex min-w-0 items-center gap-1">
                    <Checkbox
                      id="research-import-select-all"
                      checked={allSelected}
                      indeterminate={someSelected}
                      disabled={writing}
                      onCheckedChange={(checked) =>
                        setSelectedPaths(checked === true ? candidates.map((material) => material.path) : [])
                      }
                      aria-label={RESEARCH_COPY.materialSelectAll}
                    />
                    <span className="whitespace-nowrap text-caption text-muted-foreground">
                      {RESEARCH_COPY.materialSelectAll}
                    </span>
                  </div>
                  <span className="text-caption font-medium text-foreground">
                    {RESEARCH_COPY.importResourceCandidatesTitle(candidates.length)}
                  </span>
                </div>
                <ul className="grid max-h-72 min-w-0 gap-1.5 overflow-y-auto pr-0.5">
                  {candidates.map((material) => {
                    const selected = selectedPaths.includes(material.path);
                    return (
                      <li key={material.path} className="min-w-0 rounded-md border bg-background p-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <Checkbox
                            className="mt-0.5 shrink-0"
                            checked={selected}
                            disabled={writing}
                            onCheckedChange={(checked) => togglePath(material.path, checked === true)}
                            aria-label={RESEARCH_COPY.importResourceCandidateSelect(material.title)}
                          />
                          <div className="grid min-w-0 flex-1 gap-1">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="min-w-0 break-words text-label font-medium text-foreground">
                                {material.title}
                              </span>
                              <Badge variant="secondary" className="shrink-0">
                                {material.materialType}
                              </Badge>
                            </div>
                            <span className="min-w-0 break-all font-mono text-caption text-muted-foreground">
                              {material.path}
                            </span>
                            <p className="min-w-0 break-words whitespace-pre-wrap text-caption text-muted-foreground">
                              {previewContent(material.content)}
                            </p>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="xs"
                    className="shrink-0"
                    disabled={writing || scanning || selectedPaths.length === 0}
                    onClick={() => void writeSelected()}
                  >
                    {writing ? (
                      <>
                        <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        {RESEARCH_COPY.importResourceWriting}
                      </>
                    ) : (
                      RESEARCH_COPY.importResourceWrite(selectedPaths.length)
                    )}
                  </Button>
                </div>
              </>
            )}
            {writeError ? (
              <p role="alert" className="flex min-w-0 items-start gap-1.5 break-words rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{writeError}</span>
              </p>
            ) : null}
          </section>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
