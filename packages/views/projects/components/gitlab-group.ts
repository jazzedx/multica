import { api } from "@multica/core/api";
import type { RuntimeDirectoryRequest, VCSConnection } from "@multica/core/types";

export type GroupRepo = { path: string; url: string; branch: string; name?: string };
export type GroupSource = { connectionId: string; base: string; group: string };

// Mirrors groupPathPattern in server/internal/gitlabgroup/checkout.go; change both together.
const namespace = /^[a-z0-9_][a-z0-9_.-]*(\/[a-z0-9_][a-z0-9_.-]*)*$/i;

// A pasted address is a selector, never a target for an authenticated request.
export function resolveGroup(raw: string, connections: VCSConnection[]): GroupSource | null {
  const text = raw.trim();
  if (!/^https:\/\/[a-z0-9.-]+(:[0-9]+)?\/[a-z0-9_./-]+$/i.test(text) ||
      /(?:^|\/)\.{1,2}(?:\/|$)/.test(text)) return null;
  const path = text.replace(/\/+$/, "");
  const connection = connections
    .filter((c) => c.provider === "gitlab" && path.startsWith(c.instance_url.replace(/\/+$/, "") + "/"))
    .sort((a, b) => b.instance_url.length - a.instance_url.length)[0];
  if (!connection) return null;
  const base = connection.instance_url.replace(/\/+$/, "");
  const group = path.slice(base.length + 1).replace(/^groups\//, "").replace(/\/-\/projects$/, "");
  if (!namespace.test(group) || group.endsWith(".git")) return null;
  return { connectionId: connection.id, base, group };
}

export async function discoverGroup(wsId: string, source: GroupSource, nested: boolean) {
  const repos = new Map<string, GroupRepo>();
  const prefix = source.group.toLowerCase() + "/";
  for (let page = 1; page <= 100; page++) {
    const { projects, next } = await api.gitLabGroupPage(wsId, source.connectionId, source.group, nested, page);
    for (const project of projects) {
      const path = project.path_with_namespace;
      if (!namespace.test(path) || !path.toLowerCase().startsWith(prefix)) continue;
      if (!nested && path.slice(prefix.length).includes("/")) continue;
      repos.set(path, { path, name: project.name, url: source.base + "/" + path + ".git", branch: project.default_branch ?? "" });
    }
    if (!next && projects.length < 100) return Array.from(repos.values()).sort((a, b) => a.path.localeCompare(b.path));
    if (next && Number(next) !== page + 1) break;
  }
  throw new Error("Incomplete GitLab group listing");
}

/** A checkout that did not complete; `code` is the server's error_code, if any. */
export class CheckoutError extends Error {
  constructor(message: string, readonly code?: RuntimeDirectoryRequest["error_code"]) {
    super(message);
    this.name = "CheckoutError";
  }
}

export async function checkoutRepo(runtime: string, source: GroupSource, repo: GroupRepo, path: string) {
  let request = await api.startRepositoryCheckout(runtime, {
    connection_id: source.connectionId, repository: repo.path, path, branch: repo.branch,
  });
  const deadline = Date.now() + 17 * 60_000;
  while (request.status === "pending" || request.status === "running") {
    if (Date.now() >= deadline || !request.id) throw new Error("Checkout timed out");
    request = await api.getRuntimeDirectoryRequest(runtime, request.id);
  }
  if (request.status !== "completed" || !request.listing?.checkout_status) {
    throw new CheckoutError(request.error || "Checkout did not complete", request.error_code);
  }
  return request.listing;
}
