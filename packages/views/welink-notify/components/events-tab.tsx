"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "@multica/ui/icons";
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
  WelinkEventDefinition,
  WelinkNotifyEvent,
  WelinkNotifyTemplate,
} from "@multica/core/welink-notify";
import { WELINK_NOTIFY_EVENTS } from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../i18n";
import { resolveTemplate } from "../lib";
import { EventIcon } from "./shared";

/** 通知模板: the event's enable switch and notification-center card copy. */
export function WelinkEventsTab({
  events,
  templates,
  canWrite,
  saving,
  onSaveTemplate,
}: {
  events: WelinkEventDefinition[];
  templates: WelinkNotifyTemplate[];
  canWrite: boolean;
  saving: boolean;
  onSaveTemplate: (template: WelinkNotifyTemplate) => void;
}) {
  const { t } = useWelinkNotifyT();
  const [open, setOpen] = useState<Record<WelinkNotifyEvent, boolean>>({
    ops_alert: true,
    blocked_task: true,
  });
  const [drafts, setDrafts] = useState<Record<WelinkNotifyEvent, WelinkNotifyTemplate>>(() => ({
    ops_alert: resolveTemplate("ops_alert", templates),
    blocked_task: resolveTemplate("blocked_task", templates),
  }));

  useEffect(() => {
    setDrafts({
      ops_alert: resolveTemplate("ops_alert", templates),
      blocked_task: resolveTemplate("blocked_task", templates),
    });
  }, [templates]);

  const updateDraft = (event: WelinkNotifyEvent, patch: Partial<WelinkNotifyTemplate>) => {
    setDrafts((current) => ({ ...current, [event]: { ...current[event], ...patch } }));
  };

  const saveDraft = (event: WelinkNotifyEvent, next?: WelinkNotifyTemplate) => {
    onSaveTemplate(next ?? drafts[event]);
  };

  const labelOf = (event: WelinkNotifyEvent) =>
    events.find((item) => item.event === event)?.label || t(($) => $.events[event].label);
  const sourceOf = (event: WelinkNotifyEvent) =>
    events.find((item) => item.event === event)?.source || "";

  return (
    <div className="space-y-4" data-testid="welink-templates-tab">
      {WELINK_NOTIFY_EVENTS.map((event) => {
        const stored = resolveTemplate(event, templates);
        const draft = drafts[event] ?? stored;
        const isOpen = open[event] ?? true;
        const label = labelOf(event);
        const source = sourceOf(event);
        const dirty = JSON.stringify(draft) !== JSON.stringify(stored);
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
                  {source ? `source: ${source}` : null}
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
                <div className="space-y-4 px-4 py-4">
                  <div className="flex items-center gap-3">
                    <Switch
                      checked={draft.enabled}
                      disabled={!canWrite || saving}
                      onCheckedChange={(checked) => {
                        const next = { ...draft, enabled: checked };
                        updateDraft(event, { enabled: checked });
                        saveDraft(event, next);
                      }}
                      aria-label={t(($) => $.events_tab.enabled)}
                      data-testid={`welink-event-enabled-${event}`}
                    />
                    <span className="text-label text-foreground">{t(($) => $.events_tab.enabled)}</span>
                  </div>

                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label
                        className="block text-label text-muted-foreground"
                        htmlFor={`welink-template-title-${event}`}
                      >
                        {t(($) => $.events_tab.title_label)}
                      </label>
                      <Input
                        id={`welink-template-title-${event}`}
                        value={draft.title}
                        disabled={!canWrite}
                        onChange={(e) => updateDraft(event, { title: e.target.value })}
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
                        value={draft.body.join("\n")}
                        disabled={!canWrite}
                        onChange={(e) => updateDraft(event, { body: e.target.value.split("\n") })}
                        rows={4}
                        data-testid={`welink-template-body-${event}`}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-caption text-muted-foreground">
                        {t(($) => $.events_tab.variables_label)}
                      </span>
                      {draft.variables.map((variable) => (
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
