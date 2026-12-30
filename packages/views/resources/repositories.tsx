"use client";

import { useEffect, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  activityOptions,
  changesOptions,
  diffOptions,
  useRepositories,
  type Repository,
  type RepositoryActivity,
} from "@multica/core/resources";
import { FileCode } from "@multica/ui/icons";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { AppLink, useNavigation } from "../navigation";
import { useWorkspaceAdmin } from "../explain";
import { useBoardsT } from "../boards/i18n";
import { WatchButton } from "./repository-watch";
import { Patch } from "./patch";
import {
  ActivitySummary,
  Contributors,
  RangePicker,
  Timeline,
  useFilters,
} from "./repository-activity";
import {
  Delta,
  Pager,
  pageNumber,
  panel,
  QueryState,
  ResourcePage,
  Section,
  useResourceText,
  withParams,
  patchedParams,
} from "./shared";

/** Board the retired code activity list page now lives on. */
function pipelineBoardHref(paths: ReturnType<typeof useWorkspacePaths>): string {
  return `${paths.boards()}?view=pipeline`;
}

export function RepositoryDetailPage({
  repositoryId,
}: {
  repositoryId: string;
}) {
  const ws = useWorkspaceId();
  const paths = useWorkspacePaths();
  const t = useResourceText();
  const { t: tBoards } = useBoardsT();
  const list = useRepositories(ws);
  const repo = list.data?.repositories.find((r) => r.id === repositoryId);
  return (
    <ResourcePage
      title={repo?.name || t("repositories")}
      breadcrumb={t("repositories")}
      back={{
        href: pipelineBoardHref(paths),
        label: tBoards(($) => $.nav.pipeline),
      }}
      actions={<>
        {repo && <WatchButton key={ws + repo.id} ws={ws} id={repo.id} />}
        <RangePicker />
      </>}
    >
      <RepositoryDashboard
        repositories={repo ? [repo] : []}
        list={list}
      />
    </ResourcePage>
  );
}

// Each repository activity read fans out to the code host. A workspace with
// dozens of repositories used to start every read at once, which saturated the
// relay and the page itself; admitting a few at a time keeps both responsive
// while results still stream in.
const ACTIVITY_BATCH_SIZE = 4;

function RepositoryDashboard({
  repositories,
  list,
}: {
  repositories: Repository[];
  list: ReturnType<typeof useRepositories>;
}) {
  const ws = useWorkspaceId();
  const paths = useWorkspacePaths();
  const t = useResourceText();
  const { searchParams } = useNavigation();
  const { range, kind, update } = useFilters();
  const viewTZ = useViewingTimezone();
  const page = pageNumber(searchParams.get("page"));
  const ready = repositories.filter((r) => r.status === "ready");
  const client = useQueryClient();
  const scope = [
    ws,
    ...ready.map((r) => r.id),
    range.since,
    range.until,
    page,
    kind,
    viewTZ,
  ].join("|");
  const [admission, setAdmission] = useState({
    scope,
    count: ACTIVITY_BATCH_SIZE,
  });
  const admitted = admission.scope === scope ? admission.count : ACTIVITY_BATCH_SIZE;
  const visible = ready.slice(0, admitted);
  const moreToAdmit = admitted < ready.length;
  const options = visible.map((r) =>
    activityOptions(ws, r.id, range, page, viewTZ),
  );
  const timeline = useQueries({ queries: options });
  useEffect(() => {
    if (admission.scope !== scope) {
      setAdmission({ scope, count: ACTIVITY_BATCH_SIZE });
      return;
    }
    if (!moreToAdmit || timeline.some((q) => q.isPending)) return;
    setAdmission((current) => {
      if (current.scope !== scope) {
        return { scope, count: ACTIVITY_BATCH_SIZE };
      }
      if (current.count >= ready.length) return current;
      return {
        scope,
        count: Math.min(current.count + ACTIVITY_BATCH_SIZE, ready.length),
      };
    });
  }, [admission.scope, scope, moreToAdmit, timeline, ready.length]);
  // Every page includes the full interval aggregates. Reuse a cached page for
  // the same workspace, repository and dates while the requested page loads.
  const summaries = timeline.map(
    (q, i) =>
      q.data ??
      client
        .getQueriesData<RepositoryActivity>({
          queryKey: options[i]!.queryKey.slice(0, -1),
        })
        .find(([, data]) => data)?.[1],
  );
  const rows = summaries.flatMap((data, i) =>
    data ? [{ repository: visible[i]!, data }] : [],
  );
  const timelineRows = timeline.flatMap((q, i) =>
    q.data ? [{ repository: visible[i]!, data: q.data }] : [],
  );
  const unavailableRepo =
    repositories[0]?.status !== "ready" ? repositories[0] : undefined;
  const repositoryState = (
    <QueryState
      loading={list.isPending}
      error={list.error}
      retry={list.refetch}
      empty={
        !repositories.length
          ? t("missing")
          : unavailableRepo
            ? t(unavailableRepo.status)
            : undefined
      }
    />
  );
  // The code settings tab is read-only for members, so only admins get the
  // link; a member is told whom to ask instead.
  const admin = useWorkspaceAdmin();
  const settingsLink = !unavailableRepo ? null : admin ? (
    <AppLink
      href={`${paths.settings()}?tab=code&section=repositories`}
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      {t("code_settings")}
    </AppLink>
  ) : admin === false ? (
    <p className="text-label text-muted-foreground">
      {t("unavailable_repo_member")}
    </p>
  ) : null;
  const hasMore = timelineRows.some(
    ({ data }) =>
      (kind !== "merge" && data.has_more) ||
      (kind !== "commit" && data.has_more_merges),
  );

  return (
    <>
      <ActivitySummary
        rows={rows}
        repositoryCount={list.data ? repositories.length : undefined}
      />
      {repositoryState}
      {settingsLink}
      {page === 1 && timeline[0]?.error && (
        <QueryState error={timeline[0].error} retry={timeline[0].refetch} />
      )}
      <div className="min-w-0 space-y-6">
        <div className="min-w-0">
          <Contributors
            rows={rows}
            loading={
              list.isPending ||
              moreToAdmit ||
              timeline.some((q, i) => q.isPending && !summaries[i])
            }
          />
        </div>
      </div>
      <Timeline
        rows={timelineRows}
        origin="repo"
        loading={list.isPending || moreToAdmit || timeline.some((q) => q.isPending)}
      />
      {page > 1 &&
        timeline.map(
          (q, i) =>
            q.error && (
              <div key={visible[i]!.id} className="space-y-1">
                <span className="text-body font-medium">{visible[i]!.name}</span>
                <QueryState error={q.error} retry={q.refetch} />
              </div>
            ),
        )}
      <Pager
        page={page}
        more={hasMore}
        change={(n) => update({ page: String(n) })}
      />
    </>
  );
}
export function RepositoryActivityPage({
  repositoryId,
  activityId,
}: {
  repositoryId: string;
  activityId: string;
}) {
  const ws = useWorkspaceId();
  const paths = useWorkspacePaths();
  const nav = useNavigation();
  const t = useResourceText();
  const { t: tBoards } = useBoardsT();
  const page = pageNumber(nav.searchParams.get("files"));
  const query = useQuery(changesOptions(ws, repositoryId, activityId, page));
  const data = query.data;
  const selected = nav.searchParams.get("file");
  const file = data?.files.find((f) => f.id === selected) ?? data?.files[0];
  const diff = useQuery(
    diffOptions(
      ws,
      repositoryId,
      activityId,
      file?.binary ? "" : (file?.id ?? ""),
    ),
  );
  const list = nav.searchParams.get("origin") === "list";
  const pipelineParams = patchedParams(nav.searchParams, {
    origin: null,
    file: null,
    files: null,
    focus: null,
    page: null,
  });
  pipelineParams.set("view", "pipeline");
  const back = list
    ? `${paths.boards()}?${pipelineParams.toString()}`
    : withParams(paths.repositoryDetail(repositoryId), nav.searchParams, {
        origin: null,
        file: null,
        files: null,
      });
  const update = (patch: Record<string, string | null>) =>
    nav.replaceSearch?.(patchedParams(nav.searchParams, patch));
  return (
    <ResourcePage
      title={data?.commit.subject || t("changes")}
      breadcrumb={t("repositories")}
      back={{
        href: back,
        label: list ? tBoards(($) => $.nav.pipeline) : t("timeline"),
      }}
    >
      <QueryState
        loading={query.isPending}
        error={query.error}
        retry={query.refetch}
      >
        {data && (
          <>
            <div
              className={cn(
                panel,
                "flex flex-wrap items-center gap-3 p-4 text-body",
              )}
            >
              <code className="break-all">{data.commit.sha}</code>
              <span>{data.commit.author}</span>
              <span>
                {data.commit.agent_name || t(data.commit.attribution)}
              </span>
              <time dateTime={data.commit.committed_at}>
                {new Date(data.commit.committed_at).toLocaleString()}
              </time>
              <Delta
                added={data.commit.additions}
                removed={data.commit.deletions}
              />
            </div>
            {data.partial && <QueryState empty={t("partial_activity")} />}
            <Section title={t("changes")}>
              <div className={cn(panel, "overflow-hidden")}>
                <div className="flex flex-wrap gap-2 border-b p-3">
                  {data.files.map((f) => (
                    <Button
                      key={f.id}
                      size="sm"
                      variant={file?.id === f.id ? "brandSubtle" : "ghost"}
                      aria-pressed={file?.id === f.id}
                      title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
                      onClick={() => update({ file: f.id })}
                    >
                      <FileCode className="shrink-0" />
                      <span className="truncate">{f.path}</span>
                    </Button>
                  ))}
                </div>
                {file ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 p-3">
                      <code className="break-all">
                        {file.old_path ? `${file.old_path} → ` : ""}
                        {file.path}
                      </code>
                      <Delta added={file.additions} removed={file.deletions} />
                    </div>
                    {file.binary ? (
                      <QueryState empty={t("binary")} />
                    ) : (
                      <QueryState
                        loading={diff.isPending}
                        error={diff.error}
                        retry={diff.refetch}
                      >
                        {diff.data && (
                          <>
                            {(diff.data.file.truncated || file.truncated) && (
                              <QueryState empty={t("truncated")} />
                            )}
                            {diff.data.file.binary ? (
                              <QueryState empty={t("binary")} />
                            ) : diff.data.patch ? (
                              <Patch
                                patch={diff.data.patch}
                                label={t("changes")}
                              />
                            ) : (
                              <QueryState empty={t("no_patch")} />
                            )}
                          </>
                        )}
                      </QueryState>
                    )}
                  </>
                ) : (
                  <QueryState empty={t("no_files")} />
                )}
              </div>
              <Pager
                page={page}
                more={data.has_more}
                change={(n) => update({ files: String(n), file: null })}
              />
            </Section>
          </>
        )}
      </QueryState>
    </ResourcePage>
  );
}
