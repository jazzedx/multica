"use client";

import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ensureProjectKnowledgeBase, fetchKnowledgeBaseChanges, fetchProjectKnowledgeBase } from "./api";
import type { KnowledgeBaseChanges, ProjectKnowledgeBase } from "./model";

export const knowledgeBaseKeys = {
  all: (wsId: string) => ["custom-requirements", "knowledge-base", wsId] as const,
  project: (wsId: string, projectId: string) =>
    [...knowledgeBaseKeys.all(wsId), projectId] as const,
};

export interface ProjectKnowledgeBaseState {
  catalog: ProjectKnowledgeBase | null;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refresh: () => void;
  refetch: () => Promise<ProjectKnowledgeBase | undefined>;
  /** Idempotently ensures the project knowledge base catalog exists. */
  ensureReady: () => Promise<void>;
}

/**
 * Loads the project knowledge-base catalog and initializes the convention
 * folders/docs once when the project has none yet. POST ensure is idempotent.
 */
export function useProjectKnowledgeBase(
  wsId: string | undefined,
  projectId: string | null | undefined,
): ProjectKnowledgeBaseState {
  const queryClient = useQueryClient();
  const queryClientRef = useRef(queryClient);
  queryClientRef.current = queryClient;
  const projectIdRef = useRef<string | null | undefined>(projectId);
  projectIdRef.current = projectId;
  const key = knowledgeBaseKeys.project(wsId ?? "", projectId ?? "");
  const enabled = Boolean(wsId && projectId);
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchProjectKnowledgeBase(projectId!),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const ensureInFlightRef = useRef<{
    projectId: string;
    promise: Promise<ProjectKnowledgeBase>;
  } | null>(null);
  const wsIdRef = useRef(wsId);
  wsIdRef.current = wsId;
  const runEnsure = useCallback((): Promise<ProjectKnowledgeBase> => {
    if (!projectId) return Promise.reject(new Error("missing project"));
    const inFlight = ensureInFlightRef.current;
    if (inFlight && inFlight.projectId === projectId) return inFlight.promise;
    const targetProjectId = projectId;
    const targetKey = knowledgeBaseKeys.project(wsIdRef.current ?? "", targetProjectId);
    const promise = ensureProjectKnowledgeBase(targetProjectId).then((catalog) => {
      // The resolved catalog always lands on the key of the project that
      // requested it, never on whichever project happens to be active now.
      queryClientRef.current.setQueryData(targetKey, catalog);
      return catalog;
    });
    const entry = { projectId: targetProjectId, promise };
    ensureInFlightRef.current = entry;
    const clear = () => {
      if (ensureInFlightRef.current === entry) ensureInFlightRef.current = null;
    };
    void promise.then(clear, clear);
    return promise;
  }, [projectId]);
  const ensure = useMutation({
    mutationFn: () => runEnsure(),
  });
  const autoEnsured = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !projectId) return;
    if (!query.data || query.data.exists) return;
    if (autoEnsured.current === projectId) return;
    autoEnsured.current = projectId;
    ensure.mutate();
  }, [enabled, projectId, query.data, ensure]);

  const refetch = query.refetch;
  const refresh = useCallback(() => {
    autoEnsured.current = null;
    void queryClient.invalidateQueries({ queryKey: key });
    void refetch();
    if (projectId && query.data && !query.data.exists) ensure.mutate();
  }, [ensure, key, projectId, query.data, queryClient, refetch]);

  const refetchNow = useCallback(async () => {
    autoEnsured.current = null;
    await queryClient.invalidateQueries({ queryKey: key });
    const result = await refetch();
    if (projectId && result.data && !result.data.exists) ensure.mutate();
    return result.data;
  }, [ensure, key, projectId, queryClient, refetch]);

  const initializing = Boolean(query.data && !query.data.exists && ensure.isPending);
  const ensureReady = useCallback(async (): Promise<void> => {
    if (!projectId) return;
    const targetProjectId = projectId;
    const targetKey = knowledgeBaseKeys.project(wsId ?? "", targetProjectId);
    const cached = queryClient.getQueryData<ProjectKnowledgeBase>(targetKey);
    if (cached?.exists === true) return;
    const fresh = await runEnsure();
    // A fast project switch while the POST was in flight: the fresh catalog
    // already landed on its own project key inside `runEnsure`; do not touch
    // or invalidate the now-active project's cache.
    if (projectIdRef.current !== targetProjectId) return;
    queryClient.setQueryData(targetKey, fresh);
    await queryClient.invalidateQueries({ queryKey: targetKey });
  }, [projectId, queryClient, runEnsure, wsId]);
  return {
    catalog: query.data ?? null,
    isLoading: query.isLoading || initializing,
    isError: query.isError || ensure.isError,
    error: query.error ?? ensure.error,
    refresh,
    refetch: refetchNow,
    ensureReady,
  };
}

/**
 * Loads the server-computed entry changes (current doc vs previous version).
 * Shares the knowledge-base query-key prefix so `refresh()` invalidates it.
 * A failed read degrades to an empty map: entries then render as stable rather
 * than being classified by guesswork.
 */
export function useKnowledgeBaseChanges(
  wsId: string | undefined,
  projectId: string | null | undefined,
  enabled: boolean,
): KnowledgeBaseChanges | null {
  const key = [...knowledgeBaseKeys.project(wsId ?? "", projectId ?? ""), "changes"] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      try {
        return await fetchKnowledgeBaseChanges(projectId!);
      } catch {
        return { projectId: projectId ?? "", entries: {} } satisfies KnowledgeBaseChanges;
      }
    },
    enabled: Boolean(wsId && projectId && enabled),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  return query.data ?? null;
}
