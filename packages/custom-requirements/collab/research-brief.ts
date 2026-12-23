import { parseOpenQuestions } from "../delivery-control/model";
import type { FlowStep } from "./contract";

/**
 * The structured research briefing the discovery station works from: the
 * business problems, the business flow skeleton and the open questions a
 * person still has to clarify. The page only renders these; extraction and
 * write-back are separate concerns so the workbench stays a projection of
 * data the server can own later.
 */
export interface ResearchPainPoint {
  id: string;
  title: string;
  /** Priority badge, e.g. P0 / P1 / P2. */
  priority: string;
  /** Impact attributes, e.g. 高频异常 / 合规隐患. */
  impacts: readonly string[];
  /** The material the point came from. */
  source: string | null;
}

export interface ResearchFlowNode {
  id: string;
  label: string;
}

export interface ResearchQuestion {
  id: string;
  text: string;
  blocking: boolean;
  priority: string;
  /** What the AI suggests as a first step to resolve the question. */
  suggestion: string | null;
  source: string | null;
}

export interface ResearchBrief {
  painPoints: readonly ResearchPainPoint[];
  flowNodes: readonly ResearchFlowNode[];
  questions: readonly ResearchQuestion[];
}

export const EMPTY_RESEARCH_BRIEF: ResearchBrief = {
  painPoints: [],
  flowNodes: [],
  questions: [],
};

/** Titles the discovery station may carry across the seeded workflows. */
const RESEARCH_STEP_TITLES = ["客户调研", "需求调研"];

/** Whether this step is the discovery station the three-pane research workspace belongs to. */
export function isResearchStep(step: FlowStep): boolean {
  return step.id === "research" || step.id === "station_1" || RESEARCH_STEP_TITLES.includes(step.title.trim());
}

/**
 * Reads the structured brief the root issue already carries. Unresolved open
 * questions come from the issue body's `开放问题` section through the same
 * parser the delivery view uses; pain points and flow nodes have no server
 * projection yet and stay empty until one exists.
 */
export function researchBriefFromDescription(description: string | null | undefined): ResearchBrief {
  const questions = parseOpenQuestions(description).map((question, index): ResearchQuestion => ({
    id: `Q${index + 1}`,
    text: question.text,
    blocking: question.blocking,
    priority: question.blocking ? "P0" : "P1",
    suggestion: null,
    source: null,
  }));
  return { ...EMPTY_RESEARCH_BRIEF, questions };
}
