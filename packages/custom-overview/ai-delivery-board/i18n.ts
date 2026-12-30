"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy kept beside the AI delivery board, in English and Simplified
// Chinese; every other language reads the English.
declare global {
  interface I18nResources {
    "ai-delivery-board": typeof en;
  }
}

export const AI_DELIVERY_BOARD_NAMESPACE = "ai-delivery-board";
export const AI_DELIVERY_BOARD_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the AI delivery board's own namespace. */
export function useAiDeliveryBoardT() {
  const translation = useT(AI_DELIVERY_BOARD_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", AI_DELIVERY_BOARD_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", AI_DELIVERY_BOARD_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", AI_DELIVERY_BOARD_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", AI_DELIVERY_BOARD_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, AI_DELIVERY_BOARD_NAMESPACE));
  }
  return translation;
}
