import type { ReturnFact, StepArtifact } from "../collab";
import { chatRoleOf } from "../collab/chat";

/**
 * The root issue's own record of where its flow stands. Every marker lives in
 * a comment on the root issue, in the same spirit as the MULT-28 pipeline
 * markers: the timeline is the state, so nothing is kept only in the page.
 *
 * Gate approvals and artifacts keep their MULT-28 markers, because the default
 * flow reuses those step and gate ids.
 */

const STEP_MARKER = /<!--\s*collab:step\s+step=([^\s]+)\s*-->/g;
const ACCEPT_MARKER = /<!--\s*collab:accept\s+step=([^\s]+)\s*-->/g;
const RETURN_MARKER = /<!--\s*collab:return\s+from=([^\s]+)\s+to=([^\s]+)\s*-->/g;
const RESOLVE_RETURN_MARKER = /<!--\s*collab:return-resolved\s+from=([^\s]+)\s+to=([^\s]+)\s*-->/g;
const GATE_MARKER = /<!--\s*pipeline:gate\s+gate=([^\s]+)\s*-->/g;
const ARTIFACT_MARKER =
  /<!--\s*pipeline:artifact\s+stage=([^\s]+)(?:\s+kind=([A-Za-z0-9_-]+))?\s*-->/g;
/**
 * A comment that quotes the registration format as an example (see
 * `scopeArtifactInstruction` in `collab/scope.ts`) must not be read as a
 * decision.
 */
const INSTRUCTION_MARKER = "pipeline:instruction";
const DOC_MENTION = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/;

/** One comment of the root issue. */
export interface RootCommentLike {
  content?: string | null;
  created_at: string;
}

export interface RootMarkers {
  currentStep: string | null;
  approvedGates: string[];
  /** Steps a person signed off, beyond gate approval. */
  acceptedSteps: string[];
  returns: ReturnFact[];
  artifacts: StepArtifact[];
}

export function enterStepMarker(stepId: string): string {
  return `<!-- collab:step step=${stepId} -->`;
}

export function acceptMarker(stepId: string): string {
  return `<!-- collab:accept step=${stepId} -->`;
}

export function recordReturnMarker(fromStep: string, toStep: string): string {
  return `<!-- collab:return from=${fromStep} to=${toStep} -->`;
}

export function resolveReturnMarker(fromStep: string, toStep: string): string {
  return `<!-- collab:return-resolved from=${fromStep} to=${toStep} -->`;
}

/** Step ids that a marker may name; anything else (a broken marker) is skipped. */
function markerId(value: string | undefined): string | null {
  return value && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;
}

function pushUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

/** Reads the flow's state from the root issue's comments, in the order they were posted. */
export function readRootMarkers(comments: readonly RootCommentLike[]): RootMarkers {
  const markers: RootMarkers = {
    currentStep: null,
    approvedGates: [],
    acceptedSteps: [],
    returns: [],
    artifacts: [],
  };
  const ordered = comments
    .map((comment, index) => ({ comment, index }))
    .sort((a, b) => a.comment.created_at.localeCompare(b.comment.created_at) || a.index - b.index);

  for (const { comment } of ordered) {
    const content = comment.content ?? "";
    if (!content.includes("<!--")) continue;
    // A workbench-chat comment is conversation, not flow bookkeeping: a marker
    // quoted in a question or an answer must never move the flow's state. The
    // server reads the same comments and skips them by the same rule
    // (`server/internal/custom/workbench`), so the page and the assistant can
    // never disagree about where the flow stands.
    if (chatRoleOf(content)) continue;
    // A comment that teaches the registration format quotes an artifact marker
    // as an example; its gate and step markers are still the page's decisions.
    const instructed = content.includes(INSTRUCTION_MARKER);

    for (const match of content.matchAll(STEP_MARKER)) {
      const step = markerId(match[1]);
      if (step) markers.currentStep = step;
    }
    for (const match of content.matchAll(ACCEPT_MARKER)) {
      const step = markerId(match[1]);
      if (step) pushUnique(markers.acceptedSteps, step);
    }
    for (const match of content.matchAll(GATE_MARKER)) {
      const gate = markerId(match[1]);
      if (gate) pushUnique(markers.approvedGates, gate);
    }
    if (!instructed) {
      for (const match of content.matchAll(ARTIFACT_MARKER)) {
        const step = markerId(match[1]);
        if (step) markers.artifacts.push(stepArtifact(step, content.slice(match.index), match[2]));
      }
    }
    for (const match of content.matchAll(RETURN_MARKER)) {
      const fromStep = markerId(match[1]);
      const toStep = markerId(match[2]);
      if (fromStep && toStep) markers.returns.push({ fromStep, toStep, open: true });
    }
    for (const match of content.matchAll(RESOLVE_RETURN_MARKER)) {
      const fromStep = markerId(match[1]);
      const toStep = markerId(match[2]);
      // The oldest open return of this pair is the one being answered.
      const open = markers.returns.find(
        (rework) => rework.open && rework.fromStep === fromStep && rework.toStep === toStep,
      );
      if (open) open.open = false;
    }
  }
  return markers;
}

function stepArtifact(step: string, content: string, kind?: string): StepArtifact {
  const doc = DOC_MENTION.exec(content);
  const artifact: StepArtifact = doc?.[2]
    ? { step, title: doc[1] ?? step, docId: doc[2] }
    : { step, title: step };
  return kind ? { ...artifact, kind } : artifact;
}
