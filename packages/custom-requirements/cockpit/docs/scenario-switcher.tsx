"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@multica/core/api";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import {
  ASSISTANT_AGENTS_ENDPOINT,
  parseAssistantAgentsConfig,
  readStoredAssistantSelection,
  writeStoredAssistantSelection,
  type AssistantAgentsConfig,
  type AssistantAgentOption,
  type StoredAssistantSelection,
} from "../assistant-picker-model";
import {
  DOCS_SCENARIOS,
  findDocsScenario,
  resolveScenarioAgent,
  scenarioAgentStorageKey,
  type DocsScenario,
  type DocsScenarioId,
} from "./scenario-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export const SCENARIO_COPY = {
  slotLabel: "场景",
  menuLabel: "切换场景",
  menuTrigger: "切换场景",
  menuFoot: "切换场景会新开对话，当前对话保留在侧栏。",
  headerLabel: (label: string) => `场景：${label}`,
  scenarioDialogTitle: "切换场景",
  scenarioDialogHint: (from: string, to: string) =>
    `从「${from}」切换到「${to}」。新场景不会自动带上当前对话的上下文。`,
  agentDialogTitle: "切换智能体",
  agentDialogHint: (from: string, to: string) =>
    `从 ${from} 切换到「${to}」。新智能体不会自动带上当前对话的上下文。`,
  newChatOption: "新开会话（推荐）",
  newChatHint: "当前对话保留在侧栏，右侧产物区切换为新的产物形态。",
  continueOption: "在当前会话继续",
  continueHint: "保留当前对话，下一条消息在当前会话里继续发送。",
  agentContinueHint:
    "保留当前对话；当前对话仍使用原智能体，新智能体从下一次新开会话起生效。",
  cancel: "取消",
  confirm: "确认切换",
  emptyTitle: (agentName: string) => `和 ${agentName} 一起写文档`,
  emptyHint: "说一句你要写什么，智能体会按场景产出有结构的文档，结果出现在右侧产物区。",
  starterGroupLabel: "场景起手式",
  agentMenuNote: "智能体决定可用场景与产物形态",
  newConversation: "新对话",
  noConversations: "还没有对话，发送一条消息开始。",
  untitledConversation: "未命名对话",
  unknownAgent: "未绑定智能体",
  conversationMeta: (scenarioLabel: string, agentName: string) =>
    `${scenarioLabel} · ${agentName}`,
} as const;

export type ScenarioSwitchMode = "new" | "continue";

export interface ScenarioAgentState {
  config: AssistantAgentsConfig | null;
  selected: StoredAssistantSelection | null;
  loading: boolean;
  loadFailed: boolean;
  choice: ReturnType<typeof resolveScenarioAgent>["choice"];
  /** Explicit `agentId` for assistant requests; null leaves the server default. */
  agentId: string | null;
  saveSelection: (selection: StoredAssistantSelection | null) => void;
  refresh: () => void;
}

/**
 * Loads `/api/workbench/assistant/config` (existing endpoint) and resolves the
 * agent for one scenario. The selection is stored per workspace + scenario
 * (+ project/requirement) so scenarios never share a choice.
 */
export function useScenarioAgent(input: {
  wsId: string;
  projectId: string;
  requirementId?: string | null;
  scenarioId: DocsScenarioId;
}): ScenarioAgentState {
  const { wsId, projectId, requirementId, scenarioId } = input;
  const storageKey = useMemo(
    () => scenarioAgentStorageKey({ wsId, projectId, requirementId, scenarioId }),
    [wsId, projectId, requirementId, scenarioId],
  );
  const [selected, setSelected] = useState<StoredAssistantSelection | null>(null);
  const [config, setConfig] = useState<AssistantAgentsConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    setSelected(readStoredAssistantSelection(storageKey));
  }, [storageKey]);

  useEffect(() => {
    if (!wsId) return;
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    api
      .request(ASSISTANT_AGENTS_ENDPOINT)
      .then((raw) => {
        if (!active) return;
        const parsed = parseAssistantAgentsConfig(raw);
        if (parsed) {
          setConfig(parsed);
        } else {
          setConfig(null);
          setLoadFailed(true);
        }
      })
      .catch(() => {
        if (!active) return;
        setConfig(null);
        setLoadFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [wsId, refreshTick]);

  const saveSelection = useCallback(
    (selection: StoredAssistantSelection | null) => {
      writeStoredAssistantSelection(storageKey, selection);
      setSelected(selection);
    },
    [storageKey],
  );

  const resolution = useMemo(
    () => resolveScenarioAgent({ config, selected, scenarioId, loadFailed }),
    [config, selected, scenarioId, loadFailed],
  );

  return {
    config,
    selected,
    loading,
    loadFailed,
    choice: resolution.choice,
    agentId: resolution.explicitAgentId,
    saveSelection,
    refresh: () => setRefreshTick((value) => value + 1),
  };
}

export function ScenarioMenu({
  currentId,
  onPick,
  onClose,
}: {
  currentId: DocsScenarioId;
  onPick: (scenario: DocsScenario) => void;
  onClose: () => void;
}) {
  return (
    <div
      role="menu"
      aria-label={SCENARIO_COPY.menuLabel}
      data-scenario-menu
      className="w-80 max-w-[min(20rem,calc(100vw-2rem))] rounded-lg border bg-popover p-2 text-popover-foreground shadow-md"
    >
      <p className="px-1.5 pb-1 text-caption text-muted-foreground">
        {SCENARIO_COPY.menuLabel}
      </p>
      <ul className="grid gap-0.5">
        {DOCS_SCENARIOS.map((scenario) => {
          const checked = scenario.id === currentId;
          return (
            <li key={scenario.id}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                data-scenario-option={scenario.id}
                onClick={() => {
                  onPick(scenario);
                  onClose();
                }}
                className={cn(
                  "grid w-full gap-0.5 rounded-md px-2 py-1.5 text-left text-label hover:bg-muted/60",
                  focusRing(),
                  checked && "bg-muted/50",
                )}
              >
                <span className="font-medium">{scenario.label}</span>
                <span className="text-caption text-muted-foreground">
                  {scenario.description}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="px-1.5 pt-1 text-caption text-muted-foreground">
        {SCENARIO_COPY.menuFoot}
      </p>
    </div>
  );
}

export function ScenarioSwitchDialog({
  kind,
  fromName,
  toName,
  mode,
  onModeChange,
  onCancel,
  onConfirm,
}: {
  kind: "scenario" | "agent";
  fromName: string;
  toName: string;
  mode: ScenarioSwitchMode;
  onModeChange: (mode: ScenarioSwitchMode) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const title =
    kind === "scenario" ? SCENARIO_COPY.scenarioDialogTitle : SCENARIO_COPY.agentDialogTitle;
  const hint =
    kind === "scenario"
      ? SCENARIO_COPY.scenarioDialogHint(fromName, toName)
      : SCENARIO_COPY.agentDialogHint(fromName, toName);
  const continueHint =
    kind === "agent" ? SCENARIO_COPY.agentContinueHint : SCENARIO_COPY.continueHint;
  const options: readonly { id: ScenarioSwitchMode; label: string; hint: string }[] = [
    { id: "new", label: SCENARIO_COPY.newChatOption, hint: SCENARIO_COPY.newChatHint },
    { id: "continue", label: SCENARIO_COPY.continueOption, hint: continueHint },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-scenario-switch-dialog={kind}
        className="grid w-full max-w-md gap-3 rounded-xl border bg-card p-4 shadow-xl"
      >
        <div className="grid gap-1">
          <h2 className="font-heading text-title-sm font-semibold">{title}</h2>
          <p className="break-words text-caption text-muted-foreground">{hint}</p>
        </div>
        <div className="grid gap-1.5">
          {options.map((option) => (
            <label
              key={option.id}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-lg border p-2",
                mode === option.id ? "border-primary/40 bg-primary/5" : "border-border",
              )}
            >
              <input
                type="radio"
                name="docs-switch-mode"
                value={option.id}
                data-switch-option={option.id}
                checked={mode === option.id}
                onChange={() => onModeChange(option.id)}
                className="mt-0.5"
              />
              <span className="grid gap-0.5">
                <span className="text-label font-medium">{option.label}</span>
                <span className="text-caption text-muted-foreground">{option.hint}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" data-switch-cancel onClick={onCancel}>
            {SCENARIO_COPY.cancel}
          </Button>
          <Button type="button" size="sm" variant="brand" data-switch-confirm onClick={onConfirm}>
            {SCENARIO_COPY.confirm}
          </Button>
        </div>
      </div>
    </div>
  );
}

export interface PendingScenarioSwitch {
  kind: "scenario";
  scenarioId: DocsScenarioId;
  starter?: string;
}

export interface PendingAgentSwitch {
  kind: "agent";
  agent: AssistantAgentOption;
}

export type PendingSwitch = PendingScenarioSwitch | PendingAgentSwitch;

export function pendingSwitchNames(
  pending: PendingSwitch,
  current: { scenarioId: DocsScenarioId; agentName: string },
): { fromName: string; toName: string } {
  if (pending.kind === "scenario") {
    return {
      fromName: findDocsScenario(current.scenarioId).label,
      toName: findDocsScenario(pending.scenarioId).label,
    };
  }
  return { fromName: current.agentName, toName: pending.agent.name };
}
