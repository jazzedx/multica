"use client";

import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { cn } from "@multica/ui/lib/utils";
import type { AiDeliveryAgentStatus } from "./ai-delivery-board-model";
import { useAiDeliveryBoardT } from "./i18n";

type AvatarSize = "sm" | "md" | "lg";

const SIZE_CLASS: Record<AvatarSize, string> = {
  sm: "ai-avatar-sm",
  md: "ai-avatar-md",
  lg: "ai-avatar-lg",
};

const BASE_SIZE: Record<AvatarSize, "md" | "2xl"> = {
  sm: "md",
  md: "md",
  lg: "2xl",
};

/**
 * Agent avatar reused from the system's ActorAvatar: circular crop, real
 * avatar URL or emoji, and the default Bot icon when no avatar is available.
 * The status dot sits on the wrapper so the 1.5px white ring stays crisp on
 * pixel-art avatars too.
 */
export function AgentAvatar({
  name,
  avatarUrl,
  status,
  size = "md",
}: {
  name: string;
  avatarUrl: string | null;
  status: AiDeliveryAgentStatus;
  size?: AvatarSize;
}) {
  const { t } = useAiDeliveryBoardT();
  const resolvedUrl = avatarUrl?.startsWith("/") ? resolvePublicFileUrl(avatarUrl) : avatarUrl;
  const online = status === "online";
  return (
    <span
      className={cn("ai-avatar-wrap shrink-0 rounded-full", SIZE_CLASS[size])}
      data-testid="ai-agent-avatar"
      data-status={status}
    >
      <ActorAvatar
        name={name}
        initials={name.slice(0, 1)}
        avatarUrl={resolvedUrl}
        isAgent
        size={BASE_SIZE[size]}
        className="ai-avatar shrink-0 rounded-full object-cover"
      />
      <span
        className={cn("ai-avatar-status", online ? "is-online" : "is-idle")}
        role="img"
        aria-label={online ? t(($) => $.status.online) : t(($) => $.status.idle)}
      />
    </span>
  );
}
