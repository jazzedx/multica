"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { docDetailOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import type { Project } from "@multica/core/types";
import {
  AlertCircle,
  ArrowRight,
  Check,
  Download,
  FileText,
  LoaderCircle,
  Plus,
  Send,
  Sparkles,
} from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { useAssistantAgent } from "../assistant-picker";
import { askDocsAssistant } from "./api";
import { DOCS_COPY } from "./copy";
import { buildStageDocContent, type DocsCatalog } from "./model";
import {
  activeSpecRequirement,
  buildCoverageReport,
  buildUedModel,
  deriveAcceptance,
  evaluateUed,
  extractAssetIds,
  generatePrdDraft,
  generateStateDraft,
  generateUedDraft,
  parsePrdSpec,
  parseSpecFieldLines,
  renderPrdSpec,
  renderUedExportHtml,
  replaceStageDocBody,
  splitSpecLines,
  studioAssets,
  studioDecisionDocs,
  syncChangedRules,
  upsertSpecRequirement,
  type CoverageReport,
  type PrdSpec,
  type SpecRequirement,
  type StudioAssetDomain,
  type StudioDraft,
  type UedEvaluation,
  type UedField,
  type UedModel,
} from "./studio-model";
import { useDocsKnowledgeChanges } from "./use-knowledge-base";

export interface SpecStudioProps {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  selectedRequirementId?: string | null;
  parentRequirementId?: string | null;
  onRefreshCatalog: () => void;
  onChanged: () => void;
}

type StudioView = "split" | "prd" | "ued" | "coverage";
type UedViewport = "desktop" | "mobile";

interface StudioDocRef {
  docId: string;
  title: string;
  revision: number | null;
  relatedRequirements: readonly string[];
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  draft?: StudioDraft;
}

interface SpecEditForm {
  id: string;
  title: string;
  priority: string;
  refs: string;
  description: string;
  fields: string;
  interactions: string;
  acceptance: string;
}

const STUDIO_INPUT =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];

const ASSET_DOMAIN_ORDER: readonly StudioAssetDomain[] = ["mod", "flow", "rule", "const"];

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function stageDocsOfCategory(catalog: DocsCatalog, category: string): StudioDocRef[] {
  return catalog.stageDocs.flatMap((doc) =>
    doc.docId && doc.category.trim() === category
      ? [
          {
            docId: doc.docId,
            title: doc.docTitle,
            revision: doc.revision,
            relatedRequirements: doc.relatedRequirements,
          },
        ]
      : [],
  );
}

function pickActiveDoc(
  docs: readonly StudioDocRef[],
  choice: string | null,
  selectedRequirementId: string | null,
): StudioDocRef | null {
  if (choice) {
    const chosen = docs.find((doc) => doc.docId === choice);
    if (chosen) return chosen;
  }
  if (selectedRequirementId) {
    const wanted = selectedRequirementId.toUpperCase();
    const related = docs.find((doc) =>
      doc.relatedRequirements.some((id) => id.toUpperCase() === wanted),
    );
    if (related) return related;
  }
  return docs[0] ?? null;
}

function withLocalDoc(docs: readonly StudioDocRef[], local: StudioDocRef | null): StudioDocRef[] {
  if (!local || docs.some((doc) => doc.docId === local.docId)) return [...docs];
  return [local, ...docs];
}

export function SpecStudio({
  wsId,
  project,
  catalog,
  selectedRequirementId = null,
  parentRequirementId = null,
  onRefreshCatalog,
  onChanged,
}: SpecStudioProps) {
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: selectedRequirementId ?? project.id,
    kind: "docs_copilot",
  });
  const assets = useMemo(() => studioAssets(catalog), [catalog]);
  const decisionDocs = useMemo(() => studioDecisionDocs(catalog), [catalog]);

  const [prdChoice, setPrdChoice] = useState<string | null>(null);
  const [uedChoice, setUedChoice] = useState<string | null>(null);
  const [localPrdDoc, setLocalPrdDoc] = useState<StudioDocRef | null>(null);
  const [localUedDoc, setLocalUedDoc] = useState<StudioDocRef | null>(null);
  const [viewMode, setViewMode] = useState<StudioView>("split");
  const [mainTab, setMainTab] = useState<"canvas" | "copilot">("canvas");
  const [queueOpen, setQueueOpen] = useState(false);
  const mainTabsId = useId();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creatingDoc, setCreatingDoc] = useState(false);
  const [savingPrd, setSavingPrd] = useState(false);
  const [savingUed, setSavingUed] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const prdDocs = useMemo(
    () => withLocalDoc(stageDocsOfCategory(catalog, "PRD"), localPrdDoc),
    [catalog, localPrdDoc],
  );
  const uedDocs = useMemo(
    () => withLocalDoc(stageDocsOfCategory(catalog, "UED"), localUedDoc),
    [catalog, localUedDoc],
  );
  const activePrdRef = useMemo(
    () => pickActiveDoc(prdDocs, prdChoice, selectedRequirementId),
    [prdDocs, prdChoice, selectedRequirementId],
  );
  const activeUedRef = useMemo(
    () => pickActiveDoc(uedDocs, uedChoice, selectedRequirementId),
    [uedDocs, uedChoice, selectedRequirementId],
  );

  const prdDocId = activePrdRef?.docId ?? null;
  const prdDetail = useQuery({
    ...docDetailOptions(wsId, prdDocId ?? ""),
    enabled: Boolean(prdDocId),
  });

  const [prdDraft, setPrdDraft] = useState("");
  const [prdDirty, setPrdDirty] = useState(false);
  const loadedPrdId = useRef<string | null>(null);

  useEffect(() => {
    const data = prdDetail.data;
    if (!data) return;
    if (loadedPrdId.current === data.id) return;
    loadedPrdId.current = data.id;
    setPrdDraft(data.content);
    setPrdDirty(false);
  }, [prdDetail.data]);

  useEffect(() => {
    if (!prdDocId) {
      loadedPrdId.current = null;
      setPrdDraft("");
      setPrdDirty(false);
      return;
    }
    if (loadedPrdId.current === prdDocId) return;
    loadedPrdId.current = null;
    setPrdDraft("");
    setPrdDirty(false);
  }, [prdDocId]);

  const spec = useMemo(() => parsePrdSpec(prdDraft), [prdDraft]);
  const [selectedReqId, setSelectedReqId] = useState<string | null>(null);
  const [editingReqId, setEditingReqId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<SpecEditForm | null>(null);

  useEffect(() => {
    setSelectedReqId(null);
    setEditingReqId(null);
    setEditForm(null);
  }, [prdDocId]);

  const activeReq = useMemo(
    () => activeSpecRequirement(spec, selectedReqId),
    [spec, selectedReqId],
  );
  const uedModel = useMemo(
    () => (activeReq ? buildUedModel(activeReq) : null),
    [activeReq],
  );

  const [uedViewport, setUedViewport] = useState<UedViewport>("desktop");
  const [uedValues, setUedValues] = useState<Record<string, string>>({});
  const [uedTouched, setUedTouched] = useState<Record<string, boolean>>({});
  const [uedSubmitted, setUedSubmitted] = useState(false);
  const [uedSuccess, setUedSuccess] = useState<string | null>(null);

  useEffect(() => {
    setUedValues({});
    setUedTouched({});
    setUedSubmitted(false);
    setUedSuccess(null);
  }, [activeReq?.id]);

  const uedEvaluation = useMemo(
    () => (uedModel ? evaluateUed(uedModel, uedValues) : null),
    [uedModel, uedValues],
  );

  const coverage = useMemo(() => buildCoverageReport(catalog, spec), [catalog, spec]);

  const [mountedIds, setMountedIds] = useState<string[]>([]);
  const mountedAssets = useMemo(
    () => assets.filter((asset) => mountedIds.includes(asset.id)),
    [assets, mountedIds],
  );
  const toggleMounted = (id: string) => {
    setMountedIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  const changes = useDocsKnowledgeChanges(wsId, project.id, catalog.exists);
  const [ackedRuleIds, setAckedRuleIds] = useState<string[]>([]);
  const changedRuleIds = useMemo(() => {
    const entries = changes?.entries ?? {};
    const ruleIds = new Set(
      assets.filter((asset) => asset.domain === "rule").map((asset) => asset.id),
    );
    const result = new Set<string>();
    for (const requirement of spec.requirements) {
      const refs = new Set<string>([
        ...requirement.ruleRefs.map((ref) => ref.toUpperCase()),
        ...requirement.fields.flatMap((field) =>
          field.ruleRefs.map((ref) => ref.toUpperCase()),
        ),
      ]);
      for (const ref of refs) {
        if (!ruleIds.has(ref) || ackedRuleIds.includes(ref)) continue;
        const change = entries[ref];
        if (change && (change.change === "revised" || change.change === "added")) {
          result.add(ref);
        }
      }
    }
    return [...result];
  }, [changes, spec, assets, ackedRuleIds]);

  const registerLocalPrd = (ref: StudioDocRef) => {
    setLocalPrdDoc(ref);
    setPrdChoice(ref.docId);
    loadedPrdId.current = ref.docId;
  };
  const registerLocalUed = (ref: StudioDocRef) => {
    setLocalUedDoc(ref);
    setUedChoice(ref.docId);
  };

  const reportError = (prefix: string, cause: unknown) => {
    setNotice(null);
    setError(`${prefix}${errorText(cause)}`);
  };

  const createStageDoc = async (
    category: "PRD" | "UED",
    title: string,
    body: string,
  ): Promise<{ ref: StudioDocRef; content: string }> => {
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) throw new Error(DOCS_COPY.noStagesFolder);
    const related = selectedRequirementId ? [selectedRequirementId] : [];
    const content = buildStageDocContent({
      title,
      project: catalog.projectName || project.title,
      relatedRequirements: related,
      ...(parentRequirementId && selectedRequirementId
        ? { parentRequirement: parentRequirementId, splitItem: selectedRequirementId }
        : {}),
      category,
      versionNote: "v1",
      sourceKnowledgeIds: mountedIds,
      body,
    });
    const created = await createDoc.mutateAsync({
      title,
      content,
      folderId,
      message: `创建阶段文档 ${category}`,
    });
    return {
      ref: {
        docId: created.id,
        title: created.title || title,
        revision: created.revision ?? 1,
        relatedRequirements: related,
      },
      content: created.content || content,
    };
  };

  const persistPrdContent = async (content: string, titleHint: string): Promise<string> => {
    if (activePrdRef) {
      const current = await api.getDoc(activePrdRef.docId);
      const updated = await updateDoc.mutateAsync({
        id: current.id,
        baseRevision: current.revision,
        content,
        message: "Spec Studio PRD edit",
      });
      return updated.content || content;
    }
    const created = await createStageDoc("PRD", titleHint, content);
    registerLocalPrd(created.ref);
    setPrdDraft(created.content);
    return created.content;
  };

  const persistUedBody = async (
    body: string,
    titleHint: string,
  ): Promise<{ docId: string; title: string }> => {
    if (activeUedRef) {
      const current = await api.getDoc(activeUedRef.docId);
      const content = replaceStageDocBody(current.content, body);
      const updated = await updateDoc.mutateAsync({
        id: current.id,
        baseRevision: current.revision,
        content,
        message: "Spec Studio UED sync",
      });
      return { docId: updated.id, title: updated.title || activeUedRef.title };
    }
    const created = await createStageDoc("UED", titleHint, body);
    registerLocalUed(created.ref);
    return { docId: created.ref.docId, title: created.ref.title };
  };

  const buildUedBody = (specValue: PrdSpec, requirementId: string | null) =>
    generateUedDraft(specValue, requirementId)?.content ?? "<!-- 暂无 UED 内容 -->";

  const savePrd = async () => {
    if (savingPrd) return;
    setSavingPrd(true);
    setNotice(null);
    setError(null);
    try {
      await persistPrdContent(
        prdDraft,
        `SPEC-01 ${activeReq?.title ?? project.title} 规格书`,
      );
      setPrdDirty(false);
      setNotice(DOCS_COPY.studio.savedPrd);
      onRefreshCatalog();
      onChanged();
    } catch (saveError) {
      reportError(DOCS_COPY.studio.savePrdFailed, saveError);
    } finally {
      setSavingPrd(false);
    }
  };

  const saveUed = async () => {
    if (savingUed) return;
    if (spec.requirements.length === 0) {
      setError(DOCS_COPY.studio.copilotNeedPrd);
      return;
    }
    setSavingUed(true);
    setNotice(null);
    setError(null);
    try {
      const saved = await persistUedBody(
        buildUedBody(spec, activeReq?.id ?? null),
        `UED-01 ${activeReq?.title ?? project.title} 交互原型`,
      );
      setUedChoice(saved.docId);
      setNotice(DOCS_COPY.studio.savedUed);
      onRefreshCatalog();
      onChanged();
    } catch (saveError) {
      reportError(DOCS_COPY.studio.saveUedFailed, saveError);
    } finally {
      setSavingUed(false);
    }
  };

  const createPrdDocument = async () => {
    if (creatingDoc) return;
    setCreatingDoc(true);
    setNotice(null);
    setError(null);
    try {
      const created = await createStageDoc("PRD", `SPEC-01 ${project.title} 规格书`, "");
      registerLocalPrd(created.ref);
      setPrdDraft(created.content);
      setPrdDirty(false);
      onRefreshCatalog();
      onChanged();
    } catch (createError) {
      reportError(DOCS_COPY.studio.createDocFailed, createError);
    } finally {
      setCreatingDoc(false);
    }
  };

  const createUedDocument = async () => {
    if (creatingDoc) return;
    setCreatingDoc(true);
    setNotice(null);
    setError(null);
    try {
      const created = await createStageDoc(
        "UED",
        `UED-01 ${activeReq?.title ?? project.title} 交互原型`,
        buildUedBody(spec, activeReq?.id ?? null),
      );
      registerLocalUed(created.ref);
      onRefreshCatalog();
      onChanged();
    } catch (createError) {
      reportError(DOCS_COPY.studio.createDocFailed, createError);
    } finally {
      setCreatingDoc(false);
    }
  };

  const syncToKnowledgeBase = async () => {
    if (syncing) return;
    if (spec.requirements.length === 0 && !prdDraft.trim()) {
      setError(DOCS_COPY.studio.copilotNeedPrd);
      return;
    }
    setSyncing(true);
    setNotice(null);
    setError(null);
    try {
      if (activePrdRef) {
        await persistPrdContent(
          prdDraft,
          `SPEC-01 ${activeReq?.title ?? project.title} 规格书`,
        );
      } else {
        const created = await createStageDoc(
          "PRD",
          `SPEC-01 ${activeReq?.title ?? project.title} 规格书`,
          renderPrdSpec(spec),
        );
        registerLocalPrd(created.ref);
        setPrdDraft(created.content);
      }
      await persistUedBody(
        buildUedBody(spec, activeReq?.id ?? null),
        `UED-01 ${activeReq?.title ?? project.title} 交互原型`,
      );
      setPrdDirty(false);
      setNotice(DOCS_COPY.studio.syncedKb);
      onRefreshCatalog();
      onChanged();
    } catch (syncError) {
      reportError(DOCS_COPY.studio.syncFailed, syncError);
    } finally {
      setSyncing(false);
    }
  };

  const startEdit = (requirement: SpecRequirement) => {
    setEditingReqId(requirement.id);
    setEditForm({
      id: requirement.id,
      title: requirement.title,
      priority: requirement.priority,
      refs: requirement.ruleRefs.join("、"),
      description: requirement.description,
      fields: requirement.fields
        .map((field) =>
          [field.name, field.control, field.validation, field.ruleRefs.join("、")].join(" | "),
        )
        .join("\n"),
      interactions: requirement.interactions.join("\n"),
      acceptance: requirement.acceptance.join("\n"),
    });
  };

  const applyEdit = () => {
    if (!editForm) return;
    const updated: SpecRequirement = {
      id: editForm.id,
      title: editForm.title.trim() || editForm.id,
      priority: editForm.priority.trim() || "P1",
      ruleRefs: extractAssetIds(editForm.refs),
      description: editForm.description.trim(),
      fields: parseSpecFieldLines(editForm.fields),
      interactions: splitSpecLines(editForm.interactions),
      acceptance: splitSpecLines(editForm.acceptance),
    };
    setPrdDraft((current) => upsertSpecRequirement(current, updated));
    setPrdDirty(true);
    setEditingReqId(null);
    setEditForm(null);
    setSelectedReqId(updated.id);
    setNotice(DOCS_COPY.studio.editApplied);
  };

  const syncRipple = () => {
    if (changedRuleIds.length === 0) return;
    const result = syncChangedRules(spec, assets, changedRuleIds);
    if (result.addedCount > 0) {
      setPrdDraft(renderPrdSpec(result.spec));
      setPrdDirty(true);
      setNotice(DOCS_COPY.studio.rippleSynced(result.addedCount));
    } else {
      setNotice(DOCS_COPY.studio.rippleNoChange);
    }
    setAckedRuleIds((current) => [...new Set([...current, ...changedRuleIds])]);
  };

  const messageSeq = useRef(0);
  const pushMessage = (role: "user" | "assistant", content: string, draft?: StudioDraft) => {
    messageSeq.current += 1;
    const id = `studio-msg-${messageSeq.current}`;
    setMessages((current) => [...current, { id, role, content, draft }]);
  };

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [copilotInput, setCopilotInput] = useState("");
  const [thinking, setThinking] = useState(false);

  const runQuick = (action: "prd" | "ued" | "state" | "check") => {
    setError(null);
    setNotice(null);
    if (action === "prd") {
      if (mountedAssets.length === 0) {
        setError(DOCS_COPY.studio.copilotNeedAssets);
        return;
      }
      const draft = generatePrdDraft(spec, mountedAssets);
      pushMessage("user", DOCS_COPY.studio.quickPrd);
      if (!draft) {
        pushMessage("assistant", DOCS_COPY.studio.copilotNeedAssets);
        return;
      }
      pushMessage("assistant", DOCS_COPY.studio.copilotLocalMessage, draft);
      return;
    }
    if (action === "ued") {
      if (spec.requirements.length === 0) {
        setError(DOCS_COPY.studio.copilotNeedPrd);
        return;
      }
      const draft = generateUedDraft(spec, activeReq?.id ?? null);
      pushMessage("user", DOCS_COPY.studio.quickUed);
      if (!draft) {
        pushMessage("assistant", DOCS_COPY.studio.copilotNeedPrd);
        return;
      }
      pushMessage("assistant", DOCS_COPY.studio.copilotLocalMessage, draft);
      return;
    }
    if (action === "state") {
      const draft = generateStateDraft(catalog, mountedAssets);
      pushMessage("user", DOCS_COPY.studio.quickState);
      if (!draft) {
        pushMessage("assistant", DOCS_COPY.studio.copilotNeedFlow);
        setError(DOCS_COPY.studio.copilotNeedFlow);
        return;
      }
      pushMessage("assistant", DOCS_COPY.studio.copilotLocalMessage, draft);
      return;
    }
    const report = buildCoverageReport(catalog, spec);
    pushMessage("user", DOCS_COPY.studio.quickCheck);
    const uncoveredText = report.uncovered.map((item) => item.rule.id).join("、");
    pushMessage(
      "assistant",
      `${DOCS_COPY.studio.copilotCheckMessage(
        report.covered,
        report.total,
        report.uncovered.length,
        report.percent,
      )} ${
        uncoveredText
          ? `${DOCS_COPY.studio.coverageUncoveredTitle}：${uncoveredText}`
          : DOCS_COPY.studio.copilotCheckOk
      }`,
    );
    setViewMode("coverage");
  };

  const sendMessage = async () => {
    const text = copilotInput.trim();
    if (!text) {
      setError(DOCS_COPY.studio.copilotInputRequired);
      return;
    }
    if (thinking) return;
    setError(null);
    setNotice(null);
    pushMessage("user", text);
    setCopilotInput("");
    setThinking(true);
    try {
      const reply = await askDocsAssistant({
        projectId: project.id,
        message: text,
        contextRefs: mountedIds,
        agentId: assistant.agentId ?? undefined,
      });
      if (!reply.available) {
        pushMessage("assistant", DOCS_COPY.studio.copilotAssistantUnavailable(reply.reason));
        return;
      }
      let draft: StudioDraft | undefined;
      const parsed = parsePrdSpec(reply.reply);
      if (parsed.requirements.length > 0) {
        const requirement = parsed.requirements[0]!;
        draft = {
          kind: "prd",
          title: `${requirement.id} ${requirement.title}`,
          summary: DOCS_COPY.studio.archiveKindPrd,
          content: reply.reply,
          requirement,
        };
      }
      pushMessage("assistant", reply.reply, draft);
    } catch (sendError) {
      pushMessage("assistant", `${DOCS_COPY.studio.copilotAssistantFailed}${errorText(sendError)}`);
    } finally {
      setThinking(false);
    }
  };

  const applyDraft = async (draft: StudioDraft) => {
    setNotice(null);
    setError(null);
    if (draft.kind === "prd") {
      const requirement = draft.requirement;
      if (!requirement) {
        setError(DOCS_COPY.studio.archiveDraftEmpty);
        return;
      }
      const nextDraft = upsertSpecRequirement(prdDraft, requirement);
      setPrdDraft(nextDraft);
      setSelectedReqId(requirement.id);
      setViewMode("split");
      try {
        if (activePrdRef) {
          await persistPrdContent(nextDraft, `SPEC-01 ${requirement.title} 规格书`);
        } else {
          const created = await createStageDoc(
            "PRD",
            `SPEC-01 ${requirement.title} 规格书`,
            renderPrdSpec({ preamble: "", requirements: [requirement] }),
          );
          registerLocalPrd(created.ref);
          setPrdDraft(created.content);
        }
        setPrdDirty(false);
        setNotice(DOCS_COPY.studio.archiveAppliedPrd);
        setMainTab("canvas");
        onRefreshCatalog();
        onChanged();
      } catch (applyError) {
        setPrdDirty(true);
        reportError(DOCS_COPY.studio.syncFailed, applyError);
      }
      return;
    }
    if (draft.kind === "ued") {
      try {
        const saved = await persistUedBody(
          draft.content,
          `UED-01 ${activeReq?.title ?? project.title} 交互原型`,
        );
        setUedChoice(saved.docId);
        setViewMode("ued");
        setNotice(DOCS_COPY.studio.archiveAppliedUed);
        setMainTab("canvas");
        onRefreshCatalog();
        onChanged();
      } catch (applyError) {
        reportError(DOCS_COPY.studio.saveUedFailed, applyError);
      }
      return;
    }
    const next = prdDraft.trim()
      ? `${prdDraft.trimEnd()}\n\n${draft.content}\n`
      : `${draft.content}\n`;
    setPrdDraft(next);
    setPrdDirty(true);
    try {
      if (activePrdRef) {
        await persistPrdContent(next, `SPEC-01 ${activeReq?.title ?? project.title} 规格书`);
        setPrdDirty(false);
      } else {
        const created = await createStageDoc("PRD", `STATE-01 ${draft.title}`, draft.content);
        registerLocalPrd(created.ref);
        setPrdDraft(created.content);
        setPrdDirty(false);
      }
      setNotice(DOCS_COPY.studio.archiveAppliedState);
      setMainTab("canvas");
      onRefreshCatalog();
      onChanged();
    } catch (applyError) {
      setPrdDirty(true);
      reportError(DOCS_COPY.studio.syncFailed, applyError);
    }
  };

  const archiveDraft = async (draft: StudioDraft) => {
    setNotice(null);
    setError(null);
    try {
      if (draft.kind === "prd") {
        if (draft.requirement) {
          if (activePrdRef) {
            const next = upsertSpecRequirement(prdDraft, draft.requirement);
            await persistPrdContent(next, `SPEC-01 ${draft.requirement.title} 规格书`);
            setPrdDraft(next);
            setPrdDirty(false);
          } else {
            const created = await createStageDoc(
              "PRD",
              `SPEC-01 ${draft.requirement.title} 规格书`,
              draft.content,
            );
            registerLocalPrd(created.ref);
            setPrdDraft(created.content);
            setPrdDirty(false);
          }
        } else {
          await createStageDoc("PRD", `SPEC-${draft.title}`, draft.content);
        }
      } else if (draft.kind === "ued") {
        const saved = await persistUedBody(draft.content, `UED-01 ${draft.title}`);
        setUedChoice(saved.docId);
      } else {
        await createStageDoc("PRD", `STATE-01 ${draft.title}`, draft.content);
      }
      setNotice(DOCS_COPY.studio.archiveArchived(draft.title));
      onRefreshCatalog();
      onChanged();
    } catch (archiveError) {
      reportError(DOCS_COPY.studio.archiveArchiveFailed, archiveError);
    }
  };

  const deriveTestsFromDraft = async (draft: StudioDraft) => {
    setNotice(null);
    setError(null);
    const requirement = draft.requirement;
    if (!requirement) {
      setError(DOCS_COPY.studio.archiveDeriveEmpty);
      return;
    }
    const lines = deriveAcceptance(requirement).filter(
      (line) => !requirement.acceptance.includes(line),
    );
    const updated: SpecRequirement = {
      ...requirement,
      acceptance: [...requirement.acceptance, ...lines],
    };
    const next = upsertSpecRequirement(prdDraft, updated);
    setPrdDraft(next);
    setSelectedReqId(updated.id);
    setViewMode("split");
    try {
      if (activePrdRef) {
        await persistPrdContent(next, `SPEC-01 ${updated.title} 规格书`);
      } else {
        const created = await createStageDoc(
          "PRD",
          `SPEC-01 ${updated.title} 规格书`,
          renderPrdSpec({ preamble: "", requirements: [updated] }),
        );
        registerLocalPrd(created.ref);
        setPrdDraft(created.content);
      }
      setPrdDirty(false);
      setNotice(DOCS_COPY.studio.archiveDerived);
      onRefreshCatalog();
      onChanged();
    } catch (deriveError) {
      setPrdDirty(true);
      reportError(DOCS_COPY.studio.savePrdFailed, deriveError);
    }
  };

  const downloadHtml = (filename: string, content: string) => {
    setNotice(null);
    setError(null);
    try {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        throw new Error(DOCS_COPY.studio.exportReady);
      }
      const blob = new Blob([content], { type: "text/html;charset=utf-8" });
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
      setNotice(DOCS_COPY.studio.exportReady);
    } catch (exportError) {
      reportError(DOCS_COPY.studio.exportFailed, exportError);
    }
  };

  const exportSpec = () => {
    if (!uedModel || !activeReq) {
      setError(DOCS_COPY.studio.copilotNeedPrd);
      return;
    }
    downloadHtml(`SPEC-UED-${activeReq.id}.html`, renderUedExportHtml(uedModel, spec));
  };

  const exportDemo = () => {
    if (!uedModel || !activeReq) {
      setError(DOCS_COPY.studio.copilotNeedPrd);
      return;
    }
    downloadHtml(`UED-${activeReq.id}.html`, renderUedExportHtml(uedModel));
  };

  const onUedValueChange = (field: UedField, value: string) => {
    setUedValues((current) => ({ ...current, [field.name]: value }));
    setUedTouched((current) => ({ ...current, [field.name]: true }));
    setUedSubmitted(false);
    setUedSuccess(null);
  };

  const markUedTouched = (field: UedField) => {
    setUedTouched((current) => ({ ...current, [field.name]: true }));
  };

  const submitUed = () => {
    if (!uedModel || !uedEvaluation) return;
    setUedSubmitted(true);
    if (uedEvaluation.valid) {
      setUedSuccess(DOCS_COPY.studio.uedSubmitSuccess(uedModel.title));
    } else {
      setUedSuccess(null);
    }
  };

  const locateUncoveredRule = (ruleId: string) => {
    setMountedIds((current) => (current.includes(ruleId) ? current : [...current, ruleId]));
    setNotice(DOCS_COPY.studio.assetReferenced);
  };

  const viewButton = (mode: StudioView, label: string) => (
    <button
      key={mode}
      type="button"
      data-view={mode}
      aria-pressed={viewMode === mode}
      onClick={() => setViewMode(mode)}
      className={cn(
        "rounded-md px-2.5 py-1 text-label transition-colors duration-150",
        "hover:text-foreground",
        focusRing(),
        "motion-reduce:transition-none",
        viewMode === mode
          ? "bg-background font-medium text-foreground shadow-sm"
          : "text-muted-foreground",
      )}
    >
      {label}
    </button>
  );

  const onMainTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    current: "canvas" | "copilot",
  ) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = current === "canvas" ? "copilot" : "canvas";
    setMainTab(next);
    document.getElementById(`${mainTabsId}-tab-${next}`)?.focus();
  };

  return (
    <div className="@container/wb flex min-h-0 min-w-0 flex-1 flex-col" data-spec-studio>
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-3 @min-[812px]/wb:grid-cols-[240px_minmax(0,1fr)]">
      <div className="col-span-full @min-[812px]/wb:hidden">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-queue-toggle
          onClick={() => setQueueOpen(true)}
        >
          {DOCS_COPY.studio.queueToggle(assets.length)}
        </Button>
      </div>

      <aside
        aria-label={DOCS_COPY.studio.leftColumnLabel}
        className="hidden min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-xl border bg-card p-3 @min-[812px]/wb:flex"
      >
        <div>
          <h3 className="text-label font-semibold">{DOCS_COPY.studio.assetsTitle}</h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.studio.assetsHint}
          </p>
        </div>
        {assets.length === 0 ? (
          <p className="rounded-lg border border-dashed px-2.5 py-2 text-caption text-muted-foreground">
            {DOCS_COPY.studio.assetsEmpty}
          </p>
        ) : (
          <div className="grid max-h-[42%] gap-2 overflow-y-auto pr-1">
            {ASSET_DOMAIN_ORDER.map((domain) => {
              const domainAssets = assets.filter((asset) => asset.domain === domain);
              if (domainAssets.length === 0) return null;
              return (
                <section
                  key={domain}
                  aria-label={DOCS_COPY.studio.domainLabels[domain]}
                  data-asset-domain={domain}
                  className="grid gap-1"
                >
                  <h4 className="text-caption font-medium text-muted-foreground">
                    {DOCS_COPY.studio.domainLabels[domain]}
                  </h4>
                  <ul className="grid gap-1">
                    {domainAssets.map((asset) => {
                      const referenced = mountedIds.includes(asset.id);
                      return (
                        <li
                          key={asset.id}
                          data-asset={asset.id}
                          className="flex min-w-0 items-start justify-between gap-1.5 rounded-lg border bg-background px-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <p className="break-words text-caption font-medium text-foreground">
                              <span className="mr-1 font-mono text-muted-foreground">
                                {asset.id}
                              </span>
                              {asset.title}
                            </p>
                            <Badge
                              variant={asset.locked ? "secondary" : "outline"}
                              className="mt-1"
                            >
                              {asset.locked
                                ? DOCS_COPY.studio.assetLocked
                                : DOCS_COPY.studio.assetPending}
                            </Badge>
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant={referenced ? "secondary" : "outline"}
                            aria-label={DOCS_COPY.studio.assetReferenceLabel(asset.id)}
                            aria-pressed={referenced}
                            onClick={() => toggleMounted(asset.id)}
                          >
                            {referenced ? (
                              <Check aria-hidden="true" />
                            ) : (
                              <Plus aria-hidden="true" />
                            )}
                            {referenced
                              ? DOCS_COPY.studio.assetReferenced
                              : DOCS_COPY.studio.assetReference}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto border-t pt-3">
          <h3 className="text-label font-semibold">{DOCS_COPY.studio.archiveTitle}</h3>
          <div className="mt-2 grid gap-2.5">
            <section aria-label={DOCS_COPY.studio.archivePrdFolder} className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.studio.archivePrdFolder}
              </h4>
              {prdDocs.length === 0 ? (
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.studio.archivePrdEmpty}
                </p>
              ) : (
                <ul className="grid gap-1">
                  {prdDocs.map((doc) => (
                    <li key={doc.docId}>
                      <button
                        type="button"
                        data-prd-doc={doc.docId}
                        aria-pressed={activePrdRef?.docId === doc.docId}
                        aria-label={DOCS_COPY.studio.archiveSelectLabel(doc.title)}
                        onClick={() => setPrdChoice(doc.docId)}
                        className={cn(
                          "flex w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-caption transition-colors duration-150",
                          "hover:bg-muted/40",
                          focusRing(),
                          "motion-reduce:transition-none",
                          activePrdRef?.docId === doc.docId
                            ? "border-primary/40 bg-primary/5 font-medium"
                            : "bg-background",
                        )}
                      >
                        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 break-words">{doc.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label={DOCS_COPY.studio.archiveUedFolder} className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.studio.archiveUedFolder}
              </h4>
              {uedDocs.length === 0 ? (
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.studio.archiveUedEmpty}
                </p>
              ) : (
                <ul className="grid gap-1">
                  {uedDocs.map((doc) => (
                    <li key={doc.docId}>
                      <button
                        type="button"
                        data-ued-doc={doc.docId}
                        aria-pressed={activeUedRef?.docId === doc.docId}
                        aria-label={DOCS_COPY.studio.archiveSelectLabel(doc.title)}
                        onClick={() => setUedChoice(doc.docId)}
                        className={cn(
                          "flex w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-caption transition-colors duration-150",
                          "hover:bg-muted/40",
                          focusRing(),
                          "motion-reduce:transition-none",
                          activeUedRef?.docId === doc.docId
                            ? "border-primary/40 bg-primary/5 font-medium"
                            : "bg-background",
                        )}
                      >
                        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 break-words">{doc.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label={DOCS_COPY.studio.archiveAdrFolder} className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.studio.archiveAdrFolder}
              </h4>
              {decisionDocs.length === 0 ? (
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.studio.archiveDecisionEmpty}
                </p>
              ) : (
                <ul className="grid gap-1">
                  {decisionDocs.map((doc) => (
                    <li
                      key={doc.docId ?? doc.docTitle}
                      className="flex min-w-0 items-center gap-1.5 rounded-lg border bg-background px-2 py-1.5 text-caption"
                    >
                      <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">{doc.docTitle}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </aside>

      <Sheet open={queueOpen} onOpenChange={setQueueOpen}>
        <SheetContent side="left" className="w-[min(320px,85vw)] overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{DOCS_COPY.studio.queueSheetTitle}</SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-4 pb-4">
            <div>
              <h3 className="text-label font-semibold">{DOCS_COPY.studio.assetsTitle}</h3>
              <p className="mt-0.5 text-caption text-muted-foreground">
                {DOCS_COPY.studio.assetsHint}
              </p>
            </div>
            {assets.length === 0 ? (
              <p className="rounded-lg border border-dashed px-2.5 py-2 text-caption text-muted-foreground">
                {DOCS_COPY.studio.assetsEmpty}
              </p>
            ) : (
              <div className="grid max-h-[42%] gap-2 overflow-y-auto pr-1">
                {ASSET_DOMAIN_ORDER.map((domain) => {
                  const domainAssets = assets.filter((asset) => asset.domain === domain);
                  if (domainAssets.length === 0) return null;
                  return (
                    <section
                      key={domain}
                      aria-label={DOCS_COPY.studio.domainLabels[domain]}
                      data-asset-domain={domain}
                      className="grid gap-1"
                    >
                      <h4 className="text-caption font-medium text-muted-foreground">
                        {DOCS_COPY.studio.domainLabels[domain]}
                      </h4>
                      <ul className="grid gap-1">
                        {domainAssets.map((asset) => {
                          const referenced = mountedIds.includes(asset.id);
                          return (
                            <li
                              key={asset.id}
                              data-asset={asset.id}
                              className="flex min-w-0 items-start justify-between gap-1.5 rounded-lg border bg-background px-2 py-1.5"
                            >
                              <div className="min-w-0">
                                <p className="break-words text-caption font-medium text-foreground">
                                  <span className="mr-1 font-mono text-muted-foreground">
                                    {asset.id}
                                  </span>
                                  {asset.title}
                                </p>
                                <Badge
                                  variant={asset.locked ? "secondary" : "outline"}
                                  className="mt-1"
                                >
                                  {asset.locked
                                    ? DOCS_COPY.studio.assetLocked
                                    : DOCS_COPY.studio.assetPending}
                                </Badge>
                              </div>
                              <Button
                                type="button"
                                size="xs"
                                variant={referenced ? "secondary" : "outline"}
                                aria-label={DOCS_COPY.studio.assetReferenceLabel(asset.id)}
                                aria-pressed={referenced}
                                onClick={() => toggleMounted(asset.id)}
                              >
                                {referenced ? (
                                  <Check aria-hidden="true" />
                                ) : (
                                  <Plus aria-hidden="true" />
                                )}
                                {referenced
                                  ? DOCS_COPY.studio.assetReferenced
                                  : DOCS_COPY.studio.assetReference}
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto border-t pt-3">
              <h3 className="text-label font-semibold">{DOCS_COPY.studio.archiveTitle}</h3>
              <div className="mt-2 grid gap-2.5">
                <section aria-label={DOCS_COPY.studio.archivePrdFolder} className="grid gap-1">
                  <h4 className="text-caption font-medium text-muted-foreground">
                    {DOCS_COPY.studio.archivePrdFolder}
                  </h4>
                  {prdDocs.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.studio.archivePrdEmpty}
                    </p>
                  ) : (
                    <ul className="grid gap-1">
                      {prdDocs.map((doc) => (
                        <li key={doc.docId}>
                          <button
                            type="button"
                            data-prd-doc={doc.docId}
                            aria-pressed={activePrdRef?.docId === doc.docId}
                            aria-label={DOCS_COPY.studio.archiveSelectLabel(doc.title)}
                            onClick={() => setPrdChoice(doc.docId)}
                            className={cn(
                              "flex w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-caption transition-colors duration-150",
                              "hover:bg-muted/40",
                              focusRing(),
                              "motion-reduce:transition-none",
                              activePrdRef?.docId === doc.docId
                                ? "border-primary/40 bg-primary/5 font-medium"
                                : "bg-background",
                            )}
                          >
                            <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 break-words">{doc.title}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section aria-label={DOCS_COPY.studio.archiveUedFolder} className="grid gap-1">
                  <h4 className="text-caption font-medium text-muted-foreground">
                    {DOCS_COPY.studio.archiveUedFolder}
                  </h4>
                  {uedDocs.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.studio.archiveUedEmpty}
                    </p>
                  ) : (
                    <ul className="grid gap-1">
                      {uedDocs.map((doc) => (
                        <li key={doc.docId}>
                          <button
                            type="button"
                            data-ued-doc={doc.docId}
                            aria-pressed={activeUedRef?.docId === doc.docId}
                            aria-label={DOCS_COPY.studio.archiveSelectLabel(doc.title)}
                            onClick={() => setUedChoice(doc.docId)}
                            className={cn(
                              "flex w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-caption transition-colors duration-150",
                              "hover:bg-muted/40",
                              focusRing(),
                              "motion-reduce:transition-none",
                              activeUedRef?.docId === doc.docId
                                ? "border-primary/40 bg-primary/5 font-medium"
                                : "bg-background",
                            )}
                          >
                            <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 break-words">{doc.title}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section aria-label={DOCS_COPY.studio.archiveAdrFolder} className="grid gap-1">
                  <h4 className="text-caption font-medium text-muted-foreground">
                    {DOCS_COPY.studio.archiveAdrFolder}
                  </h4>
                  {decisionDocs.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.studio.archiveDecisionEmpty}
                    </p>
                  ) : (
                    <ul className="grid gap-1">
                      {decisionDocs.map((doc) => (
                        <li
                          key={doc.docId ?? doc.docTitle}
                          className="flex min-w-0 items-center gap-1.5 rounded-lg border bg-background px-2 py-1.5 text-caption"
                        >
                          <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 break-words">{doc.docTitle}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <main
        aria-label={DOCS_COPY.studio.centerColumnLabel}
        className="@container/main flex min-h-0 min-w-0 flex-col gap-3"
      >
        <div
          role="tablist"
          aria-label={DOCS_COPY.studio.mainTabsLabel}
          className="flex flex-wrap items-center gap-1 self-start rounded-lg bg-muted/60 p-1"
        >
          {(
            [
              ["canvas", DOCS_COPY.studio.tabCanvas],
              ["copilot", DOCS_COPY.studio.tabCopilot],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`${mainTabsId}-tab-${key}`}
              data-studio-tab={key}
              aria-selected={mainTab === key}
              aria-controls={`${mainTabsId}-panel-${key}`}
              tabIndex={mainTab === key ? 0 : -1}
              onClick={() => setMainTab(key)}
              onKeyDown={(event) => onMainTabKeyDown(event, key)}
              className={cn(
                "rounded-md px-3 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:text-foreground",
                focusRing(),
                "motion-reduce:transition-none",
                mainTab === key
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div
          role="tabpanel"
          id={`${mainTabsId}-panel-canvas`}
          aria-labelledby={`${mainTabsId}-tab-canvas`}
          hidden={mainTab !== "canvas"}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl border bg-card px-3 py-2.5">
            <div className="min-w-0">
              <h2 className="font-heading text-title-sm font-semibold">
                {DOCS_COPY.studio.title}
              </h2>
              <p className="mt-0.5 text-caption text-muted-foreground">
                {activePrdRef
                  ? DOCS_COPY.studio.versionLabel(
                      `${activePrdRef.title}${activePrdRef.revision !== null ? ` · revision ${activePrdRef.revision}` : ""}`,
                    )
                  : DOCS_COPY.studio.prdEmptyTitle}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!activeReq}
                onClick={exportSpec}
              >
                <Download aria-hidden="true" />
                {DOCS_COPY.studio.exportSpec}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={syncing}
                onClick={() => void syncToKnowledgeBase()}
              >
                {syncing ? (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <ArrowRight aria-hidden="true" />
                )}
                {syncing ? DOCS_COPY.studio.syncingKb : DOCS_COPY.studio.syncKb}
              </Button>
            </div>
          </div>

          <div
            role="group"
            aria-label={DOCS_COPY.studio.viewSwitcherLabel}
            className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1"
          >
            {viewButton("split", DOCS_COPY.studio.viewSplit)}
            {viewButton("prd", DOCS_COPY.studio.viewPrd)}
            {viewButton("ued", DOCS_COPY.studio.viewUed)}
            {viewButton("coverage", DOCS_COPY.studio.viewCoverage)}
          </div>

          {notice ? (
            <p
              role="status"
              className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
            >
              {notice}
            </p>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
            >
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          ) : null}

          {changedRuleIds.length > 0 ? (
            <div
              role="alert"
              data-ripple-bar
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-caption text-amber-900"
            >
              <div className="min-w-0">
                <p className="font-medium">
                  {DOCS_COPY.studio.rippleTitle(changedRuleIds.join("、"))}
                </p>
                <p className="mt-0.5">{DOCS_COPY.studio.rippleHint}</p>
              </div>
              <Button type="button" size="xs" variant="outline" onClick={syncRipple}>
                {DOCS_COPY.studio.rippleSync}
              </Button>
            </div>
          ) : null}

          {viewMode === "coverage" ? (
            <StudioCoverageView
              report={coverage}
              spec={spec}
              onLocateRule={locateUncoveredRule}
            />
          ) : (
            <div
              className={cn(
                "grid min-h-0 gap-3",
                viewMode === "split" ? "@min-[960px]/main:grid-cols-2" : "grid-cols-1",
              )}
            >
              {viewMode !== "ued" ? (
                <StudioPrdPane
                  activePrdRef={activePrdRef}
                  loading={prdDetail.isLoading && !prdDraft}
                  loadError={prdDetail.isError ? DOCS_COPY.studio.prdLoadFailed : null}
                  creatingDoc={creatingDoc}
                  savingPrd={savingPrd}
                  prdDirty={prdDirty}
                  spec={spec}
                  activeReqId={activeReq?.id ?? null}
                  editingReqId={editingReqId}
                  editForm={editForm}
                  onSelectReq={setSelectedReqId}
                  onStartEdit={startEdit}
                  onCancelEdit={() => {
                    setEditingReqId(null);
                    setEditForm(null);
                  }}
                  onChangeEdit={(next) => setEditForm(next)}
                  onApplyEdit={applyEdit}
                  onCreatePrd={() => void createPrdDocument()}
                  onSavePrd={() => void savePrd()}
                />
              ) : null}
              {viewMode !== "prd" ? (
                <StudioUedPane
                  model={uedModel}
                  evaluation={uedEvaluation}
                  values={uedValues}
                  touched={uedTouched}
                  submitted={uedSubmitted}
                  success={uedSuccess}
                  viewport={uedViewport}
                  onChangeViewport={setUedViewport}
                  onChangeValue={onUedValueChange}
                  onBlurField={markUedTouched}
                  onSubmit={submitUed}
                  onExportDemo={exportDemo}
                  creatingDoc={creatingDoc}
                  creatingUed={!activeUedRef}
                  onSaveUed={() => void saveUed()}
                  savingUed={savingUed}
                  onCreateUed={() => void createUedDocument()}
                />
              ) : null}
            </div>
          )}
        </div>

        <div
          role="tabpanel"
          id={`${mainTabsId}-panel-copilot`}
          aria-labelledby={`${mainTabsId}-tab-copilot`}
          hidden={mainTab !== "copilot"}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-xl border bg-card p-3"
        >
        <div>
          <h3 className="text-label font-semibold">{DOCS_COPY.studio.copilotTitle}</h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.studio.copilotContextLabel}
          </p>
          <div className="mt-1 flex flex-wrap gap-1.5" data-copilot-context>
            {mountedAssets.length === 0 ? (
              <span className="text-caption text-muted-foreground">
                {DOCS_COPY.studio.copilotContextEmpty}
              </span>
            ) : (
              mountedAssets.map((asset) => (
                <span
                  key={asset.id}
                  data-context-ref={asset.id}
                  className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono text-caption"
                >
                  {`@${asset.id}`}
                  <button
                    type="button"
                    aria-label={DOCS_COPY.studio.copilotContextRemove(asset.id)}
                    onClick={() => toggleMounted(asset.id)}
                    className={cn("rounded-md px-0.5 text-muted-foreground hover:text-foreground", focusRing())}
                  >
                    {"×"}
                  </button>
                </span>
              ))
            )}
          </div>
        </div>

        <div className="grid gap-1.5">
          <h4 className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.studio.copilotQuickLabel}
          </h4>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => runQuick("prd")}
            >
              <Plus aria-hidden="true" />
              {DOCS_COPY.studio.quickPrd}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => runQuick("ued")}
            >
              <Plus aria-hidden="true" />
              {DOCS_COPY.studio.quickUed}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => runQuick("state")}
            >
              <Plus aria-hidden="true" />
              {DOCS_COPY.studio.quickState}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => runQuick("check")}
            >
              <Plus aria-hidden="true" />
              {DOCS_COPY.studio.quickCheck}
            </Button>
          </div>
        </div>

        <div
          role="log"
          aria-label={DOCS_COPY.studio.copilotThreadLabel}
          className="flex min-h-32 flex-1 flex-col gap-2 overflow-y-auto rounded-lg border bg-muted/10 p-2"
        >
          {messages.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.studio.copilotEmpty}
            </p>
          ) : (
            messages.map((message) => (
              <div key={message.id} data-chat-role={message.role} className="grid gap-1">
                <p className="text-caption font-medium text-muted-foreground">
                  {message.role === "user"
                    ? DOCS_COPY.studio.copilotUserLabel
                    : DOCS_COPY.studio.copilotAssistantLabel}
                </p>
                <div
                  className={cn(
                    "whitespace-pre-wrap break-words rounded-lg px-2.5 py-2 text-caption",
                    message.role === "user"
                      ? "bg-primary/10 text-foreground"
                      : "border bg-background text-foreground",
                  )}
                >
                  {message.content}
                </div>
                {message.draft ? (
                  <ArchiveCard
                    draft={message.draft}
                    onApply={() => void applyDraft(message.draft!)}
                    onArchive={() => void archiveDraft(message.draft!)}
                    onDeriveTests={() => void deriveTestsFromDraft(message.draft!)}
                  />
                ) : null}
              </div>
            ))
          )}
          {thinking ? (
            <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
              <LoaderCircle
                className="size-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              {DOCS_COPY.studio.copilotSending}
            </p>
          ) : null}
        </div>

        <form
          aria-label={DOCS_COPY.studio.copilotFormLabel}
          onSubmit={(event) => {
            event.preventDefault();
            void sendMessage();
          }}
          className="grid gap-2"
        >
          {assistant.picker}
          <Textarea
            aria-label={DOCS_COPY.studio.copilotInputLabel}
            value={copilotInput}
            onChange={(event) => setCopilotInput(event.target.value)}
            placeholder={DOCS_COPY.studio.copilotPlaceholder}
            rows={3}
            className="text-caption"
          />
          <Button type="submit" size="sm" disabled={thinking}>
            {thinking ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <Send aria-hidden="true" />
            )}
            {thinking ? DOCS_COPY.studio.copilotSending : DOCS_COPY.studio.copilotSend}
          </Button>
        </form>
        </div>
      </main>
      </div>
    </div>
  );
}

function StudioPrdPane({
  activePrdRef,
  loading,
  loadError,
  creatingDoc,
  savingPrd,
  prdDirty,
  spec,
  activeReqId,
  editingReqId,
  editForm,
  onSelectReq,
  onStartEdit,
  onCancelEdit,
  onChangeEdit,
  onApplyEdit,
  onCreatePrd,
  onSavePrd,
}: {
  activePrdRef: StudioDocRef | null;
  loading: boolean;
  loadError: string | null;
  creatingDoc: boolean;
  savingPrd: boolean;
  prdDirty: boolean;
  spec: PrdSpec;
  activeReqId: string | null;
  editingReqId: string | null;
  editForm: SpecEditForm | null;
  onSelectReq: (id: string) => void;
  onStartEdit: (requirement: SpecRequirement) => void;
  onCancelEdit: () => void;
  onChangeEdit: (next: SpecEditForm) => void;
  onApplyEdit: () => void;
  onCreatePrd: () => void;
  onSavePrd: () => void;
}) {
  const submitEdit = (event: FormEvent) => {
    event.preventDefault();
    onApplyEdit();
  };

  return (
    <section
      aria-label={DOCS_COPY.studio.prdPaneTitle}
      className="flex min-h-0 min-w-0 flex-col gap-2 rounded-xl border bg-card p-3"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-label font-semibold">{DOCS_COPY.studio.prdPaneTitle}</h3>
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.studio.prdPaneSubtitle}
          </p>
        </div>
        {activePrdRef ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={savingPrd || !prdDirty}
            onClick={onSavePrd}
          >
            {savingPrd ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {savingPrd ? DOCS_COPY.studio.savingPrd : DOCS_COPY.studio.savePrd}
          </Button>
        ) : null}
      </header>

      {!activePrdRef ? (
        <div className="grid min-h-36 place-items-center rounded-lg border border-dashed p-4 text-center">
          <div className="grid max-w-xs justify-items-center gap-2">
            <p className="text-label font-medium text-foreground">
              {DOCS_COPY.studio.prdEmptyTitle}
            </p>
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.studio.prdEmptyHint}
            </p>
            <Button type="button" size="sm" disabled={creatingDoc} onClick={onCreatePrd}>
              {creatingDoc ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <Plus aria-hidden="true" />
              )}
              {creatingDoc ? DOCS_COPY.studio.creatingDoc : DOCS_COPY.studio.createPrd}
            </Button>
          </div>
        </div>
      ) : loading ? (
        <p
          role="status"
          className="flex items-center gap-1.5 rounded-lg border border-dashed p-3 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.loadingKnowledgeBase}
        </p>
      ) : loadError ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-caption text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {loadError}
        </p>
      ) : spec.requirements.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-caption text-muted-foreground">
          {DOCS_COPY.studio.prdEmptyHint}
        </p>
      ) : (
        <div className="grid gap-2.5 overflow-y-auto pr-1">
          {spec.requirements.map((requirement) => {
            const selected = requirement.id === activeReqId;
            const editing = editingReqId === requirement.id && editForm !== null;
            return (
              <article
                key={requirement.id}
                data-req={requirement.id}
                data-req-selected={selected}
                className={cn(
                  "grid gap-2 rounded-xl border bg-background p-3",
                  selected ? "border-primary/50 bg-primary/5" : undefined,
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSelectReq(requirement.id)}
                    className={cn(
                      "min-w-0 flex-1 rounded-md text-left",
                      focusRing(),
                    )}
                  >
                    <span className="font-mono text-caption text-muted-foreground">
                      {requirement.id}
                    </span>
                    <span className="ml-1.5 text-label font-semibold text-foreground">
                      {requirement.title}
                    </span>
                  </button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onStartEdit(requirement)}
                  >
                    {DOCS_COPY.studio.editSpec}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="secondary">
                    {DOCS_COPY.studio.reqMetaPriority(requirement.priority)}
                  </Badge>
                  <Badge variant="outline">
                    {DOCS_COPY.studio.reqMetaRules(requirement.ruleRefs)}
                  </Badge>
                </div>

                {requirement.description ? (
                  <p className="text-caption text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {`${DOCS_COPY.studio.reqDescriptionLabel}：`}
                    </span>
                    {requirement.description}
                  </p>
                ) : null}

                <section className="grid gap-1" aria-label={DOCS_COPY.studio.fieldsTitle}>
                  <h4 className="text-caption font-semibold text-foreground">
                    {DOCS_COPY.studio.fieldsTitle}
                  </h4>
                  {requirement.fields.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.studio.fieldsEmpty}
                    </p>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border">
                      <table className="w-full min-w-[420px] border-collapse text-caption">
                        <thead className="bg-muted/40 text-left text-muted-foreground">
                          <tr>
                            <th className="px-2 py-1.5 font-medium">
                              {DOCS_COPY.studio.fieldColName}
                            </th>
                            <th className="px-2 py-1.5 font-medium">
                              {DOCS_COPY.studio.fieldColControl}
                            </th>
                            <th className="px-2 py-1.5 font-medium">
                              {DOCS_COPY.studio.fieldColValidation}
                            </th>
                            <th className="px-2 py-1.5 font-medium">
                              {DOCS_COPY.studio.fieldColRule}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {requirement.fields.map((field) => (
                            <tr
                              key={field.name}
                              data-field-row={field.name}
                              className="border-t"
                            >
                              <td className="px-2 py-1.5 font-medium">{field.name}</td>
                              <td className="px-2 py-1.5">{field.control}</td>
                              <td className="px-2 py-1.5">{field.validation || "—"}</td>
                              <td className="px-2 py-1.5 font-mono">
                                {field.ruleRefs.length > 0
                                  ? field.ruleRefs.join("、")
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="grid gap-1" aria-label={DOCS_COPY.studio.interactionsTitle}>
                  <h4 className="text-caption font-semibold text-foreground">
                    {DOCS_COPY.studio.interactionsTitle}
                  </h4>
                  {requirement.interactions.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.studio.interactionsEmpty}
                    </p>
                  ) : (
                    <ul className="grid gap-1">
                      {requirement.interactions.map((interaction, index) => (
                        <li
                          key={`${requirement.id}-interaction-${index}`}
                          className="rounded-md border bg-muted/20 px-2 py-1 font-mono text-caption text-foreground"
                        >
                          {interaction}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="grid gap-1" aria-label={DOCS_COPY.studio.acceptanceTitle}>
                  <h4 className="text-caption font-semibold text-foreground">
                    {DOCS_COPY.studio.acceptanceTitle}
                  </h4>
                  {requirement.acceptance.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.studio.acceptanceEmpty}
                    </p>
                  ) : (
                    <ul className="grid list-disc gap-0.5 pl-4 text-caption text-muted-foreground">
                      {requirement.acceptance.map((item, index) => (
                        <li key={`${requirement.id}-acceptance-${index}`} className="break-words">
                          {item}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {editing && editForm ? (
                  <form
                    aria-label={DOCS_COPY.studio.editSpec}
                    onSubmit={submitEdit}
                    className="grid gap-2 rounded-lg border bg-muted/20 p-2.5"
                  >
                    <label className="grid gap-1 text-caption">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.studio.editTitleLabel}
                      </span>
                      <input
                        aria-label={DOCS_COPY.studio.editTitleLabel}
                        value={editForm.title}
                        onChange={(event) =>
                          onChangeEdit({ ...editForm, title: event.target.value })
                        }
                        className={STUDIO_INPUT}
                      />
                    </label>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="grid gap-1 text-caption">
                        <span className="text-muted-foreground">
                          {DOCS_COPY.studio.editPriorityLabel}
                        </span>
                        <input
                          aria-label={DOCS_COPY.studio.editPriorityLabel}
                          value={editForm.priority}
                          onChange={(event) =>
                            onChangeEdit({ ...editForm, priority: event.target.value })
                          }
                          className={STUDIO_INPUT}
                        />
                      </label>
                      <label className="grid gap-1 text-caption">
                        <span className="text-muted-foreground">
                          {DOCS_COPY.studio.editRefsLabel}
                        </span>
                        <input
                          aria-label={DOCS_COPY.studio.editRefsLabel}
                          value={editForm.refs}
                          onChange={(event) =>
                            onChangeEdit({ ...editForm, refs: event.target.value })
                          }
                          className={STUDIO_INPUT}
                        />
                      </label>
                    </div>
                    <label className="grid gap-1 text-caption">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.studio.editDescriptionLabel}
                      </span>
                      <input
                        aria-label={DOCS_COPY.studio.editDescriptionLabel}
                        value={editForm.description}
                        onChange={(event) =>
                          onChangeEdit({ ...editForm, description: event.target.value })
                        }
                        className={STUDIO_INPUT}
                      />
                    </label>
                    <label className="grid gap-1 text-caption">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.studio.editFieldsLabel}
                      </span>
                      <Textarea
                        aria-label={DOCS_COPY.studio.editFieldsLabel}
                        value={editForm.fields}
                        onChange={(event) =>
                          onChangeEdit({ ...editForm, fields: event.target.value })
                        }
                        rows={3}
                        className="font-mono text-caption"
                      />
                    </label>
                    <label className="grid gap-1 text-caption">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.studio.editInteractionsLabel}
                      </span>
                      <Textarea
                        aria-label={DOCS_COPY.studio.editInteractionsLabel}
                        value={editForm.interactions}
                        onChange={(event) =>
                          onChangeEdit({ ...editForm, interactions: event.target.value })
                        }
                        rows={3}
                        className="font-mono text-caption"
                      />
                    </label>
                    <label className="grid gap-1 text-caption">
                      <span className="text-muted-foreground">
                        {DOCS_COPY.studio.editAcceptanceLabel}
                      </span>
                      <Textarea
                        aria-label={DOCS_COPY.studio.editAcceptanceLabel}
                        value={editForm.acceptance}
                        onChange={(event) =>
                          onChangeEdit({ ...editForm, acceptance: event.target.value })
                        }
                        rows={2}
                        className="font-mono text-caption"
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="submit" size="sm">
                        {DOCS_COPY.studio.applyEdit}
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={onCancelEdit}>
                        {DOCS_COPY.studio.cancelEdit}
                      </Button>
                    </div>
                  </form>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function StudioUedPane({
  model,
  evaluation,
  values,
  touched,
  submitted,
  success,
  viewport,
  onChangeViewport,
  onChangeValue,
  onBlurField,
  onSubmit,
  onExportDemo,
  creatingDoc,
  creatingUed,
  onSaveUed,
  savingUed,
  onCreateUed,
}: {
  model: UedModel | null;
  evaluation: UedEvaluation | null;
  values: Readonly<Record<string, string>>;
  touched: Readonly<Record<string, boolean>>;
  submitted: boolean;
  success: string | null;
  viewport: UedViewport;
  onChangeViewport: (viewport: UedViewport) => void;
  onChangeValue: (field: UedField, value: string) => void;
  onBlurField: (field: UedField) => void;
  onSubmit: () => void;
  onExportDemo: () => void;
  creatingDoc: boolean;
  creatingUed: boolean;
  onSaveUed: () => void;
  savingUed: boolean;
  onCreateUed: () => void;
}) {
  const callouts = useMemo(() => {
    if (!model) return { fieldPins: {} as Record<string, number>, items: [] as string[] };
    const fieldPins: Record<string, number> = {};
    const items: string[] = [];
    let nextPin = 1;
    for (const field of model.fields) {
      if (field.ruleRefs.length === 0) continue;
      fieldPins[field.name] = nextPin;
      items.push(DOCS_COPY.studio.reqMetaRules(field.ruleRefs));
      nextPin += 1;
    }
    for (const rule of model.rules) {
      items.push(rule.raw);
      nextPin += 1;
    }
    return { fieldPins, items };
  }, [model]);

  return (
    <section
      aria-label={DOCS_COPY.studio.uedPaneTitle}
      className="flex min-h-0 min-w-0 flex-col gap-2 rounded-xl border bg-card p-3"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-label font-semibold">{DOCS_COPY.studio.uedPaneTitle}</h3>
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.studio.uedPaneSubtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={creatingDoc}
            onClick={creatingUed ? onCreateUed : onSaveUed}
            title={savingUed ? DOCS_COPY.studio.savingUed : DOCS_COPY.studio.saveUed}
          >
            {savingUed ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {savingUed
              ? DOCS_COPY.studio.savingUed
              : creatingUed
                ? DOCS_COPY.studio.createUed
                : DOCS_COPY.studio.saveUed}
          </Button>
        </div>
      </header>

      {!model || !evaluation ? (
        <div className="grid min-h-36 place-items-center rounded-lg border border-dashed p-4 text-center">
          <div className="grid max-w-xs justify-items-center gap-1.5">
            <p className="text-label font-medium text-foreground">
              {DOCS_COPY.studio.uedEmptyTitle}
            </p>
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.studio.uedEmptyHint}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div
            data-ued-viewport={viewport}
            className={cn(
              "mx-auto grid w-full gap-3 rounded-xl border bg-background p-4",
              viewport === "mobile" ? "max-w-xs" : "max-w-none",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
              <h4 className="text-label font-semibold">{model.title}</h4>
              <Badge variant="outline">
                {viewport === "mobile"
                  ? DOCS_COPY.studio.uedMobileBadge
                  : DOCS_COPY.studio.uedDesktopBadge}
              </Badge>
            </div>

            {model.fields.length === 0 ? (
              <p className="rounded-lg border border-dashed p-3 text-caption text-muted-foreground">
                {DOCS_COPY.studio.fieldsEmpty}
              </p>
            ) : (
              <div className="grid gap-2.5">
                {model.fields.map((field) => {
                  const inputId = `ued-field-${field.name}`;
                  const required = /必填|必选|必传/.test(field.validation);
                  const fieldError = evaluation.fieldErrors[field.name];
                  const showError = Boolean(fieldError) && (submitted || touched[field.name]);
                  const pin = callouts.fieldPins[field.name];
                  const value = values[field.name] ?? "";
                  const fieldClass = cn(
                    STUDIO_INPUT,
                    fieldError ? "border-destructive" : undefined,
                  );
                  return (
                    <div key={field.name} className="grid gap-1">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <label
                          htmlFor={inputId}
                          className="flex items-center gap-1 text-caption font-medium text-foreground"
                        >
                          {field.name}
                          {required ? (
                            <span className="text-destructive" aria-hidden="true">
                              {"*"}
                            </span>
                          ) : null}
                        </label>
                        <div className="flex items-center gap-1">
                          <span className="text-caption text-muted-foreground">
                            {field.controlLabel}
                          </span>
                          {pin !== undefined ? (
                            <span
                              data-field-pin={field.name}
                              className="rounded-md border bg-muted/40 px-1 font-caption text-muted-foreground"
                            >
                              {CIRCLED[pin - 1] ?? String(pin)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {field.control === "textarea" ? (
                        <Textarea
                          id={inputId}
                          aria-label={field.name}
                          value={value}
                          onChange={(event) => onChangeValue(field, event.target.value)}
                          onBlur={() => onBlurField(field)}
                          rows={3}
                          className={cn(fieldClass, "text-caption")}
                        />
                      ) : field.control === "file" ? (
                        <input
                          id={inputId}
                          type="file"
                          aria-label={field.name}
                          onChange={(event) =>
                            onChangeValue(field, event.target.files?.[0]?.name ?? "")
                          }
                          onBlur={() => onBlurField(field)}
                          className="block w-full rounded-md border bg-background px-2 py-1.5 text-caption focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                        />
                      ) : field.control === "select" ? (
                        <select
                          id={inputId}
                          aria-label={field.name}
                          value={value}
                          onChange={(event) => onChangeValue(field, event.target.value)}
                          onBlur={() => onBlurField(field)}
                          className={fieldClass}
                        >
                          <option value="">{DOCS_COPY.studio.uedSelectPlaceholder}</option>
                          {field.options.map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={inputId}
                          type={field.control === "number" ? "number" : "text"}
                          aria-label={field.name}
                          value={value}
                          onChange={(event) => onChangeValue(field, event.target.value)}
                          onBlur={() => onBlurField(field)}
                          className={fieldClass}
                        />
                      )}
                      {showError ? (
                        <p
                          role="alert"
                          data-field-error={field.name}
                          className="text-caption text-destructive"
                        >
                          {fieldError}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            {evaluation.notices.length > 0 ? (
              <div
                role="alert"
                data-ued-notices
                className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-caption text-destructive"
              >
                <p className="font-medium">{DOCS_COPY.studio.uedRuleNoticeTitle}</p>
                <ul className="grid list-disc gap-0.5 pl-4">
                  {evaluation.notices.map((item) => (
                    <li key={item} className="break-words">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {success ? (
              <p
                role="status"
                data-ued-success
                className="flex items-start gap-1.5 rounded-lg border border-primary/30 bg-primary/5 p-2.5 text-caption text-foreground"
              >
                <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                {success}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <Button
                type="button"
                size="sm"
                disabled={evaluation.disabled}
                onClick={onSubmit}
              >
                {DOCS_COPY.studio.uedSubmit}
              </Button>
              <span className="text-caption text-muted-foreground">
                {evaluation.disabled
                  ? evaluation.notices[0] ?? ""
                  : DOCS_COPY.studio.uedPaneSubtitle}
              </span>
            </div>
          </div>

          {callouts.items.length > 0 ? (
            <section
              aria-label={DOCS_COPY.studio.uedCalloutsTitle}
              className="grid gap-1 rounded-lg border bg-muted/20 p-2.5"
            >
              <h4 className="text-caption font-semibold text-foreground">
                {DOCS_COPY.studio.uedCalloutsTitle}
              </h4>
              <ol className="grid gap-1">
                {callouts.items.map((text, index) => (
                  <li
                    key={`${index}-${text}`}
                    data-callout={index + 1}
                    className="flex items-start gap-1.5 text-caption text-muted-foreground"
                  >
                    <span className="shrink-0 text-foreground">
                      {CIRCLED[index] ?? `${index + 1}.`}
                    </span>
                    <span className="min-w-0 break-words">{text}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <div
              role="group"
              aria-label={DOCS_COPY.studio.viewportLabel}
              className="flex items-center gap-1 rounded-lg bg-muted/60 p-1"
            >
              <button
                type="button"
                data-viewport="desktop"
                aria-pressed={viewport === "desktop"}
                onClick={() => onChangeViewport("desktop")}
                className={cn(
                  "rounded-md px-2 py-1 text-caption transition-colors duration-150",
                  focusRing(),
                  "motion-reduce:transition-none",
                  viewport === "desktop"
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground",
                )}
              >
                {DOCS_COPY.studio.viewportDesktop}
              </button>
              <button
                type="button"
                data-viewport="mobile"
                aria-pressed={viewport === "mobile"}
                onClick={() => onChangeViewport("mobile")}
                className={cn(
                  "rounded-md px-2 py-1 text-caption transition-colors duration-150",
                  focusRing(),
                  "motion-reduce:transition-none",
                  viewport === "mobile"
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground",
                )}
              >
                {DOCS_COPY.studio.viewportMobile}
              </button>
            </div>
            <Button type="button" size="xs" variant="outline" onClick={onExportDemo}>
              <Download aria-hidden="true" />
              {DOCS_COPY.studio.exportDemo}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function StudioCoverageView({
  report,
  spec,
  onLocateRule,
}: {
  report: CoverageReport;
  spec: PrdSpec;
  onLocateRule: (ruleId: string) => void;
}) {
  return (
    <section
      aria-label={DOCS_COPY.studio.coverageTitle}
      className="grid min-h-0 gap-3 overflow-y-auto"
    >
      <div className="grid gap-2 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-title-sm font-semibold">{DOCS_COPY.studio.coverageTitle}</h3>
            <p className="mt-0.5 text-caption text-muted-foreground">
              {DOCS_COPY.studio.coverageHint}
            </p>
          </div>
          <Badge variant={report.uncovered.length > 0 ? "destructive" : "secondary"}>
            {DOCS_COPY.studio.coverageSummary(report.covered, report.total, report.percent)}
          </Badge>
        </div>

        {report.total === 0 ? (
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.studio.coverageCatalogEmpty}
          </p>
        ) : (
          <div className="grid gap-1.5" data-coverage-list>
            {report.items.map((item) => {
              const covered = item.coveredBy.length > 0;
              return (
                <div
                  key={item.rule.id}
                  data-coverage-rule={item.rule.id}
                  data-covered={covered}
                  className={cn(
                    "flex flex-wrap items-start justify-between gap-2 rounded-lg border px-2.5 py-2",
                    covered
                      ? "border-border bg-background"
                      : "border-destructive/40 bg-destructive/5",
                  )}
                >
                  <div className="min-w-0">
                    <p className="text-caption font-medium text-foreground">
                      <span className="mr-1 font-mono text-muted-foreground">
                        {item.rule.id}
                      </span>
                      {item.rule.title}
                    </p>
                    <p className="mt-0.5 text-caption text-muted-foreground">
                      {covered
                        ? DOCS_COPY.studio.coverageUncoveredBy(item.coveredBy)
                        : item.rule.summary}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Badge variant={covered ? "secondary" : "destructive"}>
                      {covered
                        ? DOCS_COPY.studio.coverageCovered
                        : DOCS_COPY.studio.coverageUncovered}
                    </Badge>
                    {!covered ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onLocateRule(item.rule.id)}
                      >
                        {DOCS_COPY.studio.coverageUncoveredAction}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <section
          aria-label={DOCS_COPY.studio.coverageMatrixTitle}
          className="grid gap-2 rounded-xl border bg-card p-4"
        >
          <h4 className="text-label font-semibold">{DOCS_COPY.studio.coverageMatrixTitle}</h4>
          {spec.requirements.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.studio.coverageMatrixEmpty}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[280px] border-collapse text-caption">
                <thead className="bg-muted/40 text-left text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">
                      {DOCS_COPY.studio.coverageMatrixReqCol}
                    </th>
                    <th className="px-2 py-1.5 font-medium">
                      {DOCS_COPY.studio.coverageMatrixRulesCol}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {spec.requirements.map((requirement) => (
                    <tr key={requirement.id} className="border-t">
                      <td className="px-2 py-1.5 font-mono">{requirement.id}</td>
                      <td className="px-2 py-1.5">
                        {requirement.ruleRefs.length > 0
                          ? requirement.ruleRefs.join("、")
                          : DOCS_COPY.studio.coverageMatrixEmptyCell}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="grid gap-3">
          <section
            aria-label={DOCS_COPY.studio.coverageUnknownTitle}
            className="grid gap-1.5 rounded-xl border bg-card p-4"
          >
            <h4 className="text-label font-semibold">{DOCS_COPY.studio.coverageUnknownTitle}</h4>
            {report.unknownRefs.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {DOCS_COPY.studio.coverageUnknownEmpty}
              </p>
            ) : (
              <ul className="grid gap-1 text-caption text-destructive">
                {report.unknownRefs.map((entry) => (
                  <li key={`${entry.reqId}-${entry.ref}`}>
                    {DOCS_COPY.studio.coverageUnknownItem(entry.reqId, entry.ref)}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            aria-label={DOCS_COPY.studio.coverageUnlockedTitle}
            className="grid gap-1.5 rounded-xl border bg-card p-4"
          >
            <h4 className="text-label font-semibold">
              {DOCS_COPY.studio.coverageUnlockedTitle}
            </h4>
            {report.unlockedRules.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {DOCS_COPY.studio.coverageUnlockedEmpty}
              </p>
            ) : (
              <ul className="grid gap-1 text-caption text-muted-foreground">
                {report.unlockedRules.map((rule) => (
                  <li key={rule.id}>
                    {DOCS_COPY.studio.coverageUnlockedItem(rule.id, rule.title)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}

function ArchiveCard({
  draft,
  onApply,
  onArchive,
  onDeriveTests,
}: {
  draft: StudioDraft;
  onApply: () => void;
  onArchive: () => void;
  onDeriveTests: () => void;
}) {
  const kindLabel =
    draft.kind === "prd"
      ? DOCS_COPY.studio.archiveKindPrd
      : draft.kind === "ued"
        ? DOCS_COPY.studio.archiveKindUed
        : DOCS_COPY.studio.archiveKindState;
  return (
    <div
      data-archive-card={draft.kind}
      className="grid gap-2 rounded-lg border bg-card p-2.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-1.5">
        <p className="min-w-0 text-caption font-semibold text-foreground">
          {DOCS_COPY.studio.archiveCardTitle(draft.title)}
        </p>
        <Badge variant="outline">{kindLabel}</Badge>
      </div>
      <p className="text-caption text-muted-foreground">{draft.summary}</p>
      <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/20 p-2 font-mono text-caption text-foreground">
        {draft.content}
      </pre>
      <div className="grid gap-1.5">
        <Button type="button" size="xs" onClick={onApply}>
          <Sparkles aria-hidden="true" />
          {DOCS_COPY.studio.archiveApply}
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={onArchive}>
          {DOCS_COPY.studio.archiveToKb}
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={onDeriveTests}>
          {DOCS_COPY.studio.archiveDeriveTests}
        </Button>
      </div>
    </div>
  );
}
