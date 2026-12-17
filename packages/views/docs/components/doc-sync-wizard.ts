import type { DocSyncConnection, DocSyncProvider, WorkspaceMcpServer } from "@multica/core/types";

/**
 * The wizard's step list and the connect form, derived from what is being
 * synced. Every source first proves a connection; the steps after it depend on
 * the platform, because a Feishu wiki and an ONES page group are chosen and
 * mirrored differently. Only the steps that exist for the chosen platform are
 * shown, and none of the later ones appear until the connection is verified.
 *
 * An ONES personal access token names no team, so the team is a step of its
 * own between the connection and the page group: the token is proved first,
 * then the team the pages belong to is chosen from what the token can read.
 */
export type DocSyncStep = "connect" | "team" | "space" | "pages";

export interface DocSyncProviderProfile {
  /** Platform's own endpoint, shown while the field is empty. */
  endpoint: string;
  /** A hosted platform has no site to point at, only its API host. */
  hosted: boolean;
  /** Credential fields the connect form offers, in order. */
  credentials: ("token" | "appId")[];
  /** Steps this platform syncs through, in order. */
  steps: DocSyncStep[];
  /** i18n key of the group a source is picked from. */
  group: "pages" | "documents";
}

const PROFILES: Record<DocSyncProvider, DocSyncProviderProfile> = {
  ones: {
    endpoint: "https://ones.poissonsoft.com",
    hosted: false,
    credentials: ["token"],
    steps: ["connect", "team", "space", "pages"],
    group: "pages",
  },
  confluence: {
    endpoint: "https://wiki.poissonsoft.com",
    hosted: false,
    credentials: ["token"],
    steps: ["connect", "space", "pages"],
    group: "pages",
  },
  feishu: {
    endpoint: "https://open.feishu.cn",
    hosted: true,
    credentials: ["appId", "token"],
    steps: ["connect", "space", "pages"],
    group: "documents",
  },
  dingtalk: {
    endpoint: "https://api.dingtalk.com",
    hosted: true,
    credentials: ["appId", "token"],
    steps: ["connect", "space", "pages"],
    group: "documents",
  },
};

/** profile returns what the picker needs to know about one platform. */
export function docSyncProfile(provider: DocSyncProvider): DocSyncProviderProfile {
  return PROFILES[provider];
}

/** needsTeam reports whether the team a connection belongs to is chosen in its
 *  own step. Only ONES tokens name no team, so only ONES asks. */
export function needsTeam(provider: DocSyncProvider): boolean {
  return docSyncProfile(provider).steps.includes("team");
}

/** documentTokenOf resolves the document a pasted Feishu or DingTalk link
 *  names. A bare token is taken as is; a link is read only when the segment
 *  before the token names a document kind, because a folder link's last
 *  segment is a folder, not a document. An input that names nothing usable
 *  resolves to "" so the caller never asks the server about it. */
export function documentTokenOf(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) {
    return /^[A-Za-z0-9_-]{6,200}$/.test(trimmed) ? trimmed : "";
  }
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? "";
  const segments = withoutQuery.replace(/\/+$/, "").split("/").filter(Boolean);
  if (segments.length < 2) return "";
  const kind = segments[segments.length - 2] ?? "";
  const token = segments[segments.length - 1] ?? "";
  if (!DOCUMENT_KINDS.has(kind)) return "";
  return /^[A-Za-z0-9_-]{6,200}$/.test(token ?? "") ? (token as string) : "";
}

/** The path segments Feishu and DingTalk put in front of a document token. */
const DOCUMENT_KINDS = new Set(["docx", "doc", "docs", "wiki", "sheets", "base", "mindnotes"]);

/** wizardSteps lists the steps the picker shows. Until the connection is
 *  verified only the connect step exists: what follows it depends on how the
 *  connection turned out, so offering it earlier would promise steps that may
 *  not apply. */
export function wizardSteps(provider: DocSyncProvider, verified: boolean): DocSyncStep[] {
  const steps = docSyncProfile(provider).steps;
  if (verified) return steps;
  return steps.slice(0, 1);
}

/** nextStep / previousStep walk the platform's own step list, so a platform
 *  that skips a step never lands on it. */
export function nextStep(provider: DocSyncProvider, step: DocSyncStep): DocSyncStep {
  const steps = docSyncProfile(provider).steps;
  const index = steps.indexOf(step);
  return steps[Math.min(index + 1, steps.length - 1)] ?? step;
}

export function previousStep(provider: DocSyncProvider, step: DocSyncStep): DocSyncStep {
  const steps = docSyncProfile(provider).steps;
  const index = steps.indexOf(step);
  return steps[Math.max(index - 1, 0)] ?? step;
}

/** endpointFor turns the endpoint field into what a request carries: an empty
 *  field means the platform's default site, which the server resolves. */
export function endpointFor(provider: DocSyncProvider, raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  return trimmed === docSyncProfile(provider).endpoint ? "" : trimmed;
}

/** A source follows the same workspace service across relay changes. */
export function syncServiceItems(provider: DocSyncProvider, servers: WorkspaceMcpServer[]) {
  const adapter = provider === "ones" ? "ones-wiki" : provider;
  return servers
    .filter((server) =>
      server.transport === "relay-adapter" &&
      server.adapter === adapter &&
      server.personal_auth === true &&
      Boolean(server.relay_id),
    )
    .map((server) => ({ value: server.id, label: server.name }));
}

/** connectionReady reports whether the connect form is complete enough to try.
 *  A relay connection needs a workspace service. Both modes need credentials
 *  the platform accepts. The ONES team is not part of it: it is chosen in its
 *  own step, after the token has been proved. */
export function connectionReady(input: {
  provider: DocSyncProvider;
  connection: DocSyncConnection;
  mcpServerId: string;
  token: string;
  appId: string;
}): boolean {
  if (!input.token.trim()) return false;
  if (input.connection === "relay" && !input.mcpServerId) return false;
  const profile = docSyncProfile(input.provider);
  if (profile.credentials.includes("appId") && !input.appId.trim()) return false;
  return true;
}
