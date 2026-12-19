package handler

import (
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/linearflow"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// seedLinearPipeline seeds the six-stage linear R&D pipeline into a new
// workspace inside the creation transaction. It reports false after writing
// the error response, and the caller returns without committing.
func (h *Handler) seedLinearPipeline(
	w http.ResponseWriter,
	r *http.Request,
	qtx *db.Queries,
	workspaceID pgtype.UUID,
	userID string,
) bool {
	if err := linearflow.Ensure(r.Context(), qtx, workspaceID, parseUUID(userID)); err != nil {
		slog.Warn("seed linear pipeline failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to seed linear pipeline")
		return false
	}
	return true
}
