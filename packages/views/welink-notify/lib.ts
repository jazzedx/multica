import type {
  WelinkAlertLevel,
  WelinkEventDefinition,
  WelinkFrequencyWindow,
  WelinkNotifyEvent,
  WelinkNotifyPolicy,
  WelinkNotifyTemplate,
} from "@multica/core/welink-notify";

/** The custom ops-alert trigger wording: 监测到A / 监测到B / 监测到C. */
export const OPS_TRIGGER_LEVELS: { value: WelinkAlertLevel; labelKey: "a" | "b" | "c" }[] = [
  { value: "critical", labelKey: "a" },
  { value: "warning", labelKey: "b" },
  { value: "info", labelKey: "c" },
];

export function opsTriggerLabelKey(level: string | null | undefined): "a" | "b" | "c" {
  const match = OPS_TRIGGER_LEVELS.find((item) => item.value === level);
  return match?.labelKey ?? "b";
}

export const FREQUENCY_WINDOWS: WelinkFrequencyWindow[] = ["once", "15m", "30m", "2h", "24h"];

export function normalizeFrequencyWindow(value: string | null | undefined): WelinkFrequencyWindow {
  if (value === "once" || value === "15m" || value === "30m" || value === "2h" || value === "24h") {
    return value;
  }
  return "once";
}

/** The ops_alert trigger level a policy currently filters on. */
export function policyTriggerLevel(policy: {
  condition?: Record<string, { op: string; val: string }>;
  min_level?: WelinkAlertLevel | null;
}): WelinkAlertLevel {
  const val = policy.condition?.level?.val;
  if (val === "critical" || val === "warning" || val === "info") return val;
  if (policy.min_level) return policy.min_level;
  return "warning";
}

export function policyToDraft(policy: WelinkNotifyPolicy): WelinkNotifyPolicy {
  return {
    ...policy,
    condition: policy.condition ?? {},
    frequency: policy.frequency?.dedupe_window
      ? policy.frequency
      : { dedupe_window: policy.event === "ops_alert" ? "2h" : "once" },
    recipient_group_ids: policy.recipient_group_ids ?? [],
    enabled: policy.enabled ?? true,
  };
}

/** Build the payload the saved-policy endpoint expects from a draft row. */
export function toPolicyInput(policy: WelinkNotifyPolicy, index: number) {
  const trigger = policyTriggerLevel(policy);
  const condition: Record<string, { op: string; val: string }> =
    policy.event === "ops_alert" ? { level: { op: ">=", val: trigger } } : {};
  return {
    id: policy.id || undefined,
    event: policy.event,
    condition,
    frequency: { dedupe_window: normalizeFrequencyWindow(policy.frequency?.dedupe_window) },
    recipient_group_ids: policy.recipient_group_ids,
    enabled: policy.enabled,
    sort_order: index,
  };
}

export function defaultTemplateFor(event: WelinkNotifyEvent): WelinkNotifyTemplate {
  if (event === "ops_alert") {
    return {
      event,
      enabled: true,
      title: "【Multica通知】您有一条{事件名}",
      body: [
        "{工作区} · {场景} · {对象}",
        "{告警项}",
        "{明细}",
        "详细请访问: {站点}",
      ],
      variables: ["工作区", "事件名", "场景", "对象", "告警项", "明细", "站点"],
    };
  }
  return {
    event,
    enabled: true,
    title: "【Multica通知】您有一条{事件名}",
    body: ["{工作区} · 任务 {任务号} · {标题}", "详细请访问: {站点}"],
    variables: ["工作区", "事件名", "任务号", "标题", "站点"],
  };
}

export function resolveTemplate(
  event: WelinkNotifyEvent,
  templates: WelinkNotifyTemplate[],
): WelinkNotifyTemplate {
  return templates.find((item) => item.event === event) ?? defaultTemplateFor(event);
}

export function eventLabel(
  event: WelinkNotifyEvent,
  events: WelinkEventDefinition[],
  fallback: (key: WelinkNotifyEvent) => string,
): string {
  const definition = events.find((item) => item.event === event);
  return definition?.label || fallback(event);
}

export function eventSource(
  event: WelinkNotifyEvent,
  events: WelinkEventDefinition[],
  fallback: string,
): string {
  const definition = events.find((item) => item.event === event);
  return definition?.source || fallback;
}
