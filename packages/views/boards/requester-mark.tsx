"use client";

import { Zap } from "@multica/ui/icons";
import { useActorName } from "@multica/core/workspace/hooks";
import { ActorAvatar } from "../common/actor-avatar";
import { NO_REQUESTER } from "./boards-model";
import { useBoardsT } from "./i18n";

/** Who asked: a member's avatar, or the automation mark when nobody did. */
export function RequesterMark({ requester }: { requester: string }) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  if (requester === NO_REQUESTER) {
    return (
      <span title={t(($) => $.automation)} className="flex size-4 items-center justify-center text-muted-foreground">
        <Zap aria-label={t(($) => $.automation)} className="size-3" />
      </span>
    );
  }
  return (
    <span title={getActorName("member", requester)} className="flex">
      <ActorAvatar actorType="member" actorId={requester} size="xs" profileLink={false} />
    </span>
  );
}
