"use client";

import { toast } from "sonner";
import type { BuildDeployment } from "@multica/core/resources";
import { useWorkspaceId } from "@multica/core/hooks";
import { Copy, Rocket } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { TeachingEmptyState } from "../../explain";
import { useBoardsT } from "../i18n";
import { useLocale } from "../../i18n/use-locale";
import { calendarDateInTz, formatActivityClock } from "../../resources/activity-time";
import { EllipsisText } from "../ellipsis-text";

function formatTime(iso: string | null | undefined, tz: string, locale: string): string {
  if (!iso || iso.startsWith("0001-01-01")) return "—";
  return `${calendarDateInTz(iso, tz)} ${formatActivityClock(iso, locale, tz)}`;
}

/** Matches the server's buildDeploymentStaleAfter. */
const BUILD_STALE_MS = 2 * 60 * 60 * 1000;

/**
 * The build the "building" badge stands for: the newest record, while it is
 * still building and started recently. An older row left in "building" by a
 * deploy that died before reporting finish must not keep the badge up.
 */
export function activeBuild(records: BuildDeployment[], now: number): BuildDeployment | null {
  const newest = records[0];
  if (!newest || newest.status !== "building") return null;
  const started = Date.parse(newest.started_at);
  if (!Number.isFinite(started) || now - started > BUILD_STALE_MS) return null;
  return newest;
}

export function PipelineCicdPanel({
  deployments,
  isError,
  isLoading,
  filtered,
  tz,
}: {
  deployments: BuildDeployment[] | undefined;
  isError?: boolean;
  isLoading?: boolean;
  /** The list is narrowed to one repository by the board's filter. */
  filtered?: boolean;
  tz: string;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const records = deployments ?? [];
  const building = activeBuild(records, Date.now());
  const current =
    records.find((row) => row.status === "succeeded" && row.deployed_at) ??
    records.find((row) => row.status === "succeeded") ??
    null;

  return (
    <section id="pipeline-cicd-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.pipeline.cicd_title)}</h3>
        {building ? (
          <span className="inline-flex h-[18px] items-center rounded-full bg-warning/15 px-1.5 text-caption text-warning">
            {t(($) => $.pipeline.cicd_building)}
          </span>
        ) : null}
      </div>
      {isError ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.cicd_load_failed)}
        </p>
      ) : isLoading ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.cicd_loading)}
        </p>
      ) : records.length === 0 && filtered ? (
        <div className="space-y-1 px-4 py-8 text-center text-caption text-muted-foreground">
          <p>{t(($) => $.pipeline.cicd_empty_filtered)}</p>
          <p>{t(($) => $.pipeline.cicd_empty_filtered_hint)}</p>
        </div>
      ) : records.length === 0 ? (
        <NoBuildsState />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-px border-y border-border bg-border sm:grid-cols-3 lg:grid-cols-5">
            <Field label={t(($) => $.pipeline.cicd_version)} value={current?.version ?? "—"} mono />
            <Field
              label={t(($) => $.pipeline.cicd_deployed_at)}
              value={formatTime(current?.deployed_at ?? current?.finished_at, tz, locale)}
            />
            <Field
              label={t(($) => $.pipeline.cicd_commit)}
              value={
                current?.commit_sha
                  ? `${current.commit_sha.slice(0, 7)}${current.commit_subject ? ` ${current.commit_subject}` : ""}`
                  : "—"
              }
              mono
            />
            <Field label={t(($) => $.pipeline.cicd_image)} value={current?.image || "—"} mono />
            <Field
              label={t(($) => $.pipeline.cicd_environment)}
              value={current?.environment || "—"}
            />
          </dl>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-caption">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.cicd_col_version)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_status)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_commit)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_image)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_environment)}</th>
                  <th className="px-4 py-2 text-right font-medium">{t(($) => $.pipeline.cicd_col_started_at)}</th>
                </tr>
              </thead>
              <tbody>
                {records.map((row) => (
                  <tr key={row.id} className="border-b last:border-b-0 hover:bg-surface-hover">
                    <td className="px-4 py-2 font-mono font-semibold">{row.version}</td>
                    <td className="px-3 py-2">
                      <span
                        className={cn(
                          "inline-flex h-[18px] items-center rounded-full px-1.5 text-caption",
                          row.status === "succeeded" && "bg-success/15 text-success",
                          row.status === "failed" && "bg-danger/15 text-danger",
                          row.status === "building" && "bg-warning/15 text-warning",
                        )}
                      >
                        {t(($) => $.pipeline.cicd_status[row.status])}
                      </span>
                    </td>
                    <td className="max-w-[220px] px-3 py-2 font-mono">
                      <EllipsisText
                        content={
                          row.commit_sha
                            ? `${row.commit_sha.slice(0, 7)}${row.commit_subject ? ` ${row.commit_subject}` : ""}`
                            : "—"
                        }
                      />
                    </td>
                    <td className="max-w-[180px] px-3 py-2 font-mono text-muted-foreground">
                      <EllipsisText content={row.image || "—"} />
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{row.environment || "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-muted-foreground">
                      {formatTime(row.started_at, tz, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * No build has been reported at all (the list is not narrowed to one
 * repository). Records come only from the deploy process
 * calling scripts/build-report.sh with the server's shared report token, so
 * there is no settings page to send anyone to: an admin gets the
 * prerequisite and the workspace ID the script needs, a member is told who
 * sets it up.
 */
function NoBuildsState() {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  // copyText falls back to execCommand on plain-http instances, where
  // navigator.clipboard does not exist.
  const copyWorkspaceId = () => {
    void copyText(wsId).then((ok) =>
      ok
        ? toast.success(t(($) => $.pipeline.cicd_workspace_id_copied))
        : toast.error(t(($) => $.pipeline.cicd_workspace_id_copy_failed)),
    );
  };
  return (
    <TeachingEmptyState
      size="compact"
      className="py-8"
      icon={Rocket}
      title={t(($) => $.pipeline.cicd_empty)}
      description={t(($) => $.pipeline.cicd_empty_desc)}
      adminNote={t(($) => $.pipeline.cicd_empty_admin)}
      adminAction={
        <Button variant="outline" size="sm" onClick={copyWorkspaceId}>
          <Copy aria-hidden="true" />
          {t(($) => $.pipeline.cicd_copy_workspace_id)}
        </Button>
      }
      memberNote={t(($) => $.pipeline.cicd_empty_member)}
    />
  );
}

function Field({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0 bg-card px-4 py-3">
      <dt className="truncate text-caption text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 truncate text-label font-medium", mono && "font-mono")}>
        <EllipsisText content={value} />
      </dd>
    </div>
  );
}
