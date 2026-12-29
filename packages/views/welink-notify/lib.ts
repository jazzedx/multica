import type {
  WelinkAlertLevel,
  WelinkEventCondition,
  WelinkEventRule,
  WelinkFrequency,
  WelinkNotifyEvent,
  WelinkNotifyPolicy,
  WelinkPolicyCondition,
} from "@multica/core/welink-notify";

/** Localized condition operator labels used by the condition schema. */
export const CONDITION_OPERATOR_LABELS: Record<string, string> = {
  gte: "≥",
  eq: "=",
};

export const ALERT_LEVEL_ORDER: Record<WelinkAlertLevel, number> = {
  info: 0,
  warning: 1,
  critical: 2,
};

export const WELINK_EVENT_VARIABLES: Record<WelinkNotifyEvent, string[]> = {
  ops_alert: ["工作区", "事件名", "场景", "对象", "告警项", "明细", "站点"],
  blocked_task: ["工作区", "事件名", "任务号", "标题", "站点"],
};

export const WELINK_EVENT_SOURCE_SUMMARY: Record<WelinkNotifyEvent, string> = {
  ops_alert: "采样告警 · 每 60s 评估",
  blocked_task: "状态转换 · 进入阻塞时",
};

/** Code-maintained defaults, matching the backend so a payload without
 * `event_rules` still renders meaningful rules. */
export function defaultEventRule(event: WelinkNotifyEvent): WelinkEventRule {
  if (event === "ops_alert") {
    return {
      event,
      enabled: true,
      conditions: [
        {
          field: "level",
          label: "级别",
          type: "enum",
          values: ["info", "warning", "critical"],
          operators: ["gte", "eq"],
        },
      ],
      title_template: "【Multica通知】您有一条{事件名}",
      body_template: "{工作区}·{场景}·{对象}{告警项}\n{明细}\n详细请访问：{站点}",
    };
  }
  return {
    event,
    enabled: true,
    conditions: [],
    title_template: "【Multica通知】您有一条{事件名}",
    body_template: "{工作区}·任务 {任务号}·{标题}\n详细请访问：{站点}",
  };
}

export function resolveEventRules(event: WelinkNotifyEvent, rules: WelinkEventRule[]): WelinkEventRule {
  return rules.find((rule) => rule.event === event) ?? defaultEventRule(event);
}

/** The condition options a policy editor offers for an event, derived from
 * the event's condition schema. */
export function conditionValueOptions(
  event: WelinkNotifyEvent,
  rule: WelinkEventRule,
): { field: string; label: string; value: string; operator: string }[] {
  const out: { field: string; label: string; value: string; operator: string }[] = [];
  for (const condition of rule.conditions) {
    if (condition.field !== "level") continue;
    for (const value of condition.values) {
      if (!isAlertLevel(value)) continue;
      for (const operator of condition.operators) {
        if (operator !== "gte" && operator !== "eq") continue;
        out.push({ field: condition.field, label: condition.label || "级别", value, operator });
      }
    }
  }
  if (out.length > 0) return out;
  if (event === "ops_alert") {
    return (["info", "warning", "critical"] as const).flatMap((value) =>
      ["gte", "eq"].map((operator) => ({ field: "level", label: "级别", value, operator })),
    );
  }
  return [];
}

export function isAlertLevel(value: string): value is WelinkAlertLevel {
  return value === "info" || value === "warning" || value === "critical";
}

export function conditionValueLabel(value: string, levelLabels: Record<string, string>): string {
  if (value === "info" || value === "warning" || value === "critical") return levelLabels[value] ?? value;
  return value;
}

/** "级别 ≥ 警告" — the display text of a policy's trigger condition. */
export function conditionText(
  condition: WelinkPolicyCondition | null | undefined,
  labels: {
    level: Record<string, string>;
    operator: Record<string, string>;
    empty: string;
    field?: Record<string, string>;
  },
): string {
  if (!condition || !condition.field) return labels.empty;
  const field = labels.field?.[condition.field] ?? (condition.field === "level" ? "级别" : condition.field);
  const value = conditionValueLabel(condition.value, labels.level);
  const operator = labels.operator[condition.operator] ?? condition.operator;
  return `${field} ${operator} ${value}`;
}

export function defaultPolicyCondition(rule: WelinkEventRule): WelinkPolicyCondition | null {
  if (rule.conditions.length === 0) return null;
  const condition = rule.conditions[0];
  if (!condition) return null;
  if (condition.field === "level") {
    const value = condition.values.includes("warning")
      ? "warning"
      : condition.values[0] ?? "warning";
    const operator = condition.operators.includes("gte")
      ? "gte" as const
      : condition.operators.includes("eq")
        ? "eq" as const
        : "gte" as const;
    return { field: "level", operator, value };
  }
  return {
    field: condition.field,
    operator: condition.operators.includes("eq") ? "eq" : "gte",
    value: condition.values[0] ?? "",
  };
}

export function policyMinLevel(
  event: WelinkNotifyEvent,
  condition: WelinkPolicyCondition | null,
): WelinkAlertLevel | null {
  if (event !== "ops_alert") return null;
  if (condition && isAlertLevel(condition.value)) return condition.value;
  return "warning";
}

export function conditionSchemaValues(condition: WelinkEventCondition): string[] {
  return condition.values.map((value) => (isAlertLevel(value) ? value : value));
}

export function frequencyOptions(): WelinkFrequency[] {
  return ["once", "dedupe_15m", "dedupe_30m", "dedupe_2h", "dedupe_24h"];
}

/** Build the payload the saved-policy endpoint expects from a draft row. */
export function toPolicyInput(policy: {
  event: WelinkNotifyEvent;
  condition: WelinkPolicyCondition | null;
  frequency: WelinkFrequency;
  enabled: boolean;
  recipient_ids: string[];
  group_ids: string[];
}) {
  return {
    event: policy.event,
    min_level: policyMinLevel(policy.event, policy.condition),
    frequency: policy.frequency,
    enabled: policy.enabled,
    condition: policy.event === "ops_alert" ? policy.condition : null,
    recipient_ids: policy.recipient_ids,
    group_ids: policy.group_ids,
  };
}

export function policyToDraft(policy: WelinkNotifyPolicy): WelinkNotifyPolicy {
  return {
    ...policy,
    frequency: policy.frequency ?? "once",
    enabled: policy.enabled ?? true,
    condition: policy.condition ?? null,
    group_ids: policy.group_ids ?? [],
    recipient_ids: policy.recipient_ids ?? [],
  };
}
