package pipeline

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// ValidationError says why a declaration cannot be seeded. It is returned
// before anything is written, so a broken declaration never lands half-seeded.
type ValidationError struct {
	Message string
}

func (e *ValidationError) Error() string { return e.Message }

func invalid(format string, args ...any) error {
	return &ValidationError{Message: fmt.Sprintf(format, args...)}
}

// Validate checks a declaration against the rules seeding cannot recover from:
// a column key it cannot address, a route out of the workflow, an executor it
// cannot resolve, a person column the platform would not read as a gate, and
// text the catalog or the workflow engine would reject at write time.
//
// The gate rules are the ones that would otherwise fail silently: the workbench
// reads a person-handled column as a gate only between two AI stages — an agent
// or a squad handles the column after it, and some column before it already has
// a handler. A column marked MemberExit is deliberately an exception exit
// rather than a gate, so it may end a path without an agent or squad after it.
// The first column is the exception: it is where an issue enters the
// pipeline, an entry station rather than a gate, so it may be handed to a
// person with nothing before it.
func Validate(decl Declaration) error {
	if strings.TrimSpace(decl.WorkflowName) == "" || utf8.RuneCountInString(decl.WorkflowName) > MaxNameRunes {
		return invalid("workflow name must be 1-%d characters", MaxNameRunes)
	}
	if utf8.RuneCountInString(decl.WorkflowDescription) > MaxDescriptionRunes {
		return invalid("workflow description must be at most %d characters", MaxDescriptionRunes)
	}
	if len(decl.Columns) == 0 {
		return invalid("a pipeline needs at least one column")
	}
	if len(decl.Columns) > MaxColumns {
		return invalid("a pipeline can have at most %d columns", MaxColumns)
	}

	keys := make(map[string]bool, len(decl.Columns))
	for index, column := range decl.Columns {
		if strings.TrimSpace(column.Key) == "" {
			return invalid("column %d has no key", index+1)
		}
		if keys[column.Key] {
			return invalid("column key %q appears more than once", column.Key)
		}
		keys[column.Key] = true
	}
	if !keys[decl.InitialStatusKey] {
		return invalid("initial column %q is not one of the pipeline's columns", decl.InitialStatusKey)
	}

	// Nothing hands work to a person column that no agent or squad column
	// precedes, so the workbench would draw it as an ordinary station instead
	// of a gate. The first column is exempt: it is the pipeline's entry station.
	handedTo := false
	for index, column := range decl.Columns {
		switch column.Executor.Kind {
		case ExecutorAgent, ExecutorSquad:
			handedTo = true
		case ExecutorMember:
			if index > 0 && !handedTo {
				return invalid("column %q is handed to a person but no agent or squad handles a column before it: it is only read as a gate between two AI stages, and only the first column may be a person's entry station", column.Key)
			}
		case ExecutorNone:
		}
	}

	for index, column := range decl.Columns {
		if strings.TrimSpace(column.Name) == "" || utf8.RuneCountInString(column.Name) > MaxNameRunes {
			return invalid("column %q name must be 1-%d characters", column.Key, MaxNameRunes)
		}
		if utf8.RuneCountInString(column.Description) > MaxDescriptionRunes {
			return invalid("column %q description must be at most %d characters", column.Key, MaxDescriptionRunes)
		}
		if utf8.RuneCountInString(column.Instructions) > MaxInstructionsRunes {
			return invalid("column %q instructions must be at most %d characters", column.Key, MaxInstructionsRunes)
		}
		if err := validateExecutor(column); err != nil {
			return err
		}
		if column.ConfirmBeforeAdvance && column.Executor.Kind != ExecutorAgent && column.Executor.Kind != ExecutorSquad {
			return invalid("column %q waits for confirmation but is not handled by an agent or squad", column.Key)
		}
		if column.Skippable && (column.Category == "done" || column.Category == "closed") {
			return invalid("column %q is terminal and cannot be skippable", column.Key)
		}
		for _, route := range []string{column.NextStatusKey, column.BackStatusKey} {
			if route != "" && (route == column.Key || !keys[route]) {
				return invalid("column %q routes to %q, which is not another column of this pipeline", column.Key, route)
			}
		}
		if column.Executor.Kind == ExecutorMember && !column.MemberExit {
			nextKey := column.NextStatusKey
			if nextKey == "" && index+1 < len(decl.Columns) {
				nextKey = decl.Columns[index+1].Key
			}
			var next *Column
			for i := range decl.Columns {
				if decl.Columns[i].Key == nextKey {
					next = &decl.Columns[i]
					break
				}
			}
			if next == nil {
				return invalid("column %q is handed to a person but ends the pipeline: it is only read as a gate when an agent or squad handles the column after it", column.Key)
			}
			if next.Executor.Kind != ExecutorAgent && next.Executor.Kind != ExecutorSquad {
				return invalid("column %q is handed to a person but the column after it is handled by %q: it is only read as a gate when an agent or squad handles the column after it", column.Key, next.Executor.Kind)
			}
		}
	}
	for declaredKey, legacyKey := range decl.LegacyStatusKeys {
		if strings.TrimSpace(declaredKey) == "" || strings.TrimSpace(legacyKey) == "" {
			return invalid("legacy status key mapping must not have an empty key or value")
		}
		if !keys[declaredKey] {
			return invalid("legacy status key %q maps %q, which is not one of the pipeline's columns", legacyKey, declaredKey)
		}
		if legacyKey == declaredKey {
			return invalid("column %q maps its legacy status key to itself", declaredKey)
		}
		if keys[legacyKey] {
			return invalid("column %q maps legacy status key %q, which is another column of this pipeline", declaredKey, legacyKey)
		}
	}
	for _, squad := range decl.Squads {
		if err := validateSquad(squad); err != nil {
			return err
		}
	}
	return nil
}

// validateExecutor checks that the column names someone seeding can resolve: an
// agent by name, a squad by name with a leader among its own members, or a
// person, who needs no lookup.
func validateExecutor(column Column) error {
	executor := column.Executor
	switch executor.Kind {
	case ExecutorAgent:
		if strings.TrimSpace(executor.Agent.Name) == "" {
			return invalid("column %q hands off to an agent without a name", column.Key)
		}
	case ExecutorSquad:
		if strings.TrimSpace(executor.Squad.Name) == "" {
			return invalid("column %q hands off to a squad without a name", column.Key)
		}
		return validateSquad(executor.Squad)
	case ExecutorMember, ExecutorNone:
	default:
		return invalid("column %q has unknown executor %q", column.Key, executor.Kind)
	}
	return nil
}

// validateSquad checks the squad a column hands to or the declaration groups
// its agents into: it must be named, staff at least one named member and be
// led by one of its own members.
func validateSquad(squad Squad) error {
	if strings.TrimSpace(squad.Name) == "" {
		return invalid("squad without a name")
	}
	if len(squad.Members) == 0 {
		return invalid("squad %q has no members", squad.Name)
	}
	members := make(map[string]bool, len(squad.Members))
	for _, member := range squad.Members {
		if strings.TrimSpace(member.Name) == "" {
			return invalid("squad %q has a member without a name", squad.Name)
		}
		members[agentKey(member.Name)] = true
	}
	if !members[agentKey(squad.Leader)] {
		return invalid("squad %q is led by %q, which is not one of its members", squad.Name, squad.Leader)
	}
	return nil
}

// agentKey is how a declaration refers to an agent already in the roster.
func agentKey(name string) string { return strings.ToLower(name) }
