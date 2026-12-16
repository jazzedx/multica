"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { docDetailOptions } from "@multica/core/docs";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueDetailOptions } from "@multica/core/issues";
import type { OmacRequirementContext } from "@multica/custom-omac/model";
import type { Requirement } from "../delivery-control/model";
import { firstDocMention } from "../model";
import {
  buildRequirementContext,
  type RequirementPrdSource,
} from "./requirement-context";

export function useRequirementContext(requirement: Requirement | null): {
  context: OmacRequirementContext | null;
  prd: RequirementPrdSource | null;
  loading: boolean;
} {
  const wsId = useWorkspaceId();
  const issueId = requirement?.issueId ?? "";
  const issue = useQuery({
    ...issueDetailOptions(wsId, issueId),
    enabled: Boolean(requirement && issueId),
  });
  const mention = useMemo(
    () => firstDocMention(issue.data?.description),
    [issue.data?.description],
  );
  const doc = useQuery({
    ...docDetailOptions(wsId, mention?.id ?? ""),
    enabled: Boolean(mention),
  });
  const prd = useMemo<RequirementPrdSource | null>(
    () =>
      mention && doc.data
        ? {
            id: doc.data.id,
            title: doc.data.title || mention.title,
            content: doc.data.content,
          }
        : null,
    [mention, doc.data],
  );
  const context = useMemo(
    () => (requirement ? buildRequirementContext(requirement, issue.data, prd) : null),
    [requirement, issue.data, prd],
  );
  return {
    context,
    prd,
    loading: issue.isLoading || (Boolean(mention) && doc.isLoading),
  };
}
