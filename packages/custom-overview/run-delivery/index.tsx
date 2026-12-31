"use client";

import { lazy, Suspense, type ReactNode } from "react";
import { useAuthStore } from "@multica/core/auth";
import { useCurrentWorkspace } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronRight } from "@multica/ui/icons";
import { IssueEntrySlot, RunExtensionSlot, type RunExtensionProps } from "@multica/views/common/run-extension";
import { issueEntry } from "./intake";
import { useRunT } from "./i18n";
import { readOutcome, runReason } from "./model";
import { Evidence } from "./evidence";

const RunPanel = lazy(() => import("./panel").then((module) => ({ default: module.RunPanel })));

function RunExtensionView({ task, area, children }: RunExtensionProps) {
  const { t } = useRunT();
  const wsId = useCurrentWorkspace()?.id;
  const userId = useAuthStore((s) => s.user?.id);
  if (area === "legacy" || !userId || !wsId || (task.workspace_id && wsId !== task.workspace_id)) return null;
  const result = readOutcome(task);
  const cause = runReason(task, result);
  const attention = cause !== "active" && cause !== "normal" && cause !== "unreported" && cause !== "withdrawn";
  const title = [
    cause !== "active" && t(($) => $.reason[cause]),
    attention && t(($) => $.needed),
    result?.parent_run_id && [t(($) => $.relation[result.relation_kind]), result.parent_run_id.slice(0, 8)].join(" · "),
  ].filter(Boolean).join(" · ");
  if (area === "row" || area === "summary") {
    if (area === "summary" && children && (cause === "unknown" || cause === "withdrawn" || cause === "stopped")) return children;
    if (!title || (cause === "normal" && !result?.parent_run_id)) return null;
    return (
      <span className="block min-w-0 truncate pb-1 text-micro text-muted-foreground" title={title}>
        {title}
      </span>
    );
  }
  const issueId = task.issue_id;
  const runId = task.id;
  const body = issueId && runId ? (
    <Suspense fallback={<p role="status">{t(($) => $.loading)}</p>}>
      <RunPanel key={[wsId, userId, issueId, runId].join(":")} task={task} scope={{ wsId, userId, issueId, runId }} result={result} />
    </Suspense>
  ) : <div className="@container text-caption"><Evidence result={result} /></div>;
  if (area === "details") return body;
  return (
    <Collapsible className="max-h-[50vh] min-w-0 shrink-0 overflow-y-auto border-b px-3 py-1">
      <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="group max-w-full" />}>
        <ChevronRight aria-hidden className="shrink-0 transition-transform duration-150 ease-ui-out group-aria-expanded:rotate-90 motion-reduce:transition-none" />
        <span className="truncate">{[t(($) => $.details), title].filter(Boolean).join(" · ")}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>{body}</CollapsibleContent>
    </Collapsible>
  );
}

export function RunDeliveryProvider({ children }: { children: ReactNode }) {
  return (
    <IssueEntrySlot.Provider value={issueEntry}>
      <RunExtensionSlot.Provider value={RunExtensionView}>{children}</RunExtensionSlot.Provider>
    </IssueEntrySlot.Provider>
  );
}
