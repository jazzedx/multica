"use client";

import { useBoardsT } from "../i18n";
import { EllipsisText } from "../ellipsis-text";
import { UNLINKED_CONTRIBUTOR_ID, type ContributorRow } from "./pipeline-contributors";

export function PipelineContributorPanel({ rows }: { rows: ContributorRow[] }) {
  const { t } = useBoardsT();

  return (
    <section id="pipeline-contributor-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <div className="px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.pipeline.contributors_title)}</h3>
        <p className="pb-2 text-caption text-muted-foreground">
          {t(($) => $.pipeline.contributors_caption)}
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.contributors_empty)}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-caption">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.col_member)}</th>
                <th className="px-3 py-2 text-right font-medium">{t(($) => $.pipeline.col_tasks_created)}</th>
                <th className="px-3 py-2 text-right font-medium">{t(($) => $.pipeline.col_agent_commits)}</th>
                <th className="px-3 py-2 text-right font-medium">{t(($) => $.pipeline.col_agent_merges)}</th>
                <th className="px-3 py-2 text-right font-medium">{t(($) => $.pipeline.col_self_commits)}</th>
                <th className="px-4 py-2 text-right font-medium">{t(($) => $.pipeline.col_self_merges)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const unlinked = row.memberId === UNLINKED_CONTRIBUTOR_ID;
                return (
                  <tr key={row.memberId} className="border-b last:border-b-0 hover:bg-surface-hover">
                    <td className="max-w-[220px] px-4 py-2">
                      {unlinked ? (
                        <span className="text-muted-foreground">{t(($) => $.pipeline.task_none)}</span>
                      ) : (
                        <EllipsisText content={row.memberName} />
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {unlinked ? "—" : row.taskCount}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{row.agentCommits}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{row.agentMerges}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{row.selfCommits}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{row.selfMerges}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
