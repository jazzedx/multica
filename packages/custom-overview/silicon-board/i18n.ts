"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

const registered = new WeakSet<object>();

declare global {
  interface I18nResources {
    "silicon-board": typeof en;
  }
}

export const SILICON_BOARD_NAMESPACE = "silicon-board";
export const SILICON_BOARD_BUNDLES = { en, "zh-Hans": zhHans } as const;

export function useSiliconBoardT() {
  const translation = useT(SILICON_BOARD_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", SILICON_BOARD_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", SILICON_BOARD_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", SILICON_BOARD_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", SILICON_BOARD_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, SILICON_BOARD_NAMESPACE));
  }
  return translation;
}
