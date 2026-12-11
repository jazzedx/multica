"use client";

import { Workflow } from "@multica/ui/icons";
import { COCKPIT_COPY } from "./copy";

/**
 * Shown when the workspace has no seeded R&D pipeline — an older workspace
 * that was never backfilled. The page must explain itself rather than fail.
 */
export function PipelineEmptyState() {
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-surface-border bg-surface p-5">
      <Workflow className="size-5 text-muted-foreground" aria-hidden="true" />
      <h2 className="text-title-sm font-medium">{COCKPIT_COPY.empty.title}</h2>
      <p className="max-w-prose text-body text-muted-foreground">{COCKPIT_COPY.empty.body}</p>
    </div>
  );
}
