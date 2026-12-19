package unifiedpipeline

import (
	"github.com/jackc/pgx/v5/pgtype"
)

// legacyStatusToUnified maps every status key of the two retired pipelines and
// the previous 22-column unified pipeline to the eight-stage column it becomes
// on the upgraded unified workflow. It is a total function over the keys those
// pipelines seed; an issue on any other status is left alone.
//
// The previous unified keys fold into the new eight stages in flow order:
// clarification/split absorbs research and analysis stations, architecture
// becomes 开发方案设计, development/testing map onto 开发/单元测试 and 业务测试,
// 产物汇总/人工审核/合并上线/复盘 absorb the archive block.
var legacyStatusToUnified = map[string]string{
	// Previous unified 22-column pipeline.
	"station_1": "stage_1", "gate_1": "stage_1",
	"station_2": "stage_1", "gate_2": "stage_1",
	"station_3": "stage_1", "gate_3": "stage_1",
	"station_4": "stage_1", "gate_4": "stage_1",
	"station_5": "stage_2", "gate_5": "stage_2",
	"station_6": "stage_1", "gate_6": "stage_1",
	"station_7": "stage_3", "gate_7": "stage_3",
	"station_8": "stage_4", "gate_8": "stage_4",
	"station_9": "stage_7", "gate_9": "stage_7",
	"released":        "stage_7",
	"archive_summary": "stage_5",
	"archive_confirm": "stage_6",
	"archived":        "stage_8",

	// Retired five-stage AI development pipeline.
	"dev_baseline":      "stage_1",
	"dev_build":         "stage_3",
	"dev_gate_design":   "stage_2",
	"dev_verify":        "stage_4",
	"dev_gate_evidence": "stage_4",
	"dev_candidate":     "stage_7",
	"dev_acceptance":    "stage_7",
	"dev_release":       "stage_7",
	"dev_released":      "stage_5",
}

// migrationIssue is the slice of an issue the backfill reads. ParentIssueID is
// carried only so a test can assert the backfill never writes it.
type migrationIssue struct {
	ID            pgtype.UUID
	Status        string
	ProjectID     pgtype.UUID
	ParentIssueID pgtype.UUID
}

// plannedUpdate is one issue write. A zero Status means keep the issue's
// current status, which is the case for a shared key that did not change.
type plannedUpdate struct {
	ID        pgtype.UUID
	Status    pgtype.Text
	ProjectID pgtype.UUID
}

// planMigration computes the writes that move legacy issues onto the unified
// project. An issue already on that project is skipped: that is the state a
// previous pass leaves behind, which makes re-running the backfill a no-op.
func planMigration(issues []migrationIssue, unifiedProjectID pgtype.UUID) []plannedUpdate {
	var updates []plannedUpdate
	for _, issue := range issues {
		if issue.ProjectID == unifiedProjectID {
			continue
		}
		target, ok := legacyStatusToUnified[issue.Status]
		if !ok {
			continue
		}
		update := plannedUpdate{ID: issue.ID, ProjectID: unifiedProjectID}
		if target != issue.Status {
			update.Status = pgtype.Text{String: target, Valid: true}
		}
		updates = append(updates, update)
	}
	return updates
}

// planStatusUpgrade computes the status writes for issues already in the
// unified project whose status still carries a previous-pipeline key. Issues
// on the current eight-stage keys are skipped, so the upgrade is idempotent.
func planStatusUpgrade(issues []migrationIssue) []plannedUpdate {
	var updates []plannedUpdate
	for _, issue := range issues {
		target, ok := legacyStatusToUnified[issue.Status]
		if !ok || target == issue.Status {
			continue
		}
		updates = append(updates, plannedUpdate{
			ID:     issue.ID,
			Status: pgtype.Text{String: target, Valid: true},
		})
	}
	return updates
}
