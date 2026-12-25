"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { inboxKeys } from "@multica/core/inbox/queries";
import { useCurrentMember } from "@multica/core/permissions";
import { issueRouteRef, useWorkspacePaths, type WorkspacePaths } from "@multica/core/paths";
import type { InboxDecision } from "@multica/core/api/schemas";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { ListChecks } from "@multica/ui/icons";
import { RefreshNotice } from "../../common/refresh-notice";
import { AppLink } from "../../navigation";
import { useT } from "../../i18n";

export function decisionHref(p: WorkspacePaths, item: InboxDecision) {
  const request = item.kind === "action" ? "#app-request-" + encodeURIComponent(item.id) : "";
  if (item.session_id) return p.chatSession(item.session_id) + request;
  const issue = p.issueDetail(issueRouteRef({ id: item.issue_id, identifier: item.identifier }));
  return issue + (item.kind === "question" ? "#comment-" + encodeURIComponent(item.id) : request);
}

export function InboxDecisions({ wsId }: { wsId: string }) {
  const { role } = useCurrentMember(wsId);
  const allowed = role === "member" || role === "admin" || role === "owner";
  const paths = useWorkspacePaths();
  const { t } = useT("inbox");
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: inboxKeys.decisions(wsId),
    queryFn: ({ signal }) => api.listInboxDecisions(signal),
    enabled: !!wsId && allowed,
    staleTime: 15_000,
    refetchInterval: open ? 15_000 : 90_000,
    retry: false,
  });
  if (!allowed || !wsId) return null;
  const rows = query.data ?? [];
  const labels = {
    action: t(($) => $.types.app_action_requested),
    question: t(($) => $.types.agent_question),
    review: t(($) => $.types.review_requested),
  };
  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="w-full shrink-0 justify-start gap-2"
        onClick={() => { setOpen(true); void query.refetch(); }}>
        <ListChecks className="size-4" />
        {t(($) => $.decisions.title)}
        {query.data && <span className="ml-auto text-brand tabular-nums">{rows.length}</span>}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogTitle>{t(($) => $.decisions.title)}</DialogTitle>
          {query.isError && (
            <RefreshNotice stale={!!query.data} busy={query.isFetching} onRetry={() => void query.refetch()} />
          )}
          {!query.data ? !query.isError && (
            <p role="status">{t(($) => $.list.loading_selection)}</p>
          ) : !rows.length ? (
            <p className="text-body text-muted-foreground">{t(($) => $.decisions.empty)}</p>
          ) : (
            <ul className="max-h-96 divide-y overflow-y-auto">
              {rows.map((row) => (
                <li key={row.kind + row.id}>
                  <AppLink href={decisionHref(paths, row)} onClick={() => setOpen(false)}
                    className="block rounded-md px-2 py-3 hover:bg-muted">
                    <span className="text-caption text-brand">{labels[row.kind]} {row.identifier}</span>
                    <div className="line-clamp-2 break-words text-body font-medium">{row.summary || row.title || labels[row.kind]}</div>
                    {row.summary && row.title && <div className="truncate text-caption text-muted-foreground">{row.title}</div>}
                  </AppLink>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
