"use client";

import { EllipsisText } from "../ellipsis-text";

/**
 * Repository name with its hosting provider as a small badge. The badge
 * only appears when the workspace holds two repositories with the same
 * name (one on Gitea, one on GitLab, say), where the name alone is
 * ambiguous.
 */
export function PipelineRepositoryCell({
  name,
  provider,
  ambiguous,
}: {
  name: string | undefined;
  provider: string | undefined;
  ambiguous: boolean;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <EllipsisText content={name ?? "—"} className="min-w-0" />
      {ambiguous && provider ? (
        <span className="shrink-0 rounded-sm bg-surface-hover px-1 text-caption text-muted-foreground">
          {provider}
        </span>
      ) : null}
    </span>
  );
}
