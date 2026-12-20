"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "@multica/core/api";
import { AlertCircle, Check, ChevronDown, LoaderCircle } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import {
  ASSISTANT_AGENTS_ENDPOINT,
  ASSISTANT_PICKER_REASON_LOAD_FAILED,
  DEFAULT_AGENT_NAME,
  agentOptionStatusLabel,
  assistantStorageKey,
  filterAssistantAgents,
  findMikaAgent,
  parseAssistantAgentsConfig,
  readStoredAssistantSelection,
  resolveAssistantChoice,
  writeStoredAssistantSelection,
  type AssistantAgentsConfig,
  type AssistantAgentOption,
  type ResolvedAssistantChoice,
  type StoredAssistantSelection,
} from "./assistant-picker-model";

export const ASSISTANT_PICKER_COPY = {
  label: "智能体",
  triggerLabel: "选择当前助手智能体",
  listLabel: "可选智能体",
  searchLabel: "搜索智能体",
  searchPlaceholder: "筛选智能体…",
  empty: "当前工作区没有可用智能体",
  noMatch: "没有匹配的智能体",
  loading: "正在加载智能体…",
  loadFailed: ASSISTANT_PICKER_REASON_LOAD_FAILED,
  retry: "重试",
  resetToMika: "切回 Mika",
  unavailable: (reason: string) => `当前智能体不可用：${reason}`,
  defaultSuffix: "默认",
  unavailableSuffix: "不可用",
};

export interface UseAssistantAgentInput {
  wsId: string;
  /** Requirement / project window identity: selection is per workspace + requirement + kind. */
  requirementKey: string;
  /** Assistant kind; different assistants and windows never share a selection. */
  kind: string;
  /** Compact trigger for the chat composer toolbar (avatar + name + chevron). */
  compact?: boolean;
}

export interface UseAssistantAgentResult {
  /** Explicit selection sent as `agentId`; null leaves the server default (Mika). */
  agentId: string | null;
  choice: ResolvedAssistantChoice;
  config: AssistantAgentsConfig | null;
  picker: ReactNode;
  refresh: () => void;
  resetToDefault: () => void;
}

interface AssistantPickerViewProps {
  kind: string;
  compact?: boolean;
  config: AssistantAgentsConfig | null;
  selected: StoredAssistantSelection | null;
  choice: ResolvedAssistantChoice;
  loading: boolean;
  loadFailed: boolean;
  onSelect: (agent: AssistantAgentOption) => void;
  onUseMika: () => void;
  onRetry: () => void;
}

export function AssistantPickerView({
  kind,
  compact = false,
  config,
  selected,
  choice,
  loading,
  loadFailed,
  onSelect,
  onUseMika,
  onRetry,
}: AssistantPickerViewProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const mika = findMikaAgent(config);
  const agents = useMemo(
    () => filterAssistantAgents(config?.agents ?? [], query),
    [config, query],
  );
  const selectedExplicit = selected !== null;
  const selectedIsMika = choice.isDefaultAgent;
  const canResetToMika = (selectedExplicit || !choice.available) && !choice.isDefaultAgent;
  const mikaUnavailable = mika !== null && !mika.available;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const unavailableReason =
    !choice.available && !loading
      ? choice.reason ?? "当前智能体不可用"
      : null;

  return (
    <div
      ref={rootRef}
      className={cn(
        "relative flex min-w-0 items-center",
        compact ? "gap-1" : "flex-wrap gap-2",
      )}
      data-assistant-picker={kind}
      data-assistant-compact={compact ? "true" : undefined}
    >
      <button
        type="button"
        data-assistant-picker-trigger
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ASSISTANT_PICKER_COPY.triggerLabel}
        title={choice.name}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "inline-flex max-w-full items-center text-caption text-foreground",
          "hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
          compact
            ? "h-7 min-w-0 gap-1 rounded-md border bg-background px-1.5"
            : "h-7 gap-1.5 rounded-md border bg-background px-2",
          !choice.available && "border-destructive/40 text-destructive",
        )}
      >
        {compact ? (
          <span
            data-assistant-avatar
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary"
          >
            {choice.name.trim().charAt(0).toUpperCase() || "M"}
          </span>
        ) : (
          <span className="shrink-0 text-muted-foreground">{ASSISTANT_PICKER_COPY.label}</span>
        )}
        <span data-assistant-current className={cn("truncate font-medium", compact ? "max-w-20" : "max-w-40")}>
          {choice.name}
        </span>
        {!compact && choice.source === "default" ? (
          <span className="shrink-0 rounded-sm bg-muted px-1 text-muted-foreground">
            {ASSISTANT_PICKER_COPY.defaultSuffix}
          </span>
        ) : null}
        {!choice.available && !loading ? (
          <span className="shrink-0 rounded-sm bg-destructive/10 px-1 text-destructive">
            {ASSISTANT_PICKER_COPY.unavailableSuffix}
          </span>
        ) : null}
        {loading ? (
          <LoaderCircle
            className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
      </button>

      {unavailableReason ? (
        <span
          role="alert"
          data-assistant-unavailable
          className="inline-flex min-w-0 items-center gap-1 text-caption text-destructive"
        >
          <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
          <span className="break-words">
            {ASSISTANT_PICKER_COPY.unavailable(unavailableReason)}
          </span>
        </span>
      ) : null}

      {canResetToMika || (mikaUnavailable && !choice.available && selectedIsMika) ? (
        <button
          type="button"
          data-assistant-reset
          disabled={mikaUnavailable}
          onClick={onUseMika}
          title={mikaUnavailable ? mika?.reason ?? undefined : undefined}
          className={cn(
            "inline-flex h-7 items-center rounded-md border px-2 text-caption",
            "border-border text-foreground hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            "disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          {ASSISTANT_PICKER_COPY.resetToMika}
        </button>
      ) : null}

      {open ? (
        <div
          className={cn(
            "absolute bottom-full z-50 mb-1 grid w-72 max-w-[min(18rem,calc(100vw-2rem))] gap-1.5",
            compact ? "right-0" : "left-0",
            "rounded-lg border bg-popover p-2 text-popover-foreground shadow-md",
          )}
        >
          <input
            type="search"
            aria-label={ASSISTANT_PICKER_COPY.searchLabel}
            placeholder={ASSISTANT_PICKER_COPY.searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-7 w-full rounded-md border bg-background px-2 text-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          />
          {loading ? (
            <p role="status" className="flex items-center gap-1.5 px-1 py-2 text-caption text-muted-foreground">
              <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {ASSISTANT_PICKER_COPY.loading}
            </p>
          ) : loadFailed ? (
            <div role="alert" className="flex items-center justify-between gap-2 px-1 py-2 text-caption text-destructive">
              <span>{ASSISTANT_PICKER_COPY.loadFailed}</span>
              <button
                type="button"
                onClick={onRetry}
                className="rounded-md border px-2 py-0.5 text-caption text-foreground hover:bg-muted/50"
              >
                {ASSISTANT_PICKER_COPY.retry}
              </button>
            </div>
          ) : (
            <ul
              role="listbox"
              aria-label={ASSISTANT_PICKER_COPY.listLabel}
              className="grid max-h-64 gap-0.5 overflow-y-auto"
            >
              {agents.length === 0 ? (
                <li role="status" className="px-1 py-2 text-caption text-muted-foreground">
                  {config?.agents.length === 0
                    ? ASSISTANT_PICKER_COPY.empty
                    : ASSISTANT_PICKER_COPY.noMatch}
                </li>
              ) : (
                agents.map((agent) => {
                  const selectedOption =
                    (selectedExplicit && selected?.id === agent.id) ||
                    (!selectedExplicit && choice.name === agent.name && !choice.isDefaultAgent);
                  const isMika = mika?.id === agent.id;
                  return (
                    <li key={agent.id}>
                      <button
                        type="button"
                        role="option"
                        data-assistant-option={agent.id}
                        aria-selected={selectedOption}
                        aria-disabled={!agent.available}
                        disabled={!agent.available}
                        onClick={() => {
                          onSelect(agent);
                          setOpen(false);
                        }}
                        className={cn(
                          "grid w-full gap-0.5 rounded-md px-2 py-1.5 text-left text-caption",
                          "hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                          "disabled:cursor-not-allowed disabled:opacity-50",
                          selectedOption && "bg-muted/50",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium">{agent.name}</span>
                          {isMika ? (
                            <span className="shrink-0 rounded-sm bg-muted px-1 text-muted-foreground">
                              {ASSISTANT_PICKER_COPY.defaultSuffix}
                            </span>
                          ) : null}
                          {selectedOption ? (
                            <Check className="ml-auto size-3 shrink-0 text-primary" aria-hidden="true" />
                          ) : null}
                        </span>
                        {agent.description ? (
                          <span className="line-clamp-1 text-muted-foreground">
                            {agent.description}
                          </span>
                        ) : null}
                        <span
                          data-assistant-runtime-status={agent.runtimeStatus ?? ""}
                          className={cn(
                            "text-muted-foreground",
                            !agent.available && "text-destructive/80",
                          )}
                        >
                          {agentOptionStatusLabel(agent)}
                        </span>
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function useAssistantAgent({
  wsId,
  requirementKey,
  kind,
  compact = false,
}: UseAssistantAgentInput): UseAssistantAgentResult {
  const storageKey = useMemo(
    () => assistantStorageKey(wsId, requirementKey, kind),
    [wsId, requirementKey, kind],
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

  const choose = useCallback(
    (selection: StoredAssistantSelection | null) => {
      writeStoredAssistantSelection(storageKey, selection);
      setSelected(selection);
    },
    [storageKey],
  );

  const choice = useMemo(
    () => resolveAssistantChoice(config, selected, kind),
    [config, selected, kind],
  );
  const mika = useMemo(() => findMikaAgent(config), [config]);

  const picker = (
    <AssistantPickerView
      kind={kind}
      compact={compact}
      config={config}
      selected={selected}
      choice={choice}
      loading={loading}
      loadFailed={loadFailed}
      onSelect={(agent) => choose({ id: agent.id, name: agent.name })}
      onUseMika={() => {
        if (mika && mika.available) {
          choose({ id: mika.id, name: mika.name });
        } else {
          choose(null);
        }
      }}
      onRetry={() => setRefreshTick((value) => value + 1)}
    />
  );

  return {
    agentId: selected?.id ?? null,
    choice,
    config,
    picker,
    refresh: () => setRefreshTick((value) => value + 1),
    resetToDefault: () => choose(null),
  };
}

export { DEFAULT_AGENT_NAME };
