import { api } from "@multica/core/api";
import {
  directInputPayload,
  parseDirectInputResponse,
  type CreatedRequirement,
  type DirectInputDraft,
} from "./model";

/**
 * MULT-95 dev workbench REST calls: the existing direct-input and gate
 * endpoints plus the batch property update used to upgrade a lightweight
 * requirement to standard. All persistence goes through the existing issue
 * API; no new route or table is introduced here.
 */

export const REQUIREMENT_GATE_ENDPOINT = "/api/requirements/gate";
export const REQUIREMENT_DIRECT_INPUT_ENDPOINT = "/api/requirements/direct-input";

export async function createDirectRequirement(
  projectId: string,
  draft: DirectInputDraft,
): Promise<CreatedRequirement> {
  const raw = await api.request(REQUIREMENT_DIRECT_INPUT_ENDPOINT, {
    method: "POST",
    body: JSON.stringify(directInputPayload(projectId, draft)),
  });
  const parsed = parseDirectInputResponse(raw);
  if (!parsed) throw new Error("需求创建返回内容无法识别");
  return parsed;
}

export interface GateDecisionResult {
  gateId: string;
  gateTitle?: string;
  approvedGates: string[];
  comment?: string;
}

export function parseGateDecisionResponse(raw: unknown): GateDecisionResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const gateId = typeof record.gateId === "string" ? record.gateId : "";
  if (!gateId) return null;
  const approvedGates = Array.isArray(record.approvedGates)
    ? record.approvedGates.filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    gateId,
    ...(typeof record.gateTitle === "string" ? { gateTitle: record.gateTitle } : {}),
    approvedGates,
    ...(typeof record.comment === "string" ? { comment: record.comment } : {}),
  };
}

export async function approveRequirementGate(input: {
  issueId: string;
  gateId: string;
  note?: string;
}): Promise<GateDecisionResult> {
  const raw = await api.request(REQUIREMENT_GATE_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({
      issueId: input.issueId,
      gateId: input.gateId,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    }),
  });
  const parsed = parseGateDecisionResponse(raw);
  if (!parsed) throw new Error("门禁记录返回内容无法识别");
  return parsed;
}

export async function setRequirementProperty(
  issueId: string,
  propertyId: string,
  optionId: string,
): Promise<void> {
  await api.batchUpdateIssues(
    [issueId],
    {},
    { properties: { set: { [propertyId]: optionId } } },
  );
}

export function gateErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}
