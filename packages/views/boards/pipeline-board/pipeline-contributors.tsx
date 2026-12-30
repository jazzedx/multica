"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import type { Repository, RepositoryActivity } from "@multica/core/resources";
import { humanMembers } from "@multica/core/workspace/members";
import { memberListOptions } from "@multica/core/workspace/queries";
import { toast } from "sonner";
import { BoardSelect } from "../../common/board-select";
import { useWorkspaceAdmin } from "../../explain";
import { useResourceText } from "../../resources/shared";
import { useBoardsT } from "../i18n";
import { PipelineLineDelta } from "./pipeline-line-delta";

type Contributor =
  | RepositoryActivity["contributors"][number]
  | NonNullable<RepositoryActivity["authors"]>[number];
type PlatformUserCandidate = { user_id: string; name: string; email: string };

function sumLines(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

/**
 * Contributions by author across the repositories in scope, carried over from
 * the retired Code activity page. Admins can bind a git author to a workspace
 * member; the binding is stored by the repository activity API.
 */
export function PipelineContributors({
  rows,
  loading = false,
}: {
  rows: { repository: Repository; data: RepositoryActivity }[];
  loading?: boolean;
}) {
  const { t } = useBoardsT();
  const text = useResourceText();
  const wsId = useWorkspaceId();
  const isAdmin = useWorkspaceAdmin() === true;
  const { data: members = [] } = useQuery({
    ...memberListOptions(wsId),
    enabled: !!wsId && isAdmin,
  });
  const people: PlatformUserCandidate[] = humanMembers(members).map((member) => ({
    user_id: member.user_id,
    name: member.name,
    email: member.email,
  }));

  const byAuthor = new Map<string, Contributor>();
  for (const { data } of rows) {
    for (const contributor of data.authors ?? data.contributors) {
      const key = JSON.stringify([contributor.kind, contributor.agent_id || contributor.name]);
      const prev = byAuthor.get(key);
      if (!prev) {
        byAuthor.set(key, { ...contributor });
        continue;
      }
      prev.commits += contributor.commits;
      prev.upstream_commits = (prev.upstream_commits ?? 0) + (contributor.upstream_commits ?? 0);
      prev.merges += contributor.merges;
      if (!prev.platform_user_id && contributor.platform_user_id) {
        prev.platform_user_id = contributor.platform_user_id;
        prev.platform_user_name = contributor.platform_user_name;
        prev.platform_match = contributor.platform_match;
      }
      for (const metric of ["additions", "deletions", "merge_additions", "merge_deletions"] as const) {
        prev[metric] = sumLines(prev[metric], contributor[metric]);
      }
    }
  }
  const teamCount = (contributor: Contributor) =>
    contributor.commits - (contributor.upstream_commits ?? 0);
  const contributors = Array.from(byAuthor.values()).sort(
    (a, b) =>
      teamCount(b) - teamCount(a) ||
      b.merges - a.merges ||
      b.commits - a.commits ||
      a.name.localeCompare(b.name),
  );
  const upstreamTotal = contributors.reduce((sum, c) => sum + (c.upstream_commits ?? 0), 0);
  const teamTotal = contributors.reduce((sum, c) => sum + teamCount(c), 0);

  return (
    <section id="pipeline-contributors-section" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-3 pb-2">
        <h3 className="text-label font-medium">{t(($) => $.pipeline.contrib_title)}</h3>
        <p className="text-caption text-muted-foreground">{t(($) => $.pipeline.contrib_caption)}</p>
      </div>
      {contributors.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {loading ? t(($) => $.pipeline.activity_loading) : t(($) => $.pipeline.contrib_empty)}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-caption">
            <thead className="text-muted-foreground">
              <tr className="border-b">
                <th className="px-4 py-2 font-medium">{text("author")}</th>
                <th className="px-3 py-2 font-medium">{text("platform_user")}</th>
                {upstreamTotal > 0 ? (
                  <>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">
                      {text("team_commits")} · {teamTotal.toLocaleString()}
                    </th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">
                      {text("upstream_commits")} · {upstreamTotal.toLocaleString()}
                    </th>
                  </>
                ) : null}
                <th className="px-3 py-2 font-medium">{text("commits")}</th>
                <th className="px-3 py-2 font-medium">{text("merges")}</th>
              </tr>
            </thead>
            <tbody>
              {contributors.map((contributor, index) => (
                <tr
                  key={`${contributor.kind}-${contributor.name}-${index}`}
                  className="border-b last:border-b-0 hover:bg-surface-hover"
                >
                  <td className="px-4 py-2">
                    <span className="block break-words font-medium">
                      {contributor.name || text(contributor.kind)}
                    </span>
                    {contributor.name && contributor.kind !== "author" ? (
                      <span className="text-muted-foreground">{text(contributor.kind)}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <PlatformUserCell contributor={contributor} isAdmin={isAdmin} members={people} />
                  </td>
                  {upstreamTotal > 0 ? (
                    <>
                      <td className="px-3 py-2 tabular-nums">{teamCount(contributor)}</td>
                      <td className="px-3 py-2 tabular-nums">{contributor.upstream_commits ?? 0}</td>
                    </>
                  ) : null}
                  <td className="px-3 py-2 tabular-nums">
                    {contributor.commits}{" "}
                    <PipelineLineDelta added={contributor.additions} removed={contributor.deletions} />
                  </td>
                  <td className="px-3 py-2 tabular-nums">
                    {contributor.merges}{" "}
                    <PipelineLineDelta
                      added={contributor.merge_additions}
                      removed={contributor.merge_deletions}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {isAdmin ? (
            <p className="border-t px-4 py-2 text-caption text-muted-foreground">
              {text("platform_user_hint")}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

function PlatformUserBadge({ contributor }: { contributor: Contributor }) {
  const text = useResourceText();
  const name = contributor.platform_user_name || contributor.platform_user_id;
  if (!name) return <span className="text-muted-foreground">{text("platform_user_unmatched")}</span>;
  return (
    <span className="block">
      <span className="block break-words font-medium">{name}</span>
      <span className="text-muted-foreground">
        {text(contributor.platform_match === "manual" ? "platform_user_manual" : "platform_user_auto")}
      </span>
    </span>
  );
}

function PlatformUserCell({
  contributor,
  isAdmin,
  members,
}: {
  contributor: Contributor;
  isAdmin: boolean;
  members: PlatformUserCandidate[];
}) {
  const text = useResourceText();
  const wsId = useWorkspaceId();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (nextUserId: string) => {
      const path = `/api/workspaces/${wsId}/repository-activity/author-bindings`;
      if (nextUserId) {
        return api.request(path, {
          method: "PUT",
          body: JSON.stringify({ author: contributor.name, user_id: nextUserId }),
        });
      }
      return api.request(`${path}?author=${encodeURIComponent(contributor.name)}`, {
        method: "DELETE",
      });
    },
    onSuccess: () => {
      toast.success(text("platform_user_saved"));
      void client.invalidateQueries({ queryKey: ["repository-activity", wsId] });
      void client.invalidateQueries({ queryKey: ["dashboard", wsId, "workload"] });
      void client.invalidateQueries({ queryKey: ["platform-board", wsId] });
    },
    onError: () => toast.error(text("platform_user_save_failed")),
  });

  if (contributor.kind !== "author") {
    return <span className="text-muted-foreground">—</span>;
  }
  if (!isAdmin) return <PlatformUserBadge contributor={contributor} />;

  const manual = contributor.platform_match === "manual";
  const autoLabel = contributor.platform_user_name
    ? `${text("platform_user_auto")} · ${contributor.platform_user_name}`
    : text("platform_user_unmatched");
  const options = [
    { value: "", label: contributor.platform_user_id && !manual ? autoLabel : text("platform_user_auto") },
    ...members.map((member) => ({ value: member.user_id, label: member.name || member.email })),
  ];
  if (contributor.platform_user_id && !options.some((option) => option.value === contributor.platform_user_id)) {
    options.push({
      value: contributor.platform_user_id,
      label: contributor.platform_user_name || contributor.platform_user_id,
    });
  }
  return (
    <BoardSelect
      ariaLabel={text("platform_user")}
      matchTriggerWidth={false}
      value={manual ? (contributor.platform_user_id ?? "") : ""}
      options={options}
      onChange={(next) => {
        if (next === contributor.platform_user_id && !manual) return;
        save.mutate(next);
      }}
    />
  );
}
