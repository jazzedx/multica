import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { ApiError } from "../api/client";
import { parseWithFallback } from "../api/schema";
import {
  activitySchema,
  buildDeploymentsSchema,
  changesSchema,
  diffSchema,
  issueOwnersSchema,
  repositoriesSchema,
  repositoryWatchSchema,
  type RepositoryWatch,
  sampleSchema,
  serverSchema,
  type ConnectionInput,
  serverWithSampleSchema,
} from "./schemas";

const part = encodeURIComponent;
const base = (ws: string) => `/api/workspaces/${part(ws)}`;
const repos = (ws: string) => `${base(ws)}/repository-activity`;
const servers = (ws: string) => `${base(ws)}/servers`;
const repo = (ws: string, id: string) => `${repos(ws)}/${part(id)}`;
const commit = (ws: string, id: string, sha: string) =>
  `${repo(ws, id)}/commits/${part(sha)}`;
const serverKey = (ws: string) => ["workspace-servers", ws] as const;

async function read<S extends z.ZodType>(
  path: string,
  schema: S,
  signal: AbortSignal,
) {
  const payload = await api.request(path, { signal });
  const parsed = parseWithFallback<z.output<S> | null>(payload, schema, null, {
    endpoint: path.split("?")[0]!,
  });
  if (parsed === null) throw new Error("Invalid resource response");
  return parsed;
}
export const watchOptions = (ws: string, id: string) =>
  queryOptions({
    queryKey: ["repository-activity", ws, id, "watch"],
    queryFn: ({ signal }) => read(repo(ws, id) + "/watch", repositoryWatchSchema, signal),
    retry: false,
  });

export async function saveWatch(
  ws: string, id: string,
  input: Pick<RepositoryWatch, "preference" | "branches" | "email" | "lark"> &
    { owners?: string[]; previous_owners?: string[] },
) {
  await api.request(repo(ws, id) + "/watch", { method: "PUT", body: JSON.stringify(input) });
}

export const repositoryListOptions = (ws: string) =>
  queryOptions({
    queryKey: ["repository-activity", ws],
    queryFn: ({ signal }) => read(repos(ws), repositoriesSchema, signal),
    enabled: !!ws,
    staleTime: 60000,
  });
export type ActivityRange = { since: string; until: string };
/** Extra sections a pipeline board asks for beside the window itself. */
export type ActivityMode = {
  includeOpen?: boolean;
  openOnly?: boolean;
  mergesOnly?: boolean;
};
export const activityOptions = (
  ws: string,
  id: string,
  range: ActivityRange,
  page: number,
  tz: string,
  perPage = 20,
  mode: ActivityMode | boolean = {},
) => {
  const flags: ActivityMode = typeof mode === "boolean" ? { includeOpen: mode } : mode;
  return queryOptions({
    queryKey: [
      "repository-activity",
      ws,
      id,
      range,
      page,
      tz,
      perPage,
      !!flags.includeOpen,
      !!flags.openOnly,
      !!flags.mergesOnly,
    ],
    queryFn: ({ signal }) => readActivityPage(ws, id, range, page, tz, perPage, flags, signal),
    enabled: !!ws && !!id,
    staleTime: 60000,
  });
};

async function readActivityPage(
  ws: string,
  id: string,
  range: ActivityRange,
  page: number,
  tz: string,
  perPage: number,
  flags: ActivityMode,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    ...range,
    page: String(page),
    per_page: String(perPage),
    tz,
  });
  const baseParams = new URLSearchParams(params);
  if (flags.includeOpen) params.set("include_open", "true");
  if (flags.openOnly) params.set("open_only", "true");
  if (flags.mergesOnly) params.set("merges_only", "true");
  if (params.toString() === baseParams.toString()) {
    return read(`${repo(ws, id)}?${params}`, activitySchema, signal);
  }
  try {
    return await read(`${repo(ws, id)}?${params}`, activitySchema, signal);
  } catch (error) {
    // A server without the section flags still answers the plain window.
    if (error instanceof ApiError && error.status === 400) {
      return read(`${repo(ws, id)}?${baseParams}`, activitySchema, signal);
    }
    throw error;
  }
}

// A board needs the entire merge window, independently of how many rows
// fit in its table. The API paginates details independently of the totals.
// Older servers may return smaller pages. Preserve the first summary once.
export const activityWindowOptions = (
  ws: string,
  id: string,
  range: ActivityRange,
  tz: string,
  flags: Pick<ActivityMode, "includeOpen" | "mergesOnly"> = {},
) => queryOptions({
  queryKey: ["repository-activity", ws, id, "merge-window", range, tz, flags],
  enabled: !!ws && !!id,
  staleTime: 60_000,
  queryFn: async ({ signal }) => {
    const first = await readActivityPage(ws, id, range, 1, tz, 100, flags, signal);
    const byNumber = new Map(first.merges.map((row) => [row.number, row]));
    const bySha = new Map(first.commits.map((row) => [row.sha, row]));
    let current = first;
    let partial = first.partial;
    const size = Math.max(1, first.per_page);
    const tracksCommits = first.commits.length > 0 || first.summary.commits === 0;
    let hasMoreMerges = first.has_more_merges;
    let hasMoreCommits = tracksCommits && first.has_more;
    for (
      let page = 2;
      (hasMoreMerges && byNumber.size < first.summary.merges) ||
      (hasMoreCommits && bySha.size < first.summary.commits);
      page++
    ) {
      const beforeMerges = byNumber.size;
      const beforeCommits = bySha.size;
      current = await readActivityPage(ws, id, range, page, tz, size, { ...flags, includeOpen: false }, signal);
      for (const merge of current.merges) byNumber.set(merge.number, merge);
      for (const commit of current.commits) bySha.set(commit.sha, commit);
      hasMoreMerges = current.has_more_merges;
      hasMoreCommits = current.has_more;
      partial ||= current.partial || current.summary.merges !== first.summary.merges || (tracksCommits && current.summary.commits !== first.summary.commits);
      const stalled =
        (beforeMerges === byNumber.size || !hasMoreMerges) &&
        (beforeCommits === bySha.size || !hasMoreCommits);
      if (stalled) break;
    }
    return {
      ...first,
      merges: Array.from(byNumber.values()),
      commits: Array.from(bySha.values()),
      has_more_merges: hasMoreMerges,
      has_more: hasMoreCommits,
      partial:
        partial ||
        hasMoreMerges ||
        hasMoreCommits ||
        byNumber.size !== first.summary.merges ||
        (tracksCommits && bySha.size !== first.summary.commits),
    };
  },
});

const buildDeployments = (ws: string) => `${base(ws)}/build-deployments`;
/**
 * Most build records one request can return; matches the server's
 * `buildDeploymentsMaxLimit`. The board pages these on the client at 10 rows
 * per page; history beyond this cap is not paged for — the deploy cadence
 * will not reach it for months.
 */
export const BUILD_DEPLOYMENTS_MAX_LIMIT = 100;
/** Recent builds; `repositoryId` narrows them to one repository's builds. */
export const buildDeploymentsOptions = (ws: string, limit = BUILD_DEPLOYMENTS_MAX_LIMIT, repositoryId?: string) =>
  queryOptions({
    queryKey: ["build-deployments", ws, limit, repositoryId ?? ""],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (repositoryId) params.set("repository_id", repositoryId);
      return read(`${buildDeployments(ws)}?${params.toString()}`, buildDeploymentsSchema, signal);
    },
    enabled: !!ws,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

/** The most identifiers one owner lookup accepts (the server's cap). */
export const ISSUE_OWNERS_MAX_IDENTIFIERS = 1000;
/**
 * Owners of the tasks named by `identifiers`, from any time range. Pass the
 * identifiers sorted and de-duplicated so equal sets share one cache entry.
 */
export const issueOwnersOptions = (ws: string, identifiers: readonly string[]) =>
  queryOptions({
    queryKey: ["issue-owners", ws, identifiers],
    queryFn: async ({ signal }) => {
      const path = `${base(ws)}/issue-owners`;
      const payload = await api.request(path, {
        method: "POST",
        body: JSON.stringify({ identifiers }),
        signal,
      });
      const parsed = parseWithFallback<z.output<typeof issueOwnersSchema>>(
        payload,
        issueOwnersSchema,
        { owners: [] },
        { endpoint: path },
      );
      return parsed.owners;
    },
    enabled: !!ws && identifiers.length > 0,
    staleTime: 60_000,
  });

export const changesOptions = (
  ws: string,
  id: string,
  sha: string,
  page: number,
) =>
  queryOptions({
    queryKey: ["repository-changes", ws, id, sha, page],
    queryFn: ({ signal }) =>
      read(
        `${commit(ws, id, sha)}?page=${page}&per_page=30`,
        changesSchema,
        signal,
      ),
    enabled: !!ws && !!id && !!sha,
  });
export const diffOptions = (
  ws: string,
  id: string,
  sha: string,
  file: string,
) =>
  queryOptions({
    queryKey: ["repository-diff", ws, id, sha, file],
    queryFn: ({ signal }) =>
      read(`${commit(ws, id, sha)}/files/${part(file)}`, diffSchema, signal),
    enabled: !!ws && !!file,
  });
const serverPageSize = 256;
async function listServers(ws: string, signal: AbortSignal, includeSamples: boolean) {
  const connections = new Map<string, z.output<typeof serverWithSampleSchema>>();
  const params = includeSamples ? "&include_samples=true" : "";
  const schema = z.array(includeSamples ? serverWithSampleSchema : serverSchema);
  for (let offset = 0; ; offset += serverPageSize) {
    const rows = await read(
      `${servers(ws)}?limit=${serverPageSize}&offset=${offset}${params}`,
      schema,
      signal,
    );
    const previousSize = connections.size;
    for (const row of rows) connections.set(row.id, row);
    if (rows.length < serverPageSize) return Array.from(connections.values());
    if (previousSize === connections.size) throw new Error("Server page did not advance");
  }
}
export const serverListOptions = (ws: string, includeSamples = false) =>
  queryOptions({
    queryKey: [...serverKey(ws), "list", ...(includeSamples ? ["samples"] : [])],
    queryFn: ({ signal }) => listServers(ws, signal, includeSamples),
    enabled: !!ws,
    staleTime: 30000,
  });
export const serverOptions = (ws: string, id: string) =>
  queryOptions({
    queryKey: [...serverKey(ws), id],
    queryFn: ({ signal }) =>
      read(`${servers(ws)}/${part(id)}`, serverSchema, signal),
    enabled: !!ws && !!id,
    staleTime: 30000,
  });
export const sampleOptions = (ws: string, id: string) =>
  queryOptions({
    queryKey: [...serverKey(ws), id, "sample"],
    queryFn: ({ signal }) =>
      read(`${servers(ws)}/${part(id)}/sample`, sampleSchema, signal),
    enabled: !!ws && !!id,
    staleTime: 30000,
    refetchInterval: 60000,
  });
export const useServers = (ws: string) => useQuery(serverListOptions(ws));
export const useRepositories = (ws: string) =>
  useQuery(repositoryListOptions(ws));
export const useServerSample = (ws: string, id: string) =>
  useQuery(sampleOptions(ws, id));

// Keep credential-bearing variables out of the query/mutation cache and recorder.
export function useServerActions(ws: string) {
  const client = useQueryClient();
  const path = (id?: string) =>
    id ? `${servers(ws)}/${part(id)}` : servers(ws);
  return {
    async test(input: ConnectionInput, id?: string) {
      const response = await api.request(`${path(id)}/test`, {
        method: "POST",
        body: JSON.stringify(input),
        sensitiveBody: true,
      });
      const success = z
        .object({ status: z.literal("connected") })
        .safeParse(response);
      if (!success.success) throw new Error("Invalid connection test response");
    },
    // Tests the credentials this server already stores, so the browser never
    // sees or re-sends the secret.
    async testStored(id: string) {
      const response = await api.request(`${path(id)}/test`, {
        method: "POST",
        body: "{}",
        sensitiveBody: true,
      });
      const success = z
        .object({ status: z.literal("connected") })
        .safeParse(response);
      if (!success.success) throw new Error("Invalid connection test response");
    },
    async save(input: ConnectionInput, id?: string) {
      await api.request(path(id), {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(input),
        sensitiveBody: true,
      });
      await client.invalidateQueries({ queryKey: serverKey(ws) });
    },
    async revoke(id: string) {
      await api.request(path(id), { method: "DELETE" });
      client.removeQueries({ queryKey: [...serverKey(ws), id] });
      await client.invalidateQueries({ queryKey: [...serverKey(ws), "list"] });
    },
  };
}
export function requestedFingerprint(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const challenge = z
    .object({
      error: z.literal("host_key_confirmation_required"),
      host_fingerprint: z.string().min(1),
    })
    .safeParse(error.body);
  return challenge.success ? challenge.data.host_fingerprint : null;
}
