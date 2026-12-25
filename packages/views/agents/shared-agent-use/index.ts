"use client";

import { useCallback } from "react";
import type { AgentDefinitionUsage } from "@multica/core/agents";
import { registerForkCopy } from "../../common/fork-copy";
import { useT } from "../../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

declare global {
  interface I18nResources {
    shared_agent_use: typeof en;
  }
}

export const SHARED_AGENT_USE_BUNDLES = { en, "zh-Hans": zhHans } as const;

type Channel = keyof typeof en.channel;

function useSharedAgentT() {
  const translation = useT("shared_agent_use");
  registerForkCopy(translation.i18n, "shared_agent_use", SHARED_AGENT_USE_BUNDLES);
  return translation;
}

/**
 * Names one place that keeps an agent from being shared. Quick actions and chat
 * bots say what they are; every other kind, known or not, shows its own name.
 */
export function useDefinitionUsageLabel() {
  const { t } = useSharedAgentT();
  return useCallback(
    (usage: AgentDefinitionUsage) => {
      if (usage.kind === "quick_action" && usage.name) return t(($) => $.quick_action, { name: usage.name });
      if (usage.kind !== "channel") return usage.name;
      const channel = Object.hasOwn(en.channel, usage.name) ? (usage.name as Channel) : "other";
      return t(($) => $.channel[channel]);
    },
    [t],
  );
}

/**
 * What to tell a member whose quick action needs their own copy first, or null
 * when the refusal has another reason.
 */
export function useQuickActionSetupMessage() {
  const { t } = useSharedAgentT();
  return useCallback(
    (reason: string | null | undefined, name: string) =>
      reason === "agent_runtime_required" ? t(($) => $.quick_action_setup, { name }) : null,
    [t],
  );
}
