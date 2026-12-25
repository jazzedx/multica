import { STANDALONE_PAGE_ICONS, type RouteIconName } from "./route-icons";

/**
 * The icon of the standalone page a workspace URL opens
 * (`/{slug}/{segment}/...`), or null when the segment is not a standalone
 * page. Standalone pages stay out of `WORKSPACE_PAGES`, so the tab subject
 * parser reads them as unknown; tab and document titles use this to still
 * name them.
 */
export function standalonePageIcon(url: string): RouteIconName | null {
  const segment = url.split(/[?#]/, 1)[0]!.split("/").filter(Boolean)[1] ?? "";
  return Object.hasOwn(STANDALONE_PAGE_ICONS, segment)
    ? STANDALONE_PAGE_ICONS[segment as keyof typeof STANDALONE_PAGE_ICONS]
    : null;
}
