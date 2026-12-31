"use client";

import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { onlineManager, useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { workbenchKeys } from "@multica/core/workbench";
import { ApiError } from "@multica/core/api";
import type { AgentTask } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { RefreshCw } from "@multica/ui/icons";
import { toast } from "sonner";
import { DeliveryActions, type Save } from "./editor";
import { Evidence, Fact, useTimestamp } from "./evidence";
import { useRunT } from "./i18n";
import { reviewState, runReason, type Outcome, type Delivery } from "./model";
import { attachmentsOptions, denied, deliveryOptions, dispatchOptions, runKey, saveDelivery, type Scope } from "./queries";

function DeliveryFiles({ scope, refs }: { scope: Scope; refs: string[] }) {
  const { t } = useRunT();
  const files = useQuery(attachmentsOptions(scope));
  if (files.isPending) return <p role="status">{t(($) => $.loading)}</p>;
  const visible = files.data?.filter((file) => refs.includes(file.id));
  if (files.error || visible?.length !== refs.length) return <p role="status">{t(($) => $.unavailableFiles)}</p>;
  return (
    <div className="space-y-1">
      <h4 className="text-muted-foreground">{t(($) => $.file)}</h4>
      <ul className="list-disc pl-4">
        {visible.map((file) => <li key={file.id}>{file.filename}</li>)}
      </ul>
    </div>
  );
}

function OriginalRun({ result }: { result: Outcome }) {
  const { t } = useRunT();
  const [target, setTarget] = useState<HTMLButtonElement | null>(null);
  const id = result.parent_run_id;
  // Resolve a validated UUID only among rows already visible in this dialog.
  const locate = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    setTarget(element.closest("[data-run-timeline]")?.querySelector<HTMLButtonElement>(`[data-run-anchor="${id}"]`) ?? null);
  }, [id]);
  return (
    <div ref={locate}>
      {t(($) => $.relation[result.relation_kind])} · {target ? (
        <Button type="button" size="xs" variant="link" title={id} onClick={() => {
          target.scrollIntoView({ block: "nearest" });
          target.focus({ preventScroll: true });
        }}>
          {t(($) => $.showOriginal)} · {id.slice(0, 8)}
        </Button>
      ) : id}
    </div>
  );
}

type SummaryProps = { task: AgentTask; result: Outcome | null; scope: Scope; data: Delivery };

function DeliverySummary({ task, result, scope, data }: SummaryProps) {
  const { t } = useRunT();
  const time = useTimestamp();
  const { receipt, acceptance } = reviewState(data);
  const delivery = data.delivery;
  const stage = data.pending_check;
  const cause = runReason(task, result);
  const issue = cause === "active" || cause === "normal" || cause === "unreported" ? null : cause;
  const unreported = t(($) => $.unknown);
  return (
    <>
      <dl className="grid grid-cols-3 gap-2 rounded-md bg-muted/50 p-2">
        <Fact name={t(($) => $.run)} value={t(($) => $.status[task.status], { defaultValue: unreported })} />
        <Fact name={t(($) => $.material)}
          value={data.scope_changed ? t(($) => $.updateRequired) : delivery ? t(($) => $.check[receipt?.decision ?? "pending"]) : t(($) => $.noDelivery)} />
        <Fact name={t(($) => $.accept)}
          value={stage ? t(($) => $.proof[stage]) : receipt?.decision === "received" ? t(($) => $.acceptance[acceptance]) : t(($) => $.awaiting)} />
      </dl>
      {data.scope_changed && <p role="status" className="font-medium">{t(($) => $.scopeChanged)}</p>}
      {issue && (
        <div className="border-l-2 border-brand pl-3">
          <p className="font-medium">{t(($) => $.reason[issue])}</p>
          <p>{t(($) => $.action[issue])}</p>
        </div>
      )}
      <div className="grid gap-3 @2xl:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="min-w-0 space-y-3">
          {delivery && (
            <>
              <p className="font-medium">
                {t(($) => $.delivery)} · {t(($) => $.version, { revision: data.revision })} · {time(delivery.created_at)}
              </p>
              <dl className="grid gap-2 @lg:grid-cols-2">
                <Fact name={t(($) => $.next)} value={delivery.next_action || unreported} />
                <Fact name={t(($) => $.fields.handoff_owner)} value={delivery.handoff_owner || unreported} />
                <Fact name={t(($) => $.delivered)} value={delivery.delivered_scope || unreported} />
                <Fact name={t(($) => $.fields.remaining_scope)} value={delivery.remaining_scope || unreported} />
                {delivery.blocking_reason && <Fact name={t(($) => $.fields.blocking_reason)} value={delivery.blocking_reason} />}
              </dl>
              {delivery.artifact_refs.length > 0 && <DeliveryFiles scope={scope} refs={delivery.artifact_refs} />}
            </>
          )}
        </div>
        <dl className="grid content-start gap-2 @lg:grid-cols-2 @2xl:grid-cols-1">
          {cause !== "active" && !issue && <Fact name={t(($) => $.interrupted)} value={t(($) => $.reason[cause])} />}
          <Fact name={t(($) => $.recovery)} value={result ? t(($) => $.resume[result.resume_status]) : unreported} />
          {result?.parent_run_id && (
            <Fact name={t(($) => $.source)} value={<OriginalRun result={result} />} />
          )}
          {receipt && (
            <Fact name={[t(($) => $.check[receipt.decision]), time(receipt.created_at)].join(" · ")} value={receipt.reason || unreported} />
          )}
        </dl>
      </div>
    </>
  );
}

export function RunPanel({ task, scope, result }: Omit<SummaryProps, "data">) {
  const { t } = useRunT();
  const time = useTimestamp();
  const client = useQueryClient();
  const online = useSyncExternalStore(onlineManager.subscribe, () => onlineManager.isOnline(), () => true);
  const query = useQuery({ ...deliveryOptions(scope), refetchOnReconnect: "always" });
  const offline = !online || query.isPaused;
  const [expanded, onExpand] = useState(false);
  const dispatch = useQuery({ ...dispatchOptions(scope), enabled: expanded && !!query.data });
  const inFlight = useRef(false);
  const invalidateStep = () => client.invalidateQueries({ queryKey: ["custom-requirements", "next-step", scope.wsId, scope.userId] });
  const refresh = () => {
    void invalidateStep();
    void client.invalidateQueries({ queryKey: runKey(scope) });
    if (query.data?.can_review) {
      void client.invalidateQueries({ queryKey: [...workbenchKeys.viewer(scope.wsId, scope.userId), "review", scope.issueId] });
    }
  };
  const write = useMutation({
    mutationFn: ({ revision, issueRevision, id, value }: { revision: number; issueRevision: number; id: string; value: Parameters<Save>[0] }) =>
      saveDelivery(scope, revision, issueRevision, id, value),
    // A delivery decision must never sit in a paused mutation queue.
    networkMode: "always",
    retry: false,
    onSuccess: () => toast.success(t(($) => $.saved)),
    onSettled: async () => {
      await Promise.all([client.invalidateQueries({ queryKey: runKey(scope) }), invalidateStep()]);
      inFlight.current = false;
    },
  });
  if (denied(query.error) || denied(write.error) || denied(dispatch.error)) return <p role="status">{t(($) => $.denied)}</p>;
  const data = query.data;
  const disabled = !data || offline || query.isFetching || !!query.error || write.isPending;
  const save: Save = (value, id) => {
    if (disabled || inFlight.current || !onlineManager.isOnline()) return;
    inFlight.current = true;
    write.mutate({ revision: data.revision, issueRevision: data.issue_revision, id, value });
  };
  const error = write.error;
  const conflict = error instanceof ApiError && error.status === 409;
  const invalid = error instanceof ApiError && [400, 422].includes(error.status);
  return (
    <section className="@container col-span-full min-w-0 space-y-3 rounded-lg border bg-background p-3 text-caption text-foreground wrap-anywhere" aria-busy={query.isFetching}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t(($) => $.summary)}</h3>
        {data && (offline || query.isFetching || query.error) && (
          <span role="status" className="text-micro text-muted-foreground">
            {t(($) => query.isFetching ? $.syncing : $.stale, { time: time(query.dataUpdatedAt) })}
          </span>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={offline || query.isFetching || write.isPending}
          onClick={() => { write.reset(); refresh(); }}>
          <RefreshCw aria-hidden />{t(($) => $.refresh)}
        </Button>
      </div>
      {query.isPending && !offline && <p role="status">{t(($) => $.loading)}</p>}
      {(offline || query.error || error) && <p role="alert">{t(($) => conflict ? $.conflict : invalid ? $.invalid : $.failed)}</p>}
      {data && (
        <>
          <DeliverySummary task={task} result={result} scope={scope} data={data} />
          <DeliveryActions
            key={[data.issue_revision, data.revision, data.receipt?.decision, data.acceptance, data.can_edit, data.can_receive, data.can_review, data.can_accept, data.pending_check, data.can_check].join(":")}
            scope={scope} data={data} save={save} disabled={disabled} refresh={refresh}
          />
          <Evidence result={result} history={{ query: dispatch, expanded, onExpand }} />
        </>
      )}
    </section>
  );
}
