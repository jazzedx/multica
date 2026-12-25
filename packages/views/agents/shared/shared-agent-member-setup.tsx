"use client";

import type { AgentRuntime, MemberWithUser } from "@multica/core/types";
import { isRuntimeUsableForUser } from "@multica/core/runtimes";
import { useT } from "../../i18n";
import { RuntimePicker } from "../components/inspector/runtime-picker";
import { OwnComputerRequired } from "./own-computer-required";

/** Lets a member without a personal copy create one on their own computer. */
export function SharedAgentMemberSetup({
  allowed,
  currentUserId,
  members,
  runtimes,
  runtimesLoaded,
  busy,
  onChoose,
}: {
  /** Whether the agent is really shared with this member. */
  allowed: boolean;
  currentUserId: string;
  members: MemberWithUser[];
  runtimes: AgentRuntime[];
  runtimesLoaded: boolean;
  busy: boolean;
  onChoose: (runtimeId: string) => Promise<void>;
}) {
  const { t } = useT("agents");
  if (!allowed) return <p className="text-body text-muted-foreground">{t(($) => $.definition.revoked)}</p>;
  const own = runtimes.filter(
    (item) => item.owner_id === currentUserId && isRuntimeUsableForUser(item, currentUserId),
  );
  if (runtimesLoaded && own.length === 0) return <OwnComputerRequired />;
  return (
    <div className="space-y-2">
      <p className="text-body text-muted-foreground">{t(($) => $.definition.choose)}</p>
      <RuntimePicker
        value=""
        variant="field"
        currentUserId={currentUserId}
        members={members}
        canEdit={!busy}
        onChange={onChoose}
        runtimes={own}
      />
    </div>
  );
}
