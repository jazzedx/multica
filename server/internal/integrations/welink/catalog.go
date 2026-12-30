package welink

// Event catalog (VTX-521).
//
// The catalog is maintained in code: each event declares its condition schema
// and its notification template. Adding an event is a new EventDefinition here
// plus an emitter that fills Fields; the matcher and the renderer stay generic,
// and the queue/policy tables carry no event CHECK.
//
// A condition is a JSON object keyed by a schema field:
//
//	{"level":{"op":">=","val":"warning"}}
//
// An empty condition matches every occurrence of the event.

// Condition operators. The catalog declares the canonical spelling; evaluation
// also accepts the common aliases (≥, gte, eq).
const (
	ConditionOpGte = ">="
	ConditionOpEq  = "="
)

// EventTemplate is the notification-center card copy for an event. Title and
// each Body line may carry {变量} placeholders filled from the event Fields.
type EventTemplate struct {
	Title     string   `json:"title"`
	Body      []string `json:"body"`
	Variables []string `json:"variables"`
}

// EventDefinition is one catalog event: its label and notification template.
// Trigger conditions are a fixed customization per event (ops alerts filter by
// level; blocked tasks have no condition), not an editable schema.
type EventDefinition struct {
	Event    string        `json:"event"`
	Label    string        `json:"label"`
	Source   string        `json:"source"`
	Scene    string        `json:"scene"`
	Template EventTemplate `json:"template"`
}

var eventCatalog = []EventDefinition{
	{
		Event:  EventOpsAlert,
		Label:  "运维告警",
		Source: "来自运维看板，采样周期 60s 内可触发",
		Scene:  OpsBoardScene,
		Template: EventTemplate{
			Title: "【Multica通知】您有一条{事件名}",
			Body: []string{
				"{工作区} · {场景} · {对象}",
				"{告警项}",
				"{明细}",
				"详细请访问: {站点}",
			},
			Variables: []string{"工作区", "事件名", "场景", "对象", "告警项", "明细", "站点"},
		},
	},
	{
		Event:  EventAgentNotification,
		Label:  "智能体通知",
		Source: "由智能体通过 WeLink MCP 发送给发起人本人",
		Scene:  "智能体通知",
		Template: EventTemplate{
			Title: "{标题}",
			Body: []string{
				"{正文}",
			},
			Variables: []string{"标题", "正文"},
		},
	},
	{
		Event:  EventBlockedTask,
		Label:  "阻塞任务",
		Source: "来自工作区任务面板，任务阻塞时可触发",
		Scene:  "阻塞任务",
		Template: EventTemplate{
			Title: "【Multica通知】您有一条{事件名}",
			Body: []string{
				"{工作区} · 任务 {任务号} · {标题}",
				"详细请访问: {站点}",
			},
			Variables: []string{"工作区", "事件名", "任务号", "标题", "站点"},
		},
	},
}

// EventCatalog returns a copy of the code-maintained event catalog.
func EventCatalog() []EventDefinition {
	out := make([]EventDefinition, len(eventCatalog))
	copy(out, eventCatalog)
	return out
}

// LookupEvent finds one event's definition.
func LookupEvent(event string) (EventDefinition, bool) {
	for _, def := range eventCatalog {
		if def.Event == event {
			return def, true
		}
	}
	return EventDefinition{}, false
}

// DefaultFrequency returns the dedupe window a policy for the event uses when
// none is configured: alerts dedupe for two hours, blocked tasks once per
// issue.
func DefaultFrequency(event string) string {
	if event == EventOpsAlert {
		return "2h"
	}
	return "once"
}
