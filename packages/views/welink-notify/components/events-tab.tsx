"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Plus } from "@multica/ui/icons";
import { Input } from "@multica/ui/components/ui/input";
import { Switch } from "@multica/ui/components/ui/switch";
import { Textarea } from "@multica/ui/components/ui/textarea";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@multica/ui/components/ui/collapsible";
import { cn } from "@multica/ui/lib/utils";
import type {
  WelinkEventCondition,
  WelinkEventRule,
  WelinkNotifyEvent,
} from "@multica/core/welink-notify";
import { WELINK_NOTIFY_EVENTS } from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../i18n";
import {
  CONDITION_OPERATOR_LABELS,
  WELINK_EVENT_SOURCE_SUMMARY,
  WELINK_EVENT_VARIABLES,
  resolveEventRules,
} from "../lib";
import { EventIcon } from "./shared";

const OPERATORS = ["gte", "eq"] as const;

function conditionValueDisplay(value: string, levelLabels: Record<string, string>) {
  if (value === "info" || value === "warning" || value === "critical") return levelLabels[value] ?? value;
  return value;
}

export function WelinkEventsTab({
  eventRules,
  canWrite,
  saving,
  onSaveRule,
}: {
  eventRules: WelinkEventRule[];
  canWrite: boolean;
  saving: boolean;
  onSaveRule: (rule: WelinkEventRule) => void;
}) {
  const { t } = useWelinkNotifyT();
  const [open, setOpen] = useState<Record<WelinkNotifyEvent, boolean>>({ ops_alert: true, blocked_task: true });
  const [drafts, setDrafts] = useState<Record<WelinkNotifyEvent, WelinkEventRule>>(() => ({
    ops_alert: resolveEventRules("ops_alert", eventRules),
    blocked_task: resolveEventRules("blocked_task", eventRules),
  }));
  const [editingCondition, setEditingCondition] = useState<{ event: WelinkNotifyEvent; index: number } | null>(null);
  const [conditionDraft, setConditionDraft] = useState<WelinkEventCondition | null>(null);

  const levelLabels: Record<string, string> = {
    critical: t(($) => $.levels.critical),
    warning: t(($) => $.levels.warning),
    info: t(($) => $.levels.info),
  };

  useEffect(() => {
    setDrafts({
      ops_alert: resolveEventRules("ops_alert", eventRules),
      blocked_task: resolveEventRules("blocked_task", eventRules),
    });
  }, [eventRules]);

  const updateDraft = (event: WelinkNotifyEvent, patch: Partial<WelinkEventRule>) => {
    setDrafts((current) => ({ ...current, [event]: { ...current[event], ...patch } }));
  };

  const saveDraft = (event: WelinkNotifyEvent, next?: WelinkEventRule) => {
    onSaveRule(next ?? drafts[event]);
  };

  const startEditCondition = (event: WelinkNotifyEvent, index: number) => {
    const condition = drafts[event].conditions[index];
    if (!condition) return;
    setEditingCondition({ event, index });
    setConditionDraft({
      ...condition,
      values: [...condition.values],
      operators: [...condition.operators],
    });
  };

  const commitCondition = () => {
    if (!editingCondition || !conditionDraft) return;
    const { event, index } = editingCondition;
    const nextConditions = drafts[event].conditions.map((condition, i) =>
      i === index ? conditionDraft : condition,
    );
    const nextRule = { ...drafts[event], conditions: nextConditions };
    updateDraft(event, { conditions: nextConditions });
    setEditingCondition(null);
    setConditionDraft(null);
    saveDraft(event, nextRule);
  };

  const removeCondition = (event: WelinkNotifyEvent, index: number) => {
    const nextConditions = drafts[event].conditions.filter((_, i) => i !== index);
    const nextRule = { ...drafts[event], conditions: nextConditions };
    updateDraft(event, { conditions: nextConditions });
    saveDraft(event, nextRule);
  };

  const addCondition = (event: WelinkNotifyEvent) => {
    const nextCondition: WelinkEventCondition = {
      field: "level",
      label: t(($) => $.events_tab.level_field),
      type: "enum",
      values: ["info", "warning", "critical"],
      operators: ["gte", "eq"],
    };
    const nextConditions = [...drafts[event].conditions, nextCondition];
    setDrafts((current) => ({ ...current, [event]: { ...current[event], conditions: nextConditions } }));
    setEditingCondition({ event, index: nextConditions.length - 1 });
    setConditionDraft({ ...nextCondition, values: [...nextCondition.values], operators: [...nextCondition.operators] });
  };

  const toggleOperator = (operator: string) => {
    setConditionDraft((current) => {
      if (!current) return current;
      const has = current.operators.includes(operator);
      return {
        ...current,
        operators: has ? current.operators.filter((op) => op !== operator) : [...current.operators, operator],
      };
    });
  };

  return (
    <div className="space-y-4" data-testid="welink-events-tab">
      {WELINK_NOTIFY_EVENTS.map((event) => {
        const rule = drafts[event] ?? resolveEventRules(event, eventRules);
        const isOpen = open[event] ?? true;
        const label = t(($) => $.events[event].label);
        const dirty = JSON.stringify(rule) !== JSON.stringify(resolveEventRules(event, eventRules));
        const variables = WELINK_EVENT_VARIABLES[event];
        return (
          <section
            key={event}
            className="overflow-hidden rounded-xl border border-border bg-card"
            data-testid={`welink-event-card-${event}`}
            data-open={isOpen}
            aria-label={label}
          >
            <Collapsible
              open={isOpen}
              onOpenChange={(next) => setOpen((current) => ({ ...current, [event]: next }))}
            >
              <CollapsibleTrigger
                data-testid={`welink-event-toggle-${event}`}
                className="flex w-full min-w-0 items-center gap-2 px-4 py-3 text-left outline-none transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
              >
                <EventIcon event={event} />
                <span className="shrink-0 text-label font-medium text-foreground">{label}</span>
                <span className="flex-1 truncate text-caption text-muted-foreground">
                  {`source: ${WELINK_EVENT_SOURCE_SUMMARY[event]}`}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-ui-out motion-reduce:transition-none",
                    isOpen && "rotate-180",
                  )}
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="border-t border-border">
                <div className="space-y-5 px-4 py-4">
                  <div className="flex items-center gap-3">
                    <Switch
                      checked={rule.enabled}
                      disabled={!canWrite || saving}
                      onCheckedChange={(checked) => {
                        const nextRule = { ...rule, enabled: checked };
                        updateDraft(event, { enabled: checked });
                        saveDraft(event, nextRule);
                      }}
                      aria-label={t(($) => $.events_tab.enabled)}
                      data-testid={`welink-event-enabled-${event}`}
                    />
                    <span className="text-label text-foreground">
                      {t(($) => $.events_tab.enabled)}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {t(($) => $.events_tab.enabled_hint)}
                    </span>
                  </div>

                  <div className="space-y-2">
                    <p className="text-label text-muted-foreground">{t(($) => $.events_tab.conditions_title)}</p>
                    {rule.conditions.length === 0 ? (
                      <p className="text-label text-muted-foreground" data-testid={`welink-event-conditions-empty-${event}`}>
                        {t(($) => $.events_tab.conditions_empty)}
                      </p>
                    ) : (
                      <div className="overflow-hidden rounded-lg border border-border">
                        <table className="w-full table-fixed border-collapse text-left">
                          <colgroup>
                            <col className="w-[22%]" />
                            <col className="w-[14%]" />
                            <col className="w-[38%]" />
                            <col className="w-[16%]" />
                            <col className="w-[10%]" />
                          </colgroup>
                          <thead>
                            <tr className="border-b border-border text-label text-muted-foreground">
                              <th className="px-3 py-2 font-medium">{t(($) => $.events_tab.columns.field)}</th>
                              <th className="px-3 py-2 font-medium">{t(($) => $.events_tab.columns.type)}</th>
                              <th className="px-3 py-2 font-medium">{t(($) => $.events_tab.columns.values_operators)}</th>
                              <th className="px-3 py-2 font-medium">{t(($) => $.events_tab.columns.operators)}</th>
                              <th className="px-3 py-2 font-medium">{t(($) => $.events_tab.columns.actions)}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rule.conditions.map((condition, index) => {
                              const editing =
                                editingCondition?.event === event &&
                                editingCondition.index === index &&
                                conditionDraft !== null;
                              return (
                                <tr
                                  key={index}
                                  className="border-b border-border last:border-b-0"
                                  data-testid={`welink-condition-row-${event}-${index}`}
                                >
                                  {editing && conditionDraft ? (
                                    <>
                                      <td className="px-3 py-2">
                                        <Input
                                          value={conditionDraft.label}
                                          onChange={(e) =>
                                            setConditionDraft({ ...conditionDraft, label: e.target.value })
                                          }
                                          className="h-8"
                                          aria-label={t(($) => $.events_tab.columns.field)}
                                        />
                                      </td>
                                      <td className="px-3 py-2 text-label text-muted-foreground">
                                        {t(($) => $.events_tab.type_enum)}
                                      </td>
                                      <td className="px-3 py-2">
                                        <Input
                                          value={conditionDraft.values
                                            .map((value) => conditionValueDisplay(value, levelLabels))
                                            .join(", ")}
                                          onChange={(e) => {
                                            const parts = e.target.value
                                              .split(/[,，]/)
                                              .map((part) => part.trim())
                                              .filter(Boolean);
                                            const back = parts.map((part) => {
                                              for (const [key, labelValue] of Object.entries(levelLabels)) {
                                                if (labelValue === part) return key;
                                              }
                                              return part;
                                            });
                                            setConditionDraft({ ...conditionDraft, values: back });
                                          }}
                                          className="h-8"
                                          aria-label={t(($) => $.events_tab.columns.values_operators)}
                                        />
                                      </td>
                                      <td className="px-3 py-2">
                                        <div className="flex items-center gap-1.5">
                                          {OPERATORS.map((operator) => (
                                            <button
                                              key={operator}
                                              type="button"
                                              aria-pressed={conditionDraft.operators.includes(operator)}
                                              onClick={() => toggleOperator(operator)}
                                              className={cn(
                                                "h-7 min-w-7 rounded-md border px-2 text-label transition-colors",
                                                conditionDraft.operators.includes(operator)
                                                  ? "border-border bg-muted text-foreground"
                                                  : "border-input text-muted-foreground hover:bg-muted",
                                              )}
                                            >
                                              {CONDITION_OPERATOR_LABELS[operator]}
                                            </button>
                                          ))}
                                        </div>
                                      </td>
                                      <td className="px-3 py-2">
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            className="text-label text-info hover:underline disabled:opacity-50"
                                            disabled={saving}
                                            onClick={commitCondition}
                                          >
                                            {t(($) => $.policies.save)}
                                          </button>
                                          <button
                                            type="button"
                                            className="text-label text-muted-foreground hover:text-foreground"
                                            onClick={() => {
                                              setEditingCondition(null);
                                              setConditionDraft(null);
                                              if (index >= resolveEventRules(event, eventRules).conditions.length) {
                                                setDrafts((current) => ({
                                                  ...current,
                                                  [event]: resolveEventRules(event, eventRules),
                                                }));
                                              }
                                            }}
                                          >
                                            {t(($) => $.policies.cancel)}
                                          </button>
                                        </div>
                                      </td>
                                    </>
                                  ) : (
                                    <>
                                      <td className="px-3 py-2 text-label text-foreground">
                                        {condition.field === "level"
                                          ? t(($) => $.events_tab.level_field)
                                          : condition.label}
                                      </td>
                                      <td className="px-3 py-2 text-label text-muted-foreground">
                                        {condition.type === "enum" ? t(($) => $.events_tab.type_enum) : condition.type}
                                      </td>
                                      <td className="px-3 py-2 text-label text-foreground">
                                        {`{${condition.values
                                          .map((value) => conditionValueDisplay(value, levelLabels))
                                          .join(", ")}}`}
                                      </td>
                                      <td className="px-3 py-2 text-label text-muted-foreground">
                                        {`{${condition.operators
                                          .map((operator) => CONDITION_OPERATOR_LABELS[operator] ?? operator)
                                          .join(", ")}}`}
                                      </td>
                                      <td className="px-3 py-2">
                                        {canWrite ? (
                                          <div className="flex items-center gap-2">
                                            <button
                                              type="button"
                                              className="text-label text-info hover:underline"
                                              onClick={() => startEditCondition(event, index)}
                                              data-testid={`welink-condition-edit-${event}-${index}`}
                                            >
                                              {t(($) => $.policies.edit)}
                                            </button>
                                            <button
                                              type="button"
                                              className="text-label text-destructive hover:underline"
                                              onClick={() => removeCondition(event, index)}
                                            >
                                              {t(($) => $.events_tab.delete)}
                                            </button>
                                          </div>
                                        ) : null}
                                      </td>
                                    </>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {canWrite ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-label text-info transition-colors hover:underline"
                        onClick={() => addCondition(event)}
                        data-testid={`welink-condition-add-${event}`}
                      >
                        <Plus aria-hidden="true" className="size-3.5" />
                        {t(($) => $.events_tab.add_condition)}
                      </button>
                    ) : null}
                  </div>

                  <div className="space-y-3">
                    <p className="text-label text-muted-foreground">{t(($) => $.events_tab.template_title)}</p>
                    <div className="space-y-1">
                      <label
                        className="block text-label text-muted-foreground"
                        htmlFor={`welink-template-title-${event}`}
                      >
                        {t(($) => $.events_tab.title_label)}
                      </label>
                      <Input
                        id={`welink-template-title-${event}`}
                        value={rule.title_template}
                        disabled={!canWrite}
                        onChange={(e) => updateDraft(event, { title_template: e.target.value })}
                        data-testid={`welink-template-title-${event}`}
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        className="block text-label text-muted-foreground"
                        htmlFor={`welink-template-body-${event}`}
                      >
                        {t(($) => $.events_tab.body_label)}
                      </label>
                      <Textarea
                        id={`welink-template-body-${event}`}
                        value={rule.body_template}
                        disabled={!canWrite}
                        onChange={(e) => updateDraft(event, { body_template: e.target.value })}
                        rows={3}
                        data-testid={`welink-template-body-${event}`}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-caption text-muted-foreground">{t(($) => $.events_tab.variables_label)}</span>
                      {variables.map((variable) => (
                        <span
                          key={variable}
                          className="inline-flex items-center rounded-full border border-border px-2 py-0.5 text-caption text-muted-foreground"
                        >
                          {`{${variable}}`}
                        </span>
                      ))}
                      <span className="text-caption text-muted-foreground">
                        {t(($) => $.events_tab.variables_hint)}
                      </span>
                      {canWrite && dirty ? (
                        <button
                          type="button"
                          className="ml-auto text-label text-info hover:underline disabled:opacity-50"
                          disabled={saving}
                          onClick={() => saveDraft(event)}
                          data-testid={`welink-event-save-${event}`}
                        >
                          {t(($) => $.policies.save)}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </section>
        );
      })}
    </div>
  );
}
