import { queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import type { DocSyncConnection, DocSyncProvider } from "../types/doc";

export const docKeys = {
  all: (wsId: string) => ["docs", wsId] as const,
  tree: (wsId: string) => [...docKeys.all(wsId), "tree"] as const,
  detail: (wsId: string, id: string) =>
    [...docKeys.all(wsId), "detail", id] as const,
  versions: (wsId: string, id: string) =>
    [...docKeys.all(wsId), "versions", id] as const,
  version: (wsId: string, id: string, number: number) =>
    [...docKeys.all(wsId), "version", id, number] as const,
  comments: (wsId: string, id: string) =>
    [...docKeys.all(wsId), "comments", id] as const,
  tasks: (wsId: string, id: string) =>
    [...docKeys.all(wsId), "tasks", id] as const,
  syncSources: (wsId: string) =>
    [...docKeys.all(wsId), "sync-sources"] as const,
};

/** Agent runs started from the doc's discussions, newest first. */
export function docTaskRunsOptions(wsId: string, docId: string) {
  return queryOptions({
    queryKey: docKeys.tasks(wsId, docId),
    queryFn: () => api.listDocTaskRuns(docId),
  });
}

export function docCommentsOptions(wsId: string, docId: string) {
  return queryOptions({
    queryKey: docKeys.comments(wsId, docId),
    queryFn: () => api.listDocComments(docId),
  });
}

export function docTreeOptions(wsId: string) {
  return queryOptions({
    queryKey: docKeys.tree(wsId),
    queryFn: () => api.listDocTree(),
    staleTime: 30_000,
  });
}

/** External knowledge base mirrors. A run finishes in the background, so the
 *  list polls while any source reports a running sync. */
export function docSyncSourcesOptions(wsId: string) {
  return queryOptions({
    queryKey: docKeys.syncSources(wsId),
    queryFn: () => api.listDocSyncSources(),
    staleTime: 5_000,
    refetchInterval: (query) =>
      query.state.data?.some(
        (source) => source.lastStatus === "running" || source.lastRun?.status === "running",
      )
        ? 2_000
        : false,
  });
}

export function docSyncRunsOptions(wsId: string, sourceId: string) {
  return queryOptions({
    queryKey: [...docKeys.syncSources(wsId), sourceId, "runs"] as const,
    queryFn: () => api.listDocSyncRuns(sourceId),
    staleTime: 5_000,
  });
}

/** One connection the picker is verifying: how it reaches the platform, the
 *  endpoint it names, and the credentials it carries. */
export interface DocSyncConnectionOptions {
  provider: DocSyncProvider;
  connection: DocSyncConnection;
  baseUrl?: string;
  appId?: string;
  mcpServerId?: string;
  token?: string;
  team?: string;
}

/** A connection can be read once it names where it goes: a station for a relay
 *  connection, or the credentials a direct connection authenticates with. */
function connectionReady(options: DocSyncConnectionOptions): boolean {
  if (options.connection === "relay") {
    return (options.mcpServerId ?? "") !== "" && (options.token ?? "") !== "";
  }
  return (options.token ?? "") !== "";
}

/** The ONES teams a token can read. Enabled once the picker has a provider,
 *  a connection and a token, so the team field is a list rather than a UUID a
 *  person has to look up. A failure is not fatal: the picker falls back to a
 *  hand-typed UUID. */
export function docSyncTeamsOptions(wsId: string, options: DocSyncConnectionOptions) {
  const { provider, connection, baseUrl = "", appId = "", mcpServerId = "", token = "" } = options;
  return queryOptions({
    queryKey: [
      ...docKeys.syncSources(wsId),
      "remote-teams",
      provider,
      connection,
      baseUrl,
      appId,
      mcpServerId,
      token,
    ] as const,
    queryFn: () =>
      api.listDocSyncTeams({ provider, connection, baseUrl, appId, mcpServerId, token }),
    enabled: connectionReady(options),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}

/** Remote spaces the connection can read. Enabled only once the connection is
 *  complete, so verifying is what triggers "connect". */
export function docSyncSpacesOptions(wsId: string, options: DocSyncConnectionOptions) {
  const {
    provider,
    connection,
    baseUrl = "",
    appId = "",
    mcpServerId = "",
    token = "",
    team = "",
  } = options;
  return queryOptions({
    queryKey: [
      ...docKeys.syncSources(wsId),
      "remote-spaces",
      provider,
      connection,
      baseUrl,
      appId,
      mcpServerId,
      token,
      team,
    ] as const,
    queryFn: () =>
      api.listDocSyncSpaces({ provider, connection, baseUrl, appId, mcpServerId, token, team }),
    enabled: connectionReady(options),
    // A failed connection is the user's to retry, not a background retry loop.
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}

/** One remote space's page tree, read after the picker chooses a space. A
 *  space's home page is the container every other page hangs from, so it is
 *  read as the root: the picker lists the pages that can actually be mirrored. */
export function docSyncRemoteTreeOptions(
  wsId: string,
  options: DocSyncConnectionOptions,
  spaceId: string,
  rootId = "",
) {
  const {
    provider,
    connection,
    baseUrl = "",
    appId = "",
    mcpServerId = "",
    token = "",
    team = "",
  } = options;
  return queryOptions({
    queryKey: [
      ...docKeys.syncSources(wsId),
      "remote-tree",
      provider,
      connection,
      baseUrl,
      appId,
      mcpServerId,
      spaceId,
      rootId,
      token,
      team,
    ] as const,
    queryFn: () =>
      api.listDocSyncRemoteTree({
        provider,
        connection,
        baseUrl,
        appId,
        mcpServerId,
        spaceId,
        rootId,
        token,
        team,
      }),
    enabled: connectionReady(options) && spaceId !== "",
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}

export function docSyncSourceTreeOptions(wsId: string, sourceId: string) {
  return queryOptions({
    queryKey: [...docKeys.syncSources(wsId), "source-tree", sourceId] as const,
    queryFn: () => api.listDocSyncSourceTree(sourceId),
    enabled: sourceId !== "",
    retry: false,
    staleTime: 0,
  });
}

export function docDetailOptions(wsId: string, id: string) {
  return queryOptions({
    queryKey: docKeys.detail(wsId, id),
    queryFn: () => api.getDoc(id),
  });
}

export function docVersionsOptions(wsId: string, id: string) {
  return queryOptions({
    queryKey: docKeys.versions(wsId, id),
    queryFn: () => api.listDocVersions(id),
  });
}

export function docVersionOptions(wsId: string, id: string, number: number) {
  return queryOptions({
    queryKey: docKeys.version(wsId, id, number),
    queryFn: () => api.getDocVersion(id, number),
    staleTime: Infinity,
  });
}

export function isDocNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
/** A save based on a stale revision that the server could not apply: refused
 *  outright, or refused because the stale draft and a newer edit changed the
 *  same block. Either way the draft must be reconciled with the latest doc. */
export function isDocRevisionConflict(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 409) return false;
  const body = error.body as { code?: unknown } | undefined;
  return body?.code === "revision_conflict" || body?.code === "doc_merge_conflict";
}
/** A save refused because the doc would be longer than the server stores.
 *  `actual` is missing when the server could not count it, as for text
 *  merged with live edits. */
export function docContentTooLong(error: unknown): { max: number; actual?: number } | null {
  if (!(error instanceof ApiError) || error.status !== 413) return null;
  const body = error.body as { code?: unknown; max_chars?: unknown; actual_chars?: unknown } | undefined;
  if (body?.code !== "field_too_long" || typeof body.max_chars !== "number") return null;
  return typeof body.actual_chars === "number"
    ? { max: body.max_chars, actual: body.actual_chars }
    : { max: body.max_chars };
}
