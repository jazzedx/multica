"use client";

import { useT } from "../i18n";
import { registerForkCopy } from "../common/fork-copy";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

declare global {
  interface I18nResources {
    repository_watch: typeof en;
  }
}

export const WATCH_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the copy the fork adds to the repository alert dialog. */
export function useWatchT() {
  const translation = useT("repository_watch");
  registerForkCopy(translation.i18n, "repository_watch", WATCH_BUNDLES);
  return translation;
}
