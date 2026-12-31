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

/** Whether agents use the app through a CLI on their runtime, with personal accounts only. */
export function isCLIApp(slug: string, entry: AppCatalogEntry | undefined, overview: AppsOverview | undefined): boolean {
  const kind = nativeAppKind(slug, overview);
  if (kind) return kind !== "site";
  return entry?.provider === "multica_cli" || entry?.provider === "multica_native";
}
