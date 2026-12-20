package unifiedpipeline

import (
	"github.com/jackc/pgx/v5/pgtype"
)

// legacyStatusToUnified maps every status key of the previous 22-column
// unified pipeline and the previous eight-stage keys to the column it becomes
// on the v1.1 eight-stage unified workflow. It is a total function over the
// keys those pipelines seed; an issue on any other status is left alone.
//
// The previous statuses fold into the proposal's flow:
//   - requirement clarification/analysis/splitting (stations 1-2, 6) and the
//     需求澄清/拆分 stage become Backlog;
//   - PRD, UED design and architecture (stations 3-5, stage_2) become
//     Design / Spec;
//   - development (station_7, stage_3) becomes In Progress;
//   - testing/integration and the artifact summary (station_8, stage_4,
//     stage_5) become Code Review;
//   - human review (gate_8, stage_6) becomes Biz Audit;
//   - release confirmation/merge (station_9, gate_9, stage_7) becomes
//     Ready to Release;
//   - released and the archive columns (archive_summary, archive_confirm,
//     archived, stage_8) become Released.
var legacyStatusToUnified = map[string]string{
	"station_1": "backlog", "gate_1": "backlog",
	"station_2": "backlog", "gate_2": "backlog",
	"station_3": "design_spec", "gate_3": "design_spec",
	"station_4": "design_spec", "gate_4": "design_spec",
	"station_5": "design_spec", "gate_5": "design_spec",
	"station_6": "backlog", "gate_6": "backlog",
	"station_7": "in_progress", "gate_7": "code_review",
	"station_8": "code_review", "gate_8": "biz_audit",
	"station_9": "ready_to_release", "gate_9": "ready_to_release",
	"released":        "released",
	"archive_summary": "released",
	"archive_confirm": "released",
	"archived":        "released",

	"stage_1": "backlog",
	"stage_2": "design_spec",
	"stage_3": "in_progress",
	"stage_4": "code_review",
	"stage_5": "code_review",
	"stage_6": "biz_audit",
	"stage_7": "ready_to_release",
	"stage_8": "released",
}

// migrationIssue is the slice of an issue the backfill reads. ParentIssueID is
// carried only so a test can assert the backfill never writes it.
type migrationIssue struct {
	ID            pgtype.UUID
	Status        string
	ProjectID     pgtype.UUID
	ParentIssueID pgtype.UUID
}

// plannedUpdate is one issue status write. A zero Status means skip.
type plannedUpdate struct {
	ID     pgtype.UUID
	Status pgtype.Text
}

// planStatusUpgrade computes the status writes for issues already in the
// unified project whose status still carries a previous-pipeline key. Issues
// on the current proposal keys are skipped, so the upgrade is idempotent.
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
