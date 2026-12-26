import type { DocsIntent, DocsIntentRoute, DocsRouteIntent, LastSession } from "./shell-model";
import type { ResearchWorkbenchTarget } from "../workbench-model";

export const DOCS_SESSION_VERSION = 1 as const;
export const DOCS_SESSION_MAX_TURNS = 50;

export function docsSessionStorageKey(wsId: string, projectId: string): string {
  return `multica.docs.session.v${DOCS_SESSION_VERSION}:${wsId}:${projectId}`;
}

export interface DocsSessionTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  references?: readonly string[];
  route?: DocsIntentRoute;
  /** Deterministic handoff notice for intents owned by another workbench. */
  boundary?: string;
  unavailable?: string;
  retryText?: string;
  intent?: DocsRouteIntent;
  artifactQuery?: {
    requirementId: string | null;
    intent: DocsIntent;
    message: string;
  };
}

export interface DocsSessionSnapshot {
  version: typeof DOCS_SESSION_VERSION;
  composerText: string;
  references: string[];
  turns: DocsSessionTurn[];
  lastSession: LastSession | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((entry) => typeof entry === "string")) return null;
  return [...value];
}

function sanitizeResearchTarget(value: unknown): ResearchWorkbenchTarget | null {
  if (!isRecord(value)) return null;
  const target: ResearchWorkbenchTarget = {};
  for (const key of ["entryId", "categoryKey", "zone"] as const) {
    const entry = value[key];
    if (typeof entry === "string" || entry === null) target[key] = entry;
  }
  if (value.intake === "material" || value.intake === null) {
    target.intake = value.intake;
  }
  return target;
}

function sanitizeRoute(value: unknown): DocsIntentRoute | undefined {
  if (!isRecord(value)) return undefined;
  const intent = value.intent;
  const target = value.target;
  if (
    intent !== "requirement" &&
    intent !== "workshop" &&
    intent !== "library" &&
    intent !== "research"
  ) {
    return undefined;
  }
  if (
    target !== "studio" &&
    target !== "workshop" &&
    target !== "library" &&
    target !== "research"
  ) {
    return undefined;
  }
  const title = value.title;
  const description = value.description;
  const nextStepAction = value.nextStepAction;
  if (
    typeof title !== "string" ||
    typeof description !== "string" ||
    typeof nextStepAction !== "string"
  ) {
    return undefined;
  }
  const route: DocsIntentRoute = { intent, target, title, description, nextStepAction };
  if (value.stageId === "docs.spec" || value.stageId === "docs.workshop") {
    route.stageId = value.stageId;
  }
  const researchTarget = sanitizeResearchTarget(value.researchTarget);
  if (researchTarget) route.researchTarget = researchTarget;
  return route;
}

function sanitizeArtifactQuery(value: unknown): DocsSessionTurn["artifactQuery"] | undefined {
  if (!isRecord(value)) return undefined;
  const requirementId = value.requirementId;
  const intent = value.intent;
  const message = value.message;
  if (
    (typeof requirementId !== "string" && requirementId !== null) ||
    (intent !== "requirement" && intent !== "workshop" && intent !== "library") ||
    typeof message !== "string"
  ) {
    return undefined;
  }
  return { requirementId, intent, message };
}

function sanitizeTurn(value: unknown): DocsSessionTurn | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  const role = value.role;
  const text = value.text;
  if (typeof id !== "string" || (role !== "user" && role !== "assistant") || typeof text !== "string") {
    return null;
  }
  const turn: DocsSessionTurn = { id, role, text };
  const references = stringArray(value.references);
  if (references) turn.references = references;
  const route = sanitizeRoute(value.route);
  if (route) turn.route = route;
  for (const key of ["boundary", "unavailable", "retryText"] as const) {
    const entry = value[key];
    if (typeof entry === "string") turn[key] = entry;
  }
  if (value.intent === "requirement" || value.intent === "workshop" || value.intent === "library" || value.intent === "research") {
    turn.intent = value.intent;
  }
  const artifactQuery = sanitizeArtifactQuery(value.artifactQuery);
  if (artifactQuery) turn.artifactQuery = artifactQuery;
  return turn;
}

function sanitizeLastSession(value: unknown): LastSession | null {
  if (!isRecord(value)) return null;
  if (value.kind === "studio") {
    return typeof value.requirementId === "string" && value.requirementId.trim()
      ? { kind: "studio", requirementId: value.requirementId }
      : null;
  }
  if (value.kind === "workshop") return { kind: "workshop" };
  if (value.kind === "library") return { kind: "library" };
  return null;
}

export function readDocsSession(storage: Storage | null, key: string): DocsSessionSnapshot | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== DOCS_SESSION_VERSION) return null;
  const composerText = typeof parsed.composerText === "string" ? parsed.composerText : "";
  const references = stringArray(parsed.references) ?? [];
  const turns = Array.isArray(parsed.turns)
    ? parsed.turns
        .map(sanitizeTurn)
        .filter((turn): turn is DocsSessionTurn => turn !== null)
        .slice(-DOCS_SESSION_MAX_TURNS)
    : [];
  return {
    version: DOCS_SESSION_VERSION,
    composerText,
    references,
    turns,
    lastSession: sanitizeLastSession(parsed.lastSession),
  };
}

export function writeDocsSession(
  storage: Storage | null,
  key: string,
  snapshot: DocsSessionSnapshot,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(snapshot));
  } catch {
    // Quota exceeded or storage disabled: keep the in-memory session working.
  }
}

export function clearDocsSession(storage: Storage | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Storage disabled: nothing to clear.
  }
}
