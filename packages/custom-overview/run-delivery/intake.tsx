"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { deriveAgentAvailability, isAgentRuntimeBound } from "@multica/core/agents";
import { useAuthStore } from "@multica/core/auth";
import { useCurrentWorkspace } from "@multica/core/paths";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { runtimeListOptions } from "@multica/core/runtimes";
import { workspaceRuntimeRateLimitsOptions } from "@multica/core/runtimes/queries";
import { describeRateLimitWindow } from "@multica/core/runtimes/rate-limits";
import type { Agent, RuntimeRateLimits } from "@multica/core/types";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Collapsible, CollapsibleContent } from "@multica/ui/components/ui/collapsible";
import type { IssueEntryProps } from "@multica/views/common/run-extension";
import { useRunT } from "./i18n";

export function quotaHint(report: RuntimeRateLimits | undefined, now: number) {
  if (!report || !Number.isFinite(Date.parse(report.observed_at))) return "quotaUnknown";
  const active = report.windows.map((window) => describeRateLimitWindow(window, report.observed_at, now))
    .filter((window) => !window.hasReset);
  if (report.windows.length && !active.length) return "quotaUnknown";
  if (report.status === "rejected") return "limited";
  if (active.some((window) => window.limited)) return "quotaPartial";
  return report.status === "allowed" ? "quotaKnown" : "quotaUnknown";
}

function SelectedAgent({ wsId, agent }: { wsId: string; agent: Agent }) {
  const { t } = useRunT();
  const runtimes = useQuery(runtimeListOptions(wsId));
  const runtime = !runtimes.error && runtimes.data?.find((item) => item.id === agent.runtime_id);
  // Use only an authorized report. Never probe a machine or initiate model discovery here.
  const limits = useQuery({ ...workspaceRuntimeRateLimitsOptions(wsId), enabled: !!runtime });
  const now = Date.now();
  const signal = runtime ? deriveAgentAvailability(runtime, now) : agent.runtime_availability;
  const availability = signal === "online" || signal === "unstable" || signal === "offline" ? signal : "noSignal";
  const report = runtime && !limits.error ? limits.data?.rate_limits[runtime.id] : undefined;
  const quota = quotaHint(report, now);
  return (
    <p>
      {t(($) => $.entry.target)} · {agent.name} · {t(($) => $.entry[availability])}
      <span className="block text-muted-foreground">{t(($) => $.entry[quota])}</span>
    </p>
  );
}

function Target({ wsId, userId, assigneeType, assigneeId }: Pick<IssueEntryProps, "assigneeType" | "assigneeId"> & {
  wsId: string; userId: string;
}) {
  const { t } = useRunT();
  const members = useQuery(memberListOptions(wsId));
  const agents = useQuery({ ...agentListOptions(wsId), enabled: assigneeType === "agent" || assigneeType === "squad" });
  const squads = useQuery({ ...squadListOptions(wsId), enabled: assigneeType === "squad" });
  if (!assigneeId) return <p>{t(($) => $.entry.select)}</p>;
  const viewer = members.data?.find((member) => member.user_id === userId);
  const unknown = <p>{t(($) => $.entry.unknown)}</p>;
  if (members.error || !viewer || viewer.role === "guest") return unknown;
  if (assigneeType === "member") {
    const member = members.data?.find((candidate) => candidate.user_id === assigneeId);
    return member ? <p>{t(($) => $.entry.target)} · {member.name}</p> : unknown;
  }
  const squad = assigneeType === "squad" && !squads.error
    ? squads.data?.find((candidate) => candidate.id === assigneeId && !candidate.archived_at) : undefined;
  const agentId = assigneeType === "agent" ? assigneeId : squad?.leader_id;
  const agent = agents.data?.find((candidate) => candidate.id === agentId);
  if (agents.error || !agent || agent.archived_at || !isAgentRuntimeBound(agent) ||
    !canAssignAgentToIssue(agent, { userId, role: viewer.role }).allowed) return unknown;
  return <SelectedAgent wsId={wsId} agent={agent} />;
}

const intents = { question: "questionHint", fix: "fixHint", scope: "scopeHint" } as const;

function Guide({ editor, assigneeType, assigneeId, isSubIssue }: IssueEntryProps) {
  const { t } = useRunT();
  const [intent, setIntent] = useState<keyof typeof intents>("question");
  const [open, setOpen] = useState(false);
  const wsId = useCurrentWorkspace()?.id;
  const userId = useAuthStore((s) => s.user?.id);
  if (!wsId || !userId) return null;
  const text = t(($) => $.entry[intents[intent]]);
  function append() {
    const current = editor.current;
    if (current?.getMarkdown().includes(text)) {
      toast.info(t(($) => $.entry.exists));
      return;
    }
    if (!current?.insertMarkdownAtEnd([text, isSubIssue && t(($) => $.entry.subIssue)].filter(Boolean).join("\n\n"))) {
      toast.error(t(($) => $.entry.unavailable));
      return;
    }
    toast.success(t(($) => $.entry.added));
    setOpen(false);
  }
  return (
    <Collapsible open={open} className="max-h-[35vh] shrink-0 overflow-y-auto px-4 py-1 text-caption">
      <div role="group" aria-label={t(($) => $.entry.title)} className="flex flex-wrap items-center gap-1">
        {(["question", "fix", "scope"] as const).map((key) => (
          <Button key={key} type="button" variant={open && intent === key ? "brandSubtle" : "outline"} size="xs"
            aria-pressed={open && intent === key} onClick={() => {
              setOpen(!open || intent !== key);
              setIntent(key);
            }}>
            {t(($) => $.entry[key])}
          </Button>
        ))}
      </div>
      <CollapsibleContent>
        <div className="mt-2 space-y-2 rounded-md bg-muted/50 p-2 wrap-anywhere">
          <p>{text}</p>
          {isSubIssue && <p>{t(($) => $.entry.subIssue)}</p>}
          <div className={assigneeId && assigneeType !== "member" ? "min-h-8" : undefined}>
            <Target wsId={wsId} userId={userId} assigneeType={assigneeType} assigneeId={assigneeId} />
          </div>
          <p className="text-micro text-muted-foreground">{t(($) => $.entry.note)}</p>
          <Button type="button" size="sm" variant="outline" onClick={append}>{t(($) => $.entry.next)}</Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export const issueEntry = {
  Guide,
  // The server treats a leading /note as a human-only comment, even with mentions.
  appendContent: (text: string) => `/note\n\n${text}`,
};
