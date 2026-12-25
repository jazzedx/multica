"use client";

import { invalidateTranslationNamespace, useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// Copy added to the feedback hub lives in its own namespace, in English and
// Simplified Chinese only, the same way as the boards (see ../boards/i18n.ts).
// The hub's earlier copy stays in the shared `issues` namespace.

declare global {
  interface I18nResources {
    feedback_hub: typeof en;
  }
}

export const FEEDBACK_HUB_NAMESPACE = "feedback_hub";
export const FEEDBACK_HUB_BUNDLES = { en, "zh-Hans": zhHans } as const;

// One registration per resource store; see useBoardsT.
const registered = new WeakSet<object>();

/** `useT` for the feedback hub's own namespace. */
export function useFeedbackHubT() {
  const translation = useT(FEEDBACK_HUB_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", FEEDBACK_HUB_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", FEEDBACK_HUB_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", FEEDBACK_HUB_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", FEEDBACK_HUB_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    // A hot reload can replace the bundle behind an already memoized lookup.
    queueMicrotask(() => invalidateTranslationNamespace(i18n, FEEDBACK_HUB_NAMESPACE));
  }
  return translation;
}
