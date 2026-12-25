"use client";

import type { Repository } from "@multica/core/resources";
import { useResourceText, panel } from "../../resources/shared";

export function PipelineNoReadyPanel({ repositories }: { repositories: Repository[] }) {
  const rt = useResourceText();

  if (repositories.length === 0) return null;

  return (
    <ul className={`${panel} mx-auto w-full max-w-lg divide-y text-left text-body`}>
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
  );
}
