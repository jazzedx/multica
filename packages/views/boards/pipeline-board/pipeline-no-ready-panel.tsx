"use client";

import type { Repository } from "@multica/core/resources";
import { useResourceText, panel } from "../../resources/shared";
import { useBoardsT } from "../i18n";

const HARNESS_PIPELINE_URL =
  "https://vertex-harness.poissonsoft.com/vertex-ai/boards?view=pipeline";

export function PipelineNoReadyPanel({ repositories }: { repositories: Repository[] }) {
  const { t } = useBoardsT();
  const rt = useResourceText();

  return (
    <div className="mx-auto max-w-lg space-y-4 text-center">
      <div className="text-caption text-muted-foreground">{t(($) => $.pipeline.no_ready_desc)}</div>
      {repositories.length > 0 ? (
        <ul className={`${panel} divide-y text-left text-body`}>
          {repositories.map((repo) => (
            <li key={repo.id} className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="truncate font-medium">{repo.name}</span>
              <span className="text-caption text-muted-foreground">
                {rt(
                  repo.status === "ready" ||
                    repo.status === "unconfigured" ||
                    repo.status === "unsupported"
                    ? repo.status
                    : "unknown",
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="text-caption text-muted-foreground">{t(($) => $.pipeline.no_ready_local_hint)}</div>
      <div className="text-caption">
        <a
          href={HARNESS_PIPELINE_URL}
          className="font-medium text-foreground underline-offset-2 hover:underline"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t(($) => $.pipeline.no_ready_harness_link)}
        </a>
      </div>
    </div>
  );
}