package welink

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Condition is a policy's declarative filter: schema field name -> comparison.
// An empty condition matches every occurrence of the event.
type Condition map[string]ConditionExpr

// ConditionExpr is one field comparison: operator and value.
type ConditionExpr struct {
	Op  string `json:"op"`
	Val string `json:"val"`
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
// condition. The evaluator is generic: it reads the event's declared condition
// schema (enum ordering and allowed operators) and never names an event.
func EvaluateCondition(def EventDefinition, cond Condition, fields map[string]string) bool {
	if len(cond) == 0 {
		return true
	}
	for fieldName, expr := range cond {
		field, ok := conditionField(def, fieldName)
		if !ok {
			return false
		}
		actual := strings.TrimSpace(fields[fieldName])
		if actual == "" {
			return false
		}
		if !matchConditionField(field, actual, expr) {
			return false
		}
	}
	return true
}

// ValidateCondition rejects a condition that the event's schema does not
// declare: unknown field, unknown operator or a value outside the enum.
func ValidateCondition(def EventDefinition, cond Condition) error {
	for fieldName, expr := range cond {
		field, ok := conditionField(def, fieldName)
		if !ok {
			return fmt.Errorf("unknown condition field %q for event %s", fieldName, def.Event)
		}
		op := canonicalOperator(expr.Op)
		if op == "" {
			return fmt.Errorf("unknown condition operator %q", expr.Op)
		}
		if !operatorAllowed(field, op) {
			return fmt.Errorf("operator %q is not allowed for condition field %q", expr.Op, fieldName)
		}
		if field.Type == conditionTypeEnum {
			if _, ok := enumRank(field, expr.Val); !ok {
				return fmt.Errorf("value %q is not allowed for condition field %q", expr.Val, fieldName)
			}
		}
	}
	return nil
}

func matchConditionField(field ConditionField, actual string, expr ConditionExpr) bool {
	op := canonicalOperator(expr.Op)
	if op == "" {
		return false
	}
	if field.Type == conditionTypeEnum {
		actualRank, ok := enumRank(field, actual)
		if !ok {
			return false
		}
		expectedRank, ok := enumRank(field, expr.Val)
		if !ok {
			return false
		}
		switch op {
		case ConditionOpGte:
			return actualRank >= expectedRank
		case ConditionOpEq:
			return actualRank == expectedRank
		}
		return false
	}
	// Non-enum fields compare by equality.
	return op == ConditionOpEq && strings.EqualFold(actual, strings.TrimSpace(expr.Val))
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

func operatorAllowed(field ConditionField, op string) bool {
	for _, allowed := range field.Operators {
		if canonicalOperator(allowed.Value) == op {
			return true
		}
	}
	return false
}

// enumRank returns a value's rank in the schema's ordered Values slice.
func enumRank(field ConditionField, value string) (int, bool) {
	for i, candidate := range field.Values {
		if candidate.Value == value {
			return i, true
		}
	}
	return 0, false
}
