"use client";

import { useContext, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { AtSign } from "@multica/ui/icons";
import { ActorAvatar } from "./actor-avatar";

export type MentionChipType = "member" | "agent" | "squad" | "all";

function labelText(children: ReactNode, fallback: string): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.join("");
  return fallback;
}

/**
 * Inline mention pill used by every surface that renders `mention://` links
 * (comments, chat, issue descriptions, docs reading view, and the editor's
 * mention node). Background + avatar make an @mention stand out in long prose;
 * the original label text is preserved.
 */
export function MentionChip({
  type,
  id,
  children,
}: {
  type: MentionChipType;
  id: string;
  children?: ReactNode;
}) {
  // Optional: rich-content tests render without a QueryClient. In the app the
  // provider is always present and the real actor avatar renders.
  const queryClient = useContext(QueryClientContext);
  const label = labelText(children, `@${id}`);
  const plainName = label.replace(/^@/, "");

  if (type === "all") {
    return (
      <span className="mention mention-chip" data-mention-type="all" data-mention-id={id}>
        <span className="mention-chip-avatar mention-chip-avatar-all" aria-hidden="true">
          <AtSign className="size-3" />
        </span>
        <span className="mention-chip-label">{label}</span>
      </span>
    );
  }

  return (
    <span className="mention mention-chip" data-mention-type={type} data-mention-id={id}>
      {queryClient ? (
        <ActorAvatar
          actorType={type}
          actorId={id}
          name={plainName}
          size="xs"
          profileLink={false}
          className="mention-chip-avatar"
        />
      ) : (
        <span className="mention-chip-avatar mention-chip-avatar-fallback" aria-hidden="true">
          {plainName.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="mention-chip-label">{label}</span>
    </span>
  );
}
