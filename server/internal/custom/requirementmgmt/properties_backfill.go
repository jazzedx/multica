package requirementmgmt

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// propertyDefinition is one seeded (or pre-existing same-name) definition the
// backfill reads: its row id and the select options its config carries.
type propertyDefinition struct {
	ID      string
	Options []propertyOption
}

const (
	selectPropertiesSQL = `SELECT id::text, config FROM issue_property
 WHERE workspace_id = $1 AND name = $2 AND archived_at IS NULL
 ORDER BY created_at
 LIMIT 1`
	selectRequirementIssuesSQL = `SELECT i.id, i.properties
  FROM issue i
  JOIN issue_to_label itl ON itl.issue_id = i.id
  JOIN issue_label l ON l.id = itl.label_id
 WHERE i.workspace_id = $1 AND l.workspace_id = $1 AND l.name = $2
 ORDER BY i.created_at`
	updateIssuePropertiesSQL = `UPDATE issue
   SET properties = properties || $3::jsonb
 WHERE id = $1 AND workspace_id = $2`
)

// backfillRequirementProperties fills the MULT-92 defaults on every existing
// requirement issue of one workspace: 需求类型=标准 when missing, and
// 起始阶段=调研 (standard) / 研发 (lightweight) when missing. It never
// overwrites a stored value.
func backfillRequirementProperties(ctx context.Context, tx pgx.Tx, workspaceID pgtype.UUID) error {
	typeDef, err := loadPropertyDefinition(ctx, tx, workspaceID, RequirementTypePropertyName)
	if err != nil {
		return err
	}
	phaseDef, err := loadPropertyDefinition(ctx, tx, workspaceID, StartPhasePropertyName)
	if err != nil {
		return err
	}
	if typeDef == nil || phaseDef == nil {
		return nil
	}

	rows, err := tx.Query(ctx, selectRequirementIssuesSQL, workspaceID, RequirementLabelName)
	if err != nil {
		return fmt.Errorf("list requirement issues to backfill: %w", err)
	}
	type issueRow struct {
		id         pgtype.UUID
		properties []byte
	}
	var issues []issueRow
	for rows.Next() {
		var row issueRow
		if err := rows.Scan(&row.id, &row.properties); err != nil {
			rows.Close()
			return fmt.Errorf("read requirement issue to backfill: %w", err)
		}
		issues = append(issues, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read requirement issues to backfill: %w", err)
	}

	for _, issue := range issues {
		var existing map[string]json.RawMessage
		if len(issue.properties) > 0 {
			if err := json.Unmarshal(issue.properties, &existing); err != nil {
				return fmt.Errorf("decode issue properties: %w", err)
			}
		}
		changes := requirementPropertyBackfill(existing, *typeDef, *phaseDef)
		if len(changes) == 0 {
			continue
		}
		encoded, err := json.Marshal(changes)
		if err != nil {
			return fmt.Errorf("encode issue properties: %w", err)
		}
		if _, err := tx.Exec(ctx, updateIssuePropertiesSQL, issue.id, workspaceID, encoded); err != nil {
			return fmt.Errorf("update requirement issue properties: %w", err)
		}
	}
	return nil
}

func loadPropertyDefinition(ctx context.Context, tx pgx.Tx, workspaceID pgtype.UUID, name string) (*propertyDefinition, error) {
	rows, err := tx.Query(ctx, selectPropertiesSQL, workspaceID, name)
	if err != nil {
		return nil, fmt.Errorf("load property %q: %w", name, err)
	}
	defer rows.Close()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("load property %q: %w", name, err)
		}
		return nil, nil
	}
	var id string
	var config []byte
	if err := rows.Scan(&id, &config); err != nil {
		return nil, fmt.Errorf("read property %q: %w", name, err)
	}
	def := &propertyDefinition{ID: id, Options: parseOptionConfig(config)}
	return def, nil
}

func parseOptionConfig(config []byte) []propertyOption {
	if len(config) == 0 {
		return nil
	}
	var parsed struct {
		Options []propertyOption `json:"options"`
	}
	if err := json.Unmarshal(config, &parsed); err != nil {
		return nil
	}
	return parsed.Options
}

func optionNameByID(options []propertyOption, id string) string {
	for _, option := range options {
		if option.ID == id {
			return option.Name
		}
	}
	return ""
}

func optionIDByName(options []propertyOption, name string) string {
	for _, option := range options {
		if option.Name == name {
			return option.ID
		}
	}
	return ""
}

// requirementPropertyBackfill is the pure defaulting rule: existing valid
// values win; a missing or unknown 需求类型 becomes 标准, and a missing
// 起始阶段 becomes the type's start (标准→调研, 轻量→研发).
func requirementPropertyBackfill(existing map[string]json.RawMessage, typeDef, phaseDef propertyDefinition) map[string]string {
	storedType := ""
	if raw, ok := existing[typeDef.ID]; ok {
		var value string
		if json.Unmarshal(raw, &value) == nil {
			storedType = optionNameByID(typeDef.Options, value)
		}
	}
	effectiveType := storedType
	changes := map[string]string{}
	if effectiveType != RequirementTypeStandard && effectiveType != RequirementTypeLightweight {
		effectiveType = RequirementTypeStandard
		if optionID := optionIDByName(typeDef.Options, RequirementTypeStandard); optionID != "" {
			changes[typeDef.ID] = optionID
		}
	}

	storedPhase := ""
	if raw, ok := existing[phaseDef.ID]; ok {
		var value string
		if json.Unmarshal(raw, &value) == nil {
			storedPhase = optionNameByID(phaseDef.Options, value)
		}
	}
	if storedPhase != StartPhaseResearch && storedPhase != StartPhaseAnalysis && storedPhase != StartPhaseDevelopment {
		desired := DefaultStandardStartPhase
		if effectiveType == RequirementTypeLightweight {
			desired = DefaultLightweightStartPhase
		}
		if optionID := optionIDByName(phaseDef.Options, desired); optionID != "" {
			changes[phaseDef.ID] = optionID
		}
	}
	return changes
}
