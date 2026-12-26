"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Project } from "@multica/core/types";
import { FileText, LoaderCircle, Plus } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { ChatSurface } from "../../pipeline-console/chat-surface";
import { useChatStore } from "@multica/core/chat";
import { useChatController } from "@multica/views/chat/components/use-chat-controller";
import { AssistantPickerView } from "../assistant-picker";
import { assistantInitial, findMikaAgent } from "../assistant-picker-model";
import { DOCS_COPY } from "./copy";
import { DocsShellSidebar, type DocsShellEpicSummary } from "./docs-shell-sidebar";
import { ArtifactChromeContext } from "./artifact-chrome";
import {
  artifactNarrowSummaryLabel,
  type ArtifactSummary,
} from "./docs-artifact-panel-model";
import {
  DOCS_DEFAULT_SCENARIO_ID,
  DOCS_SCENARIOS,
  docsScenarioStorageKey,
  findDocsScenario,
  isBlankDocsConversation,
  readSessionDocsScenario,
  readStoredDocsScenario,
  scenarioNewSessionAgentId,
  writeSessionDocsScenario,
  writeStoredDocsScenario,
  type DocsScenarioId,
} from "./scenario-model";
import { useScenarioChat } from "./scenario-chat";
import type { AnalysisAssistantSuggestion } from "./analysis-model";
import {
  SCENARIO_COPY,
  ScenarioMenu,
  ScenarioSwitchDialog,
  pendingSwitchNames,
  useScenarioAgent,
  type AgentSwitchMode,
  type DocsSwitchMode,
  type PendingSwitch,
  type ScenarioSwitchMode,
} from "./scenario-switcher";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export interface DocsChatMaterial {
  key: string;
  label: string;
}

export interface DocsChatShellProps {
  wsId: string;
  project: Project;
  /** Selected requirement (when a standard requirement is in focus). */
  requirementId?: string | null;
  /** Underlying issue UUID of the selected requirement (assistant requests need it). */
  requirementIssueId?: string | null;
  historyCount: number;
  knowledgeCount: number;
  pendingCount: number;
  currentEpic: DocsShellEpicSummary | null;
  materials: readonly DocsChatMaterial[];
  /** Preselect a docs scenario from the URL (`scenario=prd` from research delivery). */
  initialScenario?: DocsScenarioId | null;
  /** Confirmed requirement identifiers carried from the research delivery zone. */
  deliverableRequirementIds?: readonly string[];
  /** Selected requirement shown in the focus-review entry controls. */
  selectedRequirement?: { id: string; title: string } | null;
  /** Highlights the header entry when the user arrived with a req but did not land in focus review. */
  focusReviewHighlight?: boolean;
  /** Opens focus review for the selected requirement. */
  onOpenFocusReview?: (requirementId: string) => void;
  /** Inline guidance tour rendered between the chat header and the chat surface. */
  tour?: ReactNode;
  /** Located artifact (search / index target) rendered in the artifact area. */
  artifactContent?: ReactNode;
  /** Current artifact summary used by the narrow-width artifact trigger. */
  artifactSummary?: ArtifactSummary | null;
  /** `artifactContent` renders its own single document header (DocsArtifactPanel). */
  artifactContentOwnsHeader?: boolean;
  /**
   * Scenario-specific artifact (e.g. the split suggestion panel of 「需求拆分建议」).
   * Returns null to fall back to `artifactContent`.
   */
  renderScenarioArtifact?: (input: {
    scenarioId: DocsScenarioId;
    suggestions: AnalysisAssistantSuggestion | null;
    requirementIssueId: string | null;
  }) => ReactNode;
  onOpenEpicPicker: () => void;
  onOpenHistory: () => void;
  onOpenKnowledge: () => void;
  onOpenPending: () => void;
  onOpenWorkshop: () => void;
  onOpenSearch: () => void;
  onReplayTour: () => void;
  onOpenNewCandidate: () => void;
}

function AssistantInitialsAvatar({ name }: { name: string }) {
  return (
    <span
      data-docs-empty-avatar
      aria-hidden="true"
      className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand text-base font-medium text-brand-foreground"
    >
      {assistantInitial(name)}
    </span>
  );
}

function ArtifactBody({
  content,
  generating,
  ownsBody = false,
}: {
  content?: ReactNode;
  generating?: { artifactName: string } | null;
  /** The content renders its own scrolling `data-artifact-body` container. */
  ownsBody?: boolean;
}) {
  if (generating) {
    const title = DOCS_COPY.shell.artifactGeneratingTitle(generating.artifactName);
    if (content) {
      return (
        <>
          <div
            data-artifact-generating
            role="status"
            aria-live="polite"
            className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-caption text-muted-foreground"
          >
            <LoaderCircle
              className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span className="min-w-0 truncate">{title}</span>
          </div>
          {ownsBody ? (
            content
          ) : (
            <div data-artifact-body className="min-h-0 flex-1 overflow-y-auto p-3">
              {content}
            </div>
          )}
        </>
      );
    }
    return (
      <div
        data-artifact-generating
        role="status"
        aria-live="polite"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
      >
        <span className="inline-flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <LoaderCircle
            className="size-5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
        </span>
        <p className="text-body font-medium text-foreground">{title}</p>
        <p className="max-w-xs text-caption text-muted-foreground">
          {DOCS_COPY.shell.artifactGeneratingHint}
        </p>
      </div>
    );
  }
  if (content) {
    return ownsBody ? (
      <>{content}</>
    ) : (
      <div data-artifact-body className="min-h-0 flex-1 overflow-y-auto p-3">
        {content}
      </div>
    );
  }
  return (
    <div
      data-artifact-empty
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
    >
      <span className="inline-flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <FileText className="size-5" aria-hidden="true" />
      </span>
      <p className="text-body font-medium text-foreground">
        {DOCS_COPY.shell.artifactEmptyTitle}
      </p>
      <p className="max-w-xs text-caption text-muted-foreground">
        {DOCS_COPY.shell.artifactEmptyHint}
      </p>
    </div>
  );
}


/**
 * Docs workbench information architecture: one chat surface (shared with the
 * workspace chat) on the left of a 480px artifact column, with the former
 * top-level entries (历史文档 / 知识库 / 待我拍板 / 工坊) moved into the
 * secondary "资料" group of the 264px sidebar.
 */
export function DocsChatShell({
  wsId,
  project,
  requirementId,
  requirementIssueId,
  historyCount,
  knowledgeCount,
  pendingCount,
  currentEpic,
  materials,
  initialScenario,
  deliverableRequirementIds = [],
  selectedRequirement,
  focusReviewHighlight = false,
  onOpenFocusReview,
  tour,
  artifactContent,
  artifactSummary,
  artifactContentOwnsHeader,
  renderScenarioArtifact,
  onOpenEpicPicker,
  onOpenHistory,
  onOpenKnowledge,
  onOpenPending,
  onOpenWorkshop,
  onOpenSearch,
  onReplayTour,
  onOpenNewCandidate,
}: DocsChatShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [artifactDrawerOpen, setArtifactDrawerOpen] = useState(false);
  const [onlyArtifacts, setOnlyArtifacts] = useState(false);
  const [collapseChat, setCollapseChat] = useState(false);
  const [references, setReferences] = useState<string[]>([]);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [scenarioId, setScenarioId] = useState<DocsScenarioId>(
    () => initialScenario ?? DOCS_DEFAULT_SCENARIO_ID,
  );
  const [deliverableContextOpen, setDeliverableContextOpen] = useState(
    () => deliverableRequirementIds.length > 0,
  );
  const [deliverableContextSent, setDeliverableContextSent] = useState(false);
  const [scenarioMenuOpen, setScenarioMenuOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  const [scenarioMode, setScenarioMode] = useState<ScenarioSwitchMode>("new");
  const [agentMode, setAgentMode] = useState<AgentSwitchMode>("new");
  const [pendingSessionScenario, setPendingSessionScenario] = useState<{
    scenarioId: DocsScenarioId;
    /** Session that was open when the new chat was requested (null when none). */
    baseSessionId: string | null;
  } | null>(null);
  const scenarioMenuRef = useRef<HTMLDivElement | null>(null);

  const controller = useChatController({ isActive: true });
  const scenarioStorageKey = useMemo(
    () => docsScenarioStorageKey(wsId, project.id, requirementId),
    [wsId, project.id, requirementId],
  );
  const scenario = findDocsScenario(scenarioId);

  const scenarioAgent = useScenarioAgent({
    wsId,
    projectId: project.id,
    requirementId,
    scenarioId,
  });
  const scenarioChat = useScenarioChat({
    wsId,
    project,
    controller,
    scenarioId,
    requirementId,
    requirementIssueId,
    scenarioAgentId: scenarioAgent.agentId,
    newSessionAgentId: scenarioNewSessionAgentId({
      config: scenarioAgent.config,
      scenarioId,
      explicitAgentId: scenarioAgent.agentId,
    }),
    agentAvailable: scenarioAgent.choice.available,
    references,
    deliverableContextRefs:
      deliverableContextOpen && !deliverableContextSent && deliverableRequirementIds.length > 0
        ? [DOCS_COPY.shell.deliverableContextRef(deliverableRequirementIds)]
        : [],
  });

  const scenarioArtifact =
    renderScenarioArtifact && scenarioId === "split"
      ? renderScenarioArtifact({
          scenarioId,
          suggestions:
            scenarioChat.suggestions &&
            (scenarioChat.suggestions.requirementIssueId ?? null) === (requirementIssueId ?? null)
              ? scenarioChat.suggestions.suggestions
              : null,
          requirementIssueId: requirementIssueId ?? null,
        })
      : null;
  const activeArtifactContent = scenarioArtifact ?? artifactContent;
  const contentOwnsHeader = Boolean(artifactContentOwnsHeader) && !scenarioArtifact;
  const artifactToggleLabel = artifactNarrowSummaryLabel(artifactSummary ?? null, {
    open: DOCS_COPY.shell.artifactOpen,
    signed: DOCS_COPY.artifactPanel.statusSigned,
    awaiting: DOCS_COPY.artifactPanel.statusAwaiting,
  });
  const generating =
    scenarioChat.sending || !!controller.pendingTaskId
      ? { artifactName: scenario.artifactName }
      : null;

  // An open shared chat session keeps the agent it was created with; show that
  // agent in the header instead of the scenario's next-chat preference.
  const sessionAgent = controller.activeSessionId ? controller.activeAgent : null;
  const headerAgentChoice =
    sessionAgent && sessionAgent.name !== scenarioAgent.choice.name
      ? {
          ...scenarioAgent.choice,
          agentId: sessionAgent.id,
          name: sessionAgent.name,
        }
      : scenarioAgent.choice;

  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null);
  const artifactToggleRef = useRef<HTMLButtonElement | null>(null);

  const closeSidebar = () => {
    setSidebarOpen(false);
    sidebarToggleRef.current?.focus();
  };
  const closeArtifact = () => {
    setArtifactDrawerOpen(false);
    artifactToggleRef.current?.focus();
  };

  useEffect(() => {
    if (!sidebarOpen && !artifactDrawerOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (artifactDrawerOpen) closeArtifact();
      else closeSidebar();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [sidebarOpen, artifactDrawerOpen]);

  const collapsed = onlyArtifacts || collapseChat;

  // Restore the scenario: a URL-provided scenario (research delivery) wins over
  // the persisted selection, which stays the fallback for normal visits.
  useEffect(() => {
    if (initialScenario) {
      setScenarioId(initialScenario);
      writeStoredDocsScenario(scenarioStorageKey, initialScenario);
      return;
    }
    const stored = readStoredDocsScenario(scenarioStorageKey);
    setScenarioId(stored ?? DOCS_DEFAULT_SCENARIO_ID);
  }, [scenarioStorageKey, initialScenario]);

  // Deliverable context resets when the carried requirement set changes.
  const deliverableKey = deliverableRequirementIds.join(",");
  useEffect(() => {
    setDeliverableContextOpen(deliverableRequirementIds.length > 0);
    setDeliverableContextSent(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliverableKey, project.id]);

  // Keep the scenario bound to the open shared chat session: a thread keeps
  // the scenario it was started for, and selecting another thread restores it.
  useEffect(() => {
    const sessionId = controller.activeSessionId;
    if (!sessionId) return;
    const mapped = readSessionDocsScenario(wsId, project.id, sessionId);
    if (mapped) {
      // Selecting an existing thread restores its own scenario and drops any
      // pending scenario a not-yet-sent new chat was carrying.
      setScenarioId(mapped);
      writeStoredDocsScenario(scenarioStorageKey, mapped);
      if (pendingSessionScenario && sessionId !== pendingSessionScenario.baseSessionId) {
        setPendingSessionScenario(null);
      }
      return;
    }
    if (pendingSessionScenario && sessionId !== pendingSessionScenario.baseSessionId) {
      // A new shared session for the pending scenario has just been created.
      writeSessionDocsScenario(wsId, project.id, sessionId, pendingSessionScenario.scenarioId);
      setScenarioId(pendingSessionScenario.scenarioId);
      setPendingSessionScenario(null);
    }
  }, [controller.activeSessionId, pendingSessionScenario, wsId, project.id, scenarioStorageKey]);

  useEffect(() => {
    if (!scenarioMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (scenarioMenuRef.current && !scenarioMenuRef.current.contains(event.target as Node)) {
        setScenarioMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setScenarioMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [scenarioMenuOpen]);

  const applyBlankScenarioSwitch = (nextScenarioId: DocsScenarioId, starter?: string) => {
    writeStoredDocsScenario(scenarioStorageKey, nextScenarioId);
    setScenarioId(nextScenarioId);
    // No session exists yet, so there is no session-level scenario to bind.
    setPendingSessionScenario(null);
    setReferences([]);
    setSourcePickerOpen(false);
    if (starter) controller.insertIntoDraft(starter);
  };

  const openScenarioSwitch = (nextScenarioId: DocsScenarioId, starter?: string) => {
    if (nextScenarioId === scenarioId) {
      if (starter) controller.insertIntoDraft(starter);
      return;
    }
    if (
      starter &&
      isBlankDocsConversation({
        activeSessionId: controller.activeSessionId,
        hasMessages: controller.hasMessages,
      })
    ) {
      applyBlankScenarioSwitch(nextScenarioId, starter);
      setScenarioMenuOpen(false);
      return;
    }
    setPendingSwitch({
      kind: "scenario",
      scenarioId: nextScenarioId,
      ...(starter ? { starter } : {}),
    });
    setScenarioMode("new");
    setScenarioMenuOpen(false);
  };

  const openAgentSwitch = (agent: { id: string; name: string; description: string | null; runtimeStatus: string | null; available: boolean; reason: string | null }) => {
    setPendingSwitch({ kind: "agent", agent });
    setAgentMode("new");
  };

  const cancelSwitch = () => {
    setPendingSwitch(null);
    setScenarioMode("new");
    setAgentMode("new");
  };

  const confirmSwitch = () => {
    const pending = pendingSwitch;
    if (!pending) return;
    if (pending.kind === "scenario") {
      writeStoredDocsScenario(scenarioStorageKey, pending.scenarioId);
      setScenarioId(pending.scenarioId);
      if (scenarioMode === "new") {
        setPendingSessionScenario({
          scenarioId: pending.scenarioId,
          baseSessionId: controller.activeSessionId,
        });
        controller.handleNewChat();
        setReferences([]);
        setSourcePickerOpen(false);
      } else if (scenarioMode === "continue" && controller.activeSessionId) {
        // Rebinds the open session to the new scenario; the next message
        // still goes to that session.
        writeSessionDocsScenario(
          wsId,
          project.id,
          controller.activeSessionId,
          pending.scenarioId,
        );
      }
      if (pending.starter) controller.insertIntoDraft(pending.starter);
    } else {
      scenarioAgent.saveSelection({ id: pending.agent.id, name: pending.agent.name });
      if (agentMode === "new") {
        const target = controller.availableAgents.find((agent) => agent.id === pending.agent.id);
        setPendingSessionScenario({
          scenarioId,
          baseSessionId: controller.activeSessionId,
        });
        if (target) controller.handleStartNewChat(target);
        else controller.handleNewChat();
        setReferences([]);
        setSourcePickerOpen(false);
      } else {
        // Sessions stay bound to their own agent; this only stores the
        // preference used by the next new chat.
        useChatStore.getState().setSelectedAgentId(pending.agent.id);
      }
    }
    setPendingSwitch(null);
    setScenarioMode("new");
    setAgentMode("new");
  };

  const switchNames = pendingSwitch
    ? pendingSwitchNames(pendingSwitch, {
        scenarioId,
        agentName: scenarioAgent.choice.name,
      })
    : null;

  const toggleReference = (label: string) => {
    setReferences((current) =>
      current.includes(label) ? current.filter((item) => item !== label) : [...current, label],
    );
  };

  const beforeInput = (
    <div data-composer-extras className="mx-auto grid w-full max-w-3xl gap-2 px-4 pb-2 sm:px-6">
      {deliverableRequirementIds.length > 0 && deliverableContextOpen ? (
        <div
          data-deliverable-context
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-caption"
        >
          <span data-deliverable-context-text className="min-w-0 break-words">
            {DOCS_COPY.shell.deliverableContextTitle(
              deliverableRequirementIds.length,
              deliverableRequirementIds,
            )}
          </span>
          <button
            type="button"
            data-deliverable-context-dismiss
            aria-label={DOCS_COPY.shell.deliverableContextDismiss}
            onClick={() => setDeliverableContextOpen(false)}
            className={cn("ml-auto rounded-md px-1 text-muted-foreground", focusRing())}
          >
            ×
          </button>
        </div>
      ) : null}
      {references.length > 0 ? (
        <div aria-label={DOCS_COPY.shell.referencesLabel} className="flex flex-wrap gap-1.5">
          {references.map((label) => (
            <span
              key={label}
              className="inline-flex min-w-0 items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-caption"
            >
              <span className="min-w-0 break-words">{label}</span>
              <button
                type="button"
                aria-label={DOCS_COPY.shell.removeReference(label)}
                onClick={() => toggleReference(label)}
                className={cn("rounded-md px-1 text-muted-foreground", focusRing())}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {sourcePickerOpen ? (
        <div
          role="group"
          aria-label={DOCS_COPY.shell.sourcePickerLabel}
          className="grid max-h-40 gap-1.5 overflow-y-auto rounded-xl border bg-card p-2"
        >
          {materials.length === 0 ? (
            <p className="px-1 py-1 text-caption text-muted-foreground">
              {DOCS_COPY.shell.addSourceEmpty}
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {materials.map((material) => {
                const active = references.includes(material.label);
                return (
                  <button
                    key={material.key}
                    type="button"
                    data-source-option={material.key}
                    aria-pressed={active}
                    onClick={() => toggleReference(material.label)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-caption transition-colors duration-150",
                      active ? "border-primary/40 bg-primary/5 font-medium" : "bg-background",
                      focusRing(),
                      "motion-reduce:transition-none",
                    )}
                  >
                    {material.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {scenarioChat.unavailableReason ? (
        <p
          data-scenario-unavailable
          role="status"
          className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1 text-caption text-destructive"
        >
          {scenarioChat.unavailableReason}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div ref={scenarioMenuRef} className="relative flex min-w-0 items-center">
          <button
            type="button"
            data-scenario-slot
            data-scenario-current
            data-scenario-trigger
            aria-haspopup="menu"
            aria-expanded={scenarioMenuOpen}
            aria-label={SCENARIO_COPY.menuTrigger}
            onClick={() => setScenarioMenuOpen((value) => !value)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-caption text-muted-foreground",
              focusRing(),
            )}
          >
            <span>{SCENARIO_COPY.slotLabel}</span>
            <span data-scenario-label className="font-medium text-foreground">
              {scenario.label}
            </span>
          </button>
          {scenarioMenuOpen ? (
            <div className="absolute bottom-full left-0 z-50 mb-1">
              <ScenarioMenu
                currentId={scenarioId}
                onPick={(picked) => openScenarioSwitch(picked.id)}
                onClose={() => setScenarioMenuOpen(false)}
              />
            </div>
          ) : null}
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-add-source
          aria-expanded={sourcePickerOpen}
          onClick={() => setSourcePickerOpen((value) => !value)}
          className={cn(focusRing())}
        >
          <Plus aria-hidden="true" />
          {DOCS_COPY.shell.addSource}
        </Button>
      </div>
    </div>
  );

  return (
    <div
      data-docs-chat-shell
      data-project-id={project.id}
      data-ws-id={wsId}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background text-foreground"
    >
      {sidebarOpen ? (
        <button
          type="button"
          aria-label={DOCS_COPY.shell.closeSidebar}
          data-sidebar-overlay
          className="absolute inset-0 z-30 bg-foreground/20 min-[960px]:hidden"
          onClick={closeSidebar}
        />
      ) : null}
      <DocsShellSidebar
        activeSection={null}
        historyCount={historyCount}
        knowledgeCount={knowledgeCount}
        pendingCount={pendingCount}
        currentEpic={currentEpic}
        onOpenEpicPicker={onOpenEpicPicker}
        onOpenHistory={onOpenHistory}
        onOpenKnowledge={onOpenKnowledge}
        onOpenPending={onOpenPending}
        onOpenWorkshop={onOpenWorkshop}
        onOpenSearch={onOpenSearch}
        onReplayTour={onReplayTour}
        onOpenNewCandidate={onOpenNewCandidate}
        open={sidebarOpen}
        onClose={closeSidebar}
      />

      <section className="@container flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          data-shell-header
          className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-3 py-1.5"
        >
          <Button
            ref={sidebarToggleRef}
            type="button"
            size="xs"
            variant="outline"
            data-sidebar-toggle
            aria-expanded={sidebarOpen}
            aria-label={DOCS_COPY.shell.openSidebar}
            className="min-[960px]:hidden"
            onClick={() => setSidebarOpen(true)}
          >
            {DOCS_COPY.shell.openSidebar}
          </Button>
          <p data-shell-title className="min-w-0 truncate text-body font-medium">
            {DOCS_COPY.shell.workbenchTitle}
          </p>
          <div data-shell-agent className="min-w-0 shrink-0">
            <AssistantPickerView
              kind={`docs_scenario:${scenarioId}`}
              compact
              config={scenarioAgent.config}
              selected={scenarioAgent.selected}
              choice={headerAgentChoice}
              loading={scenarioAgent.loading}
              loadFailed={scenarioAgent.loadFailed}
              onSelect={openAgentSwitch}
              onUseMika={() => {
                const mika = findMikaAgent(scenarioAgent.config);
                if (mika && mika.available) openAgentSwitch(mika);
                else scenarioAgent.saveSelection(null);
              }}
              onRetry={scenarioAgent.refresh}
            />
          </div>
          <span
            data-scenario-header
            title={scenario.artifact}
            className="min-w-0 shrink truncate text-caption text-muted-foreground"
          >
            {SCENARIO_COPY.headerLabel(scenario.label)}
          </span>
          <span className="min-w-0 flex-1" />
          {selectedRequirement ? (
            <Button
              type="button"
              size="xs"
              variant={focusReviewHighlight ? "brand" : "outline"}
              data-focus-review-enter
              data-focus-review-enter-highlight={focusReviewHighlight ? "true" : "false"}
              aria-label={DOCS_COPY.focusReview.enterAria(selectedRequirement.title)}
              onClick={() => onOpenFocusReview?.(selectedRequirement.id)}
              className={cn(focusRing())}
            >
              {DOCS_COPY.focusReview.enter}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant={onlyArtifacts ? "brand" : "outline"}
            data-only-artifacts-toggle
            aria-pressed={onlyArtifacts}
            onClick={() => setOnlyArtifacts((value) => !value)}
            className={cn(focusRing())}
          >
            {DOCS_COPY.shell.onlyArtifactsLabel}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={collapseChat ? "brand" : "outline"}
            data-collapse-chat-toggle
            aria-pressed={collapseChat}
            onClick={() => setCollapseChat((value) => !value)}
            className={cn(focusRing())}
          >
            {collapseChat ? DOCS_COPY.shell.expandChatLabel : DOCS_COPY.shell.collapseChatLabel}
          </Button>
          <Button
            ref={artifactToggleRef}
            type="button"
            size="xs"
            variant="outline"
            data-artifact-toggle
            aria-expanded={artifactDrawerOpen}
            className="xl:hidden"
            onClick={() => setArtifactDrawerOpen(true)}
          >
            {artifactToggleLabel}
          </Button>
        </header>

        {tour ? (
          <div data-docs-tour-slot className="shrink-0 px-3 pt-3">
            {tour}
          </div>
        ) : null}

        <ChatSurface
          controller={controller}
          sendOverride={async (content: string) => {
            const sent = await scenarioChat.send(content);
            if (sent && deliverableRequirementIds.length > 0) setDeliverableContextSent(true);
            return sent;
          }}
          sendPending={scenarioChat.sending}
          onStopOverride={scenarioChat.stop}
          disableUpload
          composingNew
          emptyState={
            <div
              data-docs-empty-state
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
            >
              <AssistantInitialsAvatar name={scenarioAgent.choice.name} />
              <h3 className="text-title-sm font-medium text-foreground">
                {SCENARIO_COPY.emptyTitle(scenarioAgent.choice.name)}
              </h3>
              <p className="max-w-md text-body text-muted-foreground">
                {SCENARIO_COPY.emptyHint}
              </p>
              <div
                role="group"
                aria-label={SCENARIO_COPY.starterGroupLabel}
                className="grid w-full max-w-md gap-0.5"
              >
                {DOCS_SCENARIOS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-scenario-starter={item.id}
                    aria-pressed={item.id === scenarioId}
                    onClick={() => openScenarioSwitch(item.id, item.starter)}
                    className={cn(
                      "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-muted/50",
                      focusRing(),
                      item.id === scenarioId && "bg-muted/40",
                    )}
                  >
                    <span className="grid min-w-0 gap-0.5">
                      <span className="text-body text-foreground">{item.label}</span>
                      <span className="text-caption text-muted-foreground">
                        {item.description}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          }
          collapsed={collapsed}
          collapsedLabel={DOCS_COPY.shell.chatCollapsedNotice}
          collapsedExpandLabel={DOCS_COPY.shell.expandChatLabel}
          onExpandCollapsed={() => {
            setOnlyArtifacts(false);
            setCollapseChat(false);
          }}
          beforeInput={beforeInput}
        />
      </section>

      <aside
        aria-label={DOCS_COPY.shell.artifactPanelLabel}
        data-artifact-panel
        className="hidden w-[480px] shrink-0 flex-col border-l border-border bg-background xl:flex"
      >
        {contentOwnsHeader ? (
          <ArtifactChromeContext.Provider
            value={{
              surface: "panel",
              shellLabel: DOCS_COPY.shell.artifactPanelTitle,
            }}
          >
            <ArtifactBody content={activeArtifactContent} generating={generating} ownsBody />
          </ArtifactChromeContext.Provider>
        ) : (
          <>
            <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-1.5">
              <p className="text-body font-medium">{DOCS_COPY.shell.artifactPanelTitle}</p>
            </div>
            <ArtifactBody content={activeArtifactContent} generating={generating} />
          </>
        )}
      </aside>

      {artifactDrawerOpen ? (
        <>
          <button
            type="button"
            aria-label={DOCS_COPY.shell.artifactClose}
            data-artifact-overlay
            className="absolute inset-0 z-30 bg-foreground/20 xl:hidden"
            onClick={closeArtifact}
          />
          <aside
            aria-label={DOCS_COPY.shell.artifactPanelLabel}
            data-artifact-drawer
            className="fixed inset-y-0 right-0 z-40 flex w-[480px] max-w-[92vw] flex-col border-l border-border bg-background shadow-xl"
          >
            {contentOwnsHeader ? (
              <ArtifactChromeContext.Provider
                value={{
                  surface: "drawer",
                  shellLabel: DOCS_COPY.shell.artifactPanelTitle,
                  onClose: closeArtifact,
                  closeLabel: DOCS_COPY.shell.artifactClose,
                }}
              >
                <ArtifactBody content={activeArtifactContent} generating={generating} ownsBody />
              </ArtifactChromeContext.Provider>
            ) : (
              <>
                <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
                  <p className="text-body font-medium">
                    {DOCS_COPY.shell.artifactPanelTitle}
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-artifact-close
                    onClick={closeArtifact}
                    className={cn(focusRing())}
                  >
                    {DOCS_COPY.shell.artifactClose}
                  </Button>
                </div>
                <ArtifactBody content={activeArtifactContent} generating={generating} />
              </>
            )}
          </aside>
        </>
      ) : null}

      {pendingSwitch && switchNames ? (
        <ScenarioSwitchDialog
          kind={pendingSwitch.kind}
          fromName={switchNames.fromName}
          toName={switchNames.toName}
          mode={pendingSwitch.kind === "scenario" ? scenarioMode : agentMode}
          onModeChange={(mode: DocsSwitchMode) => {
            if (pendingSwitch.kind === "scenario") setScenarioMode(mode as ScenarioSwitchMode);
            else setAgentMode(mode as AgentSwitchMode);
          }}
          onCancel={cancelSwitch}
          onConfirm={confirmSwitch}
        />
      ) : null}
    </div>
  );
}
