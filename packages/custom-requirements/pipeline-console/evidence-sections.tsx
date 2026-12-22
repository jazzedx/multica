"use client";

import { useState, type ReactNode } from "react";
import { CheckCircle2, Copy, XCircle } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  evidenceGateChecks,
  evidenceImplementationView,
  evidenceReviewFindings,
} from "./evidence-model";
import type { EvidenceDetail } from "./model";
import { buttonClass, MonoTag } from "./primitives";

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}
      aria-label={CONSOLE_COPY.evidenceCopy}
    >
      <Copy className="size-3" aria-hidden="true" />
      {copied ? CONSOLE_COPY.evidenceCopied : CONSOLE_COPY.evidenceCopy}
    </button>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-bold text-[#334155]">{title}</div>
        {count !== undefined ? (
          <span className="rounded-md border border-[#e2e8f0] bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#64748b]">
            {count}
          </span>
        ) : null}
      </div>
      <div className="mt-1.5">{children}</div>
    </section>
  );
}

export function ImplementationSections({ item }: { item: EvidenceDetail }) {
  const view = evidenceImplementationView(item);
  if (!view) return null;
  return (
    <div className="space-y-2" data-evidence-section="implementation">
      <Section title={CONSOLE_COPY.evidenceChangedFiles} count={view.changed_files.length}>
        {view.changed_files.length === 0 ? (
          <div className="text-[11px] text-[#94a3b8]">{CONSOLE_COPY.nodeMetaNone}</div>
        ) : (
          <ul className="space-y-1">
            {view.changed_files.map((file) => (
              <li key={file} className="rounded-md bg-white px-2 py-1 font-mono text-[10.5px] break-all text-[#334155]">
                {file}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={CONSOLE_COPY.evidenceCommands} count={view.commands.length}>
        {view.commands.length === 0 ? (
          <div className="text-[11px] text-[#94a3b8]">{CONSOLE_COPY.nodeMetaNone}</div>
        ) : (
          <ol className="space-y-1.5">
            {view.commands.map((command, index) => (
              <li key={`${command.cmd}-${index}`} className="rounded-md border border-[#e2e8f0] bg-white p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10.5px] font-semibold break-all text-[#0f172a]">
                    <span className="mr-1 text-[#94a3b8]">{`${index + 1}.`}</span>
                    {command.cmd}
                  </span>
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
                      command.exit_ok === true
                        ? "bg-[#dcfce7] text-[#166534]"
                        : command.exit_ok === false
                          ? "bg-[#fee2e2] text-[#991b1b]"
                          : "bg-[#f1f5f9] text-[#475569]",
                    )}
                  >
                    {CONSOLE_COPY.evidenceExitCode(command.exit_code)}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-[#94a3b8]">{CONSOLE_COPY.evidenceStdoutHash}</div>
                <div className="font-mono text-[10px] break-all text-[#475569]">
                  {command.stdout_hash || CONSOLE_COPY.nodeMetaNone}
                </div>
                <div className="mt-1 text-[10px] text-[#94a3b8]">{CONSOLE_COPY.evidenceTail}</div>
                <pre className="mt-0.5 max-h-[140px] overflow-auto rounded bg-[#0f172a] p-1.5 font-mono text-[10px] whitespace-pre-wrap text-[#cbd5e1]">
                  {command.tail || CONSOLE_COPY.evidenceTailEmpty}
                </pre>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section title={CONSOLE_COPY.evidenceReproduce}>
        {view.reproduce_command ? (
          <div className="space-y-1.5">
            <pre className="overflow-auto rounded bg-[#0f172a] p-2 font-mono text-[10px] whitespace-pre-wrap text-[#e2e8f0]">
              {view.reproduce_command}
            </pre>
            <CopyButton text={view.reproduce_command} />
          </div>
        ) : (
          <div className="text-[11px] text-[#94a3b8]">{CONSOLE_COPY.nodeMetaNone}</div>
        )}
      </Section>

      {view.contract_refs.length > 0 ? (
        <Section title={CONSOLE_COPY.evidenceContractRefs} count={view.contract_refs.length}>
          <div className="flex flex-wrap gap-1">
            {view.contract_refs.map((ref) => (
              <MonoTag key={ref}>{ref}</MonoTag>
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  );
}

function CheckResultRow({
  id,
  passed,
  detail,
  hint,
}: {
  id: string;
  passed: boolean;
  detail: string;
  hint: string | null;
}) {
  return (
    <li
      className={cn(
        "rounded-md border px-2 py-1.5",
        passed ? "border-[#eef2f7] bg-white" : "border-[#fecdca] bg-[#fef3f2]",
      )}
    >
      <div className="flex items-start gap-1.5">
        <span className={cn("mt-0.5 shrink-0", passed ? "text-[#16a34a]" : "text-[#dc2626]")} aria-hidden="true">
          {passed ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] font-semibold text-[#0f172a]">{id}</span>
            <span className="text-[10px] text-[#64748b]">
              {passed ? CONSOLE_COPY.evidenceGateCheckPassed : CONSOLE_COPY.evidenceGateCheckFailed}
            </span>
          </div>
          <div className="mt-0.5 break-words text-[10.5px] leading-4 text-[#475569]">{detail}</div>
          {hint ? (
            <div className="mt-1 text-[10.5px] leading-4 text-[#b42318]">{CONSOLE_COPY.evidenceFixHint(hint)}</div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function GateChecksSection({
  item,
  backStatusKey,
}: {
  item: EvidenceDetail;
  backStatusKey?: string | null;
}) {
  const checks = evidenceGateChecks(item, backStatusKey);
  if (item.type !== "gate") return null;
  return (
    <Section title={CONSOLE_COPY.evidenceGateChecksTitle} count={checks.length}>
      {checks.length === 0 ? (
        <div className="text-[11px] text-[#94a3b8]">{CONSOLE_COPY.nodeMetaNone}</div>
      ) : (
        <ul className="space-y-1.5" data-evidence-section="gate-checks">
          {checks.map((check) => (
            <CheckResultRow
              key={check.id}
              id={check.id}
              passed={check.passed}
              detail={check.detail}
              hint={check.hint}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

export function ReviewFindingsSection({ item }: { item: EvidenceDetail }) {
  const view = evidenceReviewFindings(item);
  if (!view) return null;
  return (
    <Section title={CONSOLE_COPY.evidenceReviewFindingsTitle} count={view.findings.length}>
      <div className="space-y-1.5" data-evidence-section="review-findings">
        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#475569]">
          <span>{`${view.reviewer || "—"}${view.author ? ` / ${view.author}` : ""} · verdict=${view.verdict || "—"}`}</span>
          <TonePillLike verdict={view.verdict}>{CONSOLE_COPY.evidenceReviewStatus(view.status_label)}</TonePillLike>
        </div>
        {view.findings_gap ? (
          <div className="rounded-md border border-dashed border-[#f7c77a] bg-[#fffaeb] px-2 py-1.5 text-[10.5px] text-[#92400e]">
            {CONSOLE_COPY.evidenceReviewGap}
          </div>
        ) : view.findings.length === 0 ? (
          <div className="text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.evidenceReviewNoFindings}</div>
        ) : (
          <ul className="space-y-1.5">
            {view.findings.map((finding, index) => (
              <li
                key={`${finding.id ?? "finding"}-${index}`}
                className="rounded-md border border-[#fecdca] bg-[#fef3f2] p-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-[#fee2e2] px-1.5 py-0.5 text-[10px] font-semibold text-[#991b1b]">
                    {finding.severity}
                  </span>
                  {finding.id ? <MonoTag>{finding.id}</MonoTag> : null}
                  {finding.file ? (
                    <span className="font-mono text-[10px] break-all text-[#b42318]">
                      {`${finding.file}${finding.line ? `:${finding.line}` : ""}`}
                    </span>
                  ) : null}
                </div>
                <div className="mt-1 text-[11px] leading-4 text-[#7a271a]">{finding.message}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

function TonePillLike({ verdict, children }: { verdict: string; children: ReactNode }) {
  const ok = verdict === "approve";
  return (
    <span
      className={cn(
        "rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
        ok ? "bg-[#dcfce7] text-[#166534]" : "bg-[#fee2e2] text-[#991b1b]",
      )}
    >
      {children}
    </span>
  );
}
