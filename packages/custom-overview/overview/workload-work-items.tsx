"use client";

import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { FileText } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import type { WorkloadRow } from "./workload-model";

const STATUS_TONE: Record<string, string> = {
  done: "text-brand",
  started: "text-foreground",
  unstarted: "text-muted-foreground",
  closed: "text-muted-foreground line-through",
};

/**
 * The tasks behind the roster's numbers. A reader who sees "12 created" wants
 * to know which twelve, so each member expands into the most recently updated
 * ones the server sent; the counts above stay the authoritative total and this
 * list is explicitly a tail of them.
 *
 * Everything here is already on the wire — no extra request, no derivation.
 */
function MemberWorkItems({ row }: { row: WorkloadRow }) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  if (row.recent.length === 0) {
    return <p className="px-3 py-2 text-caption text-muted-foreground">{t(($) => $.wl_items_empty)}</p>;
  }
  return (
    <ul className="divide-y divide-border/50 border-t border-border/60">
      {row.recent.map((issue) => (
        <li key={issue.id} className="flex min-w-0 items-baseline gap-2 px-3 py-1.5 text-caption">
          <span className="shrink-0 font-mono text-muted-foreground tabular-nums">{issue.identifier}</span>
          <AppLink
            href={paths.issueDetail(issueRouteRef({ id: issue.id, identifier: issue.identifier }))}
            className={cn(
              "min-w-0 flex-1 truncate hover:underline",
              STATUS_TONE[issue.status_category] ?? "text-foreground",
            )}
            title={issue.title}
          >
            {issue.title}
          </AppLink>
        </li>
      ))}
    </ul>
  );
}

export function WorkloadWorkItems({ rows }: { rows: WorkloadRow[] }) {
  const { t } = useT("overview");
  const [openId, setOpenId] = useState<string | null>(null);
  const members = useMemo(
    () => rows.filter((row) => row.recent.length > 0 || (row.issues_created ?? 0) > 0),
    [rows],
  );
  if (members.length === 0) return null;

  return (
    <Card className="min-w-0 gap-2 shadow-none">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-1">
        <CardTitle className="flex items-center gap-2">
          <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
          {t(($) => $.wl_items_title)}
        </CardTitle>
        <span className="text-caption text-muted-foreground">
          {t(($) => $.wl_detail_hint, { count: 10 })}
        </span>
      </CardHeader>
      <CardContent className="min-w-0 space-y-1">
        {members.map((row) => {
          const open = openId === row.member_id;
          return (
            <div key={row.member_id} className="min-w-0 rounded-md border border-transparent">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : row.member_id)}
                className={cn(
                  "flex w-full min-w-0 items-baseline justify-between gap-3 rounded-md px-3 py-1.5 text-left text-body hover:bg-muted",
                  open && "bg-muted",
                )}
              >
                <span className="min-w-0 truncate font-medium">{row.name}</span>
                <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
                  {open ? t(($) => $.wl_items_hint, { count: row.recent.length }) : String(row.issues_created)}
                </span>
              </button>
              {open ? <MemberWorkItems row={row} /> : null}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
