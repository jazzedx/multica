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

	conditionTypeEnum = "enum"
)

// ConditionValue is one allowed value of an enum condition field. The slice
// order is the field's rank, low to high.
type ConditionValue struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// ConditionOperator is one operator a condition field accepts.
type ConditionOperator struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// ConditionField is one field of an event's condition schema.
type ConditionField struct {
	Field     string              `json:"field"`
	Label     string              `json:"label"`
	Type      string              `json:"type"`
	Values    []ConditionValue    `json:"values"`
	Operators []ConditionOperator `json:"operators"`
}

// EventTemplate is the notification-center card copy for an event. Title and
// each Body line may carry {变量} placeholders filled from the event Fields.
type EventTemplate struct {
	Title     string   `json:"title"`
	Body      []string `json:"body"`
	Variables []string `json:"variables"`
}

// EventDefinition is one catalog event: its label, condition schema and
// notification template.
type EventDefinition struct {
	Event           string           `json:"event"`
	Label           string           `json:"label"`
	Source          string           `json:"source"`
	Scene           string           `json:"scene"`
	ConditionSchema []ConditionField `json:"condition_schema"`
	Template        EventTemplate    `json:"template"`
}

var eventCatalog = []EventDefinition{
	{
		Event:  EventOpsAlert,
		Label:  "运维告警",
		Source: "采样告警 · 每 60s 评估",
		Scene:  OpsBoardScene,
		ConditionSchema: []ConditionField{
			{
				Field: "level",
				Label: "级别",
				Type:  conditionTypeEnum,
				Values: []ConditionValue{
					{Value: LevelInfo, Label: "信息"},
					{Value: LevelWarning, Label: "警告"},
					{Value: LevelCritical, Label: "严重"},
				},
				Operators: []ConditionOperator{
					{Value: ConditionOpGte, Label: "≥"},
					{Value: ConditionOpEq, Label: "="},
				},
			},
		},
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
		Event:           EventBlockedTask,
		Label:           "阻塞任务",
		Source:          "状态转换 · 进入阻塞时",
		Scene:           "阻塞任务",
		ConditionSchema: []ConditionField{},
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

func conditionField(def EventDefinition, name string) (ConditionField, bool) {
	for _, field := range def.ConditionSchema {
		if field.Field == name {
			return field, true
		}
	}
	return ConditionField{}, false
}
