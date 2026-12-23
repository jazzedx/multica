"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { fetchGateMetrics, recordReturnReason, requestGatePrecheck } from "./api";
import { P3_COPY } from "./copy";
import {
  canSignOffFromPrecheck,
  degradedStatus,
  gateTitleOf,
  precheckClarificationSpec,
  precheckConclusionLabel,
  type AIStatusView,
  type GateMetricsReportView,
  type GatePrecheckItemView,
  type GatePrecheckReportView,
} from "./model";

export interface GatePrecheckPanelProps {
  issueId: string;
  gateId: string;
  requirementType?: "标准" | "轻量";
  requirementId?: string;
  architectureChanged?: boolean;
  disputed?: string[];
  risks?: string[];
  onApplyDescription?: (description: string) => Promise<void> | void;
  onLocate?: (item: GatePrecheckItemView) => void;
  clarificationValues?: Readonly<Record<string, string>>;
  onClarifyApplied?: (field: string, value: string, description: string) => void;
}

function statusLabel(status: GatePrecheckItemView["status"]): string {
  switch (status) {
    case "missing":
      return P3_COPY.precheckStatusMissing;
    case "risk":
      return P3_COPY.precheckStatusRisk;
    case "disputed":
      return P3_COPY.precheckStatusDisputed;
    default:
      return P3_COPY.precheckStatusPass;
  }
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * MULT-150 P3 gate DoR precheck and sign-off exception card. The card shows
 * only passing statistics plus the exception items (missing/risk/disputed),
 * supports one-click clarification that refreshes the checklist, records
 * structured return reasons, and shows gate metrics. It never approves a gate
 * and shows no conclusion when the AI precheck is degraded.
 */
export function GatePrecheckPanel({
  issueId,
  gateId,
  requirementType,
  requirementId,
  architectureChanged,
  disputed,
  risks,
  onApplyDescription,
  onLocate,
  clarificationValues,
  onClarifyApplied,
}: GatePrecheckPanelProps) {
  const [status, setStatus] = useState<AIStatusView | null>(null);
  const [report, setReport] = useState<GatePrecheckReportView | null>(null);
  const [metrics, setMetrics] = useState<GateMetricsReportView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [clarifyingItem, setClarifyingItem] = useState<string | null>(null);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [returnNote, setReturnNote] = useState("");
  const [returning, setReturning] = useState(false);

  const refreshMetrics = useCallback(async () => {
    try {
      const result = await fetchGateMetrics(issueId);
      setMetrics(result.metrics);
    } catch {
      setMetrics(null);
    }
  }, [issueId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await requestGatePrecheck({
        issueId,
        gateId,
        ...(architectureChanged ? { architectureChanged: true } : {}),
        ...(disputed?.length ? { disputed } : {}),
        ...(risks?.length ? { risks } : {}),
      });
      setStatus(result.status);
      setReport(result.report);
      if (result.clarificationProblems.length > 0) {
        setError(result.clarificationProblems.join("；"));
      }
    } catch {
      setStatus(degradedStatus(P3_COPY.precheckDegradedHint));
      setReport(null);
      setError(null);
    } finally {
      setLoading(false);
    }
  }, [architectureChanged, disputed, gateId, issueId, risks]);

  useEffect(() => {
    void load();
    void refreshMetrics();
  }, [load, refreshMetrics]);

  const clarify = async (item: GatePrecheckItemView) => {
    const spec = precheckClarificationSpec(item, gateId);
    if (!spec) {
      onLocate?.(item);
      return;
    }
    const prefilled = spec.prefillFrom ? clarificationValues?.[spec.prefillFrom] ?? "" : "";
    const value = (answers[item.id] ?? prefilled).trim();
    if (!value) {
      setError(`请填写「${item.checklist}」的补充内容后再澄清`);
      inputRefs.current[item.id]?.focus();
      return;
    }
    setClarifyingItem(item.id);
    setError(null);
    setNotice(null);
    try {
      const result = await requestGatePrecheck({
        issueId,
        gateId,
        ...(architectureChanged ? { architectureChanged: true } : {}),
        ...(disputed?.length ? { disputed } : {}),
        ...(risks?.length ? { risks } : {}),
        clarification: { field: spec.field, value },
      });
      setStatus(result.status);
      setReport(result.report);
      if (result.clarificationProblems.length > 0) {
        setError(result.clarificationProblems.join("；"));
        return;
      }
      setAnswers((current) => ({ ...current, [item.id]: "" }));
      if (result.description && onApplyDescription) {
        try {
          await onApplyDescription(result.description);
          setNotice(P3_COPY.precheckClarifyAction);
        } catch {
          setError(P3_COPY.precheckSaveFailed);
        }
      }
      if (result.description) {
        onClarifyApplied?.(spec.field, value, result.description);
      }
      await refreshMetrics();
    } catch {
      setError(P3_COPY.precheckActionFailed);
    } finally {
      setClarifyingItem(null);
    }
  };

  const submitReturn = async () => {
    const note = returnNote.trim();
    if (!note) return;
    setReturning(true);
    setError(null);
    setNotice(null);
    try {
      const result = await recordReturnReason({
        issueId,
        ...(requirementId ? { requirementId } : {}),
        gateId,
        note,
      });
      setReturnNote("");
      if (result.record) {
        setNotice(P3_COPY.precheckReturnDone(result.record.categories));
      }
      await load();
      await refreshMetrics();
    } catch {
      setError(P3_COPY.precheckActionFailed);
    } finally {
      setReturning(false);
    }
  };

  const degraded = status?.degraded === true || report?.degraded === true;
  const hasMetrics = metrics !== null && metrics.totalApprovals + metrics.totalReturns > 0;
  const categorySummary = metrics
    ? Object.entries(metrics.categoryCounts)
        .map(([category, count]) => `${category}×${count}`)
        .join("、")
    : "";

  return (
    <section
      aria-label={P3_COPY.precheckTitle}
      data-gate-precheck-panel
      data-gate-id={gateId}
      data-requirement-type={requirementType ?? ""}
      className="grid gap-2 rounded-xl border bg-card p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-label font-semibold">
            {`${P3_COPY.precheckTitle}${" · "}${gateTitleOf(gateId)}`}
          </h4>
          {report ? (
            <p className="mt-0.5 text-caption text-muted-foreground">
              {P3_COPY.precheckPassed(report.passed)}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {report ? (
            <Badge variant={report.conclusion === "pass" ? "secondary" : "outline"}>
              {precheckConclusionLabel(report)}
            </Badge>
          ) : null}
          {degraded ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                void load();
                void refreshMetrics();
              }}
              disabled={loading}
            >
              {loading ? P3_COPY.precheckRefreshing : P3_COPY.precheckRefresh}
            </Button>
          )}
        </div>
      </div>

      {degraded ? (
        <div
          role="status"
          data-precheck-degraded
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/5 px-2.5 py-2 text-caption"
        >
          <p className="min-w-0">
            <span className="font-medium text-foreground">{P3_COPY.precheckDegradedTitle}</span>
            <span className="ml-1.5 text-muted-foreground">{P3_COPY.precheckDegradedHint}</span>
            {gateId === "gate_2" ? (
              <span className="ml-1.5 text-muted-foreground">{P3_COPY.precheckDegradedManualHint}</span>
            ) : null}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loading}
            onClick={() => {
              void load();
              void refreshMetrics();
            }}
          >
            {loading ? P3_COPY.precheckRefreshing : P3_COPY.precheckRetry}
          </Button>
        </div>
      ) : null}

      {report && status?.available ? (
        <>
          {report.signoffItems.length > 0 ? (
            <section aria-label={P3_COPY.precheckSignoffTitle} className="grid gap-1.5">
              <h5 className="text-caption font-semibold text-foreground">{P3_COPY.precheckSignoffTitle}</h5>
              {report.signoffItems.map((item) => {
                const spec = precheckClarificationSpec(item, gateId);
                const prefilled = spec?.prefillFrom
                  ? clarificationValues?.[spec.prefillFrom] ?? ""
                  : "";
                const value = answers[item.id] ?? prefilled;
                return (
                  <div
                    key={item.id}
                    data-gate-precheck-item={item.key}
                    className="grid gap-1 rounded-lg border bg-background p-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{statusLabel(item.status)}</Badge>
                      <span className="text-caption font-medium text-foreground">{item.checklist}</span>
                      {onLocate ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-gate-precheck-locate={item.key}
                          onClick={() => onLocate(item)}
                        >
                          {P3_COPY.precheckLocateAction}
                        </Button>
                      ) : null}
                    </div>
                    {item.detail ? (
                      <p className="text-caption text-muted-foreground">{item.detail}</p>
                    ) : null}
                    {item.evidence.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 text-caption text-muted-foreground">
                        <span>{P3_COPY.precheckEvidenceTitle}</span>
                        {item.evidence.map((evidence) => (
                          <span key={`${item.id}:${evidence.link}`} className="rounded bg-muted px-1.5 py-0.5 font-mono">
                            {evidence.link}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {spec ? (
                      <div className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_auto]">
                        <input
                          ref={(element) => {
                            inputRefs.current[item.id] = element;
                          }}
                          aria-label={item.checklist}
                          value={value}
                          onChange={(event) =>
                            setAnswers((current) => ({ ...current, [item.id]: event.target.value }))
                          }
                          placeholder={spec.placeholder || P3_COPY.precheckClarifyPlaceholder}
                          className="min-w-0 rounded-md border bg-background px-2 py-1 text-caption focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={clarifyingItem === item.id}
                          onClick={() => void clarify(item)}
                        >
                          {clarifyingItem === item.id
                            ? P3_COPY.precheckClarifying
                            : P3_COPY.precheckClarifyAction}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </section>
          ) : null}

          <p
            role="status"
            className={
              canSignOffFromPrecheck(report)
                ? "rounded-lg border border-success/40 bg-success/5 p-2 text-caption"
                : "rounded-lg border border-warning/40 bg-warning/5 p-2 text-caption"
            }
          >
            {canSignOffFromPrecheck(report) ? P3_COPY.precheckCanSignoff : P3_COPY.precheckBlocked}
          </p>

          <section aria-label={P3_COPY.precheckReturnReasonLabel} className="grid gap-1">
            <label className="grid gap-1 text-caption">
              <span className="font-medium text-muted-foreground">{P3_COPY.precheckReturnReasonLabel}</span>
              <Textarea
                value={returnNote}
                onChange={(event) => setReturnNote(event.target.value)}
                placeholder={P3_COPY.precheckReturnReasonPlaceholder}
                rows={2}
              />
            </label>
            <div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={returning || !returnNote.trim()}
                onClick={() => void submitReturn()}
              >
                {returning ? P3_COPY.precheckReturning : P3_COPY.precheckReturnAction}
              </Button>
            </div>
          </section>
        </>
      ) : null}

      {error ? (
        <p role="status" className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-caption">
          {error}
        </p>
      ) : null}

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/30 p-2 text-caption">
          {notice}
        </p>
      ) : null}

      {hasMetrics && metrics ? (
        <section aria-label={P3_COPY.precheckMetricsTitle} className="grid gap-1 rounded-lg border bg-background p-2.5">
          <h5 className="text-label font-semibold">{P3_COPY.precheckMetricsTitle}</h5>
          <p className="text-caption text-muted-foreground">
            {P3_COPY.precheckMetricsSummary(
              metrics.totalApprovals,
              metrics.totalReturns,
              percent(metrics.overallReturnRate),
            )}
          </p>
          {categorySummary ? (
            <p className="text-caption text-muted-foreground">{P3_COPY.precheckCategories(categorySummary)}</p>
          ) : null}
          <ul className="grid gap-1 text-caption">
            {metrics.gates.map((gate) => (
              <li key={gate.gateId} className="flex flex-wrap gap-2">
                <span className="font-medium text-foreground">{gateTitleOf(gate.gateId)}</span>
                <span className="text-muted-foreground">{P3_COPY.precheckReturnRate(percent(gate.returnRate))}</span>
                {gate.hasDuration ? (
                  <span className="text-muted-foreground">
                    {P3_COPY.precheckDuration(gate.averageDurationSeconds)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p data-precheck-metrics-empty className="text-caption text-muted-foreground">
          {P3_COPY.precheckMetricsEmpty}
        </p>
      )}
    </section>
  );
}
