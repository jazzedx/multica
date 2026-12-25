"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@multica/core/api";
import {
  ASSISTANT_AGENTS_ENDPOINT,
  parseAssistantAgentsConfig,
  type AssistantAgentsConfig,
} from "./assistant-picker-model";

export interface AssistantAgentsConfigState {
  config: AssistantAgentsConfig | null;
  loading: boolean;
  loadFailed: boolean;
  refresh: () => void;
}

/**
 * Loads `/api/workbench/assistant/config` once per workspace. Shared by the
 * assistant picker and the docs workbench scenario agent so both read the same
 * config with the same loading/failure semantics.
 */
export function useAssistantAgentsConfig(wsId: string): AssistantAgentsConfigState {
  const [config, setConfig] = useState<AssistantAgentsConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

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

  const refresh = useCallback(() => setRefreshTick((value) => value + 1), []);

  return { config, loading, loadFailed, refresh };
}
