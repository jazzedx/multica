"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { fetchGateMetrics, recordReturnReason, requestGatePrecheck } from "./api";
import { P3_COPY } from "./copy";
import {
  canSignOffFromPrecheck,
  degradedStatus,
  gateTitleOf,
  precheckClarificationField,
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
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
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
}: GatePrecheckPanelProps) {
  const [status, setStatus] = useState<AIStatusView | null>(null);
  const [report, setReport] = useState<GatePrecheckReportView | null>(null);
  const [metrics, setMetrics] = useState<GateMetricsReportView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [clarifyingItem, setClarifyingItem] = useState<string | null>(null);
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
    } catch (caught) {
      setStatus({
        ...degradedStatus(P3_COPY.errorPrefix + errorMessage(caught)),
      });
      setReport(null);
      setError(P3_COPY.errorPrefix + errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [architectureChanged, disputed, gateId, issueId, risks]);

  useEffect(() => {
    void load();
    void refreshMetrics();
  }, [load, refreshMetrics]);

  const clarify = async (item: GatePrecheckItemView) => {
    const value = (answers[item.id] ?? "").trim();
    if (!value) return;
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
        clarification: { field: precheckClarificationField(item), value },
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
        } catch (caught) {
          setError(P3_COPY.precheckSaveFailed(errorMessage(caught)));
        }
      }
      await refreshMetrics();
    } catch (caught) {
      setError(P3_COPY.errorPrefix + errorMessage(caught));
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
    } catch (caught) {
      setError(P3_COPY.errorPrefix + errorMessage(caught));
    } finally {
      setReturning(false);
    }
  };

  const degraded = status?.degraded === true || report?.degraded === true;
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
        </div>
      </div>

      {degraded ? (
        <div
          role="status"
          data-precheck-degraded
          className="grid gap-1 rounded-lg border border-warning/40 bg-warning/5 p-2.5 text-caption"
        >
          <p className="font-medium text-foreground">{P3_COPY.precheckDegradedTitle}</p>
          <p className="text-muted-foreground">{status?.reason || report?.reason || P3_COPY.precheckDegradedHint}</p>
          <p className="text-muted-foreground">{P3_COPY.precheckDegradedHint}</p>
        </div>
      ) : null}

      {report && status?.available ? (
        <>
          {report.signoffItems.length === 0 ? (
            <p className="rounded-lg border bg-muted/30 p-2 text-caption text-muted-foreground">
              {P3_COPY.precheckSignoffEmpty}
            </p>
          ) : (
            <section aria-label={P3_COPY.precheckSignoffTitle} className="grid gap-1.5">
              <h5 className="text-caption font-semibold text-foreground">{P3_COPY.precheckSignoffTitle}</h5>
              {report.signoffItems.map((item) => (
                <div key={item.id} className="grid gap-1 rounded-lg border bg-background p-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{statusLabel(item.status)}</Badge>
                    <span className="text-caption font-medium text-foreground">{item.checklist}</span>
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
                  <div className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <input
                      aria-label={item.checklist}
                      value={answers[item.id] ?? ""}
                      onChange={(event) =>
                        setAnswers((current) => ({ ...current, [item.id]: event.target.value }))
                      }
                      placeholder={P3_COPY.precheckClarifyPlaceholder}
                      className="min-w-0 rounded-md border bg-background px-2 py-1 text-caption focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={clarifyingItem === item.id || !(answers[item.id] ?? "").trim()}
                      onClick={() => void clarify(item)}
                    >
                      {clarifyingItem === item.id
                        ? P3_COPY.precheckClarifying
                        : P3_COPY.precheckClarifyAction}
                    </Button>
                  </div>
                </div>
              ))}
            </section>
          )}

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

      <section aria-label={P3_COPY.precheckMetricsTitle} className="grid gap-1 rounded-lg border bg-background p-2.5">
        <h5 className="text-label font-semibold">{P3_COPY.precheckMetricsTitle}</h5>
        {metrics && metrics.totalApprovals + metrics.totalReturns > 0 ? (
          <>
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
          </>
        ) : (
          <p className="text-caption text-muted-foreground">{P3_COPY.precheckMetricsEmpty}</p>
        )}
      </section>
    </section>
  );
}
