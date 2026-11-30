"use client";

import { useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// The run graph's copy is its own namespace, kept beside the module instead
// of in the shared locale files. It is written in English and Simplified
// Chinese; every other language reads the English through i18next's fallback.

declare global {
  interface I18nResources {
    "squad-graph": typeof en;
  }
}

export const SQUAD_GRAPH_NAMESPACE = "squad-graph";
export const SQUAD_GRAPH_BUNDLES = { en, "zh-Hans": zhHans } as const;

/**
 * `useT` for the run graph's namespace. The bundles join the i18next instance
 * the first time a graph component renders, before its first lookup, so the
 * app's locale entries do not have to know about them.
 */
export function useSquadGraphT() {
  const translation = useT(SQUAD_GRAPH_NAMESPACE);
  const { i18n } = translation;
  // Outside an I18nProvider there is no instance to add to. Asked per
  // language: instances can share one language's resources and not another's.
  if (typeof i18n.hasResourceBundle === "function") {
    for (const [language, bundle] of Object.entries(SQUAD_GRAPH_BUNDLES)) {
      if (!i18n.hasResourceBundle(language, SQUAD_GRAPH_NAMESPACE)) {
        i18n.addResourceBundle(language, SQUAD_GRAPH_NAMESPACE, bundle);
      }
    }
  }
  return translation;
}
