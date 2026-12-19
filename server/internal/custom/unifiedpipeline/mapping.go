package unifiedpipeline

import (
	"github.com/jackc/pgx/v5/pgtype"
)

// legacyStatusToUnified maps every status key of the previous 22-column
// unified pipeline to the eight-stage column it becomes on the upgraded
// unified workflow. It is a total function over the keys that pipeline seeds;
// an issue on any other status is left alone.
//
// The previous unified keys fold into the new eight stages in flow order:
// clarification/split absorbs research and analysis stations, architecture
// becomes 开发方案设计, development/testing map onto 开发/单元测试 and 业务测试,
// 产物汇总/人工审核/合并上线/复盘 absorb the archive block.
var legacyStatusToUnified = map[string]string{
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
}

// migrationIssue is the slice of an issue the backfill reads. ParentIssueID is
// carried only so a test can assert the backfill never writes it.
type migrationIssue struct {
	ID            pgtype.UUID
	Status        string
	ProjectID     pgtype.UUID
	ParentIssueID pgtype.UUID
}

// plannedUpdate is one issue status write.
type plannedUpdate struct {
	ID     pgtype.UUID
	Status pgtype.Text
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
