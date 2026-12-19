"use client";

import { useFeatureEnabled } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useCurrentWorkspace } from "@multica/core/paths";
import { useIsGuest } from "@multica/core/permissions";

/**
 * Whether a plain "feedback" open goes to the feedback hub for this viewer:
 * the hub's flag is on, a workspace is open, and the viewer is not a guest
 * (the hub is not offered to guests, MUL-9420). Help and the command palette
 * name their feedback item after the hub when this holds.
 *
 * Kept apart from the modal so the rail and the palette can ask without
 * loading either feedback dialog.
 */
export function useFeedbackHubEntry(): boolean {
  const hubEnabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  const workspaceId = useCurrentWorkspace()?.id ?? null;
  const guest = useIsGuest(workspaceId);
  return hubEnabled && workspaceId !== null && !guest;
}

/**
 * Whether a "feedback" modal open should go to the feedback hub. A plain open
 * (Help, the command palette) does; an open that carries a prefilled report
 * (a crash page passes kind and context) keeps the upstream modal, because
 * the hub's create dialog has nowhere to put that context.
 */
export function opensFeedbackHub(hubEntry: boolean, data: Record<string, unknown> | null | undefined): boolean {
  return hubEntry && (data === null || data === undefined);
}
