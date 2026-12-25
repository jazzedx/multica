package handler

import (
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// feedbackStatusSince returns when each row entered the status it has now,
// read from its history in one query. A pending row nobody moved back has
// waited since it was submitted. A row whose current status no event names
// (some older repairs left none) is missing from the result.
func (h *Handler) feedbackStatusSince(r *http.Request, rows []db.ExperienceFeedback) map[pgtype.UUID]string {
	since := make(map[pgtype.UUID]string, len(rows))
	if len(rows) == 0 {
		return since
	}
	ids := make([]pgtype.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	times, err := h.Queries.ListFeedbackStatusTimes(r.Context(), db.ListFeedbackStatusTimesParams{
		WorkspaceID: rows[0].WorkspaceID,
		FeedbackIds: ids,
	})
	if err != nil {
		slog.Warn("failed to load feedback status times", append(logger.RequestAttrs(r), "error", err)...)
		return since
	}
	type entry struct {
		id     pgtype.UUID
		status string
	}
	entered := make(map[entry]string, len(times))
	for _, t := range times {
		entered[entry{t.FeedbackID, t.Status}] = timestampToString(t.EnteredAt)
	}
	for _, row := range rows {
		if at, ok := entered[entry{row.ID, row.Status}]; ok {
			since[row.ID] = at
		} else if row.Status == "pending" {
			since[row.ID] = timestampToString(row.CreatedAt)
		}
	}
	return since
}
