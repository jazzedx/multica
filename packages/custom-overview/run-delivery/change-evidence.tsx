"use client";

import { useRef, useState } from "react";
import { createSafeId } from "@multica/core/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useRunT } from "./i18n";
import { useTimestamp } from "./evidence";
import type { Acceptance, Delivery, DeliveryDraft, Verification } from "./model";
import type { Save } from "./editor";

type Change = DeliveryDraft["change"];
const paths = ["answer", "fix", "project"] as const;
export function ChangeFields({ value, previous, onChange }: {
  value: Change; previous: Change; onChange: (value: Change) => void;
}) {
  const { t } = useRunT();
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-1">{t(($) => $.proof.track)}</legend>
      <div className="flex flex-wrap gap-1">
        {paths.map((path) => {
          const active = (value?.track ?? "answer") === path;
          return (
            <Button key={path} type="button" size="sm" variant={active ? "secondary" : "outline"} aria-pressed={active}
              disabled={!!previous && (path === "answer" || (previous.track === "project" && path === "fix"))}
              onClick={() => onChange(path === "answer" ? undefined : {
                track: path, version: value?.version ?? "", self_test: value?.self_test ?? "",
              })}>
              {t(($) => $.proof[path])}
            </Button>
          );
        })}
      </div>
      {value && (
        <>
          <p className="text-muted-foreground">{t(($) => $.proof.changeHelp)}</p>
          {(["version", "self_test"] as const).map((key) => (
            <label className="block space-y-1" key={key}>
              <span>{t(($) => $.proof[key])}</span>
              <Textarea maxLength={key === "version" ? 140 : 2000} required value={value[key]}
                onChange={(event) => onChange({ ...value, [key]: event.currentTarget.value })} />
            </label>
          ))}
        </>
      )}
    </fieldset>
  );
}

const stages = ["technical", "release", "online"] as const;
const fields = {
  technical: ["code_check", "allowed_case", "denied_case"],
  release: ["authorization", "rollback"],
  online: [],
} as const;

type Stage = (typeof stages)[number];
function CheckForm({ stage, version, save, disabled }: {
  stage: Stage; version: string; save: Save; disabled: boolean;
}) {
  const { t } = useRunT();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const last = useRef<{ id: string; fingerprint: string } | null>(null);
  const reason = inputs.reason?.trim();
  function submit(decision: Verification["decision"]) {
    if (!reason) return;
    const value: Verification = { ...inputs, reason, stage, version, decision };
    const fingerprint = JSON.stringify(value);
    if (last.current?.fingerprint !== fingerprint) last.current = { fingerprint, id: createSafeId() };
    save(value, last.current.id);
  }
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <legend className="font-medium">{t(($) => $.proof[stage])} · {version}</legend>
      {stage === "release" && <p className="text-muted-foreground">{t(($) => $.proof.recordOnly)}</p>}
      {[...fields[stage], "reason" as const].map((key) => (
        <label key={key} className="block space-y-1">
          <span>{t(($) => $.proof[key])}</span>
          <Textarea maxLength={key === "reason" ? 2000 : 1000} value={inputs[key] ?? ""}
            onChange={(event) => setInputs({ ...inputs, [key]: event.currentTarget.value })} />
        </label>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="brand" size="sm" disabled={!reason || fields[stage].some((key) => !inputs[key]?.trim())}
          onClick={() => submit("passed")}>{t(($) => $.proof.record[stage])}</Button>
        <Button type="button" variant="outline" size="sm" disabled={!reason}
          onClick={() => submit("returned")}>{t(($) => $.return)}</Button>
      </div>
    </fieldset>
  );
}

export function ChangeEvidence({ data, disabled, save }: { data: Delivery; disabled: boolean; save: Save }) {
  const { t } = useRunT();
  const time = useTimestamp();
  const change = data.delivery?.change;
  if (!change) return null;
  const stage = data.pending_check;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="font-medium">{t(($) => $.proof[change.track])} · {change.version}</p>
      <p>{t(($) => $.proof.self_test)} · {change.self_test}</p>
      {stages.map((key) => {
        const item = data.checks?.[key];
        if (!item || item.version !== change.version) return null;
        return (
          <details key={key}>
            <summary className="cursor-pointer">{t(($) => $.proof[key])} · {t(($) => $.proof[item.decision])} · {time(item.created_at)}</summary>
            <p>{item.reason}</p>
            {fields[key].map((field) => item[field] && <p key={field}>{t(($) => $.proof[field])} · {item[field]}</p>)}
          </details>
        );
      })}
      {stage === "returned" ? <p>{t(($) => $.proof.revise)}</p>
        : stage && data.can_check ? <CheckForm key={stage} stage={stage} version={change.version} save={save} disabled={disabled} />
        : stage && <p>{t(($) => $.proof.waiting)} · {t(($) => $.proof[stage])}</p>}
    </div>
  );
}

export function PostAcceptance({ save, disabled }: { save: Save; disabled: boolean }) {
  const { t } = useRunT();
  const [reason, setReason] = useState("");
  const last = useRef<{ id: string; fingerprint: string } | null>(null);
  function submit(decision: Acceptance["decision"]) {
    if (!reason.trim()) return;
    const value = { decision, reason: reason.trim() };
    const fingerprint = JSON.stringify(value);
    if (last.current?.fingerprint !== fingerprint) last.current = { fingerprint, id: createSafeId() };
    save(value, last.current.id);
  }
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="font-medium">{t(($) => $.reviewTitle)}</legend>
      <p className="text-muted-foreground">{t(($) => $.proof.signoffHelp)}</p>
      <label className="block space-y-1">
        <span>{t(($) => $.reviewReason)}</span>
        <Textarea maxLength={1000} value={reason} onChange={(event) => setReason(event.currentTarget.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="brand" size="sm" disabled={!reason.trim()}
          onClick={() => submit("approve")}>{t(($) => $.proof.signoff)}</Button>
        <Button type="button" variant="outline" size="sm" disabled={!reason.trim()}
          onClick={() => submit("return")}>{t(($) => $.return)}</Button>
      </div>
    </fieldset>
  );
}
