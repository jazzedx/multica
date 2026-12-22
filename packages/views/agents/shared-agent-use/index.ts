"use client";

import { useCallback } from "react";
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

function useSharedAgentT() {
  const translation = useT("shared_agent_use");
  registerForkCopy(translation.i18n, "shared_agent_use", SHARED_AGENT_USE_BUNDLES);
  return translation;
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
