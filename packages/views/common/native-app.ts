import type { AppCatalogEntry, AppsOverview } from "@multica/core/types";

/** The apps Multica connects with its own dialog instead of the app backend's page. */
export type NativeAppKind = "lark" | "dingtalk" | "site" | "welink";

const KINDS: ReadonlyMap<string, NativeAppKind> = new Map([
  ["feishu", "lark"],
  ["dingtalk", "dingtalk"],
  ["welink", "welink"],
  ...["ones", "confluence", "sonarqube", "devops", "rbt", "nexus"].map((slug) => [slug, "site"] as const),
]);

/**
 * How this server connects the app natively, or null when it does not: a
 * server without the apps secret key leaves the app to its app backend.
 * Servers before `native_apps` do not say, so there the slug decides.
 */
export function nativeAppKind(slug: string | undefined, overview: AppsOverview | undefined): NativeAppKind | null {
  const normalized = slug?.trim().toLowerCase() ?? "";
  const enabled = overview?.native_apps;
  if (enabled && !enabled.includes(normalized)) return null;
  return KINDS.get(normalized) ?? null;
}

/** Native apps whose account is the member's own identity and support no team account. */
export function isPersonalOnlyNativeApp(slug: string, overview: AppsOverview | undefined): boolean {
  const kind = nativeAppKind(slug, overview);
  return kind === "lark" || kind === "dingtalk" || kind === "welink";
}

/** Whether agents use the app through a local CLI on their runtime (only Feishu / Lark). */
export function isCLIApp(slug: string, entry: AppCatalogEntry | undefined, overview: AppsOverview | undefined): boolean {
  const kind = nativeAppKind(slug, overview);
  if (kind) return kind === "lark";
  return entry?.provider === "multica_cli";
}
