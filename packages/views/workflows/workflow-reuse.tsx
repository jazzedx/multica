"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { clientErrorMessage } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useReuseWorkflow } from "@multica/core/issue-workflows";
import { useCurrentWorkspace } from "@multica/core/paths";
import { useServers } from "@multica/core/resources";
import { isRuntimeUsableForUser, runtimeDisplayName, runtimeListOptions, runtimeModelsOptions } from "@multica/core/runtimes";
import type { IssueWorkflow } from "@multica/core/types";
import { generateUUID } from "@multica/core/utils";
import { agentListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../i18n";
import { useStatusLabel } from "../issues/utils/status-label";
import { useStepHandlerLabel } from "./step-handler";

// Surface project-specific addresses/paths for review. Server-side validation
// independently rejects common embedded secrets, even for non-browser callers;
// mask at least what its reuseSecret pattern rejects (any URL scheme with
// userinfo, private key blocks, key=value secrets, bearer and GitLab tokens).
const targetHint = /https?:\/\/|git@|\/(?:root|home|data|opt|srv)\/|[a-z]:\\|(?:\d{1,3}\.){3}\d{1,3}/i;
function preview(text: string) {
  return text.replace(/(?:[a-z][a-z0-9+.-]*:\/\/[^/\s]+@|-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)|(?:password|api[_-]?key|token|secret)\s*[:=]\s*["']?[a-z0-9_./+-]{6,}|bearer\s+[a-z0-9_.-]{6,}|glpat-[a-z0-9_-]{8,})/gi, "****");
}

function maskedEdits(originals: readonly (readonly [string, string])[], edits: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [key, text] of originals) {
    if (text && preview(text) !== text) out[key] = preview(text);
  }
  return { ...out, ...edits };
}

type Props = { workflow: IssueWorkflow; disabled: boolean; onCreated: (id: string) => void };

export function WorkflowReuse({ workflow, disabled, onCreated }: Props) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        {t(($) => $.workflows.editor.reuse)}
      </Button>
      {open && (
        <ReuseDialog key={workflow.id + workflow.updated_at} workflow={workflow} onClose={() => setOpen(false)} onCreated={onCreated} />
      )}
    </>
  );
}

function ReuseDialog({ workflow, onClose, onCreated }: Omit<Props, "disabled"> & { onClose: () => void }) {
  const { t } = useT("issues");
  const { t: agentText } = useT("agents");
  const ws = useCurrentWorkspace();
  const wsId = workflow.workspace_id;
  const label = useStatusLabel(wsId);
  const handler = useStepHandlerLabel(null);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const { data: agents = [] } = useQuery(agentListOptions(wsId));
  const { data: runtimes = [] } = useQuery(runtimeListOptions(wsId));
  const { data: servers = [] } = useServers(wsId);
  const mutation = useReuseWorkflow(wsId, workflow.id);
  const [requestId] = useState(generateUUID);
  const [title, setTitle] = useState("");
  const [repository, setRepository] = useState("");
  const [ref, setRef] = useState("");
  const [runtime, setRuntime] = useState("");
  const [model, setModel] = useState("");
  const { data: catalog } = useQuery(runtimeModelsOptions(runtime || null));
  const [server, setServer] = useState("");
  const [service, setService] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [steps, setSteps] = useState<Record<string, string>>({});
  const [instructions, setInstructions] = useState<Record<string, string>>({});
  const ids = [...new Set(workflow.steps.flatMap(({ handler: h }) => h.type === "agent" && h.id ? [h.id] : []))];
  const sources = ids.map((id) => agents.find((a) => a.id === id && !a.archived_at));
  const unavailable = sources.some((a) => !a || a.system_key || a.definition_source_id);
  const ready = ws?.id === wsId && title.trim() && repository && ref.trim() && runtime && server &&
    (server === "none" || service.trim()) && !unavailable && reviewed;
  const select = "h-9 w-full rounded-md border bg-background px-2 text-body";
  const choose = t(($) => $.workflows.editor.reuse_choose);
  return (
    <Dialog open onOpenChange={(value) => { if (!value && !mutation.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.workflows.editor.reuse)}</DialogTitle>
          <DialogDescription>{t(($) => $.workflows.editor.reuse_note, { name: workflow.name })}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={mutation.isPending} className="max-h-[60vh] space-y-3 overflow-y-auto px-1 py-1 text-body">
          <label className="block">{t(($) => $.workflows.editor.reuse_name)}
            <Input maxLength={64} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="block">{t(($) => $.workflows.editor.reuse_repo)}
            <select className={select} value={repository} onChange={(e) => { setRepository(e.target.value); setRef(""); }}>
              <option value="">{choose}</option>
              {ws?.repos?.filter(({ url }) => /^https?:\/\/[^/@]+\//.test(url)).map(({ url }) => (
                <option key={url} value={url}>{url}</option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>{t(($) => $.workflows.editor.reuse_branch)}
              <Input value={ref} onChange={(e) => setRef(e.target.value)} />
            </label>
            <label>{t(($) => $.workflows.editor.reuse_runtime)}
              <select className={select} value={runtime} onChange={(e) => { setRuntime(e.target.value); setModel(""); }}>
                <option value="">{choose}</option>
                {runtimes.filter((rt) => rt.status === "online" && rt.provider !== "qoder_cloud" && isRuntimeUsableForUser(rt, userId))
                  .map((rt) => <option key={rt.id} value={rt.id}>{runtimeDisplayName(rt)} · {rt.provider}</option>)}
              </select>
            </label>
            {catalog?.supported && catalog.models.length > 0 && (
              <label className="col-span-2">{agentText(($) => $.profile_card.model_label)}
                <select className={select} value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">{agentText(($) => $.profile_card.model_unset)}</option>
                  {catalog.models.map((m) => <option key={m.id} value={m.id}>{m.label || m.id}</option>)}
                </select>
              </label>
            )}
            <label>{t(($) => $.workflows.editor.reuse_server)}
              <select className={select} value={server} onChange={(e) => { setServer(e.target.value); setService(""); }}>
                <option value="">{choose}</option>
                <option value="none">{t(($) => $.workflows.editor.reuse_none)}</option>
                {servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            {server && server !== "none" && (
              <label>{t(($) => $.workflows.editor.reuse_service)}
                <Input value={service} onChange={(e) => setService(e.target.value)} />
              </label>
            )}
          </div>
          {workflow.steps.map((s) => (
            <details key={s.status_key} open={targetHint.test(s.instructions) || undefined}>
              <summary className="cursor-pointer">
                {label(s.status_key)} · {s.handler.type === "agent" && title ? title + " · " : ""}{handler(s) ?? "—"}
              </summary>
              {s.instructions && (
                <Textarea aria-label={label(s.status_key)} value={steps[s.status_key] ?? preview(s.instructions)}
                  onChange={(e) => { setSteps({ ...steps, [s.status_key]: e.target.value }); setReviewed(false); }} />
              )}
            </details>
          ))}
          {sources.map((a) => a && (
            <details key={a.id} open={targetHint.test(a.instructions) || preview(a.description ?? "") !== (a.description ?? "") || undefined}>
              <summary className="cursor-pointer font-medium">{a.name} → {title} · {a.name}</summary>
              <Textarea aria-label={a.name} value={instructions[a.id] ?? preview(a.instructions ?? "")}
                onChange={(e) => { setInstructions({ ...instructions, [a.id]: e.target.value }); setReviewed(false); }} />
              {preview(a.description ?? "") !== (a.description ?? "") && (
                <p role="alert" className="text-caption text-destructive">
                  {t(($) => $.workflows.editor.reuse_description_secret)}
                </p>
              )}
            </details>
          ))}
          {unavailable && <p role="alert">{t(($) => $.workflows.editor.reuse_missing)}</p>}
          <label className="flex items-start gap-2">
            <Checkbox checked={reviewed} onCheckedChange={setReviewed} />
            {t(($) => $.workflows.editor.reuse_review)}
          </label>
        </fieldset>
        {mutation.isError && (
          <p role="alert" className="text-body text-destructive">
            {clientErrorMessage(mutation.error) ?? t(($) => $.workflows.editor.reuse_error)}
          </p>
        )}
        <DialogFooter>
          <Button disabled={!ready || mutation.isPending} aria-busy={mutation.isPending} onClick={() => {
            mutation.mutate({
              request_id: requestId, updated_at: workflow.updated_at, title, repository, ref,
              runtime_id: runtime, model, server_id: server, service, reviewed,
              // Masked text the user left as shown still differs from the
              // stored text, so send it; otherwise the server checks the
              // unmasked original and rejects a credential nobody can see.
              step_instructions: maskedEdits(workflow.steps.map((s) => [s.status_key, s.instructions]), steps),
              agent_instructions: maskedEdits(sources.flatMap((a) => a ? [[a.id, a.instructions ?? ""] as const] : []), instructions),
            }, { onSuccess: (result) => {
              toast.success(t(($) => $.workflows.editor.reuse_done, { name: title }));
              onClose();
              onCreated(result.workflow_id);
            } });
          }}>
            {t(($) => $.workflows.editor.reuse)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
