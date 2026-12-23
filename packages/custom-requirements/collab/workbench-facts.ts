import type { HandlerRef, RunSnapshot, RunStatus, RunTaskFact } from "./contract";
import { runStatusFromTask } from "./projection";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

/**
 * Read-only views over the adapter's run facts for the panels. A row adds
 * only what the page needs to show or open a sub-task; its status is the
 * contract's own reading of the fact.
 */

/** A dispatched sub-task as a panel lists it. */
export interface TaskRow {
  key: string;
  title: string;
  identifier: string;
  status: RunStatus;
  /** The child issue's status key (`todo`, `backlog`, …). */
  issueStatus: string | null;
  target: HandlerRef;
  href: string | null;
  run: RunSnapshot | null;
}

export function taskRows(
  snapshot: WorkbenchSnapshot,
  match: (fact: RunTaskFact) => boolean = () => true,
): TaskRow[] {
  return snapshot.facts.tasks
    .filter(match)
    .map((fact) => {
      const link = snapshot.taskLinks[fact.record.dispatch_key];
      return {
        key: fact.record.dispatch_key,
        title: fact.title,
        identifier: link?.identifier ?? fact.record.dispatch_key,
        status: runStatusFromTask(fact),
        issueStatus: fact.issueStatus,
        target: fact.record.target,
        href: link?.href ?? null,
        run: fact.run,
      };
    });
}

/** The name the workspace gives a handler; its id when the directory no longer lists it. */
export function handlerName(handler: HandlerRef, directory: WorkbenchDirectory): string {
  if (handler.kind === "agent") {
    return directory.agents.find((agent) => agent.id === handler.id)?.name ?? handler.id;
  }
  if (handler.kind === "member") {
    return directory.members.find((member) => member.id === handler.id)?.name ?? handler.id;
  }
  return directory.squads.find((squad) => squad.id === handler.id)?.name ?? handler.id;
}
