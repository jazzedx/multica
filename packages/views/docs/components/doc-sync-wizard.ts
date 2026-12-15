import type { DocSyncConnection, DocSyncProvider } from "@multica/core/types";

/**
 * The wizard's step list and the connect form, derived from what is being
 * synced. Every source first proves a connection; the steps after it depend on
 * the platform, because a Feishu wiki and an ONES page group are chosen and
 * mirrored differently. Only the steps that exist for the chosen platform are
 * shown, and none of the later ones appear until the connection is verified.
 */
export type DocSyncStep = "connect" | "space" | "pages";

export interface DocSyncProviderProfile {
  /** Platform's own endpoint, shown while the field is empty. */
  endpoint: string;
  /** A hosted platform has no site to point at, only its API host. */
  hosted: boolean;
  /** Credential fields the connect form offers, in order. */
  credentials: ("token" | "appId" | "team")[];
  /** Steps this platform syncs through, in order. */
  steps: DocSyncStep[];
  /** i18n key of the group a source is picked from. */
  group: "pages" | "documents";
}

const PROFILES: Record<DocSyncProvider, DocSyncProviderProfile> = {
  ones: {
    endpoint: "https://ones.poissonsoft.com",
    hosted: false,
    credentials: ["token", "team"],
    steps: ["connect", "space", "pages"],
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

/** connectionReady reports whether the connect form is complete enough to try.
 *  A relay connection needs its station; a direct connection needs credentials
 *  the platform accepts. */
export function connectionReady(input: {
  provider: DocSyncProvider;
  connection: DocSyncConnection;
  relayId: string;
  token: string;
  appId: string;
  team: string;
}): boolean {
  if (!input.token.trim()) return false;
  if (input.connection === "relay" && !input.relayId) return false;
  const profile = docSyncProfile(input.provider);
  if (profile.credentials.includes("appId") && !input.appId.trim()) return false;
  if (profile.credentials.includes("team") && !input.team.trim()) return false;
  return true;
}
