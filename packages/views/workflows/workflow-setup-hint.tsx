"use client";

import { useQuery } from "@tanstack/react-query";
import { useProjectWithWorkflow, workflowStep } from "@multica/core/issue-workflows";
import { issueDetailOptions } from "@multica/core/issues/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import { agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { useSharedAgentsT } from "../agents/shared/i18n";
import { AppLink } from "../navigation";

/**
 * Says which shared agent the member has to set up before a step can take the
 * issue, and links to its page. The refusal carries only a code, so the agent
 * comes from the step the project's workflow sets for the status. `fallback`
 * shows while that agent is unknown.
 */
export function WorkflowSetupHint({ wsId, issueId, toStatus, fallback, onNavigate }: {
  wsId: string;
  issueId: string;
  toStatus: string;
  fallback: string;
  onNavigate: () => void;
}) {
  const { t } = useSharedAgentsT();
  const { data: issue } = useQuery(issueDetailOptions(wsId, issueId));
  const { project, workflow } = useProjectWithWorkflow(wsId, issue?.project_id);
  const { data: agents } = useQuery(agentListOptions(wsId));
  const { data: squads } = useQuery(squadListOptions(wsId));

  const handler = workflowStep(workflow, toStatus)?.handler;
  const agentId =
    handler?.type === "agent"
      ? handler.id
      : handler?.type === "squad"
        ? squads?.find((squad) => squad.id === handler.id)?.leader_id
        : handler?.type === "project_lead" || handler?.type === "initiator"
          // An initiator who is unavailable hands over to the project lead.
          ? project?.lead_type === "agent" ? project.lead_id : undefined
          : undefined;
  const agent = agents?.find((a) => a.id === agentId && a.share_definition);

  if (!agent) return <>{fallback}</>;
  return (
    <>
      {t(($) => $.handoff.setup, { name: agent.name })}{" "}
      <AgentLink id={agent.id} onNavigate={onNavigate}>
        {t(($) => $.handoff.open, { name: agent.name })}
      </AgentLink>
    </>
  );
}

function AgentLink({ id, onNavigate, children }: { id: string; onNavigate: () => void; children: string }) {
  const paths = useWorkspacePaths();
  return (
    <AppLink className="text-foreground underline" href={paths.agentDetail(id)} onNavigateInPlace={onNavigate}>
      {children}
    </AppLink>
  );
}
