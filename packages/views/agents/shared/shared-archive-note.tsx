"use client";

import type { Agent } from "@multica/core/types";
import { useSharedAgentsT } from "./i18n";

/** The sentence an archive confirmation adds when a shared agent is among its targets. */
export function SharedArchiveNote({ agents }: { agents: Agent[] }) {
  const { t } = useSharedAgentsT();
  if (!agents.some((agent) => agent.share_definition && !agent.archived_at)) return null;
  return <> {t(($) => $.archive.note)}</>;
}
