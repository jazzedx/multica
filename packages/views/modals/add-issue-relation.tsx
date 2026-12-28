"use client";

import { useState } from "react";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateIssueRelation } from "@multica/core/issues/relations";
import { Button } from "@multica/ui/components/ui/button";
import type { IssueRelationType } from "@multica/core/types";
import { IssuePickerModal } from "./issue-picker-modal";
import { useT } from "../i18n";

type StoredRelationType = Exclude<IssueRelationType, "weak">;

/**
 * Adds a manual relation to an issue (VTX-447): pick a relation type, then
 * choose the target task. The write is shown in place on failure and the
 * picker closes only after the server saves the relation.
 */
export function AddIssueRelationModal({
  open = true,
  onClose,
  onOpenChangeComplete,
  data,
}: {
  open?: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  data: Record<string, unknown> | null;
}) {
  const { t } = useT("issues");
  const issueId = (data?.issueId as string) || "";
  const wsId = useWorkspaceId();
  const [relationType, setRelationType] = useState<StoredRelationType>("related");
  const create = useCreateIssueRelation(wsId, issueId);

  return (
    <IssuePickerModal
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
      title={t(($) => $.relations.add_related_picker_title)}
      description={t(($) => $.relations.add_related_picker_description)}
      error={create.isError ? create.error.message : undefined}
      pending={create.isPending}
      closeOnSelect={false}
      excludeIds={[issueId]}
      isSelectable={(candidate) => candidate.id !== issueId}
      onSelect={(candidate) =>
        create.mutate(
          { target_issue_id: candidate.id, relation_type: relationType },
          { onSuccess: onClose },
        )
      }
    >
      <div className="flex flex-wrap gap-1.5 px-3 pb-2" role="radiogroup" aria-label={t(($) => $.relations.related_type_label)}>
        {(["duplicate", "related", "parent", "dependency"] as const).map((type) => (
          <Button
            key={type}
            type="button"
            size="sm"
            variant={relationType === type ? "default" : "outline"}
            role="radio"
            aria-checked={relationType === type}
            onClick={() => setRelationType(type)}
          >
            {t(($) => $.relations.related_types[type])}
          </Button>
        ))}
      </div>
    </IssuePickerModal>
  );
}
