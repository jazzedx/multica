"use client";

import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { FeedbackCreateDialog } from "../experience-feedback/feedback-create-dialog";
import { useOptionalNavigation } from "../navigation";
import { FeedbackModal } from "./feedback";
import { opensFeedbackHub, useFeedbackHubEntry } from "./feedback-hub-entry";

/**
 * The "feedback" modal slot. With the feedback hub on, the workspace has one
 * feedback system: the hub's own create dialog opens in place. With it off,
 * this is the upstream feedback modal, unchanged.
 */
export function FeedbackEntryModal({
  open,
  onClose,
  onOpenChangeComplete,
  data,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  data: Record<string, unknown> | null;
}) {
  const hubEntry = useFeedbackHubEntry();
  const workspaceId = useCurrentWorkspace()?.id ?? null;
  if (workspaceId && opensFeedbackHub(hubEntry, data)) {
    return (
      <HubFeedbackDialog
        open={open}
        onClose={onClose}
        onOpenChangeComplete={onOpenChangeComplete}
        workspaceId={workspaceId}
      />
    );
  }
  return (
    <FeedbackModal open={open} onClose={onClose} onOpenChangeComplete={onOpenChangeComplete} data={data} />
  );
}

function HubFeedbackDialog({
  open,
  onClose,
  onOpenChangeComplete,
  workspaceId,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  workspaceId: string;
}) {
  const navigation = useOptionalNavigation();
  const p = useWorkspacePaths();
  return (
    <FeedbackCreateDialog
      open={open}
      workspaceId={workspaceId}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      // The modal registry unmounts the dialog once its close animation ends.
      onOpenChangeComplete={onOpenChangeComplete}
      // The dialog closes itself first; a similar item the user picks then
      // opens in the hub (`?ref=` is the hub's deep link).
      onExisting={(ref) => navigation?.push(`${p.feedback()}?ref=${encodeURIComponent(ref)}`)}
    />
  );
}
