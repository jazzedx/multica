"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Lock,
  RefreshCw,
  Save,
  SlidersHorizontal,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { DiffConfirmDialog } from "./diff-dialog";
import { CONSOLE_COPY } from "./copy";
import { WORKFLOW_ENDPOINT } from "./model";
import {
  buttonClass,
  cardLabelClass,
  headingClass,
  MonoTag,
  Panel,
  PanelHeader,
  subTextClass,
  TonePill,
} from "./primitives";
import {
  changedStepKeys,
  deriveWorkflowKpis,
  diffWorkflowSteps,
  gateConditionsForStep,
  parseWorkflowEnvelope,
  renderWorkflowYaml,
  validateWorkflowSteps,
  WORKFLOW_HANDLER_LABEL,
  type WorkflowDefinition,
  type WorkflowEnvelope,
  type WorkflowHandlerType,
  type WorkflowLoadEnvelope,
  type WorkflowStep,
} from "./workflow-definition";

const COPY = CONSOLE_COPY.workflowPage;
const HANDLER_TYPES: readonly WorkflowHandlerType[] = ["none", "agent", "member", "squad"];

const inputClass =
  "h-[32px] w-full rounded-lg border border-[#e2e8f0] bg-white px-2.5 text-[12px] text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:bg-[#f8fafc] disabled:text-[#94a3b8]";
const textareaClass =
  "min-h-[92px] w-full rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-2 text-[12px] leading-5 text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:bg-[#f8fafc] disabled:text-[#94a3b8]";
const selectClass =
  "h-[32px] w-full rounded-lg border border-[#e2e8f0] bg-white px-2 text-[12px] text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:bg-[#f8fafc] disabled:text-[#94a3b8]";

function cloneSteps(steps: readonly WorkflowStep[]): WorkflowStep[] {
  return steps.map((step) => ({ ...step, evidence_required: [...step.evidence_required] }));
}

function KpiCard({
  label,
  value,
  unit,
  hint,
  tone,
}: {
  label: string;
  value: string;
  unit?: string;
  hint: string;
  tone?: "green" | "red";
}) {
  return (
    <Panel className="p-3.5">
      <div className={cardLabelClass}>{label}</div>
      <div
        className={cn(
          "mt-1 flex items-baseline gap-1 text-[22px] leading-7 font-bold tracking-[-0.2px]",
          tone === "green" ? "text-[#16a34a]" : tone === "red" ? "text-[#dc2626]" : "text-[#0f172a]",
        )}
      >
        <span className={tone ? "text-[17px]" : undefined}>{value}</span>
        {unit ? <span className="text-[12px] font-semibold text-[#64748b]">{unit}</span> : null}
      </div>
      <div className="mt-0.5 text-[11px] text-[#64748b]">{hint}</div>
    </Panel>
  );
}

function HandlerCell({ step }: { step: WorkflowStep }) {
  const manual = step.handler_type === "member";
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <span
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-bold",
            manual
              ? "bg-[#fef3c7] text-[#92400e]"
              : step.handler_type === "none"
                ? "bg-[#f1f5f9] text-[#64748b]"
                : "bg-[#eef2ff] text-[#3730a3]",
          )}
          aria-hidden="true"
        >
          {step.handler_type === "none" ? "—" : step.handler_type === "agent" ? "A" : step.handler_type === "squad" ? "S" : "M"}
        </span>
        <div className="min-w-0">
          <div className="text-[11.5px] font-semibold text-[#0f172a]">
            {step.handler_type === "none" ? COPY.handlerNone : WORKFLOW_HANDLER_LABEL[step.handler_type]}
          </div>
          <div className="text-[10.5px] text-[#64748b]">
            {manual ? COPY.handlerManual : step.handler_type === "none" ? COPY.handlerNone : COPY.handlerAuto}
            {step.handler_id ? ` · ${step.handler_id.slice(0, 8)}` : ""}
          </div>
        </div>
      </div>
    </div>
  );
}

export function WorkflowView({ demo }: { demo: boolean }) {
  const query = useQuery({
    queryKey: ["custom-pipeline-console", "workflow", demo ? "demo" : "live"],
    queryFn: async () => {
      const raw = await api.request(`${WORKFLOW_ENDPOINT}?mode=${demo ? "demo" : "live"}`);
      const parsed = parseWorkflowEnvelope(raw);
      if (!parsed) throw new Error(COPY.unavailableTitle);
      return parsed;
    },
    retry: false,
  });
  const [savedEnvelope, setSavedEnvelope] = useState<WorkflowLoadEnvelope | null>(null);
  const envelope: WorkflowEnvelope | null = useMemo(() => {
    if (savedEnvelope) return savedEnvelope;
    return query.data ?? null;
  }, [query.data, savedEnvelope]);

  const loaded = envelope && envelope.available ? envelope : null;
  const workflows = loaded?.workflows ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeWorkflow: WorkflowDefinition | null =
    workflows.find((workflow) => workflow.id === selectedId) ??
    workflows.find((workflow) => workflow.id === loaded?.active_id) ??
    workflows[0] ??
    null;

  const [draft, setDraft] = useState<WorkflowStep[] | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [tab, setTab] = useState<"props" | "yaml">("props");
  const [tabNotice, setTabNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const revisionKey = activeWorkflow ? `${activeWorkflow.id}:${activeWorkflow.source}:${activeWorkflow.steps.length}` : "";
  useEffect(() => {
    if (!activeWorkflow) return;
    setDraft(cloneSteps(activeWorkflow.steps));
    setSelectedKey((current) =>
      current && activeWorkflow.steps.some((step) => step.status_key === current)
        ? current
        : (activeWorkflow.steps[0]?.status_key ?? null),
    );
    setTab("props");
    setSaveMessage(null);
    setSaveError(null);
    // Reset only when the loaded workflow identity changes; manual draft edits stay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revisionKey]);

  const baseSteps = useMemo(() => activeWorkflow?.steps ?? [], [activeWorkflow?.steps]);
  const steps = draft ?? baseSteps;
  const diffs = useMemo(() => diffWorkflowSteps(baseSteps, steps), [baseSteps, steps]);
  const dirty = diffs.length > 0;
  const validation = useMemo(() => validateWorkflowSteps(steps), [steps]);
  const kpis = useMemo(() => deriveWorkflowKpis(steps), [steps]);
  const changed = useMemo(() => changedStepKeys(baseSteps, steps), [baseSteps, steps]);
  const selectedIndex = steps.findIndex((step) => step.status_key === selectedKey);
  const selectedStep = selectedIndex >= 0 ? steps[selectedIndex]! : null;
  const editable = Boolean(activeWorkflow?.editable) && validation.ok && !saving;
  const canEditFields = Boolean(activeWorkflow?.editable);

  const updateStep = useCallback(
    (statusKey: string, patch: Partial<WorkflowStep>) => {
      setDraft((current) => {
        const source = current ?? cloneSteps(baseSteps);
        return source.map((step) => (step.status_key === statusKey ? { ...step, ...patch } : step));
      });
      setSaveMessage(null);
    },
    [baseSteps],
  );

  const discard = useCallback(() => {
    setDraft(cloneSteps(baseSteps));
    setSaveMessage(null);
    setSaveError(null);
    setDialogOpen(false);
  }, [baseSteps]);

  const switchWorkflow = (id: string) => {
    if (id === activeWorkflow?.id) return;
    if (dirty) {
      setTabNotice(COPY.dirtyTabBlocked);
      return;
    }
    const next = workflows.find((workflow) => workflow.id === id);
    if (!next) return;
    setTabNotice(null);
    setSelectedId(id);
    setDraft(cloneSteps(next.steps));
    setSelectedKey(next.steps[0]?.status_key ?? null);
    setTab("props");
    setSaveMessage(null);
    setSaveError(null);
  };

  const confirmSave = async () => {
    if (!activeWorkflow || !dirty) return;
    setSaving(true);
    setDialogError(null);
    try {
      const raw = await api.request(WORKFLOW_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflow_id: activeWorkflow.id,
          base_revision: loaded?.revision ?? null,
          steps,
        }),
      });
      const record =
        raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      if (!record || record.ok !== true) {
        const message =
          record && typeof record.error === "string" ? record.error : COPY.saveFailed;
        throw new Error(message);
      }
      const saved = parseWorkflowEnvelope({
        available: true,
        repo: loaded?.repo ?? "",
        branch: loaded?.branch ?? "pipeline/state",
        revision: typeof record.revision === "string" ? record.revision : loaded?.revision ?? "",
        active_id: activeWorkflow.id,
        workflows: [record.workflow],
      });
      if (!saved || !saved.available) throw new Error(COPY.saveFailed);
      const nextWorkflow = saved.workflows[0]!;
      const nextEnvelope: WorkflowLoadEnvelope = {
        available: true,
        repo: loaded?.repo ?? "",
        branch: loaded?.branch ?? "pipeline/state",
        revision: saved.revision,
        active_id: nextWorkflow.id,
        workflows: workflows.map((workflow) =>
          workflow.id === nextWorkflow.id ? nextWorkflow : workflow,
        ),
      };
      setSavedEnvelope(nextEnvelope);
      setDraft(cloneSteps(nextWorkflow.steps));
      setSaveMessage(COPY.saved(saved.revision));
      setDialogOpen(false);
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : COPY.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  if (query.isLoading && !envelope) {
    return (
      <div className="space-y-3.5">
        <div className="space-y-2">
          <div className="h-7 w-48 animate-pulse rounded-md bg-[#e2e8f0] motion-reduce:animate-none" />
          <div className="h-4 w-96 max-w-full animate-pulse rounded-md bg-[#eef2f7] motion-reduce:animate-none" />
        </div>
        <Panel className="h-[120px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
        <Panel className="h-[360px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
        <div className="text-[12px] text-[#64748b]">{COPY.loading}</div>
      </div>
    );
  }

  if (query.isError || !envelope || !envelope.available) {
    const message = query.isError
      ? query.error instanceof Error
        ? query.error.message
        : COPY.unavailableTitle
      : envelope && !envelope.available
        ? envelope.message
        : COPY.unavailableTitle;
    return (
      <div className="space-y-3.5">
        <div>
          <div className="mb-1 text-[10.5px] font-bold tracking-[1.4px] text-[#4f46e5] uppercase">
            {COPY.eyebrow}
          </div>
          <h1 className={headingClass}>{COPY.title}</h1>
        </div>
        <Panel className="p-6">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#fef3f2] text-[#b42318]">
              <AlertTriangle className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-bold text-[#0f172a]">{COPY.unavailableTitle}</h2>
              <p className="mt-1 text-[12.5px] text-[#475569]">{message}</p>
              <button
                type="button"
                onClick={() => {
                  setSavedEnvelope(null);
                  void query.refetch();
                }}
                className={cn(buttonClass.base, buttonClass.default, "mt-3")}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {COPY.retry}
              </button>
            </div>
          </div>
        </Panel>
      </div>
    );
  }

  if (!activeWorkflow) return null;
  const readOnly = !activeWorkflow.editable;
  const yamlText = renderWorkflowYaml(activeWorkflow, steps);
  const selectedConditions = selectedStep ? gateConditionsForStep(selectedStep) : [];
  const stepErrors = selectedStep
    ? validation.errors.filter((issue) => issue.status_key === selectedStep.status_key)
    : [];
  const statusOptions = steps.map((step) => step.status_key).filter(Boolean);
  const sourceLabel =
    activeWorkflow.source === "demo"
      ? COPY.sourceDemo
      : activeWorkflow.source === "workflow_api"
        ? COPY.sourceApi
        : COPY.sourceState;

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="mb-1 text-[10.5px] font-bold tracking-[1.4px] text-[#4f46e5] uppercase">
            {COPY.eyebrow}
          </div>
          <h1 className={headingClass}>{COPY.title}</h1>
          <p className={cn("mt-1 max-w-[760px]", subTextClass)}>{COPY.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TonePill tone={readOnly ? "gray" : "green"} dot={!readOnly}>
            {readOnly ? (
              <span className="inline-flex items-center gap-1">
                <Lock className="size-3" aria-hidden="true" />
                {COPY.readonlyBadge}
              </span>
            ) : (
              COPY.editableBadge
            )}
          </TonePill>
          <button
            type="button"
            onClick={() => {
              setSavedEnvelope(null);
              void query.refetch();
            }}
            className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {COPY.retry}
          </button>
        </div>
      </div>

      {readOnly && activeWorkflow.read_only_reason ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 text-[12px] text-[#475569]"
        >
          <Lock className="mt-0.5 size-3.5 shrink-0 text-[#64748b]" aria-hidden="true" />
          <span>{COPY.readonlyReason(activeWorkflow.read_only_reason)}</span>
        </div>
      ) : null}

      <Panel className="flex flex-col gap-2.5 px-4 py-3 min-[1180px]:flex-row min-[1180px]:items-center min-[1180px]:justify-between">
        <div>
          <div className="text-[10.5px] font-semibold tracking-[1px] text-[#94a3b8] uppercase">
            {COPY.tabsLabel}
          </div>
          <div className="mt-1.5 flex flex-row flex-wrap gap-1" role="tablist" aria-label={COPY.tabsLabel}>
            {workflows.map((workflow) => {
              const active = workflow.id === activeWorkflow.id;
              return (
                <button
                  key={workflow.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => switchWorkflow(workflow.id)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                    active
                      ? "border-[#c7d2fe] bg-[#eef2ff] text-[#3730a3]"
                      : "border-[#e2e8f0] bg-white text-[#475569] hover:bg-[#f8fafc]",
                  )}
                >
                  {workflow.name}
                  <span className="font-mono text-[10px] text-[#94a3b8]">{workflow.version}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#64748b]">
          <span>
            {COPY.boundProject}{" "}
            <b className="font-semibold text-[#0f172a]">{activeWorkflow.project || "—"}</b>
          </span>
          <TonePill tone="green">{COPY.enabled}</TonePill>
          <TonePill tone="gray" dot={false}>
            {sourceLabel}
          </TonePill>
          {dirty ? (
            <TonePill tone="amber" dot={false}>
              {COPY.dirtyBadge}
            </TonePill>
          ) : null}
        </div>
      </Panel>
      {tabNotice ? (
        <div
          role="status"
          className="rounded-lg border border-[#f7c77a] bg-[#fffaeb] px-3 py-2 text-[12px] text-[#b54708]"
        >
          {tabNotice}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 min-[1180px]:grid-cols-4">
        <KpiCard
          label={COPY.kpiStations}
          value={String(kpis.stations)}
          unit={COPY.kpiStationsUnit}
          hint={COPY.kpiStationsHint(kpis.stations)}
        />
        <KpiCard
          label={COPY.kpiGates}
          value={String(kpis.gates)}
          unit={COPY.kpiGatesUnit}
          hint={COPY.kpiGatesHint(kpis.gates)}
        />
        <KpiCard
          label={COPY.kpiAutoHandoff}
          value={String(kpis.autoHandoff)}
          unit={COPY.kpiAutoHandoffUnit}
          hint={COPY.kpiAutoHandoffHint(kpis.manualHandoff)}
        />
        <KpiCard
          label={COPY.kpiRefs}
          value={kpis.referenceOk ? COPY.kpiRefsPass : COPY.kpiRefsFail(kpis.referenceIssues)}
          hint={COPY.kpiRefsHint(kpis.referenceChecked)}
          tone={kpis.referenceOk ? "green" : "red"}
        />
      </div>

      <div className="grid gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_minmax(360px,420px)]">
        <Panel className="min-w-0 overflow-hidden">
          <PanelHeader
            title={
              <span className="flex items-center gap-2">
                {COPY.stepsTitle}
                <TonePill tone="indigo" dot={false}>
                  {COPY.stepsBadge(kpis.stations, kpis.gates)}
                </TonePill>
              </span>
            }
            subtitle={COPY.stepsSub}
          />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[#eef2f7] text-[10.5px] font-semibold tracking-[0.4px] text-[#64748b] uppercase">
                  <th className="w-[38px] px-3 py-2">{COPY.columns.index}</th>
                  <th className="px-3 py-2">{COPY.columns.station}</th>
                  <th className="px-3 py-2">{COPY.columns.flow}</th>
                  <th className="px-3 py-2">{COPY.columns.handler}</th>
                  <th className="px-3 py-2">{COPY.columns.gateCount}</th>
                  <th className="px-3 py-2">{COPY.columns.back}</th>
                </tr>
              </thead>
              <tbody>
                {steps.map((step, index) => {
                  const selected = step.status_key === selectedStep?.status_key;
                  const rowChanged = changed.has(step.status_key);
                  const gateCount = gateConditionsForStep(step).length;
                  const manual = step.handler_type === "member";
                  return (
                    <tr
                      key={step.status_key || `step-${index}`}
                      tabIndex={0}
                      aria-selected={selected}
                      onClick={() => setSelectedKey(step.status_key)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedKey(step.status_key);
                        }
                      }}
                      className={cn(
                        "cursor-pointer border-b border-[#eef2f7] align-middle transition-colors duration-150 last:border-b-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                        selected ? "bg-[#eef2ff]" : "hover:bg-[#f8fafc]",
                      )}
                    >
                      <td className="px-3 py-2.5 font-mono text-[11px] text-[#94a3b8]">
                        {String(index + 1).padStart(2, "0")}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12.5px] font-semibold text-[#0f172a]">
                            {step.name || step.status_key}
                          </span>
                          {rowChanged ? (
                            <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10px] font-semibold text-[#b54708]">
                              {COPY.dirtyBadge}
                            </span>
                          ) : null}
                          {manual ? (
                            <TonePill tone="amber" dot={false} className="text-[10px]">
                              {COPY.handlerManual}
                            </TonePill>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-[#64748b]">
                          <span className="rounded border border-[#e2e8f0] bg-[#f8fafc] px-1 font-mono text-[10px]">
                            {COPY.gateLabel(index + 1)}
                          </span>
                          {step.name ? `${step.name}${COPY.gateSuffix}` : COPY.handlerNone}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <MonoTag>{step.status_key}</MonoTag>
                          <span aria-hidden="true" className="text-[11px] text-[#94a3b8]">
                            {"→"}
                          </span>
                          <MonoTag>{step.next_status_key || COPY.fieldNone}</MonoTag>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <HandlerCell step={step} />
                      </td>
                      <td className="px-3 py-2.5 text-[12px] font-semibold text-[#0f172a]">
                        {gateCount}
                        <span className="ml-0.5 text-[10.5px] font-normal text-[#64748b]">{"项"}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        {step.back_status_key ? (
                          <span className="font-mono text-[10.5px] text-[#475569]">
                            {`${step.status_key} → ${step.back_status_key}`}
                          </span>
                        ) : (
                          <span className="text-[11px] text-[#94a3b8]">{COPY.backNone}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eef2f7] px-4 py-2.5 text-[11.5px] text-[#64748b]">
            <span>{COPY.stepsFoot}</span>
            {dirty ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={discard}
                  className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
                >
                  {COPY.discard}
                </button>
                <button
                  type="button"
                  disabled={!editable}
                  onClick={() => {
                    setDialogError(null);
                    setDialogOpen(true);
                  }}
                  className={cn(buttonClass.base, buttonClass.small, buttonClass.primary)}
                >
                  <Save className="size-3.5" aria-hidden="true" />
                  {COPY.save}
                </button>
              </div>
            ) : null}
          </div>
        </Panel>

        <Panel className="min-w-0 overflow-hidden">
          {selectedStep ? (
            <>
              <div className="border-b border-[#eef2f7] px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-[14px] font-bold text-[#0f172a]">
                    {COPY.inspectorTitle(selectedIndex + 1, selectedStep.name || selectedStep.status_key)}
                  </h2>
                  {changed.has(selectedStep.status_key) ? (
                    <TonePill tone="amber" dot={false}>
                      {COPY.dirtyBadge}
                    </TonePill>
                  ) : null}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#64748b]">
                  <MonoTag>{selectedStep.status_key}</MonoTag>
                  <span aria-hidden="true" className="text-[#94a3b8]">
                    {"→"}
                  </span>
                  <MonoTag>{selectedStep.next_status_key || COPY.fieldNone}</MonoTag>
                  <span>{`· ${activeWorkflow.version}`}</span>
                </div>
              </div>
              <div className="flex gap-1 border-b border-[#eef2f7] px-3 pt-2" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "props"}
                  onClick={() => setTab("props")}
                  className={cn(
                    "rounded-t-md px-2.5 py-1.5 text-[12px] font-semibold",
                    tab === "props"
                      ? "border-b-2 border-[#4f46e5] text-[#3730a3]"
                      : "text-[#64748b] hover:text-[#0f172a]",
                  )}
                >
                  {COPY.tabProps}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "yaml"}
                  onClick={() => setTab("yaml")}
                  className={cn(
                    "rounded-t-md px-2.5 py-1.5 text-[12px] font-semibold",
                    tab === "yaml"
                      ? "border-b-2 border-[#4f46e5] text-[#3730a3]"
                      : "text-[#64748b] hover:text-[#0f172a]",
                  )}
                >
                  {COPY.tabYaml}
                </button>
              </div>
              <div className="max-h-[620px] space-y-3 overflow-y-auto px-4 py-3">
                {stepErrors.length > 0 ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
                  >
                    {stepErrors.map((issue) => (
                      <div key={`${issue.status_key}:${issue.field}:${issue.message}`}>{issue.message}</div>
                    ))}
                  </div>
                ) : null}
                {tab === "props" ? (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-[#475569]" htmlFor="wf-step-name">
                        {COPY.fieldName}
                      </label>
                      <input
                        id="wf-step-name"
                        value={selectedStep.name}
                        disabled={!canEditFields}
                        onChange={(event) =>
                          updateStep(selectedStep.status_key, { name: event.target.value })
                        }
                        className={inputClass}
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-[120px_minmax(0,1fr)]">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-[#475569]" htmlFor="wf-handler-type">
                          {COPY.fieldHandlerType}
                        </label>
                        <select
                          id="wf-handler-type"
                          value={selectedStep.handler_type}
                          disabled={!canEditFields}
                          onChange={(event) =>
                            updateStep(selectedStep.status_key, {
                              handler_type: event.target.value as WorkflowHandlerType,
                            })
                          }
                          className={selectClass}
                        >
                          {HANDLER_TYPES.map((type) => (
                            <option key={type} value={type}>
                              {WORKFLOW_HANDLER_LABEL[type]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-[#475569]" htmlFor="wf-handler-id">
                          {COPY.fieldHandlerId}
                        </label>
                        <input
                          id="wf-handler-id"
                          value={selectedStep.handler_id}
                          disabled={!canEditFields || selectedStep.handler_type === "none"}
                          placeholder={COPY.fieldHandlerIdPlaceholder}
                          onChange={(event) =>
                            updateStep(selectedStep.status_key, { handler_id: event.target.value })
                          }
                          className={cn(inputClass, "font-mono")}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-[#475569]" htmlFor="wf-instructions">
                        {COPY.fieldInstructions}
                        <span className="ml-1 font-normal text-[#94a3b8]">{`· ${COPY.fieldInstructionsHint}`}</span>
                      </label>
                      <textarea
                        id="wf-instructions"
                        value={selectedStep.instructions}
                        disabled={!canEditFields}
                        placeholder={COPY.fieldInstructionsPlaceholder}
                        onChange={(event) =>
                          updateStep(selectedStep.status_key, { instructions: event.target.value })
                        }
                        className={textareaClass}
                      />
                    </div>
                    <div>
                      <div className="mb-1 text-[11px] font-semibold text-[#475569]">{COPY.fieldFlow}</div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[10px] text-[#64748b]" htmlFor="wf-next-status">
                            {COPY.fieldPassTo}
                          </label>
                          <select
                            id="wf-next-status"
                            value={selectedStep.next_status_key}
                            disabled={!canEditFields}
                            onChange={(event) =>
                              updateStep(selectedStep.status_key, {
                                next_status_key: event.target.value,
                              })
                            }
                            className={selectClass}
                          >
                            <option value="">{COPY.fieldNone}</option>
                            {statusOptions.map((key) => (
                              <option key={key} value={key}>
                                {key}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-[10px] text-[#64748b]" htmlFor="wf-back-status">
                            {COPY.fieldBackTo}
                          </label>
                          <select
                            id="wf-back-status"
                            value={selectedStep.back_status_key}
                            disabled={!canEditFields}
                            onChange={(event) =>
                              updateStep(selectedStep.status_key, {
                                back_status_key: event.target.value,
                              })
                            }
                            className={selectClass}
                          >
                            <option value="">{COPY.fieldNone}</option>
                            {statusOptions.map((key) => (
                              <option key={key} value={key}>
                                {key}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                    <div>
                      <div className="mb-1 text-[11px] font-semibold text-[#475569]">{COPY.fieldFlags}</div>
                      <div className="flex flex-wrap gap-3 text-[11.5px] text-[#334155]">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={selectedStep.confirm_before_advance}
                            disabled={!canEditFields}
                            onChange={(event) =>
                              updateStep(selectedStep.status_key, {
                                confirm_before_advance: event.target.checked,
                              })
                            }
                          />
                          {COPY.fieldConfirmBefore}
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={selectedStep.skippable}
                            disabled={!canEditFields}
                            onChange={(event) =>
                              updateStep(selectedStep.status_key, { skippable: event.target.checked })
                            }
                          />
                          {COPY.fieldSkippable}
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={selectedStep.manual_gate}
                            disabled={!canEditFields}
                            onChange={(event) =>
                              updateStep(selectedStep.status_key, { manual_gate: event.target.checked })
                            }
                          />
                          {COPY.fieldManualGate}
                        </label>
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11.5px] font-semibold text-[#0f172a]">
                          {COPY.fieldGateConditions}
                        </span>
                        <span className="text-[10.5px] text-[#64748b]">
                          {COPY.fieldGateHint(selectedConditions.length)}
                        </span>
                      </div>
                      {selectedConditions.length === 0 ? (
                        <div className="mt-1.5 text-[11.5px] text-[#64748b]">{COPY.fieldNoEvidence}</div>
                      ) : (
                        <ul className="mt-1.5 space-y-1.5">
                          {selectedConditions.map((condition) => (
                            <li key={condition.id} className="flex items-start gap-1.5 text-[11.5px] text-[#334155]">
                              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-[#16a34a]" aria-hidden="true" />
                              <span>
                                <span className="font-semibold">{condition.label}</span>
                                <span className="ml-1 font-mono text-[10.5px] text-[#64748b]">
                                  {`${condition.id} · ${condition.detail}`}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[#475569]">
                          {COPY.fieldRequiredEvidence}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[10.5px] text-[#94a3b8]">
                          <Lock className="size-3" aria-hidden="true" />
                          {COPY.fieldEvidenceReadonly}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {selectedStep.evidence_required.length === 0 ? (
                          <span className="text-[11.5px] text-[#64748b]">{COPY.fieldNoEvidence}</span>
                        ) : (
                          selectedStep.evidence_required.map((item) => (
                            <TonePill key={item} tone={item === "review" ? "purple" : item === "gate" ? "amber" : "green"} dot={false}>
                              {`${item} @v1`}
                            </TonePill>
                          ))
                        )}
                      </div>
                      {selectedStep.evidence_format ? (
                        <p className="mt-2 text-[11px] leading-4 text-[#64748b]">
                          <span className="font-semibold text-[#475569]">{`${COPY.fieldEvidenceFormat}：`}</span>
                          {selectedStep.evidence_format}
                        </p>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <>
                    <pre className="max-h-[440px] overflow-auto rounded-lg border border-[#eef2f7] bg-[#0f172a] p-3 font-mono text-[11px] leading-5 text-[#e2e8f0]">
                      {yamlText}
                    </pre>
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof navigator !== "undefined" && navigator.clipboard) {
                          void navigator.clipboard.writeText(yamlText);
                        }
                        setCopied(true);
                      }}
                      className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
                    >
                      <Copy className="size-3.5" aria-hidden="true" />
                      {copied ? COPY.copied : COPY.copyYaml}
                    </button>
                  </>
                )}
              </div>
              <div className="border-t border-[#eef2f7] px-4 py-3">
                {saveMessage ? (
                  <div
                    role="status"
                    className="mb-2 flex items-start gap-1.5 rounded-lg border border-[#abefc6] bg-[#ecfdf3] px-2.5 py-2 text-[11.5px] text-[#067647]"
                  >
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{saveMessage}</span>
                  </div>
                ) : null}
                {saveError ? (
                  <div
                    role="alert"
                    className="mb-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
                  >
                    {saveError}
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#64748b]">{COPY.statusHint}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={discard}
                      disabled={!dirty || saving}
                      className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
                    >
                      {COPY.discard}
                    </button>
                    <button
                      type="button"
                      disabled={!dirty || !editable}
                      onClick={() => {
                        setDialogError(null);
                        setDialogOpen(true);
                      }}
                      className={cn(buttonClass.base, buttonClass.small, buttonClass.primary)}
                    >
                      <Save className="size-3.5" aria-hidden="true" />
                      {saving ? COPY.saving : COPY.save}
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="grid min-h-[240px] place-items-center p-6 text-center">
              <div>
                <SlidersHorizontal className="mx-auto size-6 text-[#94a3b8]" aria-hidden="true" />
                <div className="mt-2 text-[13px] font-semibold text-[#0f172a]">
                  {COPY.inspectorEmptyTitle}
                </div>
                <p className="mt-1 text-[11.5px] text-[#64748b]">{COPY.inspectorEmptyHint}</p>
              </div>
            </div>
          )}
        </Panel>
      </div>

      {!validation.ok && !readOnly ? (
        <div
          role="alert"
          className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[12px] text-[#b42318]"
        >
          <div className="font-semibold">{COPY.validationFail(validation.errors.length)}</div>
          <ul className="mt-1 space-y-0.5">
            {validation.errors.map((issue) => (
              <li key={`${issue.status_key}:${issue.field}:${issue.message}`}>
                {issue.status_key ? `[${issue.status_key}] ` : ""}
                {issue.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {dialogOpen ? (
        <DiffConfirmDialog
          title={COPY.diffTitle}
          subtitle={COPY.diffSub(diffs.length)}
          items={diffs.map((item) => ({
            key: `${item.status_key}:${item.field}`,
            scope: item.status_key,
            label: item.label,
            before: item.before,
            after: item.after,
          }))}
          beforeLabel={COPY.diffBefore}
          afterLabel={COPY.diffAfter}
          confirmLabel={saving ? COPY.saving : COPY.diffConfirm}
          cancelLabel={COPY.diffCancel}
          confirming={saving}
          error={dialogError}
          onConfirm={() => void confirmSave()}
          onCancel={() => {
            if (!saving) setDialogOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
