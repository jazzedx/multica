package handler

import (
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/stationflow"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// seedStationPipeline seeds the nine-station human-in-the-loop pipeline into a
// new workspace inside the creation transaction, so the pipeline is there the
// first time a member opens the requirement workbench. It reports false after
// writing the error response, and the caller returns without committing.
func (h *Handler) seedStationPipeline(
	w http.ResponseWriter,
	r *http.Request,
	qtx *db.Queries,
	workspaceID pgtype.UUID,
	userID string,
) bool {
	if err := stationflow.Ensure(r.Context(), qtx, workspaceID, parseUUID(userID)); err != nil {
		slog.Warn("seed nine-station pipeline failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to seed nine-station pipeline")
		return false
	}
	return true
}
