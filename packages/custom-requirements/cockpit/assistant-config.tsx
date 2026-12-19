"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@multica/core/api";
import { useRequiredWorkspaceSlug } from "@multica/core/paths";
import { useOptionalNavigation } from "@multica/views/navigation";
import { PageHeader } from "@multica/views/layout/page-header";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  DEFAULT_AGENT_LABEL,
  agentOptionLabel,
  bindingLabel,
  groupAssistantConfig,
  parseAssistantConfig,
  type AssistantConfig,
  type AssistantKindConfig,
} from "./assistant-config-model";

export const ASSISTANT_CONFIG_ENDPOINT = "/api/workbench/assistant/config";

export const ASSISTANT_CONFIG_COPY = {
  title: "工作台助手配置",
  backToCockpit: "返回工作台",
  loading: "正在加载助手配置…",
  loadFailed: "助手配置加载失败",
  loadFailedWith: (reason: string) => `助手配置加载失败：${reason}`,
  retry: "重试",
  readonlyHint: "仅工作区管理员或拥有者可修改助手绑定，当前为只读。",
  skillHint:
    "技能在智能体侧配置：工作区技能 → 智能体技能。为默认 Mika 或所选智能体安装并启用技能后，对应助手调用即可使用该技能。",
  bindingPrefix: "当前绑定：",
  selectLabel: (name: string) => `选择${name}的智能体`,
  save: "保存",
  saving: "保存中…",
  resetDefault: "恢复默认 Mika",
  abnormal: "异常",
  saveFailed: "保存失败：",
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * FDE workbench assistant configuration page: lists every server-defined
 * assistant kind grouped by workbench, lets workspace admins bind an enabled,
 * visible agent per kind, and clears a binding back to the built-in Mika.
 */
export function CockpitAssistantConfigPage() {
  const navigation = useOptionalNavigation();
  const slug = useRequiredWorkspaceSlug();
  const [config, setConfig] = useState<AssistantConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingKind, setSavingKind] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const raw = await api.request(ASSISTANT_CONFIG_ENDPOINT);
      const parsed = parseAssistantConfig(raw);
      if (!parsed) throw new Error("助手配置返回内容无法识别");
      setConfig(parsed);
      setDrafts({});
    } catch (error) {
      setLoadError(errorText(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(
    () => (config ? groupAssistantConfig(config.assistants) : []),
    [config],
  );

  const saveBinding = async (assistant: AssistantKindConfig, agentId: string) => {
    setSavingKind(assistant.kind);
    setRowErrors((previous) => {
      if (!(assistant.kind in previous)) return previous;
      const next = { ...previous };
      delete next[assistant.kind];
      return next;
    });
    try {
      const raw = await api.request(ASSISTANT_CONFIG_ENDPOINT, {
        method: "PUT",
        body: JSON.stringify({ kind: assistant.kind, agentId }),
      });
      const parsed = parseAssistantConfig(raw);
      if (!parsed) throw new Error("助手配置返回内容无法识别");
      setConfig(parsed);
      setDrafts((previous) => {
        if (!(assistant.kind in previous)) return previous;
        const next = { ...previous };
        delete next[assistant.kind];
        return next;
      });
    } catch (error) {
      setRowErrors((previous) => ({
        ...previous,
        [assistant.kind]: `${ASSISTANT_CONFIG_COPY.saveFailed}${errorText(error)}`,
      }));
    } finally {
      setSavingKind(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <PageHeader className="bg-background">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {navigation ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigation.push(`/${slug}/cockpit`)}
            >
              {ASSISTANT_CONFIG_COPY.backToCockpit}
            </Button>
          ) : null}
          <h1 className="truncate text-title-sm font-semibold">{ASSISTANT_CONFIG_COPY.title}</h1>
        </div>
      </PageHeader>

      <section className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <p className="mb-4 rounded-lg border bg-muted/40 px-3 py-2 text-caption text-muted-foreground">
          {ASSISTANT_CONFIG_COPY.skillHint}
        </p>
        {config && !config.canEdit ? (
          <p className="mb-4 text-caption text-muted-foreground">{ASSISTANT_CONFIG_COPY.readonlyHint}</p>
        ) : null}

        {loading ? (
          <div role="status" className="flex items-center gap-2 py-10 text-body text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {ASSISTANT_CONFIG_COPY.loading}
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="grid min-h-40 place-items-center rounded-xl border border-dashed border-destructive/30 bg-destructive/10 p-8 text-center text-destructive"
          >
            <div className="grid max-w-md justify-items-center gap-2">
              <p className="flex items-center gap-2 text-body">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                {ASSISTANT_CONFIG_COPY.loadFailedWith(loadError)}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
                {ASSISTANT_CONFIG_COPY.retry}
              </Button>
            </div>
          </div>
        ) : config ? (
          <div className="grid gap-5">
            {groups.map((group) => (
              <section key={group.group} aria-label={group.groupLabel} className="grid gap-2">
                <h2 className="font-heading text-title-sm font-semibold">{group.groupLabel}</h2>
                <div className="grid gap-2">
                  {group.assistants.map((assistant) => {
                    const selected = drafts[assistant.kind] ?? assistant.agentId ?? "";
                    const current = assistant.agentId ?? "";
                    const dirty = selected !== current;
                    const saving = savingKind === assistant.kind;
                    const currentAgentListed = config.agents.some((agent) => agent.id === current);
                    return (
                      <div
                        key={assistant.kind}
                        data-assistant-kind={assistant.kind}
                        className="grid gap-2 rounded-xl border bg-card p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-label font-semibold">{assistant.name}</p>
                            <p className="mt-0.5 text-caption text-muted-foreground">
                              {assistant.description}
                            </p>
                          </div>
                          {!assistant.available ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-caption text-destructive">
                              {ASSISTANT_CONFIG_COPY.abnormal}
                              {assistant.reason ? `：${assistant.reason}` : null}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-caption text-muted-foreground">
                          {ASSISTANT_CONFIG_COPY.bindingPrefix}
                          <span className="font-medium text-foreground">{bindingLabel(assistant)}</span>
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={ASSISTANT_CONFIG_COPY.selectLabel(assistant.name)}
                            value={selected}
                            disabled={!config.canEdit || saving}
                            onChange={(event) =>
                              setDrafts((previous) => ({
                                ...previous,
                                [assistant.kind]: event.target.value,
                              }))
                            }
                            className="h-8 min-w-56 max-w-full truncate rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
                          >
                            <option value="">{DEFAULT_AGENT_LABEL}</option>
                            {current && !currentAgentListed ? (
                              <option value={current}>{assistant.agentName ?? current}</option>
                            ) : null}
                            {config.agents.map((agent) => (
                              <option key={agent.id} value={agent.id}>
                                {agentOptionLabel(agent)}
                              </option>
                            ))}
                          </select>
                          {config.canEdit ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={!dirty || saving}
                                onClick={() => void saveBinding(assistant, selected)}
                              >
                                {saving ? ASSISTANT_CONFIG_COPY.saving : ASSISTANT_CONFIG_COPY.save}
                              </Button>
                              {assistant.source === "configured" ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={saving}
                                  onClick={() => void saveBinding(assistant, "")}
                                >
                                  {ASSISTANT_CONFIG_COPY.resetDefault}
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                        {rowErrors[assistant.kind] ? (
                          <p role="alert" className="text-caption text-destructive">
                            {rowErrors[assistant.kind]}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
