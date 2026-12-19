"use client";

import type { ReactNode } from "react";
import type { IconComponent } from "@multica/ui/icons";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { isWorkspaceAdmin } from "../feature-map/registry";
import { CollectionPageState } from "../layout/collection-page";

/**
 * Whether the viewer may manage workspace connections: `true` for owners and
 * admins, `false` for everyone else, `null` while the member list loads so a
 * caller can hold back both branches instead of flashing the wrong one.
 */
export function useWorkspaceAdmin(): boolean | null {
  const wsId = useWorkspaceId();
  const { role, isLoading } = useCurrentMember(wsId);
  if (role === null && isLoading) return null;
  return isWorkspaceAdmin(role);
}

const NOTE_CLASS = "max-w-md text-center text-label text-muted-foreground";

/**
 * The first-run state of a fork screen with nothing to show yet: what will
 * appear here, then the next step for this viewer. Owners and admins get the
 * action (usually a link to the Settings tab that sets the source up);
 * everyone else gets one line saying whom to ask, and never a link to a page
 * they could only read.
 */
export function TeachingEmptyState({
  icon,
  title,
  description,
  adminAction,
  adminNote,
  memberNote,
  size,
  className,
  children,
}: {
  icon: IconComponent;
  title: ReactNode;
  /** What will appear here once the source is set up. */
  description: ReactNode;
  adminAction?: ReactNode;
  /** A prerequisite only an owner or admin can act on. */
  adminNote?: ReactNode;
  /** Whom a member should ask. */
  memberNote: ReactNode;
  size?: "default" | "compact";
  className?: string;
  /** Below the note, for every viewer (e.g. the list of what is missing). */
  children?: ReactNode;
}) {
  const admin = useWorkspaceAdmin();
  return (
    <CollectionPageState
      icon={icon}
      title={title}
      description={description}
      size={size}
      className={className}
      actions={admin ? adminAction : null}
    >
      {admin === false ? (
        <p data-slot="member-note" className={NOTE_CLASS}>
          {memberNote}
        </p>
      ) : admin && adminNote ? (
        <p data-slot="admin-note" className={NOTE_CLASS}>
          {adminNote}
        </p>
      ) : null}
      {children}
    </CollectionPageState>
  );
}
