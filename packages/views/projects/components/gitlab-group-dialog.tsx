"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@multica/core/api";
import { useWorkspacePaths } from "@multica/core/paths";
import { useCurrentMember, isWorkspaceAdminLike } from "@multica/core/permissions";
import { runtimeListOptions } from "@multica/core/runtimes";
import { completeDirectoryNames, joinDirectoryPath, readRuntimeDirectory, runtimeDirectoryOptions, splitDirectoryInput } from "@multica/core/runtimes/directories";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { AppLink } from "../../navigation";
import { useDebouncedValue } from "../../common/use-debounced-value";
import { useT } from "../../i18n";
import { directoryMachines } from "./remote-directory-adder";
import { githubRefHasError } from "./github-ref-field";
import { CheckoutError, checkoutRepo, discoverGroup, resolveGroup, type GroupRepo, type GroupSource } from "./gitlab-group";
import { repositoryIdentity } from "./repository-identity";

type Props = {
  wsId: string;
  initial?: string;
  existing: { url: string; ref?: string | null }[];
  onImport: (repos: GroupRepo[]) => Promise<Set<string>>;
  onClose: () => void;
};

type Result = { message: string; failed: boolean };

export function GitLabGroupDialog({ wsId, initial = "", existing, onImport, onClose }: Props) {
  const { t } = useT("projects");
  const { t: settings } = useT("settings");
  const paths = useWorkspacePaths();
  const { userId, role } = useCurrentMember(wsId);
  const { data: runtimes = [] } = useQuery(runtimeListOptions(wsId));
  const machines = directoryMachines(runtimes.filter((r) =>
    (userId && r.owner_id === userId) || (isWorkspaceAdminLike(role) && r.machine?.kind === "self_hosted")
  ), [], Date.now()).filter((m) => m.online && m.runtimeId);
  const [address, setAddress] = useState(initial);
  const [nested, setNested] = useState(true);
  const [source, setSource] = useState<GroupSource>();
  const [repos, setRepos] = useState<GroupRepo[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("");
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [runtime, setRuntime] = useState("");
  const [directory, setDirectory] = useState("");
  const listId = useId();
  const { parent, leaf } = splitDirectoryInput(useDebouncedValue(directory, 250));
  const directories = useQuery({
    ...runtimeDirectoryOptions(runtime, parent),
    enabled: !!runtime && machines.some((machine) => machine.runtimeId === runtime),
  });
  const listing = directories.data?.state === "listed" ? directories.data.listing : null;
  const [results, setResults] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState(false);
  // The message shown, and whether it came from a refused GitLab token
  // (HTTP 401/403), which adds a link to bind one.
  const [failure, setFailure] = useState({ message: "", needsToken: false });
  const error = failure.message;
  const setError = (message: string, needsToken = false) => setFailure({ message, needsToken });
  const known = new Map(existing.map((r) => [repositoryIdentity(r.url), r.ref ?? ""]));
  const query = search.trim().toLowerCase();
  const visible = repos.filter((r) => r.path.toLowerCase().includes(query) || r.name?.toLowerCase().includes(query));
  const all = visible.length > 0 && visible.every((r) => selected.has(r.path));
  const toggle = (rows: GroupRepo[], checked: boolean) => {
    const next = new Set(selected);
    for (const row of rows) {
      if (checked) next.add(row.path);
      else next.delete(row.path);
    }
    setSelected(next);
  };
  const reset = () => {
    setSource(undefined);
    setRepos([]);
    setSelected(new Set());
    setBranches({});
    setResults({});
    setSearch("");
    setBranch("");
    setError("");
  };
  const load = async () => {
    reset();
    setBusy(true);
    try {
      const { connections } = await api.listVCSConnections(wsId);
      const group = resolveGroup(address, connections);
      if (!group) return setError(t(($) => $.resources.gitlab_invalid));
      const found = await discoverGroup(wsId, group, nested);
      setSource(group);
      setRepos(found);
      if (!found.length) setError(t(($) => $.resources.gitlab_empty));
    } catch (e) {
      const needsToken = e instanceof ApiError && [401, 403].includes(e.status);
      setError(needsToken ? t(($) => $.resources.gitlab_auth) : t(($) => $.resources.gitlab_unavailable), needsToken);
    } finally {
      setBusy(false);
    }
  };

  const effectiveBranch = (r: GroupRepo) => branches[r.path]?.trim() || branch.trim() || known.get(repositoryIdentity(r.url)) || r.branch;
  const run = async (rows: GroupRepo[]) => {
    if (busy || !source || !rows.length) return;
    if (runtime && (!directory.trim() || !machines.some((machine) => machine.runtimeId === runtime))) {
      setError(t(($) => $.resources.gitlab_directory_error));
      return;
    }
    setBusy(true);
    setError("");
    const mark = (row: GroupRepo, message: string, failed = false) =>
      setResults((old) => ({ ...old, [row.path]: { message, failed } }));
    try {
      const dest = directory.trim();
      if (runtime) {
        const check = await readRuntimeDirectory(runtime, dest, { probeWrite: true });
        if (check.state !== "listed" || check.listing.problem) return setError(t(($) => $.resources.gitlab_directory_error));
      }
      const ready: GroupRepo[] = [];
      for (const row of rows) {
        const ref = effectiveBranch(row);
        const saved = known.get(repositoryIdentity(row.url));
        if ((runtime && !ref) || (ref && githubRefHasError(ref)) || (saved && saved !== ref)) {
          mark(row, t(($) => $.resources.gitlab_branch_error), true);
          continue;
        }
        const repo = { ...row, branch: ref };
        mark(row, t(($) => $.resources.gitlab_working));
        if (runtime) {
          try {
            const listing = await checkoutRepo(runtime, source, repo, dest);
            // Only an up-to-date checkout counts as current; any other skip
            // (local changes, another branch, or an older daemon that sends
            // no code) left the checkout as it was and needs a look.
            if (listing.checkout_status === "skipped" && listing.checkout_code !== "up_to_date") {
              mark(row, t(($) => $.resources.gitlab_preserved), true);
              continue;
            }
            if (saved !== undefined) {
              mark(row, listing.checkout_status === "skipped" ? t(($) => $.resources.gitlab_current) : t(($) => $.resources.gitlab_ok));
              continue;
            }
          } catch (e) {
            mark(row, e instanceof CheckoutError && e.code === "machine_update_required"
              ? t(($) => $.resources.gitlab_upgrade) : t(($) => $.resources.gitlab_failed), true);
            continue;
          }
        }
        if (saved !== undefined) mark(row, t(($) => $.resources.gitlab_current));
        else ready.push(repo);
      }
      if (ready.length) {
        const added = await onImport(ready).catch(() => new Set<string>());
        for (const row of ready) {
          if (added.has(row.url)) mark(row, t(($) => $.resources.gitlab_ok));
          else mark(row, t(($) => $.resources.gitlab_link_error), true);
        }
      }
    } catch {
      setError(t(($) => $.resources.gitlab_directory_error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[90%] flex-col overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.resources.gitlab_title)}</DialogTitle>
          <DialogDescription>{t(($) => $.resources.gitlab_help)}</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input aria-label={t(($) => $.resources.gitlab_title)} placeholder="https://gitlab.example.com/team"
            value={address} disabled={busy} onChange={(e) => { reset(); setAddress(e.target.value); }} />
          <Button disabled={busy || !address.trim()} onClick={() => void load()}>{t(($) => $.resources.gitlab_group)}</Button>
        </div>
        <label className="flex items-center gap-2 text-body">
          <Checkbox checked={nested} disabled={busy} onCheckedChange={(checked) => { reset(); setNested(checked); }} />
          {t(($) => $.resources.gitlab_subgroups)}
        </label>
        {error && (
          <p role="alert" className="text-body text-destructive">
            {error}
            {failure.needsToken && (
              <AppLink href={paths.settings() + "?tab=poisson-account"} className="ml-2 underline" onClick={onClose}>
                {settings(($) => $.identity.title)}
              </AppLink>
            )}
          </p>
        )}
        {repos.length > 0 && (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label={t(($) => $.resources.gitlab_search)} placeholder={t(($) => $.resources.gitlab_search)}
                value={search} onChange={(e) => setSearch(e.target.value)} />
              <Input aria-label={t(($) => $.resources.gitlab_branch)} placeholder={t(($) => $.resources.gitlab_branch)}
                value={branch} disabled={busy} onChange={(e) => setBranch(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 text-body">
              <Checkbox checked={all} disabled={busy || !visible.length} onCheckedChange={(checked) => toggle(visible, checked)} />
              {t(($) => $.resources.gitlab_select)} ({selected.size}/{repos.length})
            </label>
            <div className="max-h-72 min-h-28 divide-y divide-border overflow-y-auto rounded-md border border-border">
              {visible.map((repo) => {
                const result = results[repo.path];
                const saved = known.get(repositoryIdentity(repo.url));
                return (
                  <div className="space-y-1 p-2" key={repo.path}>
                    <div className="flex items-center gap-2">
                      <label className="flex min-w-0 flex-1 items-center gap-2 text-body">
                        <Checkbox disabled={busy} checked={selected.has(repo.path)} onCheckedChange={(checked) => toggle([repo], checked)} />
                        <span className="break-all" title={repo.name}>{repo.path}</span>
                      </label>
                      {saved !== undefined && <span className="text-caption text-muted-foreground">{t(($) => $.resources.gitlab_linked)}</span>}
                      <Input className="w-28 sm:w-40" disabled={busy} value={branches[repo.path] ?? ""}
                        placeholder={branch.trim() || saved || repo.branch} aria-label={repo.path}
                        onChange={(e) => setBranches({ ...branches, [repo.path]: e.target.value })} />
                    </div>
                    {result && <div className="flex items-center gap-2 text-caption">
                      <span className={result.failed ? "text-destructive" : "text-muted-foreground"}>{result.message}</span>
                      {result.failed && <Button size="xs" variant="outline" disabled={busy} onClick={() => void run([repo])}>{t(($) => $.resources.gitlab_retry)}</Button>}
                    </div>}
                  </div>
                );
              })}
            </div>
            <span className="text-caption text-muted-foreground">{t(($) => $.resources.gitlab_machine)}</span>
            <div className="grid gap-2 sm:grid-cols-2">
              <select aria-label={t(($) => $.resources.gitlab_machine)} value={runtime} disabled={busy}
                onChange={(e) => { setRuntime(e.target.value); setDirectory(""); setResults({}); }}
                className="h-9 min-w-0 rounded-md border border-border bg-surface px-2 text-body">
                <option value="">{t(($) => $.resources.gitlab_only)}</option>
                {machines.map((m) => <option key={m.daemonId} value={m.runtimeId ?? ""}>{m.title}</option>)}
              </select>
              {runtime && (
                <div>
                  <Input list={listId} disabled={busy} value={directory}
                    onChange={(e) => { setDirectory(e.target.value); setResults({}); }}
                    aria-label={t(($) => $.resources.gitlab_directory)} placeholder={t(($) => $.resources.gitlab_directory)} />
                  <datalist id={listId}>
                    {listing && completeDirectoryNames(listing.entries, leaf).slice(0, 50).map((name) => (
                      <option key={name} value={joinDirectoryPath(listing, name)} />
                    ))}
                  </datalist>
                </div>
              )}
            </div>
            {!machines.length && <p className="text-caption text-muted-foreground">{t(($) => $.resources.gitlab_offline)}</p>}
            <Button disabled={busy || !selected.size || !!(runtime && !directory.trim())}
              onClick={() => void run(repos.filter((r) => selected.has(r.path)))}>
              {busy ? t(($) => $.resources.gitlab_working) : runtime ? t(($) => $.resources.gitlab_pull) : t(($) => $.resources.gitlab_only)}
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
