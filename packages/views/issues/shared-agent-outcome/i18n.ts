"use client";

import { invalidateTranslationNamespace, useT } from "../../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// Copy for a comment that a shared agent could not take is its own namespace in
// English and Simplified Chinese, registered on first use like the boards' (see
// ../../boards/i18n.ts). Every other language reads the English through
// i18next's fallback.

declare global {
  interface I18nResources {
    shared_agent_outcome: typeof en;
  }
}

export const SHARED_AGENT_OUTCOME_NAMESPACE = "shared_agent_outcome";
export const SHARED_AGENT_OUTCOME_BUNDLES = { en, "zh-Hans": zhHans } as const;

const registered = new WeakSet<object>();

export function useSharedAgentOutcomeT() {
  const translation = useT(SHARED_AGENT_OUTCOME_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const known = registered.has(i18n.store);
  const enReady = i18n.hasResourceBundle("en", SHARED_AGENT_OUTCOME_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", SHARED_AGENT_OUTCOME_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", SHARED_AGENT_OUTCOME_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", SHARED_AGENT_OUTCOME_NAMESPACE, zhHans, true, true);
  registered.add(i18n.store);
  if (known || enReady || zhReady) {
    // A hot reload can replace the bundle behind an already memoized lookup.
    queueMicrotask(() => invalidateTranslationNamespace(i18n, SHARED_AGENT_OUTCOME_NAMESPACE));
  }
  return translation;
}
