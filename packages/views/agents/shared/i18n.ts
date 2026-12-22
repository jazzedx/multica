"use client";

import { useT } from "../../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// Copy for shared agents and personal copies, a feature of this fork. It is its
// own namespace, kept beside the feature instead of in the shared locale files,
// and written in English and Simplified Chinese; every other language reads the
// English through i18next's fallback.

declare global {
  interface I18nResources {
    shared_agents_fork: typeof en;
  }
}

export const SHARED_AGENTS_FORK_NAMESPACE = "shared_agents_fork";
export const SHARED_AGENTS_FORK_BUNDLES = { en, "zh-Hans": zhHans } as const;

/**
 * `useT` for the shared agents namespace. The bundles join the i18next instance
 * the first time a component renders, before its first lookup, so the app's
 * locale entries do not have to know about them.
 */
export function useSharedAgentsT() {
  const translation = useT(SHARED_AGENTS_FORK_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  for (const [language, bundle] of Object.entries(SHARED_AGENTS_FORK_BUNDLES)) {
    if (!i18n.hasResourceBundle(language, SHARED_AGENTS_FORK_NAMESPACE)) {
      i18n.addResourceBundle(language, SHARED_AGENTS_FORK_NAMESPACE, bundle, true, true);
    }
  }
  return translation;
}
