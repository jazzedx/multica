import type { OmacRequirementContext } from "@multica/custom-omac/model";
import type { Issue } from "@multica/core/types";
import { parseOpenQuestions, type Requirement } from "../delivery-control/model";

export interface RequirementPrdSource {
  id: string;
  title: string;
  content: string;
}

/**
 * Shapes the selected requirement's issue and PRD into the bounded context
 * the omac planner accepts, carrying unresolved issue questions across so they
 * can enter the blueprint's openQuestions/blocking flow.
 */
export function buildRequirementContext(
  requirement: Pick<Requirement, "id" | "issueId" | "title" | "todos">,
  issue: Pick<Issue, "id" | "description"> | null | undefined,
  prd: RequirementPrdSource | null | undefined,
): OmacRequirementContext {
  const questions = issue && issue.description !== null
    ? parseOpenQuestions(issue.description)
    : requirement.todos.flatMap((todo) =>
        todo.kind === "question"
          ? [{ text: todo.text, blocking: todo.blocking }]
          : [],
      );
  const issueId = requirement.issueId ?? issue?.id;
  const context: OmacRequirementContext = {
    id: requirement.id,
    ...(issueId ? { issueId } : {}),
    title: requirement.title,
    issueContent: issue?.description ?? "",
    prdContent: prd?.content ?? "",
    openQuestions: questions.map((question) => ({
      question: question.text,
      blocking: question.blocking,
    })),
  };
  if (prd) {
    context.prdDocId = prd.id;
    context.prdTitle = prd.title;
  }
  return context;
}
