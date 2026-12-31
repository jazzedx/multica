"use client";

import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "@multica/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronRight } from "@multica/ui/icons";
import { useViewingTimezone } from "@multica/views/common/use-viewing-timezone";
import { useLocale } from "@multica/views/i18n";
import { useRunT } from "./i18n";
import type { Dispatch, Outcome } from "./model";


export function useTimestamp() {
  const locale = useLocale();
  const timeZone = useViewingTimezone();
  const { t } = useRunT();
  return (value: string | number) => {
    if (!value || !Number.isFinite(new Date(value).getTime())) return t(($) => $.unknown);
    return new Date(value).toLocaleString(locale, { timeZone, dateStyle: "short", timeStyle: "short" });
  };
}

export function Fact({ name, value }: { name: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-micro text-muted-foreground">{name}</dt>
      <dd className="whitespace-pre-wrap wrap-anywhere">{value}</dd>
    </div>
  );
}

function Session({ data }: { data: Dispatch | Outcome }) {
  const { t } = useRunT();
  return (
    <>
      <p>
        {t(($) => $.recovery)} · {t(($) => $.resume[data.resume_status])}
        {data.resume_reason && <> · {t(($) => $.resumeReason[data.resume_reason!])}</>}
      </p>
      <dl className="grid grid-cols-2 gap-2 @lg:grid-cols-4">
        {(["resume_requested", "resumed", "resume_rejected", "work_dir_matches"] as const).map((key) => (
          <Fact key={key} name={t(($) => $.session[key])}
            value={data[key] == null ? t(($) => $.unknown) : data[key] ? t(($) => $.yes) : t(($) => $.no)} />
        ))}
      </dl>
    </>
  );
}

function History({ query }: { query: UseQueryResult<Dispatch[]> }) {
  const { t } = useRunT();
  const time = useTimestamp();
  const { data, isPending, error, refetch } = query;
  if (isPending) return <p role="status">{t(($) => $.loading)}</p>;
  if (!data || error) {
    return (
      <div role="status">
        {t(($) => $.failed)}
        <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>{t(($) => $.refreshHistory)}</Button>
      </div>
    );
  }
  return (
    <section className="space-y-2">
      <h4 className="font-medium">{t(($) => $.dispatch)}</h4>
      <p className="text-muted-foreground">{data.length ? t(($) => $.receiptHint) : t(($) => $.noReceipts)}</p>
      {data.map((r) => (
        <article key={r.request_id} className="space-y-2 border-l-2 pl-3">
          <p>
            {t(($) => $.relation[r.purpose])} · {t(($) => $.effect[r.effect_state])} · {time(r.updated_at)}
            {r.blocked_reason && <> · {t(($) => $.blocked[r.blocked_reason!])}</>}
          </p>
          <dl className="grid gap-2 @lg:grid-cols-2">
            {r.source_run_id && <Fact name={t(($) => $.source)} value={r.source_run_id} />}
            {r.requested_run_id && <Fact name={t(($) => $.requestedRun)} value={r.requested_run_id} />}
            {r.requested_session_ref && <Fact name={t(($) => $.sessionRequested)} value={r.requested_session_ref} />}
            {r.actual_session_ref && <Fact name={t(($) => $.sessionActual)} value={r.actual_session_ref} />}
            <Fact name={t(($) => $.actual)} value={r.actual_run_id || t(($) => $.unknown)} />
          </dl>
          <Session data={r} />
        </article>
      ))}
    </section>
  );
}

export function Evidence({ result, history }: {
  result: Outcome | null;
  history?: { query: UseQueryResult<Dispatch[]>; expanded: boolean; onExpand: (open: boolean) => void };
}) {
  const { t } = useRunT();
  const time = useTimestamp();
  const locale = useLocale();
  const diagnostic = result?.diagnostics;
  return (
    <Collapsible open={history && history.expanded && !history.query.isPending} onOpenChange={history?.onExpand}>
      <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" className="group h-auto max-w-full whitespace-normal" />}>
        <ChevronRight className="size-3.5 shrink-0 transition-transform duration-150 ease-ui-out group-aria-expanded:rotate-90 motion-reduce:transition-none" />
        {history?.expanded && history.query.isPending ? t(($) => $.loading) : t(($) => $.history)}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-4 p-2">
          {diagnostic && (
            <section className="space-y-2">
              <h4 className="font-medium">{t(($) => $.diagnostics)}</h4>
              <dl className="grid grid-cols-2 gap-2 @lg:grid-cols-4">
                <Fact name={t(($) => $.diagnostic.step)} value={diagnostic.step ? t(($) => $.step[diagnostic.step!]) : t(($) => $.unknown)} />
                <Fact name={t(($) => $.reportedAt)} value={time(diagnostic.observed_at || diagnostic.at)} />
                {(["component", "version", "operation", "path", "system_error_code", "exit_code", "evidence_source"] as const)
                  .map((field) => diagnostic[field] || diagnostic[field] === 0
                    ? <Fact key={field} name={t(($) => $.diagnostic[field])} value={diagnostic[field]} />
                    : null)}
              </dl>
            </section>
          )}
          {result && <section className="space-y-2"><Session data={result} /></section>}
          {history && <History query={history.query} />}
          <section className="space-y-2">
            <h4 className="font-medium">{t(($) => $.usage)}</h4>
            <dl className="grid grid-cols-2 gap-2 @lg:grid-cols-4">
              {(["model", "reported_model", "turn_id", "usage_basis", "requested_max_output_tokens", "sent_max_output_tokens",
                "effective_max_output_tokens", "limit_source", "context_window_tokens", "last_turn_output_tokens",
                "run_output_tokens", "visible_output_tokens", "reasoning_tokens"] as const).map((key) => {
                const value = result?.[key];
                const display = typeof value === "number"
                  ? value.toLocaleString(locale)
                  : key === "usage_basis" && result?.usage_basis ? t(($) => $.basis[result.usage_basis!]) : value;
                return <Fact key={key} name={t(($) => $.token[key])} value={display || t(($) => $.unknown)} />;
              })}
            </dl>
          </section>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
