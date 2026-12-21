/**
 * Wire contract for the on-demand artifact preview served by the console's
 * own route handler (`/pipeline-console/artifact`). Artifact bodies live in
 * the product repository at the commit recorded by implementation evidence;
 * they are never inlined into the snapshot.
 */
export const ARTIFACT_ENDPOINT = "/pipeline-console/artifact";

export type ArtifactKind = "markdown" | "text";

export interface ArtifactAvailable {
  available: true;
  path: string;
  commit: string;
  kind: ArtifactKind;
  content: string;
  truncated: boolean;
  size: number;
}

export interface ArtifactUnavailable {
  available: false;
  code: string;
  message: string;
}

export type ArtifactEnvelope = ArtifactAvailable | ArtifactUnavailable;

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx"]);

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".go",
  ".py",
  ".sh",
  ".sql",
  ".toml",
  ".xml",
  ".csv",
  ".log",
  ".ini",
  ".conf",
]);

export function artifactKindForPath(filePath: string): ArtifactKind | null {
  const lower = filePath.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = lower.slice(dot);
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  return null;
}

export function isPreviewableArtifactPath(filePath: string): boolean {
  return artifactKindForPath(filePath) !== null;
}

export function buildArtifactUrl(input: {
  run: string;
  node: string;
  path: string;
  demo?: boolean;
}): string {
  const params = new URLSearchParams();
  params.set("mode", input.demo ? "demo" : "live");
  params.set("run", input.run);
  params.set("node", input.node);
  params.set("path", input.path);
  return `${ARTIFACT_ENDPOINT}?${params.toString()}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

export function parseArtifactEnvelope(raw: unknown): ArtifactEnvelope | null {
  if (!isRecord(raw)) return null;
  if (raw.available === true) {
    const kind = raw.kind === "markdown" ? "markdown" : raw.kind === "text" ? "text" : null;
    const path = asString(raw.path);
    const commit = asString(raw.commit);
    const content = typeof raw.content === "string" ? raw.content : null;
    if (!kind || !path || !commit || content === null) return null;
    return {
      available: true,
      path,
      commit,
      kind,
      content,
      truncated: raw.truncated === true,
      size: typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0,
    };
  }
  return {
    available: false,
    code: asString(raw.code, "unavailable"),
    message: asString(raw.message),
  };
}
