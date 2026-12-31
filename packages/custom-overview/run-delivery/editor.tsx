"use client";

import { useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createSafeId } from "@multica/core/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Collapsible, CollapsibleContent } from "@multica/ui/components/ui/collapsible";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { ChangeFields, ChangeEvidence, PostAcceptance } from "./change-evidence";
import { DeliveryReview } from "./delivery-review";
import { useRunT } from "./i18n";
import { reviewState, type Delivery, type DeliveryDraft, type Acceptance, type Decision, type Verification } from "./model";
import { attachmentsOptions, type Scope } from "./queries";

const limits = {
  delivered_scope: 4000, remaining_scope: 4000, next_action: 2000, blocking_reason: 2000, handoff_owner: 200,
};
const fields = ["delivered_scope", "remaining_scope", "next_action", "blocking_reason", "handoff_owner"] as const;
export type Save = (value: DeliveryDraft | Decision | Verification | Acceptance, requestId: string) => void;

function Form({ data, scope, receive, disabled, save, close }: {
  data: Delivery; scope: Scope; receive: boolean; disabled: boolean; save: Save; close: () => void;
}) {
  const { t } = useRunT();
  const [reason, setReason] = useState("");
  const track = data.delivery?.change?.track ?? data.required_track;
  const requiredChange = track && { track, version: "", self_test: "" };
  const [draft, setDraft] = useState<DeliveryDraft>(() => ({
    change: requiredChange,
    delivered_scope: data.delivery?.delivered_scope ?? "",
    remaining_scope: data.delivery?.remaining_scope ?? "",
    next_action: data.delivery?.next_action ?? "",
    blocking_reason: data.delivery?.blocking_reason ?? "",
    handoff_owner: data.delivery?.handoff_owner ?? "",
    artifact_refs: data.delivery?.artifact_refs ?? [],
  }));
  const files = useQuery({ ...attachmentsOptions(scope), enabled: !receive || draft.artifact_refs.length > 0 });
  const unresolved = draft.artifact_refs.some((id) => !files.data?.some((a) => a.id === id));
  // Preserve the request for a retry of the same submission after a lost response.
  const previous = useRef<{ fingerprint: string; id: string } | null>(null);
  function submit(change: DeliveryDraft | Decision) {
    const fingerprint = JSON.stringify(change);
    if (previous.current?.fingerprint !== fingerprint) previous.current = { fingerprint, id: createSafeId() };
    save(change, previous.current.id);
  }
  const selected = draft.artifact_refs;
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-lg border p-3">
      {receive ? (
        <>
          <p className="text-muted-foreground">{t(($) => $.receiptHelp)}</p>
          <label className="block space-y-1">
            <span>{t(($) => $.decisionReason)}</span>
            <Textarea required maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        </>
      ) : (
        <>
          {data.delivery && <p className="text-muted-foreground">{t(($) => $.versionHelp)}</p>}
          <ChangeFields value={draft.change} previous={requiredChange} onChange={(change) => setDraft({ ...draft, change })} />
          {fields.map((field) => (
            <label className="block space-y-1" key={field}>
              <span>{t(($) => $.fields[field])}</span>
              <Textarea
                required={field === "delivered_scope" || field === "next_action"}
                maxLength={limits[field]} value={draft[field]}
                onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
              />
            </label>
          ))}
          <div className="space-y-2">
            <p>{t(($) => $.file)}</p>
            {files.isPending ? t(($) => $.loading) : files.error ? t(($) => $.unavailableFiles) : !files.data.length
              ? t(($) => $.noFiles) : (
                <>
                  <p className="text-muted-foreground">{t(($) => $.fileCap)}</p>
                  {files.data.map((a) => (
                    <label className="flex items-center gap-2" key={a.id}>
                      <Checkbox
                        checked={selected.includes(a.id)}
                        disabled={disabled || (selected.length >= 20 && !selected.includes(a.id))}
                        onCheckedChange={(checked) => setDraft({
                          ...draft,
                          artifact_refs: checked ? [...selected, a.id] : selected.filter((id) => id !== a.id),
                        })}
                      />
                      <span className="min-w-0 wrap-anywhere">{a.filename}</span>
                    </label>
                  ))}
                </>
              )}
          </div>
        </>
      )}
      {unresolved && !files.isPending && <p role="alert">{t(($) => $.unavailableFiles)}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {receive ? (
          <>
            <Button type="button" size="sm" variant="brand" disabled={disabled || !reason.trim() || unresolved || !!files.error}
              onClick={() => submit({ decision: "received", reason: reason.trim() })}>{t(($) => $.receive)}</Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled || !reason.trim()}
              onClick={() => submit({ decision: "returned", reason: reason.trim() })}>{t(($) => $.return)}</Button>
          </>
        ) : (
          <Button type="button" size="sm" variant="brand"
            disabled={disabled || !draft.delivered_scope.trim() || !draft.next_action.trim() || unresolved || (!!draft.change && (!draft.change.version.trim() || !draft.change.self_test.trim()))}
            onClick={() => submit(draft)}>{t(($) => $.new)}</Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={close}>{t(($) => $.cancel)}</Button>
      </div>
    </fieldset>
  );
}

export function DeliveryActions({ data, scope, save, disabled, refresh }: {
  data: Delivery; scope: Scope; save: Save; disabled: boolean; refresh: () => void;
}) {
  const { t } = useRunT();
  const state = reviewState(data);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"edit" | "receive">("edit");
  const formId = useId();
  function toggle(kind: "edit" | "receive") {
    setOpen(!open || mode !== kind);
    setMode(kind);
  }
  return (
    <div className="space-y-2">
      {!open && <ChangeEvidence data={data} disabled={disabled} save={save} />}
      {state.accept && !open && <PostAcceptance save={save} disabled={disabled} />}
      {state.review && !open && (
        <fieldset disabled={disabled} className="min-w-0">
          <DeliveryReview issueRevision={data.issue_revision} issueId={scope.issueId} runId={scope.runId} revision={data.revision} onReviewed={refresh} />
        </fieldset>
      )}
      <Collapsible open={open}>
        <div className="flex flex-wrap gap-2">
          {state.receive && (
            <Button type="button" size="sm" variant="brand" disabled={disabled || (open && mode === "edit")}
              aria-expanded={open && mode === "receive"} aria-controls={formId} onClick={() => toggle("receive")}>
              {t(($) => $.receipt)}
            </Button>
          )}
          {state.edit && (
            <Button type="button" size="sm" variant={state.review || state.accept || state.receive || data.can_check ? "outline" : "brand"}
              disabled={disabled || (open && mode === "receive")}
              aria-expanded={open && mode === "edit"} aria-controls={formId} onClick={() => toggle("edit")}>
              {data.delivery ? t(($) => $.edit) : t(($) => $.new)}
            </Button>
          )}
        </div>
        <CollapsibleContent id={formId}>
          <div className="pt-2">
            <Form key={mode} receive={mode === "receive"} data={data} scope={scope} disabled={disabled}
              save={save} close={() => setOpen(false)} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
