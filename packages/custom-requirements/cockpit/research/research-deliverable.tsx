"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import type { Project } from "@multica/core/types";
import { AlertCircle, Check, FileText } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import {
  askResearchDeliverableAssistant,
  fetchProjectKnowledgeBase,
  writeKnowledgeEntry,
} from "./api";
import { useAssistantAgent } from "../assistant-picker";
import { RESEARCH_COPY } from "./copy";
import {
  DELIVERABLE_LENGTHS,
  DELIVERABLE_SCOPES,
  DELIVERABLE_TEMPLATES,
  RESEARCH_DELIVERABLE_STAGE_IDS,
  assembleDeliverableContext,
  buildDeliverableAssistantMessage,
  buildDeliverableDocContent,
  buildDeliverableDocTitle,
  buildDeliverableWritebackEntry,
  buildLocalDeliverableBody,
  buildLocalDeliverableOutline,
  checkDeliverableDocument,
  deliverableDocBody,
  deliverableTemplate,
  extractDeliverableWritebackSuggestions,
  parseDeliverableDocMeta,
  replaceDeliverableBody,
  researchDeliverableDocs,
  resolveDeliverableWritebackTarget,
  setDeliverableStatus,
  validateDeliverableParams,
  defaultDeliverableParams,
  type DeliverableCheckIssue,
  type DeliverableLength,
  type DeliverableParams,
  type DeliverableScope,
  type DeliverableStatus,
  type DeliverableTemplateKey,
  type DeliverableWritebackSuggestion,
} from "./deliverable-model";
import { isRevisionConflict, materialDisplayName, type ProjectKnowledgeBase } from "./model";

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

const focusRing = () => "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

async function fetchDocVersions(docId: string): Promise<{ number: number }[]> {
  const listVersions = (api as unknown as {
    listDocVersions?: (id: string) => Promise<{ number: number }[]>;
  }).listDocVersions;
  if (typeof listVersions !== "function") return [];
  try {
    const rows = await listVersions(docId);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-label font-medium text-foreground">
        {label}
      </label>
      {children}
      {hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ErrorLine({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function StatusBadge({ status }: { status: DeliverableStatus }) {
  return (
    <Badge variant={status === "已定稿" ? "secondary" : status === "待审" ? "default" : "outline"}>
      {status}
    </Badge>
  );
}

function CheckIssueLine({ issue }: { issue: DeliverableCheckIssue }) {
  return (
    <li
      data-deliverable-check-issue={issue.kind}
      data-severity={issue.severity}
      className={cn(
        "break-words text-caption",
        issue.severity === "warning" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {issue.message}
    </li>
  );
}

function SourceList({
  label,
  items,
}: {
  label: string;
  items: readonly { id: string; title: string; status: string; confirmed: boolean; ref: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-1">
      <h4 className="text-caption font-medium text-muted-foreground">{label}</h4>
      <ul className="grid gap-1">
        {items.map((item) => (
          <li
            key={`${item.id}-${item.ref}`}
            data-deliverable-source={item.id}
            data-pending={item.confirmed ? undefined : "true"}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border px-2 py-1 text-caption",
              item.confirmed ? "bg-background" : "border-primary/30 bg-primary/5",
            )}
          >
            <span className="font-mono text-muted-foreground">{item.ref}</span>
            <span className="min-w-0 flex-1 break-words text-label">{item.title}</span>
            <Badge variant={item.confirmed ? "outline" : "secondary"}>
              {item.confirmed ? "已确认" : item.status || "待确认"}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface ResearchDeliverablePanelProps {
  project: Project;
  catalog: ProjectKnowledgeBase;
  refreshKnowledgeBase: () => void;
}

export function ResearchDeliverablePanel({
  project,
  catalog,
  refreshKnowledgeBase,
}: ResearchDeliverablePanelProps) {
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const projectName = catalog.projectName || project.title;
  const [templateKey, setTemplateKey] = useState<DeliverableTemplateKey>("research_report");
  const assistant = useAssistantAgent({
    wsId: project.workspace_id ?? "",
    requirementKey: project.id,
    kind: templateKey === "meeting_summary" ? "research_meeting" : "research_report",
  });
  const [params, setParams] = useState<DeliverableParams>(() => defaultDeliverableParams("research_report"));
  const [step, setStep] = useState<"params" | "outline" | "body" | "review">("params");
  const [outline, setOutline] = useState("");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState(() => buildDeliverableDocTitle(deliverableTemplate("research_report"), projectName));
  const [busy, setBusy] = useState<"outline" | "body" | "revise" | null>(null);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [liveDoc, setLiveDoc] = useState<{
    id: string;
    title: string;
    content: string;
    revision: number;
  } | null>(null);
  const [editBody, setEditBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [reviseInstruction, setReviseInstruction] = useState("");
  const [generationMethod, setGenerationMethod] = useState("AI 对话生成");
  const [versions, setVersions] = useState<{ number: number }[]>([]);
  const [writebackBusyKey, setWritebackBusyKey] = useState<string | null>(null);
  const [writebackNotice, setWritebackNotice] = useState<string | null>(null);
  const [writebackErrors, setWritebackErrors] = useState<Record<string, string>>({});
  const [writtenIds, setWrittenIds] = useState<Record<string, string>>({});
  const selectedDocRef = useRef<string | null>(null);

  const template = deliverableTemplate(templateKey);
  const context = useMemo(
    () =>
      assembleDeliverableContext({
        projectName,
        catalog,
        templateKey,
        params,
      }),
    [projectName, catalog, templateKey, params],
  );
  const existingDocs = useMemo(() => researchDeliverableDocs(catalog), [catalog]);

  useEffect(() => {
    selectedDocRef.current = selectedDocId;
    if (!selectedDocId) {
      setLiveDoc(null);
      setEditBody("");
      setVersions([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const doc = await api.getDoc(selectedDocId);
        if (cancelled || selectedDocRef.current !== selectedDocId) return;
        setLiveDoc({ id: doc.id, title: doc.title, content: doc.content, revision: doc.revision });
        setEditBody(deliverableDocBody(doc.content));
        const meta = parseDeliverableDocMeta(doc.content);
        const docTemplateKey: DeliverableTemplateKey = meta.docType.includes("会议")
          ? "meeting_summary"
          : "research_report";
        const docTemplate = deliverableTemplate(docTemplateKey);
        setTemplateKey(docTemplateKey);
        setParams(
          defaultDeliverableParams(docTemplateKey, {
            audience: meta.audience || docTemplate.defaultAudience,
            purpose: meta.purpose || docTemplate.defaultPurpose,
            scope: meta.scope === "对外" ? "对外" : "内部",
            relatedRequirements: meta.relatedRequirements,
            materialIds: meta.materialIds,
          }),
        );
        setGenerationMethod(meta.generationMethod || "AI 对话生成");
        setVersions([]);
        const rows = await fetchDocVersions(doc.id);
        if (!cancelled) setVersions(rows);
      } catch (loadError) {
        if (!cancelled) setError(`${RESEARCH_COPY.deliverable.saveFailed}${errorText(loadError)}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedDocId]);

  const selectTemplate = (key: DeliverableTemplateKey) => {
    setTemplateKey(key);
    setParams(defaultDeliverableParams(key));
    setTitle(buildDeliverableDocTitle(deliverableTemplate(key), projectName));
    setStep("params");
    setOutline("");
    setBody("");
    setSelectedDocId(null);
    setLiveDoc(null);
    setEditBody("");
    setAssistantNotice(null);
    setNotice(null);
    setError(null);
    setReviseInstruction("");
    setGenerationMethod("AI 对话生成");
    setWritebackNotice(null);
    setWritebackErrors({});
    setWrittenIds({});
  };

  const startNew = () => {
    setSelectedDocId(null);
    setLiveDoc(null);
    setEditBody("");
    setStep("params");
    setOutline("");
    setBody("");
    setTitle(buildDeliverableDocTitle(template, projectName));
    setAssistantNotice(null);
    setNotice(null);
    setError(null);
    setReviseInstruction("");
    setGenerationMethod("AI 对话生成");
    setWritebackNotice(null);
    setWritebackErrors({});
    setWrittenIds({});
  };

  const toggleMaterial = (materialId: string) => {
    setParams((current) => ({
      ...current,
      materialIds: current.materialIds.includes(materialId)
        ? current.materialIds.filter((id) => id !== materialId)
        : [...current.materialIds, materialId],
    }));
  };

  const generateOutline = async (targetContext: typeof context) => {
    setError(null);
    setAssistantNotice(null);
    setBusy("outline");
    try {
      const reply = await askResearchDeliverableAssistant({
        projectId: project.id,
        stageId: RESEARCH_DELIVERABLE_STAGE_IDS[templateKey],
        message: buildDeliverableAssistantMessage({ mode: "outline", context: targetContext }),
        materialIds: targetContext.materials.map((source) => source.id),
        agentId: assistant.agentId ?? undefined,
      });
      if (!reply.available) {
        setAssistantNotice(
          `${RESEARCH_COPY.deliverable.assistantUnavailable}${reply.reason}；${RESEARCH_COPY.deliverable.assistantFallback}`,
        );
        setOutline(buildLocalDeliverableOutline(targetContext));
        return;
      }
      setOutline(reply.reply);
    } catch (sendError) {
      setAssistantNotice(
        `${RESEARCH_COPY.deliverable.assistantFailed}${errorText(sendError)}；${RESEARCH_COPY.deliverable.assistantFallback}`,
      );
      setOutline(buildLocalDeliverableOutline(targetContext));
    } finally {
      setBusy(null);
    }
  };

  const generateBody = async (targetContext: typeof context) => {
    setError(null);
    setAssistantNotice(null);
    setBusy("body");
    try {
      const reply = await askResearchDeliverableAssistant({
        projectId: project.id,
        stageId: RESEARCH_DELIVERABLE_STAGE_IDS[templateKey],
        message: buildDeliverableAssistantMessage({
          mode: "body",
          context: targetContext,
          outline,
        }),
        materialIds: targetContext.materials.map((source) => source.id),
        agentId: assistant.agentId ?? undefined,
      });
      if (!reply.available) {
        setAssistantNotice(
          `${RESEARCH_COPY.deliverable.assistantUnavailable}${reply.reason}；${RESEARCH_COPY.deliverable.assistantFallback}`,
        );
        setGenerationMethod("本地离线草稿");
        setBody(buildLocalDeliverableBody(targetContext, outline));
        return;
      }
      setGenerationMethod("AI 对话生成");
      setBody(reply.reply);
    } catch (sendError) {
      setAssistantNotice(
        `${RESEARCH_COPY.deliverable.assistantFailed}${errorText(sendError)}；${RESEARCH_COPY.deliverable.assistantFallback}`,
      );
      setGenerationMethod("本地离线草稿");
      setBody(buildLocalDeliverableBody(targetContext, outline));
    } finally {
      setBusy(null);
    }
  };

  const submitParams = async (event: FormEvent) => {
    event.preventDefault();
    const problems = validateDeliverableParams(params);
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    if (templateKey === "meeting_summary" && params.materialIds.length === 0) {
      setError(RESEARCH_COPY.deliverable.materialsRequired);
      return;
    }
    setError(null);
    setNotice(null);
    setStep("outline");
    await generateOutline(context);
  };

  const confirmOutline = async () => {
    setError(null);
    setNotice(null);
    setStep("body");
    const nextContext = assembleDeliverableContext({
      projectName,
      catalog,
      templateKey,
      params,
    });
    await generateBody(nextContext);
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) {
      setError(RESEARCH_COPY.deliverable.createFailed);
      return;
    }
    if (!body.trim()) {
      setError(RESEARCH_COPY.deliverable.bodyRequired);
      return;
    }
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setError(RESEARCH_COPY.deliverable.noStagesFolder);
      return;
    }
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const nextContext = assembleDeliverableContext({
        projectName,
        catalog,
        templateKey,
        params,
      });
      const content = buildDeliverableDocContent({
        projectName,
        template,
        params,
        context: nextContext,
        body,
        status: "AI 草稿",
        generationMethod,
      });
      const created = await createDoc.mutateAsync({
        title: title.trim(),
        content,
        folderId,
        message: `调研工作台创建 ${template.docType}`,
      });
      const createdDoc = created as { id: string; title?: string; content?: string; revision?: number };
      setLiveDoc({
        id: createdDoc.id,
        title: createdDoc.title ?? title.trim(),
        content: createdDoc.content ?? content,
        revision: createdDoc.revision ?? 1,
      });
      setEditBody(deliverableDocBody(createdDoc.content ?? content));
      setSelectedDocId(createdDoc.id);
      setStep("review");
      setNotice(RESEARCH_COPY.deliverable.createdNotice(title.trim()));
      refreshKnowledgeBase();
    } catch (createError) {
      setError(`${RESEARCH_COPY.deliverable.createFailed}${errorText(createError)}`);
    } finally {
      setCreating(false);
    }
  };

  const saveRevision = async () => {
    if (!liveDoc || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const nextContent = replaceDeliverableBody(liveDoc.content, editBody);
      const updated = await updateDoc.mutateAsync({
        id: liveDoc.id,
        baseRevision: liveDoc.revision,
        content: nextContent,
        message: "调研工作台修订成稿",
      });
      const updatedDoc = updated as { content?: string; revision?: number; title?: string };
      const next = {
        id: liveDoc.id,
        title: updatedDoc.title ?? liveDoc.title,
        content: updatedDoc.content ?? nextContent,
        revision: updatedDoc.revision ?? liveDoc.revision + 1,
      };
      setLiveDoc(next);
      setEditBody(deliverableDocBody(next.content));
      const rows = await fetchDocVersions(next.id);
      if (selectedDocRef.current === next.id) setVersions(rows);
      setNotice(RESEARCH_COPY.deliverable.savedNotice(next.revision));
      refreshKnowledgeBase();
    } catch (saveError) {
      setError(`${RESEARCH_COPY.deliverable.saveFailed}${errorText(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  const reviseWithAssistant = async () => {
    if (!liveDoc || busy) return;
    setBusy("revise");
    setAssistantNotice(null);
    setError(null);
    try {
      const reply = await askResearchDeliverableAssistant({
        projectId: project.id,
        stageId: RESEARCH_DELIVERABLE_STAGE_IDS[templateKey],
        message: buildDeliverableAssistantMessage({
          mode: "revise",
          context,
          outline,
          body: editBody,
          instruction: reviseInstruction,
        }),
        materialIds: context.materials.map((source) => source.id),
        agentId: assistant.agentId ?? undefined,
      });
      if (!reply.available) {
        setAssistantNotice(`${RESEARCH_COPY.deliverable.reviseUnavailable}${reply.reason}`);
        return;
      }
      setEditBody(reply.reply);
      setNotice(RESEARCH_COPY.deliverable.reviseNotice);
    } catch (reviseError) {
      setAssistantNotice(`${RESEARCH_COPY.deliverable.assistantFailed}${errorText(reviseError)}`);
    } finally {
      setBusy(null);
    }
  };

  const changeStatus = async (target: DeliverableStatus) => {
    if (!liveDoc || statusBusy) return;
    if (editBody.trim() !== deliverableDocBody(liveDoc.content).trim()) {
      setError(RESEARCH_COPY.deliverable.statusDirtyHint);
      return;
    }
    setStatusBusy(true);
    setError(null);
    setNotice(null);
    try {
      const fresh = await api.getDoc(liveDoc.id);
      const nextContent = setDeliverableStatus(fresh.content, target);
      const updated = await updateDoc.mutateAsync({
        id: fresh.id,
        baseRevision: fresh.revision,
        content: nextContent,
        message: `调研工作台更新成稿状态：${target}`,
      });
      const updatedDoc = updated as { content?: string; revision?: number; title?: string };
      const next = {
        id: fresh.id,
        title: updatedDoc.title ?? liveDoc.title,
        content: updatedDoc.content ?? nextContent,
        revision: updatedDoc.revision ?? fresh.revision + 1,
      };
      setLiveDoc(next);
      setEditBody(deliverableDocBody(next.content));
      const rows = await fetchDocVersions(next.id);
      if (selectedDocRef.current === next.id) setVersions(rows);
      setNotice(RESEARCH_COPY.deliverable.statusChanged(target));
      refreshKnowledgeBase();
    } catch (statusError) {
      setError(`${RESEARCH_COPY.deliverable.statusFailed}${errorText(statusError)}`);
    } finally {
      setStatusBusy(false);
    }
  };

  const liveMeta = liveDoc ? parseDeliverableDocMeta(liveDoc.content) : null;
  const checkResult = liveDoc
    ? checkDeliverableDocument({ meta: liveMeta!, content: replaceDeliverableBody(liveDoc.content, editBody), catalog, context })
    : null;
  const suggestions = liveDoc
    ? extractDeliverableWritebackSuggestions({
        meta: liveMeta!,
        body: editBody,
        catalog,
        docRef: `${liveDoc.title}（${liveDoc.id}@${liveDoc.revision}）`,
      })
    : [];

  const writebackSuggestion = async (suggestion: DeliverableWritebackSuggestion) => {
    if (!liveDoc || writebackBusyKey) return;
    const key = suggestion.key;
    setWritebackNotice(null);
    setWritebackErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    if (suggestion.conflictWith) {
      setWritebackErrors((current) => ({
        ...current,
        [key]: RESEARCH_COPY.deliverable.writebackLocked(suggestion.conflictWith!),
      }));
      return;
    }
    setWritebackBusyKey(key);
    try {
      const fresh = await fetchProjectKnowledgeBase(project.id);
      const target = resolveDeliverableWritebackTarget(fresh, suggestion);
      if (!target || target.lockedExisting) {
        setWritebackErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.deliverable.writebackLocked(target?.existing?.id ?? suggestion.title),
        }));
        return;
      }
      if (target.docMissing || target.category.documents.length === 0) {
        setWritebackErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.deliverable.writebackFailed,
        }));
        return;
      }
      const built = buildDeliverableWritebackEntry(fresh, suggestion);
      if (!built) {
        setWritebackErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.deliverable.writebackFailed,
        }));
        return;
      }
      const doc = await api.getDoc(target.category.documents[0]!.id);
      await writeKnowledgeEntry({
        projectId: project.id,
        categoryKey: built.category.key,
        docId: doc.id,
        baseRevision: doc.revision,
        action: "upsert",
        entry: built.entry,
        message: `调研成稿写回 ${built.entry.id}`,
      });
      setWrittenIds((current) => ({ ...current, [key]: built.entry.id }));
      setWritebackNotice(RESEARCH_COPY.deliverable.writebackDone(built.entry.id));
      refreshKnowledgeBase();
    } catch (writeError) {
      const conflict = isRevisionConflict(writeError);
      setWritebackErrors((current) => ({
        ...current,
        [key]: `${conflict ? RESEARCH_COPY.deliverable.writebackConflict : RESEARCH_COPY.deliverable.writebackFailed}${errorText(writeError)}`,
      }));
      if (conflict) refreshKnowledgeBase();
    } finally {
      setWritebackBusyKey(null);
    }
  };

  return (
    <section aria-label={RESEARCH_COPY.deliverable.title} data-research-deliverable className="grid min-h-0 gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.deliverable.title}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.hint}</p>
      </div>

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {existingDocs.length === 0 ? (
        <p
          data-deliverable-existing-empty
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed bg-muted/20 px-2.5 py-1.5 text-caption text-muted-foreground"
        >
          <span className="font-medium text-foreground">{RESEARCH_COPY.deliverable.existingTitle}</span>
          <span>{RESEARCH_COPY.deliverable.existingEmpty}</span>
        </p>
      ) : (
        <section aria-label={RESEARCH_COPY.deliverable.existingTitle} className="grid gap-2 rounded-xl border bg-card p-3">
          <h3 className="text-label font-semibold">{RESEARCH_COPY.deliverable.existingTitle}</h3>
          <ul className="grid gap-1">
            {existingDocs.map((doc) => {
              const meta = doc.versionNote;
              const active = selectedDocId === doc.docId;
              return (
                <li key={doc.docId ?? doc.docTitle}>
                  <button
                    type="button"
                    data-deliverable-doc={doc.docId ?? doc.docTitle}
                    aria-pressed={active}
                    disabled={!doc.docId}
                    onClick={() => {
                      setSelectedDocId(doc.docId);
                      setStep("review");
                      setNotice(null);
                      setError(null);
                      setAssistantNotice(null);
                      const docType = doc.category === "会议纪要" ? "meeting_summary" : "research_report";
                      setTemplateKey(docType);
                      setTitle(doc.docTitle);
                    }}
                    className={cn(
                      "flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40 disabled:opacity-60",
                      focusRing(),
                      active ? "border-primary/40 bg-primary/5" : "bg-background",
                    )}
                  >
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-label font-medium">{doc.docTitle}</span>
                    <Badge variant="outline">{doc.category}</Badge>
                    <span className="text-muted-foreground">{meta || `r${doc.revision ?? 0}`}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {selectedDocId && liveDoc ? (
        <section aria-label={RESEARCH_COPY.deliverable.detailTitle} className="grid gap-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="break-words font-heading text-title-sm font-semibold">{liveDoc.title}</h3>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                <StatusBadge status={liveMeta!.status} />
                <Badge variant="outline">{liveMeta!.docType}</Badge>
                <span>{`revision ${liveDoc.revision}`}</span>
                {liveMeta!.materialIds.length > 0 ? (
                  <span>{`关联素材：${liveMeta!.materialIds.join("、")}`}</span>
                ) : null}
                {liveMeta!.relatedRequirements.length > 0 ? (
                  <span>{`关联需求：${liveMeta!.relatedRequirements.join("、")}`}</span>
                ) : null}
              </div>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={startNew}>
              {RESEARCH_COPY.deliverable.backToNew}
            </Button>
          </div>

          <div className="grid gap-2">
            <Field id="deliverable-edit-body" label={RESEARCH_COPY.deliverable.bodyEditorLabel}>
              <Textarea
                id="deliverable-edit-body"
                data-deliverable-editor
                aria-label={RESEARCH_COPY.deliverable.bodyEditorLabel}
                value={editBody}
                onChange={(event) => setEditBody(event.target.value)}
                rows={12}
                className="font-mono text-caption"
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={saving} onClick={() => void saveRevision()}>
                {saving ? RESEARCH_COPY.deliverable.saving : RESEARCH_COPY.deliverable.saveRevision}
              </Button>
              {liveMeta!.status !== "已定稿" ? (
                <>
                  {liveMeta!.status === "AI 草稿" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={statusBusy}
                      data-deliverable-status="待审"
                      onClick={() => void changeStatus("待审")}
                    >
                      {RESEARCH_COPY.deliverable.markReview}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={statusBusy}
                    data-deliverable-status="已定稿"
                    title={RESEARCH_COPY.deliverable.markFinal}
                    onClick={() => void changeStatus("已定稿")}
                  >
                    {RESEARCH_COPY.deliverable.markFinal}
                  </Button>
                </>
              ) : (
                <span className="text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.finalDisabled}</span>
              )}
            </div>
          </div>

          <div className="grid gap-2 rounded-lg border bg-muted/20 p-3">
            <h4 className="flex items-center gap-1.5 text-label font-semibold">
              {RESEARCH_COPY.deliverable.reviseLabel}
            </h4>
            {assistant.picker}
            <Textarea
              aria-label={RESEARCH_COPY.deliverable.reviseLabel}
              data-deliverable-revise-input
              value={reviseInstruction}
              onChange={(event) => setReviseInstruction(event.target.value)}
              rows={2}
              placeholder={RESEARCH_COPY.deliverable.revisePlaceholder}
              className="text-caption"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void reviseWithAssistant()}
              >
                {busy === "revise" ? RESEARCH_COPY.deliverable.revising : RESEARCH_COPY.deliverable.reviseButton}
              </Button>
              {assistantNotice ? (
                <p role="status" className="text-caption text-muted-foreground">
                  {assistantNotice}
                </p>
              ) : null}
            </div>
          </div>

          {error ? <ErrorLine>{error}</ErrorLine> : null}

          <section aria-label={RESEARCH_COPY.deliverable.checkTitle} className="grid gap-1.5 rounded-lg border bg-muted/20 p-3">
            <h4 className="text-label font-semibold">{RESEARCH_COPY.deliverable.checkTitle}</h4>
            {checkResult && checkResult.issues.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.checkOk}</p>
            ) : (
              <ul className="grid gap-0.5">
                {checkResult?.issues.map((issue, index) => (
                  <CheckIssueLine key={`${issue.kind}-${index}`} issue={issue} />
                ))}
              </ul>
            )}
          </section>

          <section aria-label={RESEARCH_COPY.deliverable.versionsTitle(versions.length)} className="grid gap-1">
            <h4 className="text-label font-semibold">
              {RESEARCH_COPY.deliverable.versionsTitle(versions.length)}
            </h4>
            {versions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.versionsEmpty}</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5 text-caption">
                {versions.map((version) => (
                  <li key={version.number} className="rounded-md border bg-background px-2 py-0.5">
                    {`v${version.number}`}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label={RESEARCH_COPY.deliverable.writebackTitle} className="grid gap-2 rounded-lg border bg-muted/20 p-3">
            <h4 className="text-label font-semibold">{RESEARCH_COPY.deliverable.writebackTitle}</h4>
            <p className="text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.writebackHint}</p>
            {suggestions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.writebackEmpty}</p>
            ) : (
              <ul className="grid gap-2">
                {suggestions.map((suggestion) => {
                  const writtenId = writtenIds[suggestion.key];
                  const busyWriting = writebackBusyKey === suggestion.key;
                  const suggestionError = writebackErrors[suggestion.key];
                  return (
                    <li
                      key={suggestion.key}
                      data-deliverable-suggestion={suggestion.key}
                      data-suggestion-kind={suggestion.kind}
                    >
                      <article className="grid gap-1.5 rounded-md border bg-card p-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline">{suggestion.label}</Badge>
                          <span className="text-caption text-muted-foreground">{suggestion.categoryKey}</span>
                        </div>
                        <p className="break-words text-label font-medium">{suggestion.title}</p>
                        <p className="break-words text-caption text-muted-foreground">{suggestion.source}</p>
                        {suggestion.conflictWith ? (
                          <ErrorLine>
                            {RESEARCH_COPY.deliverable.writebackLocked(suggestion.conflictWith)}
                          </ErrorLine>
                        ) : null}
                        {suggestionError ? <ErrorLine>{suggestionError}</ErrorLine> : null}
                        <div className="flex flex-wrap items-center gap-2">
                          {writtenId ? (
                            <Badge variant="secondary" data-deliverable-written={writtenId}>
                              <Check className="size-3" aria-hidden="true" />
                              {`已写回 ${writtenId}`}
                            </Badge>
                          ) : (
                            <Button
                              type="button"
                              size="xs"
                              disabled={writebackBusyKey !== null || Boolean(suggestion.conflictWith)}
                              onClick={() => void writebackSuggestion(suggestion)}
                            >
                              {busyWriting
                                ? RESEARCH_COPY.deliverable.writebackWriting
                                : RESEARCH_COPY.deliverable.writebackConfirm}
                            </Button>
                          )}
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ul>
            )}
            {writebackNotice ? (
              <p role="status" className="text-caption text-muted-foreground">
                {writebackNotice}
              </p>
            ) : null}
          </section>
        </section>
      ) : selectedDocId ? (
        <p role="status" className="text-caption text-muted-foreground">
          {RESEARCH_COPY.loadingKnowledgeBase}
        </p>
      ) : (
        <>
          <div className="grid gap-1">
            <span className="text-caption font-medium text-muted-foreground">
              {RESEARCH_COPY.deliverable.templateLabel}
            </span>
            <div
              role="tablist"
              aria-label={RESEARCH_COPY.deliverable.templateLabel}
              data-deliverable-template-switch
              className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-lg border bg-muted/30 p-1"
            >
              {DELIVERABLE_TEMPLATES.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  role="tab"
                  data-deliverable-template={entry.key}
                  aria-selected={entry.key === templateKey}
                  onClick={() => selectTemplate(entry.key)}
                  className={cn(
                    "rounded-md border px-3 py-1.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                    focusRing(),
                    entry.key === templateKey
                      ? "border-primary/50 bg-primary/15 font-semibold text-primary shadow-sm"
                      : "border-transparent bg-transparent text-muted-foreground hover:bg-background/70",
                  )}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <p className="text-caption text-muted-foreground">{template.description}</p>
          </div>

          {step === "params" ? (
            <form
              aria-label={RESEARCH_COPY.deliverable.paramsTitle}
              onSubmit={submitParams}
              className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
            >
              <div className="sticky top-0 z-10 flex flex-wrap items-start justify-between gap-2 rounded-lg border bg-card/95 p-2.5 shadow-[var(--surface-shadow)] sm:col-span-2">
                <div className="min-w-0">
                  <h3 className="text-label font-semibold">{RESEARCH_COPY.deliverable.paramsTitle}</h3>
                  <p className="mt-0.5 text-caption text-muted-foreground">
                    {RESEARCH_COPY.deliverable.paramsHint}
                  </p>
                </div>
                <Button
                  type="submit"
                  size="sm"
                  className="shrink-0"
                  disabled={busy !== null}
                  data-deliverable-confirm-params
                >
                  {busy === "outline"
                    ? RESEARCH_COPY.deliverable.outlineGenerating
                    : RESEARCH_COPY.deliverable.confirmParams}
                </Button>
              </div>
              <Field id="deliverable-audience" label={RESEARCH_COPY.deliverable.audienceLabel}>
                <input
                  id="deliverable-audience"
                  value={params.audience}
                  onChange={(event) => setParams((current) => ({ ...current, audience: event.target.value }))}
                  className={inputClass}
                />
              </Field>
              <Field id="deliverable-purpose" label={RESEARCH_COPY.deliverable.purposeLabel}>
                <input
                  id="deliverable-purpose"
                  value={params.purpose}
                  onChange={(event) => setParams((current) => ({ ...current, purpose: event.target.value }))}
                  className={inputClass}
                />
              </Field>
              <Field id="deliverable-scope" label={RESEARCH_COPY.deliverable.scopeLabel}>
                <select
                  id="deliverable-scope"
                  value={params.scope}
                  onChange={(event) =>
                    setParams((current) => ({ ...current, scope: event.target.value as DeliverableScope }))
                  }
                  className={inputClass}
                >
                  {DELIVERABLE_SCOPES.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="deliverable-length" label={RESEARCH_COPY.deliverable.lengthLabel}>
                <select
                  id="deliverable-length"
                  value={params.length}
                  onChange={(event) =>
                    setParams((current) => ({ ...current, length: event.target.value as DeliverableLength }))
                  }
                  className={inputClass}
                >
                  {DELIVERABLE_LENGTHS.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="sm:col-span-2">
                <Field id="deliverable-related" label={RESEARCH_COPY.deliverable.relatedLabel}>
                  <input
                    id="deliverable-related"
                    value={params.relatedRequirements.join("、")}
                    onChange={(event) =>
                      setParams((current) => ({
                        ...current,
                        relatedRequirements: event.target.value
                          .split(/[、,，\s]+/)
                          .map((item) => item.trim())
                          .filter(Boolean),
                      }))
                    }
                    placeholder={RESEARCH_COPY.deliverable.relatedPlaceholder}
                    className={inputClass}
                  />
                </Field>
              </div>
              <div className="sm:col-span-2">
                <Field id="deliverable-instruction" label={RESEARCH_COPY.deliverable.hint}>
                  <Textarea
                    id="deliverable-instruction"
                    value={params.instruction}
                    onChange={(event) => setParams((current) => ({ ...current, instruction: event.target.value }))}
                    rows={2}
                    className="text-caption"
                  />
                </Field>
              </div>
              <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
                <legend className="px-1 text-label font-medium">{RESEARCH_COPY.deliverable.materialsLabel}</legend>
                {catalog.materials.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.materialsEmpty}</p>
                ) : (
                  <div className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2">
                    {catalog.materials.map((material) => (
                      <label key={material.docId ?? material.materialId} className="flex min-w-0 items-center gap-2 text-label">
                        <input
                          type="checkbox"
                          data-deliverable-material={material.materialId}
                          checked={params.materialIds.includes(material.materialId)}
                          onChange={() => toggleMaterial(material.materialId)}
                        />
                        <span className="min-w-0 truncate">
                          <span className="mr-1 font-mono text-caption text-muted-foreground">
                            {material.materialId}
                          </span>
                          {materialDisplayName(material)}
                        </span>
                        <span className="shrink-0 text-caption text-muted-foreground">
                          {material.materialType}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>

              <section aria-label={RESEARCH_COPY.deliverable.sourcesTitle} className="grid gap-2 rounded-xl border bg-muted/20 p-3 sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-label font-semibold">{RESEARCH_COPY.deliverable.sourcesTitle}</h3>
                    <p data-deliverable-sources-summary className="text-caption text-muted-foreground">
                      {RESEARCH_COPY.deliverable.sourcesSummary(
                        context.materials.length,
                        context.knowledge.length,
                        context.openQuestions.length,
                      )}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-expanded={sourcesOpen}
                    data-deliverable-sources-toggle
                    onClick={() => setSourcesOpen((value) => !value)}
                  >
                    {sourcesOpen
                      ? RESEARCH_COPY.deliverable.sourcesCollapse
                      : RESEARCH_COPY.deliverable.sourcesExpand}
                  </Button>
                </div>
                {sourcesOpen ? (
                  <div data-deliverable-sources-detail className="grid gap-2">
                    <SourceList label={RESEARCH_COPY.deliverable.sourceKindMaterial} items={context.materials} />
                    <SourceList label={RESEARCH_COPY.deliverable.sourceKindKnowledge} items={context.knowledge} />
                    <SourceList label={RESEARCH_COPY.deliverable.sourceKindOq} items={context.openQuestions} />
                  </div>
                ) : null}
              </section>

              {context.gaps.length > 0 ? (
                <section
                  aria-label={RESEARCH_COPY.deliverable.sourceGapsTitle}
                  data-deliverable-gaps
                  className="grid gap-1 rounded-lg border border-primary/30 bg-primary/5 p-2 sm:col-span-2"
                >
                  <h4 className="text-caption font-medium">{RESEARCH_COPY.deliverable.sourceGapsTitle}</h4>
                  <ul className="grid gap-0.5">
                    {context.gaps.map((gap) => (
                      <li key={gap} data-deliverable-gap={gap} className="break-words text-caption text-muted-foreground">
                        {gap}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {error ? <div className="sm:col-span-2"><ErrorLine>{error}</ErrorLine></div> : null}
            </form>
          ) : null}

          {step === "outline" ? (
            <section aria-label={RESEARCH_COPY.deliverable.outlineTitle} className="grid gap-3 rounded-xl border bg-card p-4">
              <div>
                <h3 className="text-label font-semibold">{RESEARCH_COPY.deliverable.outlineTitle}</h3>
                <p className="mt-0.5 text-caption text-muted-foreground">
                  {RESEARCH_COPY.deliverable.outlineHint}
                </p>
              </div>
              {assistantNotice ? (
                <p role="status" data-assistant-notice className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption">
                  {assistantNotice}
                </p>
              ) : null}
              <Field id="deliverable-outline" label={RESEARCH_COPY.deliverable.outlineLabel}>
                <Textarea
                  id="deliverable-outline"
                  aria-label={RESEARCH_COPY.deliverable.outlineLabel}
                  value={outline}
                  onChange={(event) => setOutline(event.target.value)}
                  rows={8}
                  className="font-mono text-caption"
                />
              </Field>
              {error ? <ErrorLine>{error}</ErrorLine> : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void generateOutline(context)}>
                  {busy === "outline"
                    ? RESEARCH_COPY.deliverable.outlineGenerating
                    : RESEARCH_COPY.deliverable.generateOutline}
                </Button>
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => void confirmOutline()}>
                  {RESEARCH_COPY.deliverable.confirmOutline}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => {
                    setStep("params");
                    setError(null);
                    setAssistantNotice(null);
                  }}
                >
                  {RESEARCH_COPY.deliverable.backToParams}
                </Button>
              </div>
            </section>
          ) : null}

          {step === "body" ? (
            <form
              aria-label={RESEARCH_COPY.deliverable.bodyTitle}
              onSubmit={submitCreate}
              className="grid gap-3 rounded-xl border bg-card p-4"
            >
              <div>
                <h3 className="text-label font-semibold">{RESEARCH_COPY.deliverable.bodyTitle}</h3>
                <p className="mt-0.5 text-caption text-muted-foreground">{RESEARCH_COPY.deliverable.bodyHint}</p>
              </div>
              {assistantNotice ? (
                <p role="status" data-assistant-notice className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption">
                  {assistantNotice}
                </p>
              ) : null}
              <Field id="deliverable-title" label={RESEARCH_COPY.deliverable.titleLabel}>
                <input
                  id="deliverable-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field id="deliverable-body" label={RESEARCH_COPY.deliverable.bodyLabel}>
                <Textarea
                  id="deliverable-body"
                  aria-label={RESEARCH_COPY.deliverable.bodyLabel}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  rows={14}
                  className="font-mono text-caption"
                />
              </Field>
              {error ? <ErrorLine>{error}</ErrorLine> : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" disabled={creating || busy !== null}>
                  {creating ? RESEARCH_COPY.deliverable.creating : RESEARCH_COPY.deliverable.createDraft}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void confirmOutline()}>
                  {busy === "body"
                    ? RESEARCH_COPY.deliverable.bodyGenerating
                    : RESEARCH_COPY.deliverable.generateBody}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => {
                    setStep("outline");
                    setError(null);
                  }}
                >
                  {RESEARCH_COPY.deliverable.backToOutline}
                </Button>
              </div>
            </form>
          ) : null}
        </>
      )}
    </section>
  );
}
