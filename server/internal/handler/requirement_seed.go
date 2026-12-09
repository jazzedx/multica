package handler

import (
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// seedRequirementDefaults seeds a new workspace's requirement-management
// defaults inside the creation transaction, so a workspace is never visible
// without them. It reports false after writing the error response, and the
// caller returns without committing.
func (h *Handler) seedRequirementDefaults(
	w http.ResponseWriter,
	r *http.Request,
	qtx *db.Queries,
	workspaceID pgtype.UUID,
	userID string,
) bool {
	if err := requirementmgmt.Ensure(r.Context(), qtx, workspaceID, parseUUID(userID)); err != nil {
		slog.Warn("seed requirement management defaults failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to seed requirement management defaults")
		return false
	}
	return true
}
