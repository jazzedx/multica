"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RefreshCw,
  Save,
  Settings as SettingsIcon,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { DiffConfirmDialog } from "./diff-dialog";
import { CONSOLE_COPY } from "./copy";
import { CONFIG_ENDPOINT } from "./model";
import {
  buttonClass,
  headingClass,
  Panel,
  PanelHeader,
  subTextClass,
  TonePill,
} from "./primitives";
import {
  buildConfigFromForm,
  configDiff,
  DEFAULT_SETTINGS_CONFIG,
  formFromConfig,
  LOCKED_RULES,
  MERGE_STRATEGY_OPTIONS,
  parseSettingsEnvelope,
  renderConfigYaml,
  TOGGLE_RULES,
  type PipelineGateRules,
  type PipelineSettingsConfig,
  type RequiredEvidenceType,
  type SettingsEnvelope,
  type SettingsEnvelopeAvailable,
  type SettingsForm,
  type SettingsIssue,
} from "./settings-model";

const COPY = CONSOLE_COPY.settingsPage;

const inputClass =
  "h-[32px] w-full rounded-lg border border-[#e2e8f0] bg-white px-2.5 text-[12px] text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:bg-[#f8fafc] disabled:text-[#94a3b8]";
const selectClass =
  "h-[32px] w-full rounded-lg border border-[#e2e8f0] bg-white px-2 text-[12px] text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:bg-[#f8fafc] disabled:text-[#94a3b8]";
const textareaClass =
  "min-h-[70px] w-full rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-2 font-mono text-[11.5px] leading-5 text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:bg-[#f8fafc] disabled:text-[#94a3b8]";

const SECTIONS: Array<{ id: string; label: string }> = [
  { id: "runtime", label: COPY.nav.runtime },
  { id: "repo", label: COPY.nav.repo },
  { id: "schedule", label: COPY.nav.schedule },
  { id: "gates", label: COPY.nav.gates },
  { id: "human", label: COPY.nav.human },
  { id: "notify", label: COPY.nav.notify },
];

function FieldError({ error }: { error?: string }) {
  if (!error) return null;
  return <div className="mt-1 text-[11px] text-[#b42318]">{error}</div>;
}

function Row({
  label,
  hint,
  htmlFor,
  children,
  error,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
  error?: string;
}) {
  return (
    <div className="border-b border-[#f1f5f9] py-2.5 last:border-b-0">
      <div className="flex flex-col gap-2 min-[1180px]:flex-row min-[1180px]:items-start min-[1180px]:justify-between min-[1180px]:gap-4">
        <div className="min-w-0">
          <label htmlFor={htmlFor} className="text-[12px] font-semibold text-[#0f172a]">
            {label}
          </label>
          {hint ? <div className="mt-0.5 text-[10.5px] text-[#64748b]">{hint}</div> : null}
        </div>
        <div className="w-full shrink-0 min-[1180px]:w-[240px]">{children}</div>
      </div>
      <FieldError error={error} />
    </div>
  );
}

function ReadOnlyRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="border-b border-[#f1f5f9] py-2.5 last:border-b-0">
      <div className="flex flex-col gap-1.5 min-[1180px]:flex-row min-[1180px]:items-start min-[1180px]:justify-between min-[1180px]:gap-4">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-[#0f172a]">{label}</div>
          {hint ? <div className="mt-0.5 text-[10.5px] text-[#64748b]">{hint}</div> : null}
        </div>
        <div className="text-[11.5px] text-[#475569] min-[1180px]:max-w-[240px] min-[1180px]:text-right">
          {value}
        </div>
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  locked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  locked?: boolean;
  onChange?: (checked: boolean) => void;
}) {
  const id = `toggle-${label}`;
  return (
    <div className="border-b border-[#f1f5f9] py-2.5 last:border-b-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <label htmlFor={id} className="inline-flex flex-wrap items-center gap-1.5 text-[12px] font-semibold text-[#0f172a]">
            {label}
            {locked ? (
              <span className="inline-flex items-center gap-0.5 rounded-md bg-[#f1f5f9] px-1.5 py-0.5 text-[10px] font-semibold text-[#64748b]">
                <Lock className="size-2.5" aria-hidden="true" />
                {COPY.lockedTag}
              </span>
            ) : null}
          </label>
          {hint ? <div className="mt-0.5 text-[10.5px] text-[#64748b]">{hint}</div> : null}
        </div>
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled || locked}
          onChange={(event) => onChange?.(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-[#4f46e5]"
        />
      </div>
    </div>
  );
}

function mapIssues(errors: SettingsIssue[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const issue of errors) {
    const key = issue.field === "locked" ? "locked" : String(issue.field);
    if (!map[key]) map[key] = issue.message;
  }
  return map;
}

export function SettingsView({ demo }: { demo: boolean }) {
  const query = useQuery({
    queryKey: ["custom-pipeline-console", "settings", demo ? "demo" : "live"],
    queryFn: async () => {
      const raw = await api.request(`${CONFIG_ENDPOINT}?mode=${demo ? "demo" : "live"}`);
      const parsed = parseSettingsEnvelope(raw);
      if (!parsed) throw new Error(COPY.unavailableTitle);
      return parsed;
    },
    retry: false,
  });
  const [savedEnvelope, setSavedEnvelope] = useState<SettingsEnvelopeAvailable | null>(null);
  const envelope: SettingsEnvelope | null = useMemo(() => savedEnvelope ?? query.data ?? null, [
    query.data,
    savedEnvelope,
  ]);
  const loaded = envelope && envelope.available ? envelope : null;
  const baseConfig: PipelineSettingsConfig = loaded?.config ?? DEFAULT_SETTINGS_CONFIG;

  const [form, setForm] = useState<SettingsForm | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showYaml, setShowYaml] = useState(false);

  useEffect(() => {
    if (!loaded) return;
    setForm(formFromConfig(loaded.config));
    setSaveMessage(null);
    setSaveError(null);
    // Reset when a new server base arrives (first load / save).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded?.saved_at, loaded?.exists, loaded?.editable]);

  const activeForm = form ?? formFromConfig(baseConfig);
  const readOnly = loaded ? !loaded.editable : false;
  const built = useMemo(() => buildConfigFromForm(baseConfig, activeForm), [activeForm, baseConfig]);
  const issueMap = useMemo(() => mapIssues(built.errors), [built.errors]);
  const diffs = useMemo(() => configDiff(baseConfig, built.config), [baseConfig, built.config]);
  const dirty = diffs.length > 0;
  const valid = built.ok;
  const yamlPreview = useMemo(() => renderConfigYaml(built.config), [built.config]);

  const update = useCallback((patch: Partial<SettingsForm>) => {
    setForm((current) => ({ ...(current ?? activeForm), ...patch }));
    setSaveMessage(null);
  }, [activeForm]);

  const updateRule = useCallback(
    (key: keyof PipelineGateRules, value: boolean) => {
      setForm((current) => {
        const base = current ?? activeForm;
        return { ...base, rules: { ...base.rules, [key]: value } };
      });
      setSaveMessage(null);
    },
    [activeForm],
  );

  const toggleEvidence = useCallback(
    (value: RequiredEvidenceType) => {
      setForm((current) => {
        const base = current ?? activeForm;
        const next = base.required_evidence.includes(value)
          ? base.required_evidence.filter((item) => item !== value)
          : [...base.required_evidence, value];
        return { ...base, required_evidence: next };
      });
      setSaveMessage(null);
    },
    [activeForm],
  );

  const discard = () => {
    setForm(formFromConfig(baseConfig));
    setDialogOpen(false);
    setSaveMessage(null);
    setSaveError(null);
    setDialogError(null);
  };

  const confirmSave = async () => {
    if (!valid) return;
    setSaving(true);
    setDialogError(null);
    try {
      const raw = await api.request(CONFIG_ENDPOINT, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: built.config }),
      });
      const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      if (!record || record.ok !== true) {
        const message =
          record && typeof record.error === "string" ? record.error : COPY.saveFailed;
        throw new Error(message);
      }
      const next = parseSettingsEnvelope({
        available: true,
        repo: loaded?.repo ?? "",
        path: loaded?.path ?? ".pipeline/config.yaml",
        exists: true,
        config: record.config,
        yaml: record.yaml,
        editable: true,
        read_only_reason: null,
        saved_at: typeof record.saved_at === "string" ? record.saved_at : null,
      });
      if (!next || !next.available) throw new Error(COPY.saveFailed);
      setSavedEnvelope(next);
      setForm(formFromConfig(next.config));
      setSaveMessage(COPY.saved);
      setDialogOpen(false);
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : COPY.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const scrollTo = (id: string) => {
    if (typeof document === "undefined") return;
    document.getElementById(`settings-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  if (query.isLoading && !envelope) {
    return (
      <div className="space-y-3.5">
        <div className="space-y-2">
          <div className="h-7 w-40 animate-pulse rounded-md bg-[#e2e8f0] motion-reduce:animate-none" />
          <div className="h-4 w-96 max-w-full animate-pulse rounded-md bg-[#eef2f7] motion-reduce:animate-none" />
        </div>
        <Panel className="h-[420px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
        <div className="text-[12px] text-[#64748b]">{COPY.loading}</div>
      </div>
    );
  }

  if (query.isError || !envelope || !envelope.available || !loaded) {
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
            onClick={() => setShowYaml((current) => !current)}
            className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
          >
            {showYaml ? COPY.yamlHide : COPY.yamlShow}
          </button>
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

      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#64748b]">
        <span>{COPY.source(loaded.path)}</span>
        <span aria-hidden="true" className="text-[#94a3b8]">
          {"·"}
        </span>
        <span>{`${loaded.repo || "—"}`}</span>
        {loaded.exists ? null : (
          <TonePill tone="amber" dot={false}>
            {COPY.missingFile}
          </TonePill>
        )}
      </div>

      {readOnly && loaded.read_only_reason ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 text-[12px] text-[#475569]"
        >
          <Lock className="mt-0.5 size-3.5 shrink-0 text-[#64748b]" aria-hidden="true" />
          <span>{COPY.readonlyReason(loaded.read_only_reason)}</span>
        </div>
      ) : null}
      {saveMessage ? (
        <div
          role="status"
          className="flex items-start gap-1.5 rounded-lg border border-[#abefc6] bg-[#ecfdf3] px-3 py-2 text-[12px] text-[#067647]"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{saveMessage}</span>
        </div>
      ) : null}
      {saveError ? (
        <div
          role="alert"
          className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[12px] text-[#b42318]"
        >
          {saveError}
        </div>
      ) : null}

      {showYaml ? (
        <Panel className="overflow-hidden">
          <PanelHeader
            title={
              <span className="flex items-center gap-2">
                <SettingsIcon className="size-3.5 text-[#4f46e5]" aria-hidden="true" />
                {COPY.yamlTitle}
              </span>
            }
            subtitle={loaded.path}
          />
          <pre className="max-h-[320px] overflow-auto bg-[#0f172a] p-3 font-mono text-[11px] leading-5 text-[#e2e8f0]">
            {dirty ? yamlPreview : loaded.yaml || yamlPreview}
          </pre>
        </Panel>
      ) : null}

      <div className="grid gap-3.5 min-[1180px]:grid-cols-[190px_minmax(0,1fr)]">
        <div className="min-w-0">
          <Panel className="p-2 min-[1180px]:sticky min-[1180px]:top-[70px]">
            <div className="px-2 pt-1 pb-1.5 text-[10px] font-semibold tracking-[1px] text-[#94a3b8] uppercase">
              {COPY.navTitle}
            </div>
            <div className="flex flex-row flex-wrap gap-1 min-[1180px]:flex-col">
              {SECTIONS.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => scrollTo(section.id)}
                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-[#475569] transition-colors duration-150 hover:bg-[#f1f5f9] hover:text-[#0f172a] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none"
                >
                  {section.label}
                </button>
              ))}
            </div>
            <div className="mt-2 border-t border-[#eef2f7] px-2 pt-2 text-[10px] font-semibold tracking-[1px] text-[#94a3b8] uppercase">
              {COPY.navAdvanced}
            </div>
            <button
              type="button"
              onClick={() => scrollTo("danger")}
              className="mt-1 w-full rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-[#b42318] transition-colors duration-150 hover:bg-[#fef3f2] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none"
            >
              {COPY.nav.danger}
            </button>
          </Panel>
        </div>

        <div className="min-w-0 space-y-3.5">
          <Panel id="settings-runtime" className="overflow-hidden">
            <PanelHeader title={COPY.runtimeTitle} subtitle={COPY.runtimeNote} />
            <div className="px-4 py-1.5">
              <ReadOnlyRow label={COPY.runtimeRepo} value={loaded.repo || "—"} />
              <ReadOnlyRow label={COPY.runtimeMode} value={COPY.runtimeModeValue} />
              <ReadOnlyRow label={COPY.runtimeBranch} value={activeForm.state_branch || "—"} />
            </div>
          </Panel>

          <div className="grid gap-3.5 min-[1180px]:grid-cols-2">
            <Panel id="settings-repo" className="overflow-hidden">
              <PanelHeader title={COPY.repoTitle} />
              <div className="px-4 py-1.5">
                <ReadOnlyRow label={COPY.repoLabel} value={loaded.repo || "—"} hint={COPY.repoHint} />
                <Row label={COPY.mergeStrategy} hint={COPY.mergeHint} htmlFor="settings-merge-strategy">
                  <select
                    id="settings-merge-strategy"
                    value={activeForm.merge_strategy}
                    disabled={readOnly}
                    onChange={(event) => update({ merge_strategy: event.target.value })}
                    className={selectClass}
                  >
                    {MERGE_STRATEGY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {`${option.label} · ${option.hint}`}
                      </option>
                    ))}
                  </select>
                </Row>
                <ToggleRow
                  label={COPY.requireCi}
                  hint={COPY.requireCiHint}
                  checked={activeForm.require_ci_green}
                  disabled={readOnly}
                  onChange={(checked) => update({ require_ci_green: checked })}
                />
                <Row label={COPY.stateBranch} hint={COPY.stateBranchHint} htmlFor="settings-state-branch">
                  <input
                    id="settings-state-branch"
                    value={activeForm.state_branch}
                    disabled={readOnly}
                    onChange={(event) => update({ state_branch: event.target.value })}
                    className={cn(inputClass, "font-mono")}
                  />
                </Row>
                <FieldError error={issueMap.state_branch} />
                <Row label={COPY.workflowName} hint={COPY.workflowNameHint} htmlFor="settings-workflow">
                  <input
                    id="settings-workflow"
                    value={activeForm.workflow}
                    disabled={readOnly}
                    onChange={(event) => update({ workflow: event.target.value })}
                    className={inputClass}
                  />
                </Row>
                <Row label={COPY.projectName} hint={COPY.projectNameHint} htmlFor="settings-project">
                  <input
                    id="settings-project"
                    value={activeForm.project}
                    disabled={readOnly}
                    onChange={(event) => update({ project: event.target.value })}
                    className={inputClass}
                  />
                </Row>
              </div>
            </Panel>

            <Panel id="settings-schedule" className="overflow-hidden">
              <PanelHeader title={COPY.scheduleTitle} />
              <div className="px-4 py-1.5">
                <Row label={COPY.maxParallel} hint={COPY.maxParallelHint} htmlFor="settings-max-parallel">
                  <input
                    id="settings-max-parallel"
                    inputMode="numeric"
                    value={activeForm.max_parallel}
                    disabled={readOnly}
                    onChange={(event) => update({ max_parallel: event.target.value })}
                    className={inputClass}
                  />
                </Row>
                <FieldError error={issueMap.max_parallel} />
                <Row label={COPY.maxRetries} hint={COPY.maxRetriesHint} htmlFor="settings-max-retries">
                  <input
                    id="settings-max-retries"
                    inputMode="numeric"
                    value={activeForm.max_retries}
                    disabled={readOnly}
                    onChange={(event) => update({ max_retries: event.target.value })}
                    className={inputClass}
                  />
                </Row>
                <FieldError error={issueMap.max_retries} />
                <ReadOnlyRow label={COPY.waveStrategy} value={COPY.waveStrategyValue} hint={COPY.waveStrategyHint} />
                <ReadOnlyRow label={COPY.timeout} value={COPY.timeoutValue} hint={COPY.timeoutHint} />
                <ReadOnlyRow label={COPY.autoFix} value={COPY.autoFixValue} hint={COPY.autoFixHint} />
              </div>
            </Panel>

            <Panel id="settings-gates" className="overflow-hidden">
              <PanelHeader
                title={COPY.gatesTitle}
                action={
                  <TonePill tone="purple" dot={false}>
                    {COPY.gatesBadge}
                  </TonePill>
                }
                subtitle={COPY.rulesHint}
              />
              <div className="px-4 py-1.5">
                {LOCKED_RULES.map((rule) => (
                  <ToggleRow
                    key={rule.key}
                    label={rule.label}
                    hint={rule.hint}
                    checked
                    locked
                    disabled={readOnly}
                  />
                ))}
                {TOGGLE_RULES.map((rule) => (
                  <ToggleRow
                    key={rule.key}
                    label={rule.label}
                    hint={rule.hint}
                    checked={activeForm.rules[rule.key]}
                    disabled={readOnly}
                    onChange={(checked) => updateRule(rule.key, checked)}
                  />
                ))}
                <FieldError error={issueMap.locked} />
                <Row
                  label={COPY.requiredEvidence}
                  hint={COPY.requiredEvidenceHint}
                >
                  <div className="flex flex-col gap-1.5 text-[12px] text-[#334155]">
                    {(["implementation", "review"] as const).map((item) => (
                      <label key={item} className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={activeForm.required_evidence.includes(item)}
                          disabled={readOnly}
                          onChange={() => toggleEvidence(item)}
                          className="size-3.5 accent-[#4f46e5]"
                        />
                        {COPY.requiredEvidenceLabels[item]}
                      </label>
                    ))}
                  </div>
                </Row>
                <Row label={COPY.allowlist} hint={COPY.allowlistHint} htmlFor="settings-allowlist">
                  <textarea
                    id="settings-allowlist"
                    value={activeForm.path_allowlist}
                    disabled={readOnly}
                    onChange={(event) => update({ path_allowlist: event.target.value })}
                    className={textareaClass}
                  />
                </Row>
                <Row label={COPY.schemaDir} hint={COPY.schemaDirHint} htmlFor="settings-schema-dir">
                  <input
                    id="settings-schema-dir"
                    value={activeForm.evidence_schema_dir}
                    disabled={readOnly}
                    onChange={(event) => update({ evidence_schema_dir: event.target.value })}
                    className={cn(inputClass, "font-mono text-[11px]")}
                  />
                </Row>
                <FieldError error={issueMap.evidence_schema_dir} />
              </div>
            </Panel>

            <Panel id="settings-human" className="overflow-hidden">
              <PanelHeader title={COPY.humanTitle} />
              <div className="px-4 py-1.5">
                <div className="border-b border-[#f1f5f9] py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#0f172a]">{COPY.humanWaitTitle}</span>
                    <TonePill tone="amber" dot={false}>
                      {`exit ${activeForm.escalation_exit_code || "—"}`}
                    </TonePill>
                  </div>
                  <p className="mt-1 text-[10.5px] leading-4 text-[#64748b]">{COPY.humanWaitDesc}</p>
                </div>
                <Row label={COPY.exitCode} hint={COPY.exitCodeHint} htmlFor="settings-exit-code">
                  <input
                    id="settings-exit-code"
                    inputMode="numeric"
                    value={activeForm.escalation_exit_code}
                    disabled={readOnly}
                    onChange={(event) => update({ escalation_exit_code: event.target.value })}
                    className={inputClass}
                  />
                </Row>
                <FieldError error={issueMap.escalation_exit_code} />
              </div>
            </Panel>
          </div>

          <Panel id="settings-notify" className="overflow-hidden">
            <PanelHeader title={COPY.notifyTitle} />
            <div className="px-4 py-3 text-[11.5px] leading-5 text-[#64748b]">
              {COPY.notifyDesc}
            </div>
          </Panel>

          <Panel id="settings-danger" className="border-[#fecdca] bg-[#fffbfa] px-4 py-3">
            <div className="flex items-start gap-2 text-[12px] text-[#b42318]">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{COPY.dangerEntry}</span>
            </div>
          </Panel>

          {dirty && !readOnly ? (
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#c7d2fe] bg-white px-4 py-3 shadow-[0_4px_16px_rgba(15,23,42,0.12)]">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[12px] font-semibold text-[#0f172a]">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-[#d97706]" />
                  {COPY.saveBarDirty(diffs.length)}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[#64748b]">
                  {diffs.map((item) => item.label).join("、")}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!valid ? (
                  <span className="mr-1 text-[11px] font-semibold text-[#b42318]">
                    {COPY.validationFailed}
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={discard}
                  disabled={saving}
                  className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
                >
                  {COPY.discard}
                </button>
                <button
                  type="button"
                  disabled={!valid || saving}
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
          ) : null}
        </div>
      </div>

      {dialogOpen ? (
        <DiffConfirmDialog
          title={COPY.diffTitle}
          subtitle={COPY.diffSub(diffs.length)}
          items={diffs.map((item) => ({
            key: item.field,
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
