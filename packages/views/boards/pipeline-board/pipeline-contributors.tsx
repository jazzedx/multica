"use client";

import type { RepositoryActivity } from "@multica/core/resources";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { isAgentAttribution } from "./pipeline-board-model";

type Contributor = RepositoryActivity["contributors"][number];

export function PipelineContributors({ contributors }: { contributors: Contributor[] }) {
  const { t } = useBoardsT();
  const rows = [...contributors].sort((a, b) => b.commits + b.merges - (a.commits + a.merges));

  return (
    <section className="rounded-xl border bg-card">
      <div className="px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.pipeline.contrib_title)}</h3>
        <p className="pb-2 text-caption text-muted-foreground">{t(($) => $.pipeline.contrib_caption)}</p>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 pb-6 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.contrib_empty)}
        </p>
      ) : (
        <ul className="divide-y">
          {rows.map((person) => {
            const agent = isAgentAttribution(person.kind);
            const name = person.agent_id ? person.name : person.name;
            const initial = name.trim().slice(0, 1).toUpperCase() || "?";
            return (
              <li key={`${person.name}-${person.kind}`} className="flex items-center gap-3 px-4 py-2.5">
                <span
                  className={cn(
                    "inline-grid size-[18px] shrink-0 place-items-center rounded-md bg-surface-hover text-caption font-semibold text-muted-foreground",
                    !agent && "rounded-full",
                  )}
                  aria-hidden
                >
                  {initial}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body">{name}</p>
                  <p className="text-caption text-muted-foreground">
                    {t(($) => $.pipeline.contrib_stats, {
                      commits: person.commits,
                      merges: person.merges,
                    })}
                  </p>
                </div>
                {agent ? (
                  <span className="shrink-0 rounded-full bg-surface-hover px-1.5 text-caption text-muted-foreground">
                    {t(($) => $.pipeline.agent_tag)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}