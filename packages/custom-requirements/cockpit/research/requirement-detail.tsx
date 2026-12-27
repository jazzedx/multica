"use client";

import { useMemo, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { IssueProperty } from "@multica/core/types";
import { RESEARCH_COPY } from "./copy";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import { resolveEvidenceRef, type EvidenceRef } from "./evidence-references";
import { RequirementStageTrail } from "../../stage-chain/stage-badge";
import { chainStageOfRow } from "../../stage-chain/model";
import type { ProjectKnowledgeBase } from "./model";
import { parseSourceTrace } from "../../model";
import type { WorkbenchRequirement } from "../workbench-model";
import { RequirementSectionEditor } from "./requirement-section-editor";
import {
  allowedTransitions,
  firstRequirementEvidence,
  formatRequirementDate,
  formatRequirementDateTime,
  hasRequirementProperties,
  parseRequirementSections,
  requirementConfirmerDisplay,
  requirementEvidenceDisplay,
  requirementEvidenceRefs,
  requirementFlowSteps,
  requirementStateOf,
  type ConfirmerRole,
  type RequirementSectionField,
  type RequirementState,
} from "./requirement-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

export interface RequirementConfirmationInput {
  role: ConfirmerRole;
  name: string;
  note?: string;
}

/**
 * Requirement-layer detail panel: state machine actions, confirmation form,
 * editable AS-IS / TO-BE / acceptance sections, evidence references and the
 * linked knowledge pages.
 */
export function RequirementDetailPanel({
  requirement,
  definitions,
  catalog,
  projectId,
  busy,
  confirming,
  onConfirmingChange,
  onTransition,
  onSaveSection,
  onOpenEvidence,
  onOpenMaterial,
  onOpenKnowledge,
  onGenerateSpec,
  onViewDeliverables,
}: {
  requirement: WorkbenchRequirement;
  definitions: readonly IssueProperty[];
  catalog: ProjectKnowledgeBase | null;
  projectId: string;
  busy?: boolean;
  confirming?: boolean;
  onConfirmingChange?: (open: boolean) => void;
  onTransition: (
    to: RequirementState,
    options?: { note?: string; confirmation?: RequirementConfirmationInput },
  ) => void;
  onSaveSection: (field: RequirementSectionField, value: string | string[]) => void;
  onOpenEvidence: (ref: EvidenceRef) => void;
  onOpenMaterial: (materialId: string) => void;
  onOpenKnowledge: (entryId: string) => void;
  onGenerateSpec?: (requirementId: string) => void;
  onViewDeliverables?: () => void;
}) {
  const description = requirement.description ?? "";
  const sections = useMemo(() => parseRequirementSections(description), [description]);
  const state = requirementStateOf(requirement, definitions);
  const confirmer = requirementConfirmerDisplay(requirement, definitions);
  const transitions = allowedTransitions(state);
  const propertiesReady = hasRequirementProperties(definitions);
  const firstEvidence = useMemo(
    () => requirementEvidenceDisplay(catalog, firstRequirementEvidence(description)),
    [catalog, description],
  );
  const flowSteps = requirementFlowSteps(state);
  const evidence = useMemo(() => requirementEvidenceRefs(description), [description]);
  const trace = useMemo(() => parseSourceTrace(description), [description]);
  const knowledgeEntries = useMemo(
    () => (catalog?.knowledge ?? []).flatMap((category) => category.entries),
    [catalog],
  );
  const linkedKnowledge = trace.knowledge.map((entryId) => ({
    entryId,
    entry: knowledgeEntries.find((entry) => entry.id.toUpperCase() === entryId.toUpperCase()) ?? null,
  }));
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<RequirementSectionField | null>(null);
  const [confirmRole, setConfirmRole] = useState<ConfirmerRole>(confirmer?.role ?? "客户");
  const [confirmName, setConfirmName] = useState("");
  const [confirmNote, setConfirmNote] = useState("");
  const lastConfirmation = sections.confirmations.at(-1) ?? null;

  const submitConfirm = () => {
    if (busy) return;
    if (!confirmName.trim()) return;
    onTransition("已确认", {
      note: note.trim() || undefined,
      confirmation: {
        role: confirmRole,
        name: confirmName.trim(),
        note: confirmNote.trim() || undefined,
      },
    });
  };

  return (
    <div data-requirement-detail={requirement.id} className="grid min-w-0 gap-3">
      <section
        aria-label={RESEARCH_COPY.requirementDetailTitle}
        className="grid min-w-0 gap-2 rounded-xl border bg-card p-4"
      >
        <header className="grid min-w-0 gap-1">
          <div className="flex min-w-0 items-start gap-2">
            <h3 className="min-w-0 flex-1 break-words text-label font-semibold text-foreground">{requirement.title}</h3>
            {onGenerateSpec ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-requirement-generate-spec
                onClick={() => onGenerateSpec(requirement.id)}
                className={cn("shrink-0", focusRing)}
              >
                {RESEARCH_COPY.requirementSpec.generate}
              </Button>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
            <span className="font-mono">{requirement.id}</span>
            <Badge variant="outline" data-requirement-state={propertiesReady ? state : "未设置"}>
              {propertiesReady ? state : RESEARCH_COPY.requirementStateUnset}
            </Badge>
          </div>
          <p
            data-requirement-source-line
            className="min-w-0 break-words text-caption text-muted-foreground"
          >
            {RESEARCH_COPY.requirementSourceLine(
              firstEvidence?.label ?? RESEARCH_COPY.requirementConfirmerEmpty,
              formatRequirementDate(requirement.createdAt),
              formatRequirementDateTime(requirement.updatedAt),
            )}
          </p>
          <RequirementStageTrail stage={chainStageOfRow(requirement)} />
        </header>

        {!propertiesReady ? (
          <p role="status" data-requirement-props-missing className="text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementPropsMissing}
          </p>
        ) : null}

        {onViewDeliverables ? (
          <section
            aria-label={RESEARCH_COPY.requirementDocHandoff.title}
            data-requirement-doc-handoff
            className="grid min-w-0 gap-1.5 rounded-lg border bg-background px-2.5 py-2 text-caption"
          >
            <h4 className="font-medium text-foreground">{RESEARCH_COPY.requirementDocHandoff.title}</h4>
            <p className="min-w-0 break-words text-muted-foreground">
              {RESEARCH_COPY.requirementDocHandoff.hint}
            </p>
            <div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-requirement-view-deliverables
                onClick={onViewDeliverables}
                className={cn(focusRing)}
              >
                {RESEARCH_COPY.requirementDocHandoff.viewDeliverables}
              </Button>
            </div>
          </section>
        ) : null}
      </section>

      <section
        aria-label={RESEARCH_COPY.requirementFlowLabel}
        className="grid min-w-0 gap-2 rounded-xl border bg-card p-4"
      >
        <ol data-requirement-flow className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption">
          {flowSteps.map((step, index) => (
            <li
              key={step.state}
              data-flow-state={step.state}
              data-marker={step.marker}
              aria-current={step.marker === "now" ? "step" : undefined}
              className={cn(
                "flex min-w-0 items-center gap-1.5",
                step.marker === "now" ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {index > 0 ? <span aria-hidden="true">→</span> : null}
              <span>{step.state}</span>
            </li>
          ))}
        </ol>

        {propertiesReady && transitions.length > 0 ? (
          <div className="grid min-w-0 gap-1.5">
            <label htmlFor={`requirement-transition-note-${requirement.id}`} className="text-caption text-muted-foreground">
              {RESEARCH_COPY.requirementTransitionNote}
            </label>
            <input
              id={`requirement-transition-note-${requirement.id}`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className={inputClass}
            />
            <div role="group" aria-label={RESEARCH_COPY.requirementFlowLabel} className="flex min-w-0 flex-wrap gap-1.5">
              {transitions.map((to) => (
                <Button
                  key={to}
                  type="button"
                  size="xs"
                  variant={to === "已确认" ? "default" : "outline"}
                  aria-label={RESEARCH_COPY.requirementTransitionTo(to)}
                  disabled={busy}
                  onClick={() => {
                    if (to === "已确认") {
                      onConfirmingChange?.(true);
                      return;
                    }
                    onTransition(to, { note: note.trim() || undefined });
                  }}
                >
                  {RESEARCH_COPY.requirementTransitionLabel(state, to)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {propertiesReady && confirming ? (
          <form
            aria-label={RESEARCH_COPY.requirementConfirmTitle}
            className="grid min-w-0 gap-2 rounded-lg border border-surface-border bg-surface p-3"
            onSubmit={(event) => {
              event.preventDefault();
              submitConfirm();
            }}
          >
            <fieldset className="flex min-w-0 flex-wrap items-center gap-2">
              <legend className="text-caption font-medium text-foreground">
                {RESEARCH_COPY.requirementConfirmRole}
              </legend>
              {(["客户", "内部"] as const).map((role) => (
                <label key={role} className="flex items-center gap-1 text-label">
                  <input
                    type="radio"
                    name={`requirement-confirm-role-${requirement.id}`}
                    checked={confirmRole === role}
                    onChange={() => setConfirmRole(role)}
                  />
                  {role}
                </label>
              ))}
            </fieldset>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {RESEARCH_COPY.requirementConfirmName}
              <input
                value={confirmName}
                onChange={(event) => setConfirmName(event.target.value)}
                className={inputClass}
              />
            </label>
            <label className="grid gap-1 text-caption text-muted-foreground">
              {RESEARCH_COPY.requirementConfirmNote}
              <textarea
                value={confirmNote}
                onChange={(event) => setConfirmNote(event.target.value)}
                rows={2}
                className={inputClass}
              />
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="submit" size="xs" disabled={busy || !confirmName.trim()}>
                {RESEARCH_COPY.requirementConfirmSubmit}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => onConfirmingChange?.(false)}
              >
                {RESEARCH_COPY.requirementCancel}
              </Button>
              {!confirmName.trim() ? (
                <span className="text-caption text-muted-foreground">
                  {RESEARCH_COPY.requirementConfirmNameRequired}
                </span>
              ) : null}
            </div>
          </form>
        ) : null}

        <dl className="grid min-w-0 gap-1 text-caption">
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0 text-muted-foreground">{RESEARCH_COPY.requirementDetailPriority}</dt>
            <dd className="min-w-0 break-words">{requirement.priority}</dd>
          </div>
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0 text-muted-foreground">{RESEARCH_COPY.requirementDetailConfirmer}</dt>
            <dd
              className="min-w-0 break-words"
              data-requirement-confirmer={confirmer?.role}
              data-requirement-confirmer-label={confirmer?.label ?? RESEARCH_COPY.requirementConfirmerEmpty}
            >
              {confirmer?.label ?? RESEARCH_COPY.requirementConfirmerEmpty}
            </dd>
          </div>
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0 text-muted-foreground">{RESEARCH_COPY.requirementConfirmMethodLabel}</dt>
            <dd className="min-w-0 break-words">{RESEARCH_COPY.requirementConfirmMethodText}</dd>
          </div>
        </dl>
      </section>

      <section
        aria-label={RESEARCH_COPY.requirementDetailDescription}
        data-requirement-section="summary"
        className="grid min-w-0 gap-1.5 rounded-xl border bg-card p-4"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="text-caption font-medium text-muted-foreground">
            {RESEARCH_COPY.requirementDetailDescription}
          </h3>
          {editing !== "summary" ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="ml-auto"
              disabled={busy}
              onClick={() => setEditing("summary")}
            >
              {RESEARCH_COPY.requirementEditLabel(RESEARCH_COPY.requirementDetailDescription)}
            </Button>
          ) : null}
        </div>
        {editing === "summary" ? (
          <RequirementSectionEditor
            field="summary"
            value={sections.summary}
            busy={busy}
            onSave={(next) => {
              onSaveSection("summary", next);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : sections.summary ? (
          <p
            data-requirement-summary
            className="min-w-0 whitespace-pre-wrap break-words text-label"
          >
            {sections.summary}
          </p>
        ) : (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementSectionEmpty}</p>
        )}
      </section>

      {(["asIs", "toBe", "acceptance"] as const).map((field) => {
        const label =
          field === "asIs"
            ? RESEARCH_COPY.requirementDetailAsIs
            : field === "toBe"
              ? RESEARCH_COPY.requirementDetailToBe
              : RESEARCH_COPY.requirementDetailAcceptance;
        const value = field === "acceptance" ? sections.acceptance : sections[field];
        const hasValue = field === "acceptance" ? sections.acceptance.length > 0 : Boolean(sections[field]);
        return (
          <section
            key={field}
            aria-label={label}
            data-requirement-section={field}
            className="grid min-w-0 gap-1.5 rounded-xl border bg-card p-4"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className="text-caption font-medium text-muted-foreground">{label}</h3>
              {editing !== field ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="ml-auto"
                  disabled={busy}
                  onClick={() => setEditing(field)}
                >
                  {RESEARCH_COPY.requirementEditLabel(label)}
                </Button>
              ) : null}
            </div>
            {editing === field ? (
              <RequirementSectionEditor
                field={field}
                value={value}
                busy={busy}
                onSave={(next) => {
                  onSaveSection(field, next);
                  setEditing(null);
                }}
                onCancel={() => setEditing(null)}
              />
            ) : field === "acceptance" ? (
              sections.acceptance.length === 0 ? (
                <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementSectionEmpty}</p>
              ) : (
                <ul data-requirement-acceptance-list className="grid gap-1 text-label">
                  {sections.acceptance.map((item, index) => (
                    <li key={index} className="flex min-w-0 items-start gap-1.5">
                      <span
                        aria-hidden="true"
                        data-acceptance-check
                        className="shrink-0 text-primary"
                      >
                        {RESEARCH_COPY.requirementAcceptanceCheck}
                      </span>
                      <span className="min-w-0 break-words">{item}</span>
                    </li>
                  ))}
                </ul>
              )
            ) : hasValue ? (
              <p className="min-w-0 whitespace-pre-wrap break-words text-label">{sections[field]}</p>
            ) : (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementSectionEmpty}</p>
            )}
          </section>
        );
      })}

      <section
        aria-label={RESEARCH_COPY.requirementDetailEvidence}
        className="grid min-w-0 gap-1.5 rounded-xl border bg-card p-4"
      >
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.requirementDetailEvidence}</h3>
        {evidence.refs.length === 0 && evidence.materials.length === 0 && evidence.invalid.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementEvidenceEmpty}</p>
        ) : null}
        <div className="grid min-w-0 gap-1.5">
          {evidence.refs.map((ref) => {
            const resolved = resolveEvidenceRef(catalog, ref);
            return resolved ? (
              <EvidenceReferenceCard
                key={`${ref.materialId}#${ref.anchor}`}
                evidence={resolved}
                onOpen={onOpenEvidence}
              />
            ) : (
              <p
                key={`${ref.materialId}#${ref.anchor}`}
                data-evidence-missing={`${ref.materialId}#${ref.anchor}`}
                className="text-caption text-muted-foreground"
              >
                {`${ref.materialId}#${ref.anchor} ${RESEARCH_COPY.requirementEvidenceMissing}`}
              </p>
            );
          })}
          {evidence.materials.map((materialId) => (
            <button
              key={materialId}
              type="button"
              onClick={() => onOpenMaterial(materialId)}
              className={cn(
                "justify-self-start rounded-sm font-mono text-caption text-primary underline underline-offset-2",
                focusRing,
              )}
            >
              {materialId}
            </button>
          ))}
          {evidence.invalid.map((value) => (
            <p key={value} className="text-caption text-muted-foreground">
              {`${value} ${RESEARCH_COPY.requirementEvidenceInvalid}`}
            </p>
          ))}
        </div>
      </section>

      <section
        aria-label={RESEARCH_COPY.requirementDetailKnowledge}
        className="grid min-w-0 gap-1.5 rounded-xl border bg-card p-4"
      >
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.requirementDetailKnowledge}</h3>
        {linkedKnowledge.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementKnowledgeEmpty}</p>
        ) : (
          <ul className="grid gap-1">
            {linkedKnowledge.map(({ entryId, entry }) => (
              <li key={entryId} className="min-w-0">
                {entry ? (
                  <button
                    type="button"
                    onClick={() => onOpenKnowledge(entry.id)}
                    className={cn(
                      "min-w-0 rounded-sm text-left text-caption text-primary underline underline-offset-2",
                      focusRing,
                    )}
                  >
                    <span className="font-mono">{entry.id}</span> {entry.title}
                  </button>
                ) : (
                  <span className="text-caption text-muted-foreground">
                    {`${entryId} ${RESEARCH_COPY.requirementKnowledgeMissing}`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-label={RESEARCH_COPY.requirementDetailConfirmations}
        className="grid min-w-0 gap-1.5 rounded-xl border bg-card p-4"
      >
        <h3 className="text-caption font-medium text-muted-foreground">
          {RESEARCH_COPY.requirementDetailConfirmations}
        </h3>
        {lastConfirmation ? (
          <p className="text-caption text-muted-foreground" data-requirement-confirmed-at={lastConfirmation.at}>
            {`${RESEARCH_COPY.requirementConfirmTime}：${lastConfirmation.at}`}
          </p>
        ) : null}
        {sections.confirmations.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementRecordEmpty}</p>
        ) : (
          <ol className="grid gap-1 text-caption">
            {[...sections.confirmations].reverse().map((row, index) => (
              <li key={`${row.at}-${index}`} className="min-w-0 break-words text-muted-foreground">
                <span className="font-mono text-foreground">{row.at}</span>
                {" · "}
                <span>{row.role}</span>
                {" · "}
                <span>{row.name}</span>
                {row.note ? <span>{` · ${row.note}`}</span> : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section
        aria-label={RESEARCH_COPY.requirementDetailChanges}
        className="grid min-w-0 gap-1.5 rounded-xl border bg-card p-4"
      >
        <h3 className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.requirementDetailChanges}</h3>
        {sections.changes.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementRecordEmpty}</p>
        ) : (
          <ol className="grid gap-1 text-caption">
            {[...sections.changes].reverse().map((row, index) => (
              <li key={`${row.at}-${index}`} className="min-w-0 break-words text-muted-foreground">
                <span className="font-mono text-foreground">{row.at}</span>
                {" · "}
                <span>{row.actor}</span>
                {" · "}
                <span>
                  {row.kind === "state"
                    ? `${row.from ?? ""} → ${row.to ?? ""}`
                    : row.to ?? ""}
                </span>
                {row.note ? <span>{` · ${row.note}`}</span> : null}
              </li>
            ))}
          </ol>
        )}
      </section>
      <span className="sr-only">{projectId}</span>
    </div>
  );
}
