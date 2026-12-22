package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A failed rerun can be rerun again, so the wakeup may be several runs back.
const rerunWakeupLineageLimit = 16

// rerunWakeupNote returns the handoff note for a manual rerun whose source run,
// or the run that source repeats, was started by a wakeup. Without it the rerun
// is a generic issue run that never sees the wakeup's instruction. The rerun
// does not take the wakeup_id: withdrawing the rule later must not cancel a run
// a member started.
//
// The note is a prompt aid, so a failed lookup is logged and does not block the
// member's retry.
func (s *TaskService) rerunWakeupNote(ctx context.Context, sourceID pgtype.UUID) string {
	for range rerunWakeupLineageLimit {
		if !sourceID.Valid {
			return ""
		}
		source, err := s.Queries.GetAgentTask(ctx, sourceID)
		if err != nil {
			slog.WarnContext(ctx, "issue rerun: load wakeup source failed",
				"source_task_id", util.UUIDToString(sourceID), "error", err)
			return ""
		}
		if note, ok := renderRerunWakeupNote(source); ok {
			return note
		}
		sourceID = source.RerunOfTaskID
		if !sourceID.Valid {
			sourceID = source.RetryOfTaskID
		}
	}
	return ""
}

// renderRerunWakeupNote renders the recorded instruction and facts instead of
// copying the source's handoff_note. That text says the wakeup has just fired
// and may offer a check-in, which the server refuses for a run the rule did not
// start.
func renderRerunWakeupNote(source db.AgentTaskQueue) (string, bool) {
	var stored struct {
		WakeupID string         `json:"wakeup_id"`
		Evidence wakeupEvidence `json:"wakeup_evidence"`
	}
	if json.Unmarshal(source.Context, &stored) != nil || stored.WakeupID == "" {
		return "", false
	}
	var b strings.Builder
	fmt.Fprintf(&b, "This is a manual rerun of a run that wakeup %s started. ", stored.WakeupID)
	b.WriteString("It does not belong to the wakeup: finish with a normal reply, not with `multica issue wakeup checkin`.\n")
	if stored.Evidence.Version != 1 || stored.Evidence.Instruction == "" {
		// Runs queued before evidence was recorded have only the rendered text.
		fmt.Fprintf(&b, "Context of the original run (historical; read current state before deciding what to do):\n%s", source.HandoffNote.String)
		return b.String(), true
	}
	fmt.Fprintf(&b, "Instruction:\n%s\n", stored.Evidence.Instruction)
	b.WriteString("Trigger facts of the original run (they may be out of date; read current state before deciding what to do):\n")
	if stored.Evidence.Omitted {
		b.WriteString(wakeupOmittedEvidence)
	}
	b.WriteString(stored.Evidence.Legacy)
	for _, fact := range stored.Evidence.Facts {
		fmt.Fprintf(&b, "%s %s\n", fact.EventType, canonicalWakeupPayload(fact.Payload))
	}
	return b.String(), true
}
