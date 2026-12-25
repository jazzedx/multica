"use client";

import type { Agent } from "@multica/core/types";
import { useSharedAgentsT } from "./i18n";

/** Tells a duplicate of a shared agent, or of a personal copy, from a copy that stays in sync. */
export function SharedDuplicateNotice({ agent }: { agent: Agent | null }) {
  const { t } = useSharedAgentsT();
  if (!agent?.share_definition && !agent?.definition_source_id) return null;
  return (
    <div className="mb-5 rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-body">
      {t(($) => $.duplicate.notice)}
    </div>
  );
}
