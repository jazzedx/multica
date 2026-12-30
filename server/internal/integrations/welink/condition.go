package welink

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Condition is a policy's declarative filter: field name -> comparison.
// An empty condition matches every occurrence of the event.
//
// Only the ops alert event filters, and only by its alert level, which the
// notification trigger dropdown exposes as 监测到严重 / 监测到警告
// (critical / warning). This is a customization until the events have enough
// samples for a shared schema.
type Condition map[string]ConditionExpr

// ConditionExpr is one field comparison: operator and value.
type ConditionExpr struct {
	Op  string `json:"op"`
	Val string `json:"val"`
}

// opsAlertLevels ranks the ops alert levels low to high. Only warning and
// critical are offered: the "info" level is not a notification trigger.
var opsAlertLevels = []string{LevelWarning, LevelCritical}

func levelRank(level string) (int, bool) {
	level = strings.TrimSpace(level)
	for i, candidate := range opsAlertLevels {
		if candidate == level {
			return i, true
		}
	}
	return 0, false
}

// ParseCondition decodes the stored condition JSON. Empty or null input is an
// empty (match-all) condition.
func ParseCondition(raw []byte) (Condition, error) {
	cond := Condition{}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return cond, nil
	}
	if err := json.Unmarshal(raw, &cond); err != nil {
		return nil, fmt.Errorf("weLink condition: %w", err)
	}
	if cond == nil {
		cond = Condition{}
	}
	return cond, nil
}

// EvaluateCondition reports whether an event occurrence matches the policy's
// condition. Only ops_alert supports a condition (its level).
func EvaluateCondition(def EventDefinition, cond Condition, fields map[string]string) bool {
	if len(cond) == 0 {
		return true
	}
	if def.Event != EventOpsAlert {
		return false
	}
	for fieldName, expr := range cond {
		if fieldName != "level" {
			return false
		}
		actualRank, ok := levelRank(fields["level"])
		if !ok {
			return false
		}
		expectedRank, ok := levelRank(expr.Val)
		if !ok {
			return false
		}
		switch canonicalOperator(expr.Op) {
		case ConditionOpGte:
			if actualRank < expectedRank {
				return false
			}
		case ConditionOpEq:
			if actualRank != expectedRank {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// ValidateCondition rejects a condition outside the fixed ops_alert levels.
func ValidateCondition(def EventDefinition, cond Condition) error {
	if len(cond) == 0 {
		return nil
	}
	if def.Event != EventOpsAlert {
		return fmt.Errorf("event %s has no trigger condition", def.Event)
	}
	for fieldName, expr := range cond {
		if fieldName != "level" {
			return fmt.Errorf("unknown condition field %q", fieldName)
		}
		op := canonicalOperator(expr.Op)
		if op != ConditionOpGte && op != ConditionOpEq {
			return fmt.Errorf("unknown condition operator %q", expr.Op)
		}
		if _, ok := levelRank(expr.Val); !ok {
			return fmt.Errorf("value %q is not allowed for condition field %q", expr.Val, fieldName)
		}
	}
	return nil
}

func canonicalOperator(op string) string {
	switch strings.TrimSpace(op) {
	case ">=", "≥", "gte":
		return ConditionOpGte
	case "=", "==", "eq":
		return ConditionOpEq
	}
	return ""
}
