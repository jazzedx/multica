package runrecovery

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/processproof"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

// Observe and settle under the existing terminal-state transaction. The
// cleanup, approval, retry budget and cancellation paths still own the row.
func Recover(ctx context.Context, q *db.Queries, runtime pgtype.UUID) ([]db.AgentTaskQueue, error) {
	report, _ := processproof.From(ctx)
	data := []byte("[]")
	if len(report.Observations) > 0 {
		var err error
		data, err = json.Marshal(report.Observations)
		if err != nil {
			return nil, err
		}
	}
	if err := q.ObserveRuntimeOrphans(ctx, db.ObserveRuntimeOrphansParams{RuntimeID: runtime, Observations: data, Recheck: report.Recheck}); err != nil {
		return nil, err
	}
	return q.SettleObservedOrphans(ctx, db.SettleObservedOrphansParams{RuntimeID: runtime, Recheck: report.Recheck})
}

// An exit confirms only process liveness. It does not establish whether an
// external write succeeded. The same rule applies if a sweeper races a report.
func UnverifiedEffects(t db.AgentTaskQueue, reason string) bool {
	if !t.StartedAt.Valid {
		return false
	}
	var o runoutcome.Outcome
	if json.Unmarshal(t.Outcome, &o) == nil && o.Diagnostics != nil && o.Diagnostics.Step == "recovery" {
		return true
	}
	switch reason {
	case "runtime_recovery", "runtime_offline", "timeout":
		return true
	}
	return false
}

// A lost provider stream may conceal a write even on legacy clients. Keep
// the existing backoff only with affirmative no-tool evidence. A failed
// skill download always precedes execution.
func RetrySafe(t db.AgentTaskQueue, reason string, noTools bool) bool {
	return !t.StartedAt.Valid || noTools || reason == "skill_bundle_unavailable"
}
