package unifiedpipeline

import (
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
)

// legacyStatusToUnified maps every status key of the two retired pipelines to
// the column it becomes on the unified workflow. It is a total function over
// the keys those pipelines seed; an issue on any other status is left alone.
//
// The nine-station keys are shared with the unified workflow, so they map to
// themselves and need no status write — only a project rebind. The five-stage
// detail is folded into the four blocks in flow order: a person gate keeps its
// gate role (dev_baseline -> gate_6, dev_gate_design -> gate_7,
// dev_gate_evidence -> gate_8, dev_acceptance -> gate_9), agent work keeps its
// stage role (dev_build -> station_7, dev_verify -> station_8,
// dev_candidate -> station_9), release work reaches the released terminal, and
// the old terminal enters the newly added knowledge-capture block so a
// released requirement can actually receive the archive doc.
var legacyStatusToUnified = func() map[string]string {
	m := make(map[string]string, 28)
	for n := 1; n <= 9; n++ {
		key := fmt.Sprintf("station_%d", n)
		m[key] = key
		gate := fmt.Sprintf("gate_%d", n)
		m[gate] = gate
	}
	m[ReleasedStatusKey] = ReleasedStatusKey
	m["dev_baseline"] = "gate_6"
	m["dev_build"] = "station_7"
	m["dev_gate_design"] = "gate_7"
	m["dev_verify"] = "station_8"
	m["dev_gate_evidence"] = "gate_8"
	m["dev_candidate"] = "station_9"
	m["dev_acceptance"] = "gate_9"
	m["dev_release"] = ReleasedStatusKey
	m["dev_released"] = ArchiveSummaryKey
	return m
}()

// migrationIssue is the slice of an issue the backfill reads. ParentIssueID is
// carried only so a test can assert the backfill never writes it.
type migrationIssue struct {
	ID            pgtype.UUID
	Status        string
	ProjectID     pgtype.UUID
	ParentIssueID pgtype.UUID
}

// plannedUpdate is one issue write. A zero Status means keep the issue's
// current status, which is the case for every shared nine-station key.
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
