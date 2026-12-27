"use client";

import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isRevisionConflict } from "./model";
import type { ReviewStore } from "./review-model";
import {
  commitResearchReviewDecision,
  commitResearchReviewExtraction,
  fetchResearchReview,
  importLegacyResearchReview,
  type ResearchKnowledgeWritePayload,
  type ResearchReviewDocument,
} from "./research-review-api";
import type { ArbitrationDecisionCode, ProposalProposed, ReviewAction } from "./review-model";

export const researchReviewKeys = {
  all: (wsId: string) => ["custom-requirements", "research-review", wsId] as const,
  project: (wsId: string, projectId: string) =>
    [...researchReviewKeys.all(wsId), projectId] as const,
};

export interface ResearchReviewState {
  doc: ResearchReviewDocument | null;
  store: ReviewStore;
  revision: number;
  updatedBy: string;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refresh: () => void;
  refetch: () => Promise<ResearchReviewDocument | undefined>;
  commitExtraction: (input: {
    materialId: string;
    candidates: Parameters<typeof commitResearchReviewExtraction>[0]["candidates"];
    proposals: Parameters<typeof commitResearchReviewExtraction>[0]["proposals"];
    counters: { candidate: number; proposal: number };
    baseRevision?: number;
  }) => Promise<{ doc: ResearchReviewDocument; applied: Awaited<ReturnType<typeof commitResearchReviewExtraction>>["applied"] }>;
  commitDecision: (input: {
    proposalId: string;
    action: ReviewAction;
    edited?: Partial<ProposalProposed>;
    note: string;
    decisionCode?: ArbitrationDecisionCode;
    followUpEntryId?: string;
    knowledgeWrites: readonly ResearchKnowledgeWritePayload[];
    baseRevision?: number;
  }) => Promise<Awaited<ReturnType<typeof commitResearchReviewDecision>>>;
  importLegacy: (store: ReviewStore, baseRevision?: number) => Promise<Awaited<ReturnType<typeof importLegacyResearchReview>>>;
}

const EMPTY_STORE: ReviewStore = {
  version: 1,
  candidates: [],
  proposals: [],
  records: [],
  decidedFingerprints: [],
  counters: { candidate: 0, proposal: 0, record: 0 },
};

/**
 * Server state for the project's research review queue, decisions and
 * arbitration records. The query is the single source of truth: every write
 * returns the normalized document and writes it straight back to the cache.
 */
export function useResearchReview(
  wsId: string | undefined,
  projectId: string | null | undefined,
): ResearchReviewState {
  const queryClient = useQueryClient();
  const key = researchReviewKeys.project(wsId ?? "", projectId ?? "");
  const enabled = Boolean(wsId && projectId);
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchResearchReview(projectId!),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const onConflict = useCallback(
    (error: unknown) => {
      if (!isRevisionConflict(error)) return;
      void queryClient.invalidateQueries({ queryKey: key });
      void query.refetch();
    },
    [key, query, queryClient],
  );

  const extractionMutation = useMutation({
    mutationFn: (input: Omit<Parameters<typeof commitResearchReviewExtraction>[0], "projectId">) =>
      commitResearchReviewExtraction({ ...input, projectId: projectId! }),
    onSuccess: (result) => {
      queryClient.setQueryData(key, result.doc);
    },
    onError: onConflict,
  });

  const decisionMutation = useMutation({
    mutationFn: (input: Omit<Parameters<typeof commitResearchReviewDecision>[0], "projectId">) =>
      commitResearchReviewDecision({ ...input, projectId: projectId! }),
    onSuccess: (result) => {
      queryClient.setQueryData(key, result.doc);
    },
    onError: onConflict,
  });

  const importMutation = useMutation({
    mutationFn: (input: { store: ReviewStore; baseRevision: number }) =>
      importLegacyResearchReview({ ...input, projectId: projectId! }),
    onSuccess: (result) => {
      queryClient.setQueryData(key, result.doc);
    },
    onError: onConflict,
  });

  const refetch = useCallback(async () => {
    const result = await query.refetch();
    return result.data;
  }, [query]);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: key });
    void query.refetch();
  }, [key, query, queryClient]);

  const currentRevision = useCallback((): number => {
    const cached = queryClient.getQueryData<ResearchReviewDocument>(key);
    return cached?.revision ?? query.data?.revision ?? 0;
  }, [key, query.data?.revision, queryClient]);

  const commitExtraction = useCallback(
    async (input: Parameters<ResearchReviewState["commitExtraction"]>[0]) => {
      const baseRevision = input.baseRevision ?? currentRevision();
      return extractionMutation.mutateAsync({
        baseRevision,
        materialId: input.materialId,
        candidates: input.candidates,
        proposals: input.proposals,
        counters: input.counters,
      });
    },
    [currentRevision, extractionMutation],
  );

  const commitDecision = useCallback(
    async (input: Parameters<ResearchReviewState["commitDecision"]>[0]) => {
      const baseRevision = input.baseRevision ?? currentRevision();
      return decisionMutation.mutateAsync({
        baseRevision,
        proposalId: input.proposalId,
        action: input.action,
        edited: input.edited,
        note: input.note,
        decisionCode: input.decisionCode,
        followUpEntryId: input.followUpEntryId,
        knowledgeWrites: input.knowledgeWrites,
      });
    },
    [currentRevision, decisionMutation],
  );

  const importLegacy = useCallback(
    async (store: ReviewStore, baseRevision?: number) =>
      importMutation.mutateAsync({ store, baseRevision: baseRevision ?? currentRevision() }),
    [currentRevision, importMutation],
  );

  const doc = query.data ?? null;
  return {
    doc,
    store: doc?.store ?? EMPTY_STORE,
    revision: doc?.revision ?? 0,
    updatedBy: doc?.updatedBy ?? "",
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refresh,
    refetch,
    commitExtraction,
    commitDecision,
    importLegacy,
  };
}
